import { afterEach, expect, it, vi } from 'vitest';
import { apiFetch } from '../api/database';
import {
  fetchShadowingLessons,
  fetchShadowingProgress,
  submitShadowingAttempt,
} from './shadowingApi';
import { capture } from './capture';
import { getSileroModel, __resetSileroCache } from './vad/sileroLoader';
import { createShadowingVad } from './vad/shadowingVad';
import { DEFAULT_VAD_PARAMS } from './vad/config';

vi.mock('../api/database', () => ({ apiFetch: vi.fn() }));
const model = vi.hoisted(() => ({ process: vi.fn(), reset_state: vi.fn() }));
vi.mock('onnxruntime-web/wasm', () => ({ env: { wasm: {} } }));
vi.mock('@ricky0123/vad-web/dist/models/silero.js', () => ({
  Silero: {
    new: async (_runtime: unknown, load: () => Promise<ArrayBuffer>) => {
      await load();
      return model;
    },
  },
}));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  __resetSileroCache();
});

it.each([
  [401, 'Phiên đăng nhập'],
  [504, 'quá thời gian'],
  [429, 'đang bận'],
  [503, 'đang bận'],
  [500, 'không bị tính 0 điểm'],
] as const)('handles non-JSON error %i', async (status, message) => {
  vi.mocked(apiFetch).mockResolvedValueOnce(new Response('proxy', { status }));
  await expect(fetchShadowingProgress(new AbortController().signal)).rejects.toThrow(message);
});
it('distinguishes server detail, offline requests and cancellation', async () => {
  const c = new AbortController();
  const abort = new DOMException('cancelled', 'AbortError');
  vi.mocked(apiFetch)
    .mockResolvedValueOnce(Response.json({ detail: { message: 'retry audio' } }, { status: 422 }))
    .mockRejectedValueOnce(new TypeError())
    .mockRejectedValueOnce(abort);
  await expect(fetchShadowingProgress(c.signal)).rejects.toThrow('retry audio');
  await expect(fetchShadowingProgress(c.signal)).rejects.toThrow('Mất kết nối');
  c.abort();
  await expect(fetchShadowingProgress(c.signal)).rejects.toBe(abort);
});
it('encodes filters and omits invalid optional upload metadata', async () => {
  const s = new AbortController().signal;
  vi.mocked(apiFetch).mockImplementation(async () => Response.json({}));
  await fetchShadowingLessons(s, { level: 'B1', topic: 'a & b' });
  await fetchShadowingLessons(s, { level: 'all', topic: 'all' });
  expect(vi.mocked(apiFetch).mock.calls.map(([url]) => url)).toEqual([
    '/api/shadowing/lessons?level=B1&topic=a+%26+b',
    '/api/shadowing/lessons',
  ]);
  const base = {
    lessonId: 'a',
    sentenceId: 'b',
    mode: 'repeat' as const,
    audio: new Blob(['data']),
  };
  await submitShadowingAttempt(
    { ...base, durationMs: 0, passThreshold: 39, clientVoicedMs: -1 },
    s,
  );
  const form = vi.mocked(apiFetch).mock.lastCall?.[1]?.body as FormData;
  expect([...form.keys()]).toEqual(['audio', 'lesson_id', 'sentence_id', 'mode']);
  await submitShadowingAttempt({ ...base, clientVoicedMs: 401.6 }, s);
  expect((vi.mocked(apiFetch).mock.lastCall?.[1]?.body as FormData).get('client_voiced_ms')).toBe(
    '402',
  );
});

it('retries failed Silero downloads and warms a shared model only once', async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(new Response('model'));
  vi.stubGlobal('fetch', fetcher);
  await expect(getSileroModel()).rejects.toThrow('silero_model_http_404');
  const pending = getSileroModel();
  expect(getSileroModel()).toBe(pending);
  await expect(pending).resolves.toBe(model);
  const { env } = await import('onnxruntime-web/wasm');
  expect(env.wasm.wasmPaths).toBe(new URL('/vad/', document.baseURI).href);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(model.process).toHaveBeenCalledWith(new Float32Array(512));
  expect(model.reset_state).toHaveBeenCalledOnce();
});
it('falls back on devices without WASM', async () => {
  vi.stubGlobal('WebAssembly', undefined);
  const { vad, fallbackReason } = await createShadowingVad('silero', DEFAULT_VAD_PARAMS);
  expect(fallbackReason).toBe('webassembly_unsupported');
  expect(vad.kind).toBe('adaptive_spectral');
  vad.dispose();
});

