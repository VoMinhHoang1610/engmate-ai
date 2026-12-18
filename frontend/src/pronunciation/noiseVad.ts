import {
  VAD_FRAME_MS,
  VAD_SAMPLE_RATE,
  type VadDiagnostics,
  type VadResult,
  type VoiceVad,
} from '../voice/vad';

const FRAME_SAMPLES = (VAD_SAMPLE_RATE * VAD_FRAME_MS) / 1000; // 1600 samples = 100 ms
const CALIBRATION_FRAMES = 3; // 300 ms ambient baseline before speech onset
const PRE_ROLL_FRAMES = 2; // 200 ms head padding to preserve initial consonants
const START_FRAMES = 2; // 200 ms confirmed foreground speech onset
const SILENCE_FRAMES = 6; // 600 ms foreground pause auto-stop
const MAX_FRAMES = 150; // 15s upper bound
const CLIP_SAMPLE_THRESHOLD = 32100; // ~98% full-scale Int16

export type AudioEnvironmentWarning = 'none' | 'too_noisy' | 'too_quiet' | 'clipping';

export interface CaptureSignalStats {
  ambientRms: number;
  ambientBandPeak: number;
  peakRms: number;
  peakBandRms: number;
  clipRatio: number;
  voicedFrames: number;
  totalFrames: number;
  hasForegroundSpeech: boolean;
  warning: AudioEnvironmentWarning;
}

export interface FrameFeatures {
  totalRms: number;
  bandRms: number;
  zcr: number;
  clippedCount: number;
}

/** Compute total RMS, 300-3400 Hz speech-band RMS, ZCR, and clipped sample count in O(N). */
export function extractFrameFeatures(frame: Int16Array): FrameFeatures {
  const n = frame.length;
  if (n === 0) {
    return { totalRms: 0, bandRms: 0, zcr: 0, clippedCount: 0 };
  }
  let hpPrevX = 0;
  let hpPrevY = 0;
  let lpPrevY = 0;
  let sumTotal = 0;
  let sumBand = 0;
  let zeroCrossings = 0;
  let prevSign = 0;
  let clippedCount = 0;

  for (let i = 0; i < n; i++) {
    const raw = frame[i];
    if (Math.abs(raw) >= CLIP_SAMPLE_THRESHOLD) {
      clippedCount++;
    }
    const x = raw / 32768;
    sumTotal += x * x;

    // 1st-order high-pass (~300 Hz at 16 kHz) + low-pass (~3400 Hz)
    const hpY = 0.89 * (hpPrevY + x - hpPrevX);
    hpPrevX = x;
    hpPrevY = hpY;
    const lpY = 0.42 * lpPrevY + 0.58 * hpY;
    lpPrevY = lpY;
    sumBand += lpY * lpY;

    const sign = lpY >= 0.001 ? 1 : lpY <= -0.001 ? -1 : 0;
    if (sign !== 0 && prevSign !== 0 && sign !== prevSign) {
      zeroCrossings++;
    }
    if (sign !== 0) {
      prevSign = sign;
    }
  }

  return {
    totalRms: Math.sqrt(sumTotal / n),
    bandRms: Math.sqrt(sumBand / n),
    zcr: zeroCrossings / n,
    clippedCount,
  };
}

/**
 * Foreground-over-ambient speech-band VAD.
 * Separates near-field learner voice from stationary fan/street rumble and background TV/chatter.
 */
export class ForegroundSpeechVad implements VoiceVad {
  private preRoll: Int16Array[] = [];
  private frames: Int16Array[] = [];
  private ambientMean = 0.004;
  private ambientPeak = 0.006;
  private ambientTotalSum = 0;
  private calibratedFrames = 0;
  private onset = 0;
  private voicedCount = 0;
  private peakBand = 0;
  private peakTotal = 0;
  private clippedTotal = 0;
  private sampleTotal = 0;
  private totalFramesSeen = 0;
  private silence = 0;
  private lastVoicedAt = 0;
  private lastVoicedFrameIndex = 0;

  diagnostics(): VadDiagnostics {
    const startThresholdRms = Math.max(0.02, this.ambientMean * 2.15, this.ambientPeak * 1.55);
    const continueThresholdRms = Math.max(
      0.015,
      this.ambientMean * 1.7,
      this.ambientPeak * 1.32,
      this.peakBand * 0.36,
    );
    return {
      detector: 'adaptive',
      fallback: false,
      noiseFloorRms: this.calibratedFrames > 0 ? this.ambientMean : null,
      startThresholdRms,
      continueThresholdRms,
      currentThresholdRms: this.frames.length ? continueThresholdRms : startThresholdRms,
    };
  }

  get lastVoiceFrameCount(): number {
    return this.lastVoicedFrameIndex;
  }

