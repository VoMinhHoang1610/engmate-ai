import { describe, expect, it } from 'vitest';
import { DEFAULT_VAD_PARAMS, type ShadowingVadParams } from './config';
import { SpeechStateMachine, type VadPhase } from './speechStateMachine';

const P: ShadowingVadParams = { ...DEFAULT_VAD_PARAMS };
const CHUNK = 100;

/** Feed a probability sequence; returns phase after each chunk plus events. */
function run(probs: number[], params: ShadowingVadParams = P) {
  const sm = new SpeechStateMachine(params);
  const phases: VadPhase[] = [];
  const events: string[] = [];
  for (const p of probs) {
    const r = sm.step(p, CHUNK);
    phases.push(r.phase);
    if (r.event) events.push(`${r.event}@${r.atMs}`);
  }
  return { sm, phases, events };
}

const rep = (p: number, n: number) => Array.from({ length: n }, () => p);

describe('SpeechStateMachine', () => {
  it('normal sentence: waiting → listening → stopped with padded segment', () => {
    const { sm, events } = run([...rep(0.05, 10), ...rep(0.9, 20), ...rep(0.05, 12)]);
    expect(events).toEqual(['speech_start@1300', 'speech_end@3900']);
    expect(sm.phase).toBe('stopped');
    expect(sm.endReason).toBe('speech_end');
    expect(sm.segment()).toEqual({ startMs: 700, endMs: 3350, voicedMs: 2000 });
    expect(sm.hasEnoughSpeech).toBe(true);
    expect(sm.transitionCount).toBe(2);
  });

  it('short pauses between words (< silenceMs) do not end the take', () => {
    const word = rep(0.85, 4);
    const pause = rep(0.1, 6); // 600 ms < 900 ms
    const { sm, events } = run([...word, ...pause, ...word, ...pause, ...word, ...rep(0.1, 3)]);
    expect(events).toEqual(['speech_start@300']);
    expect(sm.phase).toBe('listening');
  });

  it('dips between continue and start thresholds keep the take alive (hysteresis)', () => {
    const { sm } = run([...rep(0.9, 5), ...rep(0.4, 20)]);
    expect(sm.phase).toBe('listening');
    expect(sm.voicedMs).toBe(2500);
  });

  it('a short noise burst is not treated as speech start', () => {
    const { sm, events } = run([
      ...rep(0.02, 5),
      0.95,
      0.95,
      ...rep(0.02, 10),
      0.9,
      ...rep(0.02, 5),
    ]);
    expect(events).toEqual([]);
    expect(sm.phase).toBe('waiting');
    expect(sm.segment()).toBeNull();
    expect(sm.hasEnoughSpeech).toBe(false);
  });

  it('probabilities only between thresholds never start speech', () => {
    const { sm } = run(rep(0.45, 50));
    expect(sm.phase).toBe('waiting');
  });

  it('full silence reaches max duration without speech', () => {
    const { sm, events } = run(rep(0, 130));
    expect(events).toEqual(['max_duration@12000']);
    expect(sm.phase).toBe('stopped');
    expect(sm.segment()).toBeNull();
    expect(sm.hasEnoughSpeech).toBe(false);
    expect(sm.transitionCount).toBe(1);
  });

  it('noise-only input with fluctuating low probability never starts', () => {
    const noise = Array.from({ length: 120 }, (_, i) => (i % 3 === 0 ? 0.48 : 0.2));
    const { sm, events } = run(noise);
    expect(events).toEqual(['max_duration@12000']);
    expect(sm.segment()).toBeNull();
  });

  it('continuous speech hits the max-duration cap and keeps the segment', () => {
    const { sm, events } = run(rep(0.9, 150));
    expect(events).toEqual(['speech_start@300', 'max_duration@12000']);
    expect(sm.endReason).toBe('max_duration');
    expect(sm.segment()).toEqual({ startMs: 0, endMs: 12000, voicedMs: 12000 });
  });

  it('alternating probabilities never flicker the phase', () => {
    const flicker = Array.from({ length: 80 }, (_, i) => (i % 2 === 0 ? 0.9 : 0.1));
    const { phases, sm } = run([...rep(0.9, 3), ...flicker]);
    let changes = 0;
    for (let i = 1; i < phases.length; i++) if (phases[i] !== phases[i - 1]) changes++;
    expect(changes).toBeLessThanOrEqual(1);
    expect(sm.transitionCount).toBe(1);
  });

  it('no flip-back after the learner stops: stopped is terminal', () => {
    const { sm, phases } = run([...rep(0.9, 5), ...rep(0.05, 9), ...rep(0.9, 10)]);
    expect(phases.slice(13).every((p) => p === 'stopped')).toBe(true);
    expect(sm.transitionCount).toBe(2);
  });

  it('too little voiced time is flagged as not enough speech', () => {
    const { sm } = run([...rep(0.9, 3), ...rep(0.05, 10)], { ...P, minVoicedMs: 500 });
    expect(sm.segment()).not.toBeNull();
    expect(sm.hasEnoughSpeech).toBe(false);
  });

  it('manual stop ends listening and keeps the segment', () => {
    const sm = new SpeechStateMachine(P);
    for (let i = 0; i < 6; i++) sm.step(0.9, CHUNK);
    sm.stop();
    expect(sm.phase).toBe('stopped');
    expect(sm.endReason).toBe('manual_stop');
    expect(sm.step(0.9, CHUNK).event).toBeNull();
    expect(sm.segment()).toEqual({ startMs: 0, endMs: 600, voicedMs: 600 });
  });

  it('pre-roll is clamped at capture start and post-roll at elapsed time', () => {
    const { sm } = run([...rep(0.9, 4), 0.1]);
    expect(sm.segment()).toEqual({ startMs: 0, endMs: 500, voicedMs: 400 });
  });

  it('works with 32 ms Silero windows', () => {
    const sm = new SpeechStateMachine(P);
    const events: string[] = [];
    const seq = [...rep(0.01, 20), ...rep(0.9, 40), ...rep(0.01, 40)];
    for (const p of seq) {
      const r = sm.step(p, 32);
      if (r.event) events.push(r.event);
    }
    expect(events).toEqual(['speech_start', 'speech_end']);
    const seg = sm.segment()!;
    expect(seg.startMs).toBe(640 - 300);
    expect(seg.endMs).toBe(1920 + 350);
  });

  it('ignores NaN and clamps out-of-range probabilities', () => {
    const sm = new SpeechStateMachine(P);
    expect(sm.step(Number.NaN, CHUNK).probability).toBe(0);
    expect(sm.step(5, CHUNK).probability).toBe(1);
    expect(sm.step(0.5, 0).atMs).toBe(200);
  });
});
