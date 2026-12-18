import { VAD_FALLBACK_ORDER, type ShadowingVadKind, type ShadowingVadParams } from './config';
import {
  AdaptiveSpectralScorer,
  EnergyScorer,
  SileroScorer,
  type SileroModel,
  type SpeechScorer,
} from './scorers';
import {
  SpeechStateMachine,
  type SpeechSegment,
  type VadEvent,
  type VadPhase,
} from './speechStateMachine';

export interface VadFrameInfo {
  probability: number;
  phase: VadPhase;
}

/**
 * Unified VAD contract for Shadowing. Silero, adaptive-spectral and energy
 * detectors are interchangeable behind it; all share one state machine.
 */
export interface ShadowingVad {
  readonly kind: ShadowingVadKind;
  readonly phase: VadPhase;
  readonly hasEnoughSpeech: boolean;
  readonly voicedMs: number;
  readonly transitionCount: number;
  readonly endReason: VadEvent | null;
  onSpeechStart?: () => void;
  onSpeechEnd?: (reason: VadEvent) => void;
  onFrame?: (info: VadFrameInfo) => void;
  /** Begin a new take (clears per-take state, keeps loaded model). */
  start(): void;
  /** Stop manually (stop button / push-to-talk release). */
  stop(): void;
  /** Feed one PCM16 16 kHz frame. Frames are processed strictly in order. */
  push(frame: Int16Array): Promise<void>;
  /** Wait for queued frames to finish scoring. */
  flush(): Promise<void>;
  segment(): SpeechSegment | null;
  dispose(): void;
}

export class ShadowingVadController implements ShadowingVad {
  onSpeechStart?: () => void;
  onSpeechEnd?: (reason: VadEvent) => void;
  onFrame?: (info: VadFrameInfo) => void;
  private sm: SpeechStateMachine;
  private queue: Promise<void> = Promise.resolve();
  private generation = 0;

  constructor(
    private readonly scorer: SpeechScorer,
    private readonly params: ShadowingVadParams,
  ) {
    this.sm = new SpeechStateMachine(params);
  }

  get kind(): ShadowingVadKind {
    return this.scorer.kind;
  }
  get phase(): VadPhase {
    return this.sm.phase;
  }
  get hasEnoughSpeech(): boolean {
    return this.sm.hasEnoughSpeech;
  }
  get voicedMs(): number {
    return this.sm.voicedMs;
  }
  get transitionCount(): number {
    return this.sm.transitionCount;
  }
  get endReason(): VadEvent | null {
    return this.sm.endReason;
  }

  start(): void {
    this.generation++;
    this.queue = Promise.resolve();
    this.scorer.reset();
    this.sm = new SpeechStateMachine(this.params);
  }

  stop(): void {
    if (this.sm.phase === 'stopped') return;
    this.sm.stop('manual_stop');
  }

  push(frame: Int16Array): Promise<void> {
    const gen = this.generation;
    this.queue = this.queue.then(async () => {
      if (gen !== this.generation || this.sm.phase === 'stopped') return;
      const chunks = await this.scorer.score(frame);
      if (gen !== this.generation) return;
      let maxP = 0;
      for (const c of chunks) {
        if (this.sm.phase === ('stopped' as VadPhase)) break;
        maxP = Math.max(maxP, c.probability);
        const step = this.sm.step(c.probability, c.durationMs);
        if (step.event === 'speech_start') this.onSpeechStart?.();
        if (step.phase === 'stopped' && step.event) {
          this.onFrame?.({ probability: maxP, phase: step.phase });
          this.onSpeechEnd?.(this.sm.endReason ?? step.event);
          return;
        }
      }
      this.onFrame?.({ probability: maxP, phase: this.sm.phase });
    });
    return this.queue;
  }

  flush(): Promise<void> {
    return this.queue;
  }

  segment(): SpeechSegment | null {
    return this.sm.segment();
  }

  dispose(): void {
    this.generation++;
    void this.scorer.dispose();
  }
}

export interface CreateVadOptions {
  /** Injected for tests / Node benchmark. Defaults to the lazy browser loader. */
  loadSilero?: () => Promise<SileroModel>;
  /** Called when a requested detector failed and the next one is used. */
  onFallback?: (from: ShadowingVadKind, to: ShadowingVadKind, reason: string) => void;
}

export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label}_timeout`)), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

async function buildScorer(
  kind: ShadowingVadKind,
  params: ShadowingVadParams,
  opts: CreateVadOptions,
): Promise<SpeechScorer> {
  if (kind === 'energy') return new EnergyScorer();
  if (kind === 'adaptive_spectral') return new AdaptiveSpectralScorer();
  const load = opts.loadSilero ?? (async () => (await import('./sileroLoader')).getSileroModel());
  const model = await withTimeout(load(), params.initTimeoutMs, 'silero_init');
  return new SileroScorer(model);
}

/**
 * Create the requested detector, falling back silero → adaptive_spectral → energy.
 * Never throws: energy needs no model and always works.
 */
export async function createShadowingVad(
  requested: ShadowingVadKind,
  params: ShadowingVadParams,
  opts: CreateVadOptions = {},
): Promise<{ vad: ShadowingVad; fallbackReason: string | null }> {
  const order = VAD_FALLBACK_ORDER.slice(Math.max(0, VAD_FALLBACK_ORDER.indexOf(requested)));
  let reason: string | null = null;
  for (let i = 0; i < order.length; i++) {
    try {
      const scorer = await buildScorer(order[i], params, opts);
      return { vad: new ShadowingVadController(scorer, params), fallbackReason: reason };
    } catch (err) {
      reason = err instanceof Error ? err.message : String(err);
      const next = order[i + 1];
      if (next) opts.onFallback?.(order[i], next, reason);
    }
  }
  return { vad: new ShadowingVadController(new EnergyScorer(), params), fallbackReason: reason };
}
