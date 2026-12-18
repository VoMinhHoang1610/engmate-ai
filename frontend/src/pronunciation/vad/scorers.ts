import { extractFrameFeatures } from '../noiseVad';
import type { ShadowingVadKind } from './config';

export const VAD_PCM_RATE = 16_000;

/** One scored slice of audio. Duration lets Silero (32 ms) and energy (100 ms) share a clock. */
export interface ScoredChunk {
  probability: number;
  durationMs: number;
}

/**
 * Per-chunk speech probability provider. Scorers never decide state; they only
 * convert PCM into probabilities for `SpeechStateMachine`.
 */
export interface SpeechScorer {
  readonly kind: ShadowingVadKind;
  score(frame: Int16Array): ScoredChunk[] | Promise<ScoredChunk[]>;
  /** Clear per-take state (keeps loaded models). */
  reset(): void;
  dispose(): void | Promise<void>;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const frameMs = (frame: Int16Array) => (frame.length / VAD_PCM_RATE) * 1000;

/**
 * Legacy RMS energy mapped to a probability: RMS 0.018 (old hard threshold) → 0.5.
 * Hysteresis now comes from the shared state machine.
 */
export class EnergyScorer implements SpeechScorer {
  readonly kind = 'energy' as const;
  static readonly RMS_AT_HALF = 0.018;

  score(frame: Int16Array): ScoredChunk[] {
    if (!frame.length) return [];
    let sum = 0;
    for (let i = 0; i < frame.length; i++) sum += (frame[i] / 32768) ** 2;
    const rms = Math.sqrt(sum / frame.length);
    return [
      { probability: clamp01((rms / EnergyScorer.RMS_AT_HALF) * 0.5), durationMs: frameMs(frame) },
    ];
  }

  reset(): void {}
  dispose(): void {}
}

/**
 * Speech-band (300–3400 Hz) level relative to a tracked ambient floor, gated by
 * spectral plausibility (band ratio + ZCR). Same features as ForegroundSpeechVad.
 * band ≈ old start threshold → 0.5.
 */
export class AdaptiveSpectralScorer implements SpeechScorer {
  readonly kind = 'adaptive_spectral' as const;
  private static readonly CALIBRATION_FRAMES = 3;
  private ambientMean = 0.004;
  private ambientPeak = 0.006;
  private calibrated = 0;

  score(frame: Int16Array): ScoredChunk[] {
    if (!frame.length) return [];
    const { totalRms, bandRms, zcr } = extractFrameFeatures(frame);
    const durationMs = frameMs(frame);
    if (this.calibrated < AdaptiveSpectralScorer.CALIBRATION_FRAMES) {
      this.ambientMean =
        this.calibrated === 0
          ? bandRms
          : (this.ambientMean * this.calibrated + bandRms) / (this.calibrated + 1);
      this.ambientPeak = this.calibrated === 0 ? bandRms : Math.max(this.ambientPeak, bandRms);
      this.calibrated++;
      return [{ probability: 0, durationMs }];
    }
    const startThresh = Math.max(0.02, this.ambientMean * 2.15, this.ambientPeak * 1.55);
    const bandRatio = bandRms / Math.max(totalRms, 1e-6);
    const plausible = bandRatio >= 0.42 && zcr >= 0.015 && zcr <= 0.45;
    // ratio 1.0 → 0.5; ratio 0.8 → 0.35 (≈ old continue/start threshold ratio).
    const probability = plausible ? clamp01(0.5 + (bandRms / startThresh - 1) * 0.75) : 0;
    if (probability < 0.35) {
      this.ambientMean = 0.88 * this.ambientMean + 0.12 * bandRms;
      this.ambientPeak = Math.max(
        this.ambientPeak * 0.992,
        Math.min(bandRms, this.ambientMean * 1.65),
      );
    }
    return [{ probability, durationMs }];
  }

  reset(): void {
    this.ambientMean = 0.004;
    this.ambientPeak = 0.006;
    this.calibrated = 0;
  }

  dispose(): void {}
}

/** Minimal model contract (matches @ricky0123/vad-web `Silero`). */
export interface SileroModel {
  reset_state(): void;
  process(frame: Float32Array): Promise<{ isSpeech: number }>;
  release(): Promise<void>;
}

/**
 * Silero VAD: splits incoming 16 kHz PCM16 into 512-sample (32 ms) windows,
 * carrying any remainder to the next frame.
 */
export class SileroScorer implements SpeechScorer {
  readonly kind = 'silero' as const;
  static readonly WINDOW = 512;
  private pending = new Float32Array(0);

  constructor(private readonly model: SileroModel) {}

  async score(frame: Int16Array): Promise<ScoredChunk[]> {
    const merged = new Float32Array(this.pending.length + frame.length);
    merged.set(this.pending, 0);
    for (let i = 0; i < frame.length; i++) merged[this.pending.length + i] = frame[i] / 32768;
    const out: ScoredChunk[] = [];
    const w = SileroScorer.WINDOW;
    let offset = 0;
    for (; offset + w <= merged.length; offset += w) {
      const { isSpeech } = await this.model.process(merged.slice(offset, offset + w));
      out.push({ probability: isSpeech, durationMs: (w / VAD_PCM_RATE) * 1000 });
    }
    this.pending = merged.slice(offset);
    return out;
  }

  reset(): void {
    this.pending = new Float32Array(0);
    this.model.reset_state();
  }

  /** Model is shared/cached across takes; only per-take buffers are dropped. */
  dispose(): void {
    this.pending = new Float32Array(0);
  }
}
