import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

const SHADOWING_VAD_KEYS = [
  'VITE_SHADOWING_VAD',
  'VITE_SHADOWING_VAD_START_THRESHOLD',
  'VITE_SHADOWING_VAD_CONTINUE_THRESHOLD',
  'VITE_SHADOWING_VAD_MIN_SPEECH_MS',
  'VITE_SHADOWING_VAD_SILENCE_MS',
  'VITE_SHADOWING_VAD_PRE_ROLL_MS',
  'VITE_SHADOWING_VAD_POST_ROLL_MS',
  'VITE_SHADOWING_VAD_MAX_MS',
  'VITE_SHADOWING_VAD_MIN_VOICED_MS',
  'VITE_SHADOWING_VAD_INIT_TIMEOUT_MS',
];

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '..', '');
  const shadowingVadDefines = Object.fromEntries(
    SHADOWING_VAD_KEYS.map((key) => [`import.meta.env.${key}`, JSON.stringify(env[key] ?? '')]),
  );
  return {
    define: {
      ...shadowingVadDefines,
      'import.meta.env.VITE_VOICE_DEBUG': JSON.stringify(env.VITE_VOICE_DEBUG ?? 'false'),
      'import.meta.env.VITE_VOICE_SOFT_GATE': JSON.stringify(env.VITE_VOICE_SOFT_GATE ?? 'false'),
      'import.meta.env.VITE_VOICE_ADAPTIVE_VAD': JSON.stringify(
        env.VITE_VOICE_ADAPTIVE_VAD ?? 'false',
      ),
    },
    plugins: [react(), tailwindcss()],
    // onnxruntime-web loads its own .mjs/.wasm from public/vad at runtime.
    optimizeDeps: { exclude: ['onnxruntime-web'] },
    server: {
      host: '127.0.0.1',
      port: 5174,
      strictPort: true,
      proxy: {
        '/api': {
          target: process.env.BACKEND_URL ?? env.BACKEND_URL ?? 'http://127.0.0.1:8010',
          changeOrigin: true,
          ws: true,
        },
      },
    },
  };
});
