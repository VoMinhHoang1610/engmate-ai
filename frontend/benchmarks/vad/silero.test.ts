// @vitest-environment node
import { readFile } from 'node:fs/promises';
import { Silero } from '@ricky0123/vad-web/dist/models/silero.js';
import * as ort from 'onnxruntime-web/wasm';
import { expect, it } from 'vitest';
import { SileroScorer } from '../../src/pronunciation/vad/scorers';
import { EnergyVad } from '../../src/voice/vad';
import { FRAME_SAMPLES, RATE, syntheticScenarios } from './signals';

it('rejects stationary noise and bursts with the shipped Silero weights before STT', async () => {
  ort.env.wasm.numThreads = 1;
  const model = await Silero.new(ort, async () => {
    const file = await readFile('node_modules/@ricky0123/vad-web/dist/silero_vad_v5.onnx');
    return Uint8Array.from(file).buffer;
  });
  try {
    const scorer = new SileroScorer(model);
    let scenarios = 0;
    for (const scenario of syntheticScenarios()) {
      if (scenario.speech.length || scenario.playback.length) break;
      scorer.reset();
      const vad = new EnergyVad();
      // Include the first burst at 2.075 s, including the 250 ms door transient.
      for (let i = 0; i < 3 * RATE; i += FRAME_SAMPLES) {
        const frame = scenario.pcm.subarray(i, i + FRAME_SAMPLES);
        const scores = await scorer.score(frame);
        const peak = Math.max(...scores.map((score) => score.probability));
        expect(vad.push(frame, i / 16, peak).type, scenario.name).toBe('pending');
      }
      scenarios++;
    }
    expect(scenarios).toBe(13);
  } finally {
    await model.release();
  }
});
