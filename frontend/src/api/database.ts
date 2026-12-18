/** Authenticated API access. Provider and database secrets never enter the browser. */
import { readJSON } from './readJSON';
interface Session {
  access_token: string;
  refresh_token: string;
}
let session: Session | null = null;
let sessionEpoch = 0;
let refreshing: Promise<void> | null = null;

async function boundedFetch(path: string, options: RequestInit = {}): Promise<Response> {
  const controller = new AbortController();
  // Keep caller cancellation attached to the body, not only until response headers.
  const signal = options.signal
    ? AbortSignal.any([controller.signal, options.signal])
    : controller.signal;
  const timeout = path.includes('/speech/tts')
    ? 95000
    : path.includes('/auth/refresh')
      ? 15000
      : 45000;
  const timer = window.setTimeout(
    () => controller.abort(new DOMException('Request timed out', 'TimeoutError')),
    timeout,
  );
  try {
    return await fetch(path, { ...options, signal });
  } finally {
    window.clearTimeout(timer);
  }
}
const SESSION_STORAGE_KEY = 'engmate-session';

function readStoredSession(): Session | null {
  for (const store of [() => window.localStorage, () => window.sessionStorage]) {
    try {
      const raw = store().getItem(SESSION_STORAGE_KEY);
      if (!raw) continue;
      const parsed: unknown = JSON.parse(raw);
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        typeof (parsed as Session).access_token === 'string' &&
        (parsed as Session).access_token.length > 0 &&
        typeof (parsed as Session).refresh_token === 'string' &&
        (parsed as Session).refresh_token.length > 0
      ) {
        return {
          access_token: (parsed as Session).access_token,
          refresh_token: (parsed as Session).refresh_token,
        };
      }
      store().removeItem(SESSION_STORAGE_KEY);
    } catch {
      try {
        store().removeItem(SESSION_STORAGE_KEY);
      } catch {
        /* Storage may be disabled; authentication still works in memory. */
      }
    }
  }
  return null;
}

function writeStoredSession(value: Session | null) {
  for (const store of [() => window.localStorage, () => window.sessionStorage]) {
    try {
      if (value) store().setItem(SESSION_STORAGE_KEY, JSON.stringify(value));
      else store().removeItem(SESSION_STORAGE_KEY);
    } catch {
      /* Storage may be disabled; authentication still works in memory. */
    }
  }
}

session = readStoredSession();

export function hasSession() {
  return Boolean(session);
}
export function saveSession(value: Session | null) {
  sessionEpoch++;
  window.dispatchEvent(new Event('engmate-account-changed'));
  persistSession(value);
}
function persistSession(value: Session | null) {
  session = value;
  writeStoredSession(value);
  window.dispatchEvent(new Event('engmate-session'));
}
export function authHeaders(): Record<string, string> {
  return session ? { Authorization: `Bearer ${session.access_token}` } : {};
}
async function refreshSession() {
  if (!session) throw new Error('Vui lòng đăng nhập lại.');
  if (!refreshing)
    refreshing = (async () => {
      const epoch = sessionEpoch;
      const response = await boundedFetch('/api/auth/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: session!.refresh_token }),
      });
      if (epoch !== sessionEpoch) throw new Error('Phiên đăng nhập đã thay đổi.');
      if (!response.ok) {
        saveSession(null);
        throw new Error('Phiên đăng nhập đã hết hạn.');
      }
      const tokens = await readJSON<Session>(response, undefined, 15000);
      if (epoch !== sessionEpoch) throw new Error('Phiên đăng nhập đã thay đổi.');
      persistSession(tokens);
    })().finally(() => {
      refreshing = null;
    });
  await refreshing;
}
export async function apiFetch(path: string, options: RequestInit = {}): Promise<Response> {
  if (!session) return boundedFetch(path, options);
  const epoch = sessionEpoch;
  const access = session.access_token;
  const send = () =>
    boundedFetch(path, {
      ...options,
      headers: { ...Object.fromEntries(new Headers(options.headers)), ...authHeaders() },
    });
  let response = await send();
  if (
    response.status === 401 &&
    session &&
    epoch === sessionEpoch &&
    !path.startsWith('/api/auth/')
  ) {
    if (session.access_token === access) await refreshSession();
    if (epoch !== sessionEpoch) return response;
    void response.body?.cancel().catch(() => undefined);
    response = await send();
  }
  return response;
}
export async function api<T>(
  path: string,
  method = 'GET',
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await apiFetch('/api' + path, {
    method,
    signal,
    ...(body === undefined
      ? {}
      : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined);
    const errors: Record<number, string> = {
      401: 'Tài khoản hoặc mật khẩu không đúng. Vui lòng đăng nhập lại.',
      409: 'Dữ liệu đã thay đổi hoặc đã tồn tại. Hãy tải lại và thử lại.',
      422: 'Thông tin chưa hợp lệ. Mật khẩu mới cần ít nhất 10 ký tự.',
      429: 'Bạn thao tác quá nhanh. Vui lòng chờ một phút.',
      502: 'Dịch vụ AI đang gặp lỗi. Hãy thử lại sau.',
      503: 'Dịch vụ chưa sẵn sàng. Kiểm tra kết nối dữ liệu và cấu hình AI.',
      504: 'AI phản hồi quá lâu. Hãy tải lại tin nhắn trước khi gửi lại.',
    };
    throw new Error(errors[response.status] ?? 'Không thực hiện được yêu cầu. Hãy thử lại.');
  }
  return response.status === 204 ? (undefined as T) : await readJSON<T>(response, signal);
}
export async function authenticate(register: boolean, body: unknown) {
  saveSession(await api<Session>(register ? '/auth/register' : '/auth/login', 'POST', body));
}
