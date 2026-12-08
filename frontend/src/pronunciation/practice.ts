import { apiFetch } from '../api/database';
import { readJSON } from '../api/readJSON';

export interface Chunk {
  id: string;
  text: string;
}
export interface Sentence {
  id: string;
  sentence: string;
  translation_vi: string;
  chunks: Chunk[];
}
export interface Catalog {
  catalog: {
    sets: { id: string; level: string; sentences: Sentence[] }[];
    words: (Chunk & { translation_vi: string })[];
  };
  ipa_tips: { tips: { phone: string; tip_vi: string }[] };
}
export interface Score {
  status: 'scored' | 'retake' | 'processing';
  chunk_score?: number;
  recognized_ipa?: string;
  feedback?: string[];
  words?: {
    text: string;
    score: number;
    phones: { phone: string; score: number; deleted: boolean }[];
  }[];
}
const base = '/api/pronunciation';
export async function request<T>(path: string, signal: AbortSignal, options: RequestInit = {}) {
  const response = await apiFetch(base + path, { ...options, signal });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const detail = body?.detail;
    const seconds = Number(response.headers.get('Retry-After'));
    const retry =
      seconds > 0
        ? ' Có thể thử lại lúc ' +
          new Date(Date.now() + seconds * 1000).toLocaleTimeString('vi-VN') +
          '.'
        : '';
    const action =
      detail?.code === 'attempt_expired' || detail?.code === 'attempt_conflict'
        ? ' Hãy bắt đầu lượt thu mới.'
        : response.status === 401
          ? ' Hãy đăng nhập lại.'
          : ' Hãy kiểm tra rồi thử lại.';
    throw new Error(
      (typeof detail?.message === 'string' ? detail.message : 'Không thể thực hiện yêu cầu.') +
        (retry || action),
    );
  }
  return readJSON<T>(response, signal);
}
export const loadCatalog = (signal: AbortSignal) => request<Catalog>('/catalog', signal);
export async function assess(
  reference_id: string,
  chunk_id: string,
  audio: Blob,
  signal: AbortSignal,
) {
  const { attempt_id } = await request<{ attempt_id: string }>('/attempts', signal, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reference_id, chunk_id }),
  });
  return request<Score>('/attempts/' + encodeURIComponent(attempt_id), signal, {
    method: 'POST',
    headers: { 'Content-Type': 'audio/wav' },
    body: audio,
  });
}
export function summary(chunks: Chunk[], scores: Record<string, number>) {
  if (!chunks.length || chunks.some((c) => scores[c.id] === undefined)) return null;
  return {
    mean: Math.round((chunks.reduce((n, c) => n + scores[c.id], 0) / chunks.length) * 10) / 10,
    ordered: [...chunks].sort((a, b) => scores[a.id] - scores[b.id]),
  };
}
