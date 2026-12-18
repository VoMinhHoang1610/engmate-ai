import { useEffect, useRef } from 'react';
import {
  ForegroundSpeechVad,
  extractFrameFeatures,
  type AudioEnvironmentWarning,
} from './noiseVad';
import { DEFAULT_VAD_PARAMS, type ShadowingVadKind, type ShadowingVadParams } from './vad/config';
import { createShadowingVad, type CreateVadOptions, type ShadowingVad } from './vad/shadowingVad';
import type { VadPhase } from './vad/speechStateMachine';
import { wav } from './wav';

export type CaptureEmptyReason = 'no_speech' | AudioEnvironmentWarning;

export interface AppliedTrackSettings {
  echoCancellation?: boolean;
  noiseSuppression?: boolean;
  autoGainControl?: boolean;
  sampleRate?: number;
  channelCount?: number;
}

export interface CaptureMeta {
  /** Detector actually used (after any fallback). */
  vadKind: ShadowingVadKind;
  /** Total time judged as speech by the VAD. */
  voicedMs: number;
}

export interface AudioCaptureOptions {
  echoCancellation?: boolean;
  noiseSuppression?: boolean;
  autoGainControl?: boolean;
  /** Requested detector; falls back silero → adaptive_spectral → energy. */
  vadMode?: ShadowingVadKind;
  vadParams?: ShadowingVadParams;
  /** Push-to-talk: never auto-stop on silence; the caller ends the take with finish(). */
  pushToTalk?: boolean;
  precheckNoise?: boolean;
  onTrackSettings?: (applied: AppliedTrackSettings) => void;
  onWarning?: (warning: AudioEnvironmentWarning) => void;
  onWaveform?: (bars: number[]) => void;
  /** Stable VAD phase from the shared state machine (waiting → listening → stopped). */
  onVadPhase?: (phase: VadPhase) => void;
  /** Called once if the requested detector failed and another one is used. */
  onVadFallback?: (from: ShadowingVadKind, to: ShadowingVadKind, reason: string) => void;
  /** Test / benchmark hook for the Silero loader. */
  loadSilero?: CreateVadOptions['loadSilero'];
}

type DoneCallback = (
  blob: Blob | null,
  emptyReason?: CaptureEmptyReason,
  meta?: CaptureMeta,
) => void;

const WAVEFORM_BAR_COUNT = 16;
const SAMPLES_PER_MS = 16;

export function useCapture() {
  const active = useRef<ReturnType<typeof capture> | null>(null);
  useEffect(() => () => active.current?.cancel(), []);
  return {
    start: (
      seconds: number,
      onStart: () => void,
      onDone: DoneCallback,
      onError: (reason?: string) => void,
      onLevel?: (percent: number) => void,
      options?: AudioCaptureOptions,
    ) => {
      active.current?.cancel();
      active.current = capture(seconds, onStart, onDone, onError, onLevel, options);
    },
    finish: () => active.current?.finish(),
    cancel: () => active.current?.cancel(),
  };
}

/** Concatenate frames and cut [startMs, endMs) at 16 kHz. */
export function sliceFrames(
  frames: readonly Int16Array[],
  startMs: number,
  endMs: number,
): Int16Array {
  const total = frames.reduce((n, f) => n + f.length, 0);
  const all = new Int16Array(total);
  let offset = 0;
  for (const f of frames) {
    all.set(f, offset);
    offset += f.length;
  }
  const from = Math.max(0, Math.min(total, Math.round(startMs * SAMPLES_PER_MS)));
  const to = Math.max(from, Math.min(total, Math.round(endMs * SAMPLES_PER_MS)));
  return all.slice(from, to);
}

