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
  tips?: string[];
  collocations?: string[];
}
export interface ReadingLesson {
  id: string;
  order: number;
  title: string;
  title_vi: string;
  topic_vi: string;
  focus_vi: string;
  youtube_id?: string;
  youtube_title?: string;
  youtube_channel?: string;
  youtube_start?: number;
  sentence_ids: string[];
}
export interface LessonSet {
  id: string;
  level: string;
  title_vi?: string;
  description_vi?: string;
  lessons?: ReadingLesson[];
  sentences: Sentence[];
}
export interface Catalog {
  catalog: {
    sets: LessonSet[];
    words: (Chunk & { translation_vi: string })[];
  };
  ipa_tips: { tips: { phone: string; tip_vi: string }[] };
}
export interface WordScore {
  text: string;
  score: number;
  phones: { phone: string; score: number; deleted: boolean }[];
}
export interface Score {
  status: 'scored' | 'retake' | 'processing';
  chunk_score?: number;
  recognized_ipa?: string;
  feedback?: string[];
  words?: WordScore[];
}
export const WORD_PASS_THRESHOLD = 75;

export function isWordMispronounced(word: WordScore, threshold = WORD_PASS_THRESHOLD): boolean {
  return word.score < threshold || word.phones.some((p) => p.deleted);
}

export function normalizeWordToken(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/^[^a-z0-9'’-]+|[^a-z0-9'’-]+$/gi, '')
    .replace(/’/g, "'");
}

export function diffSpokenTranscript(
  reference: string,
  spoken: string,
): { text: string; correct: boolean }[] {
  const refTokens = reference.split(/\s+/).map(normalizeWordToken).filter(Boolean);
  const spokenRaw = spoken.trim().split(/\s+/).filter(Boolean);
  const used = new Array(refTokens.length).fill(false);
  return spokenRaw.map((token, idx) => {
    const clean = normalizeWordToken(token);
    if (!clean) return { text: token, correct: false };
    if (idx < refTokens.length && !used[idx] && refTokens[idx] === clean) {
      used[idx] = true;
      return { text: token, correct: true };
    }
    const near = refTokens.findIndex(
      (r, rIdx) => !used[rIdx] && Math.abs(rIdx - idx) <= 2 && r === clean,
    );
    if (near !== -1) {
      used[near] = true;
      return { text: token, correct: true };
    }
    return { text: token, correct: false };
  });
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
