import { SileroScorer, type SileroModel } from '../pronunciation/vad/scorers';
import { withTimeout } from '../pronunciation/vad/shadowingVad';
import { loadSilero } from '../pronunciation/vad/sileroLoader';

/** One recurrent model per call. Never queue an unbounded history behind a slow device. */
export class SpeechFilter {
  private readonly scorer: SileroScorer;
  private queue = Promise.resolve();
  private generation = 0;
  private failed = false;
  private disposed = false;

  private constructor(private readonly model: SileroModel) {
    this.scorer = new SileroScorer(model);
  }

  static async open(): Promise<SpeechFilter | null> {
    try {
      return new SpeechFilter(await loadSilero());
    } catch {
      return null;
    }
  }

  push(frame: Int16Array, deliver: (probability?: number) => void): void {
    const generation = this.generation;
    const deadline = performance.now() + 250;
    this.queue = this.queue.then(async () => {
      if (generation !== this.generation) return;
      let probability: number | undefined;
      if (!this.failed) {
        try {
          const remaining = deadline - performance.now();
          if (remaining <= 0) throw new Error('voice_backlog');
          const scores = await withTimeout(this.scorer.score(frame), remaining, 'voice_frame');
          const peak = Math.max(...scores.map((score) => score.probability));
          if (!Number.isFinite(peak) || peak < 0 || peak > 1) throw new Error('voice_score');
          probability = peak;
        } catch {
          this.failed = true;
        }
      }
      if (generation === this.generation) deliver(probability);
    });
  }

  reset(): void {
    this.generation++;
    this.queue = this.queue.then(() => {
      if (!this.failed && !this.disposed) {
        try {
          this.scorer.reset();
        } catch {
          this.failed = true;
        }
      }
    });
  }

  dispose(): void {
    this.generation++;
    this.disposed = true;
    void this.queue.then(() => this.model.release()).catch(() => undefined);
  }
}