export function capture(
  seconds: number,
  onStart: () => void,
  onDone: DoneCallback,
  onError: (reason?: string) => void,
  onLevel?: (percent: number) => void,
  options?: AudioCaptureOptions,
) {
  const requestedKind: ShadowingVadKind = options?.vadMode ?? 'adaptive_spectral';
  const precheckNoise = options?.precheckNoise ?? true;
  const baseParams = options?.vadParams ?? DEFAULT_VAD_PARAMS;
  const capMs = Math.max(1, Math.min(seconds, 15)) * 1000;
  const params: ShadowingVadParams = {
    ...baseParams,
    maxDurationMs: Math.min(baseParams.maxDurationMs, capMs),
    // Push-to-talk: silence never ends the take; release (finish) does.
    silenceMs: options?.pushToTalk ? capMs + 1000 : baseParams.silenceMs,
  };
  // Environment warnings only (too noisy / too quiet / clipping); never decides state.
  const envMonitor = precheckNoise ? new ForegroundSpeechVad() : null;

  let ended = false;
  let finishing = false;
  let stream: MediaStream | undefined;
  let context: AudioContext | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let node: AudioWorkletNode | undefined;
  let timer: number | undefined;
  let vad: ShadowingVad | undefined;
  let lastPhase: VadPhase | undefined;
  let lastWarning: AudioEnvironmentWarning = 'none';
  const frames: Int16Array[] = [];
  const waveBars: number[] = Array.from({ length: WAVEFORM_BAR_COUNT }, () => 4);

  function cancel() {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    if (node) {
      node.port.onmessage = null;
      node.port.close();
      node.disconnect();
    }
    source?.disconnect();
    stream?.getTracks().forEach((t) => t.stop());
    if (context) void context.close().catch(() => undefined);
    envMonitor?.reset(true);
    vad?.dispose();
    frames.length = 0;
  }

  function currentWarning(): AudioEnvironmentWarning {
    return envMonitor ? envMonitor.stats().warning : 'none';
  }

  async function finish() {
    if (ended || finishing) return;
    finishing = true;
    if (!vad) {
      cancel();
      onDone(null, 'no_speech');
      return;
    }
    const activeVad = vad;
    activeVad.stop();
    await activeVad.flush();
    if (ended) return;
    const segment = activeVad.segment();
    const meta: CaptureMeta = { vadKind: activeVad.kind, voicedMs: activeVad.voicedMs };
    const recorded =
      segment && activeVad.hasEnoughSpeech
        ? sliceFrames(frames, segment.startMs, segment.endMs)
        : null;
    const warning = currentWarning();
    cancel();
    // Client gate: no/too-short speech never reaches STT, scoring or the database.
    if (!recorded || recorded.length === 0) {
      onDone(null, warning !== 'none' ? warning : 'no_speech', meta);
      return;
    }
    onDone(wav([recorded]), undefined, meta);
  }

  function emitPhase(phase: VadPhase) {
    if (phase === lastPhase) return;
    lastPhase = phase;
    options?.onVadPhase?.(phase);
  }

  function onFrame(pcmFrame: Int16Array) {
    if (ended || finishing || pcmFrame.length === 0) return;
    frames.push(pcmFrame);
    const feat = extractFrameFeatures(pcmFrame);
    const pct = Math.min(100, Math.round(Math.sqrt(feat.totalRms) * 240));
    onLevel?.(pct);
    if (options?.onWaveform) {
      waveBars.shift();
      waveBars.push(Math.max(4, pct));
      options.onWaveform([...waveBars]);
    }
    if (envMonitor) {
      envMonitor.push(pcmFrame);
      const w = envMonitor.stats().warning;
      if (w !== 'none' && w !== lastWarning) {
        lastWarning = w;
        options?.onWarning?.(w);
      }
    }
    void vad?.push(pcmFrame);
  }

  async function start() {
    try {
      if (
        !window.AudioContext ||
        !window.AudioWorkletNode ||
        !navigator.mediaDevices?.getUserMedia
      ) {
        if (!ended) {
          cancel();
          onError('unsupported');
        }
        return;
      }
      context = new AudioContext();
      if (!context.audioWorklet) {
        if (!ended) {
          cancel();
          onError('unsupported');
        }
        return;
      }
      await context.resume();
      if (ended) return;

      // Load the detector while the permission prompt is open; never throws (falls back to energy).
      const vadReady = createShadowingVad(requestedKind, params, {
        loadSilero: options?.loadSilero,
        onFallback: options?.onVadFallback,
      });

      const audioConstraints: MediaTrackConstraints = {
        channelCount: 1,
        echoCancellation: options?.echoCancellation ?? true,
        noiseSuppression: options?.noiseSuppression ?? true,
        autoGainControl: options?.autoGainControl ?? true,
      };
      const granted = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
      if (ended) {
        granted.getTracks().forEach((t) => t.stop());
        return;
      }
      stream = granted;

      // Read actual browser/driver-applied track settings via track.getSettings()
      const firstTrack = (granted.getAudioTracks?.() ?? granted.getTracks?.() ?? [])[0];
      if (firstTrack && typeof firstTrack.getSettings === 'function') {
        const rawSettings = firstTrack.getSettings();
        options?.onTrackSettings?.({
          echoCancellation: rawSettings.echoCancellation,
          noiseSuppression: rawSettings.noiseSuppression,
          autoGainControl: rawSettings.autoGainControl,
          sampleRate: rawSettings.sampleRate,
          channelCount: rawSettings.channelCount,
        });
      }

      await context.audioWorklet.addModule(new URL('../voice/capture.worklet.js', import.meta.url));
      if (ended) return;
      const created = await vadReady;
      if (ended) {
        created.vad.dispose();
        return;
      }
      vad = created.vad;
      vad.start();
      vad.onFrame = ({ phase }) => emitPhase(phase);
      vad.onSpeechEnd = () => void finish();
      emitPhase(vad.phase);

      source = context.createMediaStreamSource(stream);
      node = new AudioWorkletNode(context, 'engmate-pcm');
      node.port.onmessage = (event: MessageEvent<ArrayBuffer>) =>
        onFrame(new Int16Array(event.data));
      source.connect(node);
      node.connect(context.destination);
      onStart();
      // Wall-clock safety net; the state machine normally stops at maxDurationMs of audio.
      timer = window.setTimeout(() => void finish(), params.maxDurationMs + 1000);
    } catch (err) {
      if (!ended) {
        cancel();
        const name = err instanceof DOMException ? err.name : '';
        if (name === 'NotAllowedError' || name === 'SecurityError') onError('denied');
        else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') onError('no_device');
        else onError('failed');
      }
    }
  }

  void start();
  return { cancel, finish: () => void finish() };
}
