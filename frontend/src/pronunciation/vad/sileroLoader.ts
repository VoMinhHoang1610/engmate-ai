import type { SileroModel } from './scorers';

/**
 * Lazy Silero loader. `onnxruntime-web` and `@ricky0123/vad-web` are imported
 * dynamically so they only load for microphone sessions.
 * Model + WASM are self-hosted under `public/vad/` (copied by `scripts/copy-vad-assets.mjs`).
 */

export const SILERO_MODEL_FILE = 'silero_vad_v5.onnx';

export function vadAssetBase(): string {
  const base = (import.meta.env?.BASE_URL as string | undefined) ?? '/';
  return `${base.endsWith('/') ? base : `${base}/`}vad/`;
}

let cached: Promise<SileroModel> | null = null;

/** Each live conversation owns its recurrent state, independent of Shadowing. */
export async function loadSilero(): Promise<SileroModel> {
  if (typeof WebAssembly !== 'object') throw new Error('webassembly_unsupported');
  const [ort, { Silero }] = await Promise.all([
    import('onnxruntime-web/wasm'),
    import('@ricky0123/vad-web/dist/models/silero.js'),
  ]);
  const base = vadAssetBase();
  // Vite appends ?import to relative dynamic imports and rejects public/*.mjs.
  ort.env.wasm.wasmPaths = new URL(base, document.baseURI).href;
  // Single thread: no SharedArrayBuffer / cross-origin isolation required (Safari, Firefox).
  ort.env.wasm.numThreads = 1;
  ort.env.logLevel = 'error';
  const fetcher = async () => {
    const res = await fetch(`${base}${SILERO_MODEL_FILE}`);
    if (!res.ok) throw new Error(`silero_model_http_${res.status}`);
    return res.arrayBuffer();
  };
  const model = (await Silero.new(ort as never, fetcher)) as SileroModel;
  // Warm-up: one inference so runtime errors surface during init (inside the timeout).
  try {
    await model.process(new Float32Array(512));
    model.reset_state();
  } catch (error) {
    await model.release();
    throw error;
  }
  return model;
}

/** Returns a shared model (loaded once per page). A failed load is not cached. */
export function getSileroModel(): Promise<SileroModel> {
  if (!cached) {
    cached = loadSilero().catch((err: unknown) => {
      cached = null;
      throw err;
    });
  }
  return cached;
}

/** Test hook. */
export function __resetSileroCache(): void {
  cached = null;
}
