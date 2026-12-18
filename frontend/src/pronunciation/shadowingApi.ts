import { apiFetch } from '../api/database';
import { readJSON } from '../api/readJSON';

export type WordStatus = 'correct' | 'substituted' | 'missing' | 'extra';
export type ShadowingPracticeMode = 'repeat' | 'simultaneous';
export type ShadowingScoringMode = 'standard' | 'easy' | 'strict';

export interface ShadowingSentence {
  id: string;
  index: number;
  text: string;
  start_ms: number;
  end_ms: number;
  translation_vi: string;
}

export interface ShadowingLessonSummary {
  id: string;
  order: number;
  level: string;
  topic_vi: string;
  title: string;
  title_vi: string;
  focus_vi: string;
  sentence_count: number;
  youtube_id?: string | null;
  youtube_title?: string | null;
  youtube_channel?: string | null;
  youtube_start?: number;
}

export interface ShadowingLessonDetail extends ShadowingLessonSummary {
  sentences: ShadowingSentence[];
}

export interface ShadowingLessonsResponse {
  label: string;
  pass_threshold: number;
  easy_threshold?: number;
  strict_threshold?: number;
  levels: string[];
  topics: string[];
  lessons: ShadowingLessonSummary[];
}

export interface WordAlignmentItem {
  status: WordStatus;
  expected?: string | null;
  spoken?: string | null;
}

export interface ShadowingAttemptResult {
  metric_label: 'Độ khớp nội dung';
  lesson_id: string;
  sentence_id: string;
  mode: ShadowingPracticeMode;
  reference_text: string;
  transcript: string;
  normalized_reference: string;
  normalized_transcript: string;
  accuracy: number;
  pass_threshold: number;
  passed: boolean;
  correct_count: number;
  substituted_count: number;
  missing_count: number;
  extra_count: number;
  learner_duration_ms: number;
  reference_duration_ms: number;
  speed_ratio: number;
  words: WordAlignmentItem[];
  feedback_vi: string;
  persisted: boolean;
  scoring_mode?: ShadowingScoringMode;
  audio_warning_vi?: string | null;
  snr_db?: number | null;
}

export interface LessonProgressItem {
  lesson_id: string;
  last_sentence_index: number;
  completed_sentences: number;
  total_sentences: number;
  completion_percent: number;
  average_accuracy: number;
  best_scores: Record<string, number>;
  missed_words: string[];
  updated_at: string;
}

export interface AttemptHistoryItem {
  attempt_id: number;
  lesson_id: string;
  sentence_id: string;
  mode: ShadowingPracticeMode;
  accuracy: number;
  passed: boolean;
  speed_ratio: number;
  audio_seconds: number;
  feedback_vi: string;
  created_at: string;
}

export interface ShadowingProgressData {
  available: boolean;
  pass_threshold: number;
  streak_days: number;
  total_speaking_seconds: number;
  total_attempts: number;
  frequent_missed_words: string[];
  lessons: LessonProgressItem[];
  recent_attempts: AttemptHistoryItem[];
}

async function shadowingRequest<T>(
  path: string,
  signal: AbortSignal,
  options: RequestInit = {},
): Promise<T> {
  let response: Response;
  try {
    response = await apiFetch('/api/shadowing' + path, { ...options, signal });
  } catch (err) {
    if (signal.aborted) throw err;
    throw new Error('Mất kết nối mạng tới máy chủ. Vui lòng kiểm tra mạng rồi bấm Thử lại.');
  }
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const detail = body?.detail;
    const message =
      typeof detail === 'string'
        ? detail
        : typeof detail?.message === 'string'
          ? detail.message
          : response.status === 401
            ? 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.'
            : response.status === 504
              ? 'Hệ thống nhận dạng giọng nói quá thời gian chờ. Bạn hãy bấm Thử lại nhé.'
              : response.status === 429 || response.status === 503
                ? 'Dịch vụ nhận dạng đang bận hoặc hết hạn mức tạm thời. Hãy thử lại sau.'
                : 'Không thực hiện được yêu cầu lúc này. Lượt này không bị tính 0 điểm.';
    throw new Error(message);
  }
  return readJSON<T>(response, signal);
}

export function fetchShadowingLessons(
  signal: AbortSignal,
  filters?: { level?: string; topic?: string },
): Promise<ShadowingLessonsResponse> {
  const params = new URLSearchParams();
  if (filters?.level && filters.level !== 'all') params.set('level', filters.level);
  if (filters?.topic && filters.topic !== 'all') params.set('topic', filters.topic);
  const qs = params.toString();
  return shadowingRequest<ShadowingLessonsResponse>('/lessons' + (qs ? `?${qs}` : ''), signal);
}

export function fetchShadowingLessonDetail(
  lessonId: string,
  signal: AbortSignal,
): Promise<ShadowingLessonDetail> {
  return shadowingRequest<ShadowingLessonDetail>(
    '/lessons/' + encodeURIComponent(lessonId),
    signal,
  );
}

export function submitShadowingAttempt(
  params: {
    lessonId: string;
    sentenceId: string;
    mode: ShadowingPracticeMode;
    audio: Blob;
    durationMs?: number;
    scoringMode?: ShadowingScoringMode;
    passThreshold?: number;
    /** Voiced time measured by the client VAD (backend applies its own gate too). */
    clientVoicedMs?: number;
  },
  signal: AbortSignal,
): Promise<ShadowingAttemptResult> {
  const form = new FormData();
  form.append('audio', params.audio, 'shadowing.wav');
  form.append('lesson_id', params.lessonId);
  form.append('sentence_id', params.sentenceId);
  form.append('mode', params.mode);
  if (typeof params.durationMs === 'number' && params.durationMs > 0) {
    form.append('duration_ms', String(Math.round(params.durationMs)));
  }
  if (params.scoringMode) {
    form.append('scoring_mode', params.scoringMode);
  }
  if (typeof params.passThreshold === 'number' && params.passThreshold >= 40) {
    form.append('pass_threshold', String(params.passThreshold));
  }
  if (typeof params.clientVoicedMs === 'number' && params.clientVoicedMs >= 0) {
    form.append('client_voiced_ms', String(Math.round(params.clientVoicedMs)));
  }
  return shadowingRequest<ShadowingAttemptResult>('/attempts', signal, {
    method: 'POST',
    body: form,
  });
}

export function fetchShadowingProgress(signal: AbortSignal): Promise<ShadowingProgressData> {
  return shadowingRequest<ShadowingProgressData>('/progress', signal);
}
