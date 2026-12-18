import type { ShadowingVadParams } from './config';

/** Stable, user-facing phase. Monotonic: waiting → listening → stopped. */
export type VadPhase = 'waiting' | 'listening' | 'stopped';

export type VadEvent = 'speech_start' | 'speech_end' | 'max_duration' | 'manual_stop';

export interface VadStep {
  phase: VadPhase;
  event: VadEvent | null;
  probability: number;
  /** Elapsed audio time (ms) at the end of this step. */
  atMs: number;
}

export interface SpeechSegment {
  /** Start of audio to keep (ms from capture start), pre-roll included. */
  startMs: number;
  /** End of audio to keep (ms from capture start), post-roll included. */
  endMs: number;
  /** Total time judged as speech. */
  voicedMs: number;
}

/**
 * The only place that decides "waiting / listening / stopped" for Shadowing.
 * Input is a per-chunk speech probability (0..1) from any detector (Silero,
 * adaptive spectral or energy); UI and capture code must read `phase`, never
 * derive their own state from raw levels.
 *
 * Hysteresis:
 * - onset needs `minSpeechMs` of continuous chunks at/above `continueThreshold`
 *   containing at least `minSpeechMs` worth of chunks at/above `startThreshold`
 *   (chunks below `continueThreshold` reset the candidate onset);
 * - once listening, chunks at/above `continueThreshold` count as speech and
 *   only `silenceMs` of continuous lower probability ends the take.
 */
export class SpeechStateMachine {
  private _phase: VadPhase = 'waiting';
  private elapsed = 0;
  private candidateStart = -1;
  private candidateStrongMs = 0;
  private candidateVoicedMs = 0;
  private speechStart = -1;
  private lastVoicedEnd = -1;
  private silenceRun = 0;
  private voiced = 0;
  private _endReason: VadEvent | null = null;
  private transitions = 0;

  constructor(private readonly params: ShadowingVadParams) {}

  get phase(): VadPhase {
    return this._phase;
  }

  get endReason(): VadEvent | null {
    return this._endReason;
  }

  get elapsedMs(): number {
    return this.elapsed;
  }

  get voicedMs(): number {
    return this.voiced;
  }

  /** Number of phase changes so far (max 2 by construction). */
  get transitionCount(): number {
    return this.transitions;
  }

  get hasEnoughSpeech(): boolean {
    return this.speechStart >= 0 && this.voiced >= this.params.minVoicedMs;
  }

  step(probability: number, durationMs: number): VadStep {
    const p = Number.isFinite(probability) ? Math.max(0, Math.min(1, probability)) : 0;
    if (this._phase === 'stopped' || durationMs <= 0) {
      return { phase: this._phase, event: null, probability: p, atMs: this.elapsed };
    }
    const chunkStart = this.elapsed;
    this.elapsed += durationMs;
    const { startThreshold, continueThreshold, minSpeechMs, silenceMs } = this.params;
    let event: VadEvent | null = null;

    if (this._phase === 'waiting') {
      if (p >= continueThreshold && (this.candidateStart >= 0 || p >= startThreshold)) {
        if (this.candidateStart < 0) this.candidateStart = chunkStart;
        this.candidateVoicedMs += durationMs;
        if (p >= startThreshold) this.candidateStrongMs += durationMs;
        this.lastVoicedEnd = this.elapsed;
        if (this.candidateStrongMs >= minSpeechMs) {
          this.speechStart = this.candidateStart;
          this.voiced = this.candidateVoicedMs;
          this.silenceRun = 0;
          this.setPhase('listening');
          event = 'speech_start';
        }
      } else {
        this.candidateStart = -1;
        this.candidateStrongMs = 0;
        this.candidateVoicedMs = 0;
      }
    } else if (p >= continueThreshold) {
      this.voiced += durationMs;
      this.silenceRun = 0;
      this.lastVoicedEnd = this.elapsed;
    } else {
      this.silenceRun += durationMs;
      if (this.silenceRun >= silenceMs) {
        this.stop('speech_end');
        event = 'speech_end';
      }
    }

    if (event !== 'speech_end' && this.elapsed >= this.params.maxDurationMs) {
      this.stop('max_duration');
      event = event === 'speech_start' ? 'speech_start' : 'max_duration';
    }
    return { phase: this._phase, event, probability: p, atMs: this.elapsed };
  }

  /** Manual stop (button release / stop button). No-op once stopped. */
  stop(reason: VadEvent = 'manual_stop'): void {
    if (this._phase === 'stopped') return;
    this._endReason = reason;
    this.setPhase('stopped');
  }

  /** Region to send to STT, or null when no confirmed speech. */
  segment(): SpeechSegment | null {
    if (this.speechStart < 0) return null;
    const startMs = Math.max(0, this.speechStart - this.params.preRollMs);
    const endMs = Math.min(
      this.elapsed,
      Math.max(this.lastVoicedEnd, this.speechStart) + this.params.postRollMs,
    );
    return { startMs, endMs, voicedMs: this.voiced };
  }

  private setPhase(next: VadPhase): void {
    if (next === this._phase) return;
    this._phase = next;
    this.transitions++;
  }
}