function mockMic(getUserMedia: ReturnType<typeof vi.fn>, worklet = true) {
  const close = vi.fn().mockResolvedValue(undefined);
  const port = {
    onmessage: null as null | ((event: { data: ArrayBuffer }) => void),
    close: vi.fn(),
  };
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  vi.stubGlobal(
    'AudioContext',
    class {
      audioWorklet = worklet ? { addModule: vi.fn() } : undefined;
      resume = vi.fn();
      close = close;
      createMediaStreamSource = () => ({ connect: vi.fn(), disconnect: vi.fn() });
    },
  );
  vi.stubGlobal(
    'AudioWorkletNode',
    class {
      port = port;
      connect = vi.fn();
      disconnect = vi.fn();
    },
  );
  return { close, port };
}
it.each([
  ['NotAllowedError', 'denied'],
  ['SecurityError', 'denied'],
  ['NotFoundError', 'no_device'],
  ['DevicesNotFoundError', 'no_device'],
  ['AbortError', 'failed'],
  ['', 'failed'],
])('reports microphone failure %s and closes context', async (name, reason) => {
  const { close } = mockMic(
    vi.fn().mockRejectedValue(name ? new DOMException('mic', name) : new Error()),
  );
  const error = vi.fn();
  capture(5, vi.fn(), vi.fn(), error);
  await vi.waitFor(() => expect(error).toHaveBeenCalledWith(reason));
  expect(close).toHaveBeenCalledOnce();
});
it('does not request permission when worklets are missing', () => {
  const request = vi.fn();
  mockMic(request, false);
  const error = vi.fn();
  capture(5, vi.fn(), vi.fn(), error);
  expect(error).toHaveBeenCalledWith('unsupported');
  expect(request).not.toHaveBeenCalled();
});
it('releases permission granted after a take has already ended', async () => {
  const stop = vi.fn();
  let grant!: (value: unknown) => void;
  const request = vi.fn(
    () =>
      new Promise((resolve) => {
        grant = resolve;
      }),
  );
  mockMic(request);
  const done = vi.fn();
  const take = capture(5, vi.fn(), done, vi.fn());
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
  take.finish();
  take.finish();
  grant({ getTracks: () => [{ stop }] });
  await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
  expect(done).toHaveBeenCalledExactlyOnceWith(null, 'no_speech');
});
it.each([true, false])(
  'handles manual release and empty frames with noise precheck %s',
  async (precheckNoise) => {
    const stop = vi.fn();
    const request = vi.fn().mockResolvedValue({ getTracks: () => [{ stop }] });
    const { port } = mockMic(request);
    const done = vi.fn(),
      start = vi.fn(),
      onWarning = vi.fn(),
      onWaveform = vi.fn();
    const take = capture(12, start, done, vi.fn(), undefined, {
      pushToTalk: true,
      precheckNoise,
      onWarning,
      onWaveform,
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    });
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(request).toHaveBeenCalledWith({
      audio: {
        channelCount: 1,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
    port.onmessage?.({ data: new ArrayBuffer(0) });
    for (let i = 0; i < 2; i++) port.onmessage?.({ data: new Int16Array(1600).fill(32767).buffer });
    expect(onWaveform).toHaveBeenCalledTimes(2);
    expect(onWarning).toHaveBeenCalledTimes(precheckNoise ? 1 : 0);
    take.finish();
    take.finish();
    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
    expect(done).toHaveBeenCalledWith(
      null,
      precheckNoise ? 'clipping' : 'no_speech',
      expect.any(Object),
    );
    expect(stop).toHaveBeenCalledOnce();
    expect(port.onmessage).toBeNull();
  },
);
