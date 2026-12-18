import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api, apiFetch, authenticate, authHeaders, hasSession, saveSession } from './database';

beforeEach(() => saveSession(null));
describe('authenticated database transport', () => {
  it('persists tokens across reload, attaches a bearer, and clears storage on logout', async () => {
    const tokens = { access_token: 'access', refresh_token: 'refresh' };
    const fetch = vi
      .fn()
      .mockImplementation(() => Promise.resolve(new Response(JSON.stringify(tokens))));
    vi.stubGlobal('fetch', fetch);
    await authenticate(false, { identifier: 'learner', password: 'private-password' });
    expect(hasSession()).toBe(true);
    expect(authHeaders()).toEqual({ Authorization: 'Bearer access' });
    expect(JSON.parse(localStorage.getItem('engmate-session') ?? 'null')).toEqual(tokens);
    expect(await api('/me')).toEqual(tokens);
    expect(fetch.mock.calls.at(-1)?.[1].headers.Authorization).toBe('Bearer access');
    saveSession(null);
    expect(hasSession()).toBe(false);
    expect(localStorage.getItem('engmate-session')).toBeNull();
    expect(sessionStorage.getItem('engmate-session')).toBeNull();
  });
  it('restores a valid stored session on page reload and ignores malformed storage', async () => {
    localStorage.setItem(
      'engmate-session',
      JSON.stringify({ access_token: 'previous', refresh_token: 'previous-refresh' }),
    );
    vi.resetModules();
    const restored = await import('./database');
    expect(restored.hasSession()).toBe(true);
    expect(restored.authHeaders()).toEqual({ Authorization: 'Bearer previous' });

    localStorage.setItem('engmate-session', 'not-valid-json');
    sessionStorage.removeItem('engmate-session');
    vi.resetModules();
    const cleaned = await import('./database');
    expect(cleaned.hasSession()).toBe(false);
    expect(cleaned.authHeaders()).toEqual({});
    expect(localStorage.getItem('engmate-session')).toBeNull();
  });
  it('rotates once when concurrent private calls have expired access', async () => {
    saveSession({ access_token: 'old', refresh_token: 'refresh' });
    const fetch = vi.fn().mockImplementation(async (path: string, options: RequestInit) => {
      if (path === '/api/auth/refresh')
        return new Response(JSON.stringify({ access_token: 'new', refresh_token: 'rotated' }));
      return new Response(JSON.stringify({ ok: true }), {
        status:
          (options.headers as Record<string, string>).Authorization === 'Bearer new' ? 200 : 401,
      });
    });
    vi.stubGlobal('fetch', fetch);
    const responses = await Promise.all([api('/me'), api('/dashboard')]);
    expect(responses).toEqual([{ ok: true }, { ok: true }]);
    expect(fetch.mock.calls.filter(([path]) => path === '/api/auth/refresh')).toHaveLength(1);
    expect(authHeaders().Authorization).toBe('Bearer new');
  });
  it('clears revoked sessions and propagates the reauthentication error', async () => {
    saveSession({ access_token: 'old', refresh_token: 'revoked' });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 401 })));
    await expect(api('/me')).rejects.toThrow('Phiên đăng nhập');
    expect(hasSession()).toBe(false);
  });
  it('does not restore a logged-out session from a late token refresh', async () => {
    saveSession({ access_token: 'expired', refresh_token: 'refresh' });
    let deliver!: (response: Response) => void;
    const response = new Promise<Response>((resolve) => {
      deliver = resolve;
    });
    const fetch = vi
      .fn()
      .mockImplementation((path: string) =>
        path === '/api/auth/refresh'
          ? response
          : Promise.resolve(new Response('{}', { status: 401 })),
      );
    vi.stubGlobal('fetch', fetch);
    const request = api('/me');
    await vi.waitFor(() =>
      expect(fetch.mock.calls.some(([path]) => path === '/api/auth/refresh')).toBe(true),
    );
    saveSession(null);
    deliver(new Response(JSON.stringify({ access_token: 'late', refresh_token: 'late' })));
    await expect(request).rejects.toThrow('Phiên đăng nhập');
    expect(hasSession()).toBe(false);
  });
  it.each([401, 409, 422, 503, 500])(
    'does not expose server parameters on error %s',
    async (status) => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(new Response('private-password', { status })),
      );
      await expect(api('/me')).rejects.toThrow();
      await expect(api('/me')).rejects.not.toThrow('private-password');
    },
  );
  it('supports no-content writes and public requests without bearer headers', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    expect(await api('/auth/logout', 'POST')).toBeUndefined();
    await apiFetch('/api/capabilities');
    expect(fetch.mock.calls.at(-1)?.[1]).toEqual({ signal: expect.any(AbortSignal) });
  });

  it('propagates caller cancellation to the bounded network request', async () => {
    const caller = new AbortController();
    let networkSignal: AbortSignal | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_path: string, options: RequestInit) =>
          new Promise((_resolve, reject) => {
            networkSignal = options.signal as AbortSignal;
            networkSignal.addEventListener('abort', () => reject(networkSignal!.reason), {
              once: true,
            });
          }),
      ),
    );
    const request = api('/me', 'GET', undefined, caller.signal);
    const assertion = expect(request).rejects.toThrow();
    caller.abort();
    await assertion;
    expect(networkSignal?.aborted).toBe(true);
  });

  it('keeps caller cancellation linked after response headers arrive', async () => {
    const caller = new AbortController();
    let networkSignal: AbortSignal | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_path: string, options: RequestInit) => {
        networkSignal = options.signal as AbortSignal;
        return new Response('audio');
      }),
    );
    await apiFetch('/api/speech/tts', { signal: caller.signal });
    expect(networkSignal?.aborted).toBe(false);
    caller.abort();
    expect(networkSignal?.aborted).toBe(true);
  });

  it('aborts a stalled API request at its deadline', async () => {
    vi.useFakeTimers();
    try {
      let networkSignal: AbortSignal | undefined;
      vi.stubGlobal(
        'fetch',
        vi.fn(
          (_path: string, options: RequestInit) =>
            new Promise((_resolve, reject) => {
              networkSignal = options.signal as AbortSignal;
              networkSignal.addEventListener('abort', () => reject(networkSignal!.reason), {
                once: true,
              });
            }),
        ),
      );
      const request = api('/me');
      const assertion = expect(request).rejects.toThrow();
      await vi.advanceTimersByTimeAsync(45000);
      await assertion;
      expect(networkSignal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
