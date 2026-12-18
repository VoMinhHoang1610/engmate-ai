/**
 * Single source of truth for Shadowing VAD parameters.
 * Values come from build-time `VITE_SHADOWING_VAD_*` variables (see `.env.example`)
 * and fall back to the defaults below when missing or invalid.
 */

export type ShadowingVadKind = 'silero' | 'adaptive_spectral' | 'energy';

export interface ShadowingVadParams {
  /** Probability needed to begin (and keep accumulating) a speech onset. */
  startThreshold: number;
  /** Lower probability that still counts as "still speaking" once listening (hysteresis). */
  continueThreshold: number;
  /** Continuous speech required before reporting speech start. */
  minSpeechMs: number;
  /** Continuous silence required before reporting speech end. */
  silenceMs: number;
  /** Audio kept before the confirmed onset (initial consonants). */
  preRollMs: number;
  /** Audio kept after the last voiced frame (final consonants). */
  postRollMs: number;
  /** Hard recording ceiling. */
  maxDurationMs: number;
  /** Minimum total voiced time before a take may be sent to STT. */
  minVoicedMs: number;
  /** Max time allowed to load/init Silero before falling back. */
  initTimeoutMs: number;
}

export const DEFAULT_VAD_KIND: ShadowingVadKind = 'silero';

export const DEFAULT_VAD_PARAMS: Readonly<ShadowingVadParams> = Object.freeze({
  startThreshold: 0.5,
  continueThreshold: 0.35,
  minSpeechMs: 250,
  silenceMs: 900,
  preRollMs: 300,
  postRollMs: 350,
  maxDurationMs: 12_000,
  minVoicedMs: 300,
  initTimeoutMs: 6_000,
});

/** Fallback order when the requested detector cannot be initialised. */
export const VAD_FALLBACK_ORDER: readonly ShadowingVadKind[] = [
  'silero',
  'adaptive_spectral',
  'energy',
];

type EnvLike = Record<string, string | boolean | undefined>;

function num(env: EnvLike, key: string, fallback: number, min: number, max: number): number {
  const raw = env[key];
  if (typeof raw !== 'string' || raw.trim() === '') return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= min && value <= max ? value : fallback;
}

export function parseVadKind(raw: unknown): ShadowingVadKind {
  return raw === 'energy' || raw === 'adaptive_spectral' || raw === 'silero'
    ? raw
    : DEFAULT_VAD_KIND;
}

export function readVadConfig(env: EnvLike = import.meta.env as EnvLike): {
  kind: ShadowingVadKind;
  params: ShadowingVadParams;
} {
  const d = DEFAULT_VAD_PARAMS;
  const startThreshold = num(
    env,
    'VITE_SHADOWING_VAD_START_THRESHOLD',
    d.startThreshold,
    0.05,
    0.99,
  );
  const continueThreshold = Math.min(
    startThreshold,
    num(env, 'VITE_SHADOWING_VAD_CONTINUE_THRESHOLD', d.continueThreshold, 0.01, 0.99),
  );
  return {
    kind: parseVadKind(env.VITE_SHADOWING_VAD),
    params: {
      startThreshold,
      continueThreshold,
      minSpeechMs: num(env, 'VITE_SHADOWING_VAD_MIN_SPEECH_MS', d.minSpeechMs, 50, 2_000),
      silenceMs: num(env, 'VITE_SHADOWING_VAD_SILENCE_MS', d.silenceMs, 200, 5_000),
      preRollMs: num(env, 'VITE_SHADOWING_VAD_PRE_ROLL_MS', d.preRollMs, 0, 2_000),
      postRollMs: num(env, 'VITE_SHADOWING_VAD_POST_ROLL_MS', d.postRollMs, 0, 2_000),
      maxDurationMs: num(env, 'VITE_SHADOWING_VAD_MAX_MS', d.maxDurationMs, 1_000, 15_000),
      minVoicedMs: num(env, 'VITE_SHADOWING_VAD_MIN_VOICED_MS', d.minVoicedMs, 0, 5_000),
      initTimeoutMs: num(env, 'VITE_SHADOWING_VAD_INIT_TIMEOUT_MS', d.initTimeoutMs, 5_000, 8_000),
    },
  };
}