  stats(): CaptureSignalStats {
    const ambientRms =
      this.calibratedFrames > 0 ? this.ambientTotalSum / this.calibratedFrames : this.ambientMean;
    const clipRatio = this.sampleTotal > 0 ? this.clippedTotal / this.sampleTotal : 0;
    const minFgPeak = Math.max(0.026, this.ambientPeak * 1.62, this.ambientMean * 2.25);
    const hasForegroundSpeech =
      this.frames.length > 0 && this.voicedCount >= 3 && this.peakBand >= minFgPeak;

    let warning: AudioEnvironmentWarning = 'none';
    if (clipRatio >= 0.01) {
      warning = 'clipping';
    } else if (ambientRms >= 0.03 || this.ambientPeak >= 0.028) {
      warning = 'too_noisy';
    } else if (this.totalFramesSeen >= 6 && this.peakTotal > 0 && this.peakTotal < 0.024) {
      warning = 'too_quiet';
    }

    return {
      ambientRms,
      ambientBandPeak: this.ambientPeak,
      peakRms: this.peakTotal,
      peakBandRms: this.peakBand,
      clipRatio,
      voicedFrames: this.voicedCount,
      totalFrames: this.totalFramesSeen,
      hasForegroundSpeech,
      warning,
    };
  }

  push(frame: Int16Array, at = performance.now()): VadResult {
    if (frame.length !== FRAME_SAMPLES) return { type: 'invalid' };

    const { totalRms, bandRms, zcr, clippedCount } = extractFrameFeatures(frame);
    this.totalFramesSeen++;
    this.sampleTotal += frame.length;
    this.clippedTotal += clippedCount;
    if (totalRms > this.peakTotal) {
      this.peakTotal = totalRms;
    }

    const bandRatio = bandRms / Math.max(totalRms, 1e-6);
    const speechPlausible = bandRatio >= 0.42 && zcr >= 0.015 && zcr <= 0.45;

    if (!this.frames.length) {
      if (this.calibratedFrames < CALIBRATION_FRAMES) {
        if (this.calibratedFrames === 0) {
          this.ambientMean = bandRms;
          this.ambientPeak = bandRms;
        } else {
          this.ambientMean =
            (this.ambientMean * this.calibratedFrames + bandRms) / (this.calibratedFrames + 1);
          this.ambientPeak = Math.max(this.ambientPeak, bandRms);
        }
        this.ambientTotalSum += totalRms;
        this.calibratedFrames++;
        this.preRoll.push(frame);
        if (this.preRoll.length > PRE_ROLL_FRAMES) this.preRoll.shift();
        return { type: 'pending' };
      }

      const startThresh = Math.max(0.02, this.ambientMean * 2.15, this.ambientPeak * 1.55);
      const speaking = speechPlausible && bandRms >= startThresh;
      if (!speaking) {
        this.ambientMean = 0.88 * this.ambientMean + 0.12 * bandRms;
        this.ambientPeak = Math.max(
          this.ambientPeak * 0.992,
          Math.min(bandRms, this.ambientMean * 1.65),
        );
      } else {
        this.lastVoicedAt = at;
      }

      this.preRoll.push(frame);
      if (this.preRoll.length > PRE_ROLL_FRAMES) this.preRoll.shift();
      this.onset = speaking ? this.onset + 1 : 0;
      if (this.onset < START_FRAMES) return { type: 'pending' };

      this.frames = [...this.preRoll];
      this.preRoll = [];
      this.voicedCount = this.onset;
      this.peakBand = bandRms;
      this.silence = 0;
      this.lastVoicedFrameIndex = this.frames.length;
      return { type: 'start', frames: this.frames };
    }

    const contThresh = Math.max(
      0.015,
      this.ambientMean * 1.7,
      this.ambientPeak * 1.32,
      this.peakBand * 0.36,
    );
    const speaking = speechPlausible && bandRms >= contThresh;
    this.frames.push(frame);
    if (speaking) {
      this.voicedCount++;
      if (bandRms > this.peakBand) {
        this.peakBand = bandRms;
      }
      this.lastVoicedAt = at;
      this.lastVoicedFrameIndex = this.frames.length;
      this.silence = 0;
    } else {
      this.silence++;
    }

    const endpointReason =
      this.silence >= SILENCE_FRAMES
        ? 'silence'
        : this.frames.length >= MAX_FRAMES
          ? 'max_duration'
          : undefined;

    return {
      type: 'frame',
      speaking,
      frames: this.frames,
      lastVoicedAt: this.lastVoicedAt,
      endpointReason,
      evidence: {
        voicedMs: this.voicedCount * VAD_FRAME_MS,
        voicedRatio: this.voicedCount / this.frames.length,
      },
    };
  }

  reset(clearNoise = false): void {
    this.preRoll = [];
    this.frames = [];
    this.onset = 0;
    this.voicedCount = 0;
    this.peakBand = 0;
    this.peakTotal = 0;
    this.clippedTotal = 0;
    this.sampleTotal = 0;
    this.totalFramesSeen = 0;
    this.silence = 0;
    this.lastVoicedFrameIndex = 0;
    if (clearNoise) {
      this.ambientMean = 0.004;
      this.ambientPeak = 0.006;
      this.ambientTotalSum = 0;
      this.calibratedFrames = 0;
    }
  }
}
