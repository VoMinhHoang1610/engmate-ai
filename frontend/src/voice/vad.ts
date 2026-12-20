export const VAD_SAMPLE_RATE = 16_000;
export const VAD_FRAME_MS = 100;
const START_FRAMES = 2;
const SILENCE_FRAMES = 9;
const MAX_FRAMES = 300;
const PRE_ROLL_FRAMES = 3;
const RMS_THRESHOLD = 0.018;
// 100 ms per frame. Keep extra context for quiet initial consonants and model lookback.
const SPEECH_PRE_ROLL = 5;
const SPEECH_SILENCE = 6;
const INTERRUPTION_FRAMES = 3;
const SPEECH_START = 0.5;
const SPEECH_CONTINUE = 0.35;
const INTERRUPTION_START = 0.8;

export type VadResult =
  | { type: 'invalid' }
  | { type: 'pending' }
  | { type: 'discard'; reason: 'stationary_noise' }
  | { type: 'start'; frames: readonly Int16Array[] }
  | {
      type: 'frame';
      speaking: boolean;
      frames: readonly Int16Array[];
      lastVoicedAt: number;
      endpointReason: 'silence' | 'max_duration' | undefined;
      evidence?: { voicedMs: number; voicedRatio: number };
    };

export interface VoiceVad {
  /** Consume PCM16. Optional delivery time supports offline replay on a virtual clock. */
  push(frame: Int16Array, at?: number, probability?: number, playing?: boolean): VadResult;
  /** Drop pending PCM; the session owns worklet reset, cancellation and transport cleanup. */
  reset(clearNoise?: boolean): void;
  /** Scalars only; queried exclusively by opt-in local diagnostics. */
  diagnostics?(): VadDiagnostics | undefined;
}

export interface VadDiagnostics {
  detector: 'energy' | 'adaptive' | 'silero';
  fallback: boolean;
  noiseFloorRms: number | null;
  startThresholdRms: number | null;
  continueThresholdRms: number | null;
  currentThresholdRms: number | null;
}

/** Shared turn boundaries. Fall back to RMS if no speech probability is available. */
export class EnergyVad implements VoiceVad {
  private preRoll: Int16Array[] = [];
  private frames: Int16Array[] = [];
  private voiced = 0;
  private silence = 0;
  private lastVoicedAt = 0;
  private filtered = false;

  diagnostics(): VadDiagnostics {
    return {
      detector: this.filtered ? 'silero' : 'energy',
      fallback: false,
      noiseFloorRms: null,
      startThresholdRms: this.filtered ? null : RMS_THRESHOLD,
      continueThresholdRms: this.filtered ? null : RMS_THRESHOLD,
      currentThresholdRms: this.filtered ? null : RMS_THRESHOLD,
    };
  }

  push(frame: Int16Array, at?: number, probability?: number, playing = false): VadResult {
    if (frame.length !== (VAD_SAMPLE_RATE * VAD_FRAME_MS) / 1000) return { type: 'invalid' };
    this.filtered = probability !== undefined;
    const threshold = this.frames.length
      ? SPEECH_CONTINUE
      : playing
        ? INTERRUPTION_START
        : SPEECH_START;
    const speaking =
      probability === undefined
        ? Math.sqrt(frame.reduce((sum, sample) => sum + (sample / 32768) ** 2, 0) / frame.length) >=
          RMS_THRESHOLD
        : probability >= threshold;
    // Preserve the original timestamp sampling point, after RMS, for live capture.
    if (speaking) this.lastVoicedAt = at ?? performance.now();
    if (!this.frames.length) {
      this.preRoll.push(frame);
      // Include the onset confirmation plus audio preceding the model's first detection.
      if (this.preRoll.length > (this.filtered ? SPEECH_PRE_ROLL : PRE_ROLL_FRAMES))
        this.preRoll.shift();
      this.voiced = speaking ? this.voiced + 1 : 0;
      if (this.voiced < (this.filtered && playing ? INTERRUPTION_FRAMES : START_FRAMES))
        return { type: 'pending' };
      this.frames = this.preRoll;
      this.preRoll = [];
      this.silence = 0;
      return { type: 'start', frames: this.frames };
    }
    this.frames.push(frame);
    if (speaking) this.voiced++;
    this.silence = speaking ? 0 : this.silence + 1;
    const ended = this.silence >= (this.filtered ? SPEECH_SILENCE : SILENCE_FRAMES);
    return {
      type: 'frame',
      speaking,
      frames: this.frames,
      lastVoicedAt: this.lastVoicedAt,
      endpointReason: ended
        ? 'silence'
        : this.frames.length >= MAX_FRAMES
          ? 'max_duration'
          : undefined,
      ...(this.filtered && (ended || this.frames.length >= MAX_FRAMES)
        ? {
            evidence: {
              voicedMs: this.voiced * VAD_FRAME_MS,
              voicedRatio: this.voiced / this.frames.length,
            },
          }
        : {}),
    };
  }

  reset(): void {
    this.frames = [];
    this.preRoll = [];
    this.voiced = this.silence = 0;
  }
}
