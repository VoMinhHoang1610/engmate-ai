import { afterEach, describe, expect, it, vi } from 'vitest';
import { capture, sliceFrames } from '../capture';
import { DEFAULT_VAD_PARAMS, readVadConfig } from './config';
import { EnergyScorer, SileroScorer, type SileroModel } from './scorers';
import { createShadowingVad } from './shadowingVad';

const FRAME = 1600; // 100 ms @ 16 kHz

function toneFrame(amp: number, freq = 440): Int16Array {
  const out = new Int16Array(FRAME);
  for (let i = 0; i < FRAME; i++) {
    out[i] = Math.round(amp * Math.sin((2 * Math.PI * freq * i) / 16000) * 32767);
  }
  return out;
}

function fakeSilero(probs: number[]): SileroModel {
  let idx = 0;
  return {
    reset_state: vi.fn(() => {
      idx = 0;
    }),
    process: vi.fn(async () => ({ isSpeech: probs[Math.min(idx++, probs.length - 1)] ?? 0 })),
    release: vi.fn(async () => undefined),
  };
}

describe('Shadowing VAD config, scorers & fallback chain', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('reads env overrides and enforces continueThreshold <= startThreshold', () => {
    const cfg = readVadConfig({
      VITE_SHADOWING_VAD: 'energy',
      VITE_SHADOWING_VAD_START_THRESHOLD: '0.4',
      VITE_SHADOWING_VAD_CONTINUE_THRESHOLD: '0.8',
      VITE_SHADOWING_VAD_SILENCE_MS: '1000',
      VITE_SHADOWING_VAD_INIT_TIMEOUT_MS: '7000',
    });
    expect(cfg.kind).toBe('energy');
    expect(cfg.params.startThreshold).toBe(0.4);
    expect(cfg.params.continueThreshold).toBe(0.4);
    expect(cfg.params.silenceMs).toBe(1000);
    expect(cfg.params.initTimeoutMs).toBe(7000);

    const def = readVadConfig({});
    expect(def.kind).toBe('silero');
    expect(def.params).toEqual(DEFAULT_VAD_PARAMS);
  });

  it('SileroScorer splits 100 ms frames into 512-sample (32 ms) windows with remainder carry', async () => {
    const model = fakeSilero([0.9, 0.8, 0.7, 0.6, 0.5, 0.4]);
    const scorer = new SileroScorer(model);
    const c1 = await scorer.score(new Int16Array(1600)); // 1600 / 512 = 3 windows, 64 left
    const c2 = await scorer.score(new Int16Array(1600)); // 1664 / 512 = 3 windows, 128 left
    expect(c1).toHaveLength(3);
    expect(c2).toHaveLength(3);
    expect(c1[0]).toEqual({ probability: 0.9, durationMs: 32 });
    expect(model.process).toHaveBeenCalledTimes(6);
  });

  it('falls back silero -> adaptive_spectral when Silero fails to load', async () => {
    const onFallback = vi.fn();
    const { vad, fallbackReason } = await createShadowingVad('silero', DEFAULT_VAD_PARAMS, {
      loadSilero: async () => {
        throw new Error('wasm_load_failed');
      },
      onFallback,
    });
    expect(vad.kind).toBe('adaptive_spectral');
    expect(fallbackReason).toBe('wasm_load_failed');
    expect(onFallback).toHaveBeenCalledWith('silero', 'adaptive_spectral', 'wasm_load_failed');
  });

  it('falls back when Silero init exceeds initTimeoutMs', async () => {
    const onFallback = vi.fn();
    const { vad, fallbackReason } = await createShadowingVad(
      'silero',
      { ...DEFAULT_VAD_PARAMS, initTimeoutMs: 25 },
      {
        loadSilero: () => new Promise<SileroModel>(() => undefined), // never resolves
        onFallback,
      },
    );
    expect(vad.kind).toBe('adaptive_spectral');
    expect(fallbackReason).toBe('silero_init_timeout');
    expect(onFallback).toHaveBeenCalledOnce();
  });

  it('drives onSpeechStart, onFrame, onSpeechEnd through the shared state machine', async () => {
    const model = fakeSilero([
      ...Array(10).fill(0.05), // 320 ms silence
      ...Array(20).fill(0.92), // 640 ms speech
      ...Array(35).fill(0.05), // 1120 ms silence -> auto-stop at >=900 ms
    ]);
    const { vad } = await createShadowingVad('silero', DEFAULT_VAD_PARAMS, {
      loadSilero: async () => model,
    });
    const starts = vi.fn();
    const ends = vi.fn();
    const phases: string[] = [];
    vad.onSpeechStart = starts;
    vad.onSpeechEnd = ends;
    vad.onFrame = ({ phase }) => phases.push(phase);
    vad.start();

    for (let i = 0; i < 24; i++) {
      await vad.push(new Int16Array(1600));
    }
    expect(starts).toHaveBeenCalledOnce();
    expect(ends).toHaveBeenCalledWith('speech_end');
    expect(vad.phase).toBe('stopped');
    expect(vad.hasEnoughSpeech).toBe(true);
    expect(vad.transitionCount).toBe(2);
    expect(phases.includes('listening')).toBe(true);
    expect(phases[phases.length - 1]).toBe('stopped');
  });

  it('EnergyScorer maps RMS 0.018 to probability 0.5', () => {
    const scorer = new EnergyScorer();
    const quiet = scorer.score(new Int16Array(FRAME));
    const loud = scorer.score(toneFrame(0.2));
    expect(quiet[0].probability).toBe(0);
    expect(loud[0].probability).toBe(1);
  });

  it('sliceFrames trims PCM accurately to [startMs, endMs)', () => {
    const f1 = new Int16Array(1600).fill(1);
    const f2 = new Int16Array(1600).fill(2);
    const f3 = new Int16Array(1600).fill(3);
    const cut = sliceFrames([f1, f2, f3], 100, 250);
    expect(cut.length).toBe(150 * 16);
    expect(cut[0]).toBe(2);
    expect(cut[cut.length - 1]).toBe(3);
  });

  it('capture() trims silence, auto-stops on speech_end, and reports fallback without failing', async () => {
    let workletPort: { onmessage: ((ev: MessageEvent<ArrayBuffer>) => void) | null } | null = null;
    const stopTrack = vi.fn();
    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn(async () => ({
          getAudioTracks: () => [{ getSettings: () => ({}), stop: stopTrack }],
          getTracks: () => [{ getSettings: () => ({}), stop: stopTrack }],
        })),
      },
    });
    vi.stubGlobal(
      'AudioContext',
      class {
        audioWorklet = { addModule: vi.fn().mockResolvedValue(undefined) };
        destination = {};
        resume = vi.fn().mockResolvedValue(undefined);
        close = vi.fn().mockResolvedValue(undefined);
        createMediaStreamSource = vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() }));
      },
    );
    vi.stubGlobal(
      'AudioWorkletNode',
      class {
        port = {
          onmessage: null as ((ev: MessageEvent<ArrayBuffer>) => void) | null,
          close: vi.fn(),
        };
        connect = vi.fn();
        disconnect = vi.fn();
        constructor() {
          workletPort = this.port;
        }
      },
    );

    const onStart = vi.fn();
    const onDone = vi.fn();
    const onError = vi.fn();
    const onFallback = vi.fn();
    const phases: string[] = [];

    capture(12, onStart, onDone, onError, undefined, {
      vadMode: 'silero',
      loadSilero: async () => {
        throw new Error('offline');
      },
      onVadFallback: onFallback,
      onVadPhase: (p) => phases.push(p),
    });

    await vi.waitFor(() => expect(onStart).toHaveBeenCalledOnce());
    expect(onFallback).toHaveBeenCalledWith('silero', 'adaptive_spectral', 'offline');

    // Feed 500 ms silence, 1000 ms foreground speech, 1200 ms silence -> auto-stops & produces trimmed WAV
    const feed = (frame: Int16Array) => {
      workletPort?.onmessage?.({ data: frame.buffer } as MessageEvent<ArrayBuffer>);
    };
    for (let i = 0; i < 5; i++) feed(new Int16Array(FRAME));
    for (let i = 0; i < 10; i++) feed(toneFrame(0.2, 500));
    for (let i = 0; i < 12; i++) feed(new Int16Array(FRAME));

    await vi.waitFor(() => expect(onDone).toHaveBeenCalledOnce());
    const [blob, emptyReason, meta] = onDone.mock.calls[0];
    expect(blob).toBeInstanceOf(Blob);
    expect(emptyReason).toBeUndefined();
    expect(meta?.vadKind).toBe('adaptive_spectral');
    expect(meta?.voicedMs).toBeGreaterThanOrEqual(800);
    expect(phases).toEqual(['waiting', 'listening', 'stopped']);
    expect(onError).not.toHaveBeenCalled();
  });
});
