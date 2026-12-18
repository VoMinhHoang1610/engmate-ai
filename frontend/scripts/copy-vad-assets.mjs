// Copy self-hosted Silero VAD assets (model + onnxruntime-web WASM) into public/vad/.
// Runs before dev/build so versions always match the pinned packages in package-lock.json.
import { copyFileSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'public', 'vad');
const files = [
  ['node_modules/@ricky0123/vad-web/dist/silero_vad_v5.onnx', 'silero_vad_v5.onnx'],
  ['node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm', 'ort-wasm-simd-threaded.wasm'],
  ['node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.mjs'],
];

mkdirSync(out, { recursive: true });
for (const [src, name] of files) {
  const from = join(root, src);
  const to = join(out, name);
  try {
    if (statSync(to).size === statSync(from).size) continue;
  } catch {
    // Destination missing: copy below.
  }
  copyFileSync(from, to);
}
