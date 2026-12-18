import { afterEach, describe, expect, it, vi } from 'vitest';
import { capture, type AppliedTrackSettings } from './capture';
import { ForegroundSpeechVad } from './noiseVad';

const FRAME = 1600;
const RATE = 16000;

function makeFrame(fn: (t: number, idx: number) => number, frameIdx = 0): Int16Array {
  const arr = new Int16Array(FRAME);
  for (let i = 0; i < FRAME; i++) {
    const t = (frameIdx * FRAME + i) / RATE;
    const v = Math.max(-1, Math.min(1, fn(t, i)));
    arr[i] = Math.round(v * 32767);
  }
  return arr;
}

describe('ForegroundSpeechVad noise robustness', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('rejects digital silence and stationary fan noise without triggering speech', () => {
    const vad = new ForegroundSpeechVad();
    for (let f = 0; f < 25; f++) {
      const fanFrame = makeFrame(
        (t) => 0.022 * Math.sin(2 * Math.PI * 60 * t) + 0.01 * Math.sin(2 * Math.PI * 120 * t),
        f,
      );
      vad.push(fanFrame, f * 100);
    }
    expect(vad.stats().hasForegroundSpeech).toBe(false);
  });

  it('captures foreground speech over ambient noise, auto-stops on silence and warns on noisy/clipping', () => {
    const vad = new ForegroundSpeechVad();
    let endpoint: string | undefined;

    // 4 frames (400 ms) noisy room ambient calibration
    for (let f = 0; f < 4; f++) {
      vad.push(
        makeFrame((t) => 0.045 * Math.sin(2 * Math.PI * 220 * t), f),
        f * 100,
      );
    }
    expect(vad.stats().warning).toBe('too_noisy');

    // 10 frames (1.0s) foreground learner voice
    for (let f = 4; f < 14; f++) {
      const r = vad.push(
        makeFrame(
          (t) => 0.16 * Math.sin(2 * Math.PI * 480 * t) + 0.08 * Math.sin(2 * Math.PI * 960 * t),
          f,
        ),
        f * 100,
      );
      if (r.type === 'frame' && r.endpointReason) endpoint = r.endpointReason;
    }

    // 8 frames trailing ambient noise -> must auto-stop on silence!
    for (let f = 14; f < 22 && !endpoint; f++) {
      const r = vad.push(
        makeFrame((t) => 0.045 * Math.sin(2 * Math.PI * 220 * t), f),
        f * 100,
      );
      if (r.type === 'frame' && r.endpointReason) endpoint = r.endpointReason;
    }

    expect(endpoint).toBe('silence');
    expect(vad.stats().hasForegroundSpeech).toBe(true);

    // Clipping check
    const clipVad = new ForegroundSpeechVad();
    for (let f = 0; f < 6; f++) {
      clipVad.push(
        makeFrame((t) => (f < 3 ? 0.002 : 1.5 * Math.sin(2 * Math.PI * 500 * t)), f),
        f * 100,
      );
    }
    expect(clipVad.stats().warning).toBe('clipping');
  });

  it('passes constraint combinations and reads actual applied track.getSettings()', async () => {
    let appliedReport: AppliedTrackSettings | null = null;
    const getSettings = vi.fn(() => ({
      echoCancellation: true,
      noiseSuppression: false,
      autoGainControl: true,
      sampleRate: 48000,
      channelCount: 1,
    }));
    const stop = vi.fn();
    const getUserMedia = vi.fn(async () => ({
      getAudioTracks: () => [{ getSettings, stop }],
      getTracks: () => [{ getSettings, stop }],
    }));

    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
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
        port = { onmessage: null, close: vi.fn() };
        connect = vi.fn();
        disconnect = vi.fn();
      },
    );

    const session = capture(
      8,
      () => undefined,
      () => undefined,
      () => undefined,
      undefined,
      {
        echoCancellation: true,
        noiseSuppression: false,
        autoGainControl: true,
        onTrackSettings: (s) => {
          appliedReport = s;
        },
      },
    );

    await vi.waitFor(() => expect(getSettings).toHaveBeenCalledOnce());
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: false,
        autoGainControl: true,
      },
    });
    expect(appliedReport).toEqual({
      echoCancellation: true,
      noiseSuppression: false,
      autoGainControl: true,
      sampleRate: 48000,
      channelCount: 1,
    });
    session.cancel();
  });
});
