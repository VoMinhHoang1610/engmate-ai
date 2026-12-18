import { useEffect, useRef, useState } from 'react';
import { apiFetch } from '../api/database';
import { useCapture } from './capture';
import {
  WORD_PASS_THRESHOLD,
  assess,
  isWordMispronounced,
  loadCatalog,
  normalizeWordToken,
  summary,
  type Catalog,
  type LessonSet,
  type ReadingLesson,
  type Score,
  type Sentence,
  type WordScore,
} from './practice';
import './shadowing.css';

const LEVEL_NAMES: Record<string, string> = {
  A1: 'A1 · Cơ bản',
  A2: 'A2 · Sơ trung cấp',
  B1: 'B1 · Trung cấp',
  B2: 'B2 · Trung cao cấp',
};

const demo: Catalog = {
  catalog: {
    sets: [
      {
        id: 'daily',
        level: 'A1',
        title_vi: 'A1 · Giao tiếp nền tảng hằng ngày',
        lessons: [
          {
            id: 'demo-a1-1',
            order: 1,
            title: 'Waiting for a Friend',
            title_vi: 'Đón bạn ở lối vào',
            topic_vi: 'Giao tiếp hằng ngày',
            focus_vi: 'Bật rõ phụ âm cuối /t/ trong wait và âm /ð/ trong the door.',
            youtube_id: 'uuYpEPqCYYs',
            youtube_title: 'How to Pronounce: Studying pauses and connections',
            youtube_channel: 'VOA Learning English',
            youtube_start: 12,
            sentence_ids: ['wait'],
          },
        ],
        sentences: [
          {
            id: 'wait',
            sentence: 'Please wait at the door.',
            translation_vi: 'Vui lòng chờ ở cửa.',
            chunks: [
              { id: 'wait-1', text: 'Please wait' },
              { id: 'wait-2', text: 'at the door.' },
            ],
          },
        ],
      },
      {
        id: 'work',
        level: 'A2',
        title_vi: 'A2 · Tình huống công sở & du lịch',
        lessons: [
          {
            id: 'demo-a2-1',
            order: 1,
            title: 'Scheduling a Catch-up',
            title_vi: 'Kiểm tra lịch họp trước buổi trưa',
            topic_vi: 'Công sở',
            focus_vi: 'Nhấn trọng âm đầu của schedule và ngữ điệu câu hỏi lịch sự.',
            youtube_id: 'i8B7LefZLJc',
            youtube_title: 'Job Interview Tips - Learn English',
            youtube_channel: 'British Council | English',
            youtube_start: 15,
            sentence_ids: ['meeting'],
          },
        ],
        sentences: [
          {
            id: 'meeting',
            sentence: 'Could we check the schedule before noon?',
            translation_vi: 'Chúng ta xem lại lịch trình trước buổi trưa được không?',
            chunks: [
              { id: 'meet-1', text: 'Could we check' },
              { id: 'meet-2', text: 'the schedule' },
              { id: 'meet-3', text: 'before noon?' },
            ],
          },
        ],
      },
      {
        id: 'life',
        level: 'B1',
        title_vi: 'B1 · Đời sống & tin tức hiện đại',
        lessons: [
          {
            id: 'demo-b1-1',
            order: 1,
            title: 'Staying Organised',
            title_vi: 'Quản lý danh sách ưu tiên',
            topic_vi: 'Năng suất',
            focus_vi: 'Nhấn nhịp đều vào các từ khóa clear list và busy weeks.',
            youtube_id: 'v8EZmbQTy8k',
            youtube_title: 'How organised are you? | Real Easy English',
            youtube_channel: 'BBC Learning English',
            youtube_start: 15,
            sentence_ids: ['org-1'],
          },
        ],
        sentences: [
          {
            id: 'org-1',
            sentence: 'Keeping a clear list helps me manage busy weeks.',
            translation_vi: 'Giữ danh sách rõ ràng giúp tôi quản lý những tuần bận rộn.',
            chunks: [
              { id: 'org-1-1', text: 'Keeping a clear list' },
              { id: 'org-1-2', text: 'helps me manage' },
              { id: 'org-1-3', text: 'busy weeks.' },
            ],
          },
        ],
      },
      {
        id: 'talks',
        level: 'B2',
        title_vi: 'B2 · Thuyết trình & tư duy TED',
        lessons: [
          {
            id: 'demo-b2-1',
            order: 1,
            title: 'Impactful Visuals',
            title_vi: 'Trình bày ý tưởng ấn tượng',
            topic_vi: 'Thuyết trình',
            focus_vi: 'Ngắt nghỉ có chủ đích kiểu diễn giả TED.',
            youtube_id: 'bw5tzcoEG88',
            youtube_title: 'How to effectively use visuals in your presentation',
            youtube_channel: 'TED-Ed',
            youtube_start: 15,
            sentence_ids: ['ted-1'],
          },
        ],
        sentences: [
          {
            id: 'ted-1',
            sentence: 'Simple visuals make complex insights memorable.',
            translation_vi: 'Hình ảnh đơn giản giúp những góc nhìn phức tạp dễ nhớ hơn.',
            chunks: [
              { id: 'ted-1-1', text: 'Simple visuals make' },
              { id: 'ted-1-2', text: 'complex insights' },
              { id: 'ted-1-3', text: 'memorable.' },
            ],
          },
        ],
      },
    ],
    words: [
      { id: 'door', text: 'door', translation_vi: 'cánh cửa' },
      { id: 'schedule', text: 'schedule', translation_vi: 'lịch trình' },
    ],
  },
  ipa_tips: {
    tips: [
      { phone: 'ə', tip_vi: 'Thả lỏng hàm và đọc nhẹ âm lướt.' },
      { phone: 't', tip_vi: 'Chạm nhẹ đầu lưỡi lên chân răng trên rồi bật hơi âm cuối.' },
    ],
  },
};

interface ResolvedLesson {
  id: string;
  order: number;
  level: string;
  title: string;
  title_vi: string;
  topic_vi: string;
  focus_vi: string;
  youtube_id?: string;
  youtube_title?: string;
  youtube_channel?: string;
  youtube_start?: number;
  sentences: Sentence[];
}

function resolveLessons(sets: LessonSet[]): ResolvedLesson[] {
  const out: ResolvedLesson[] = [];
  for (const group of sets) {
    const map = new Map(group.sentences.map((s) => [s.id, s]));
    if (group.lessons && group.lessons.length > 0) {
      for (const lesson of group.lessons) {
        const sents = lesson.sentence_ids
          .map((sid) => map.get(sid))
          .filter((s): s is Sentence => Boolean(s));
        if (sents.length > 0) {
          out.push({
            ...lesson,
            level: group.level,
            sentences: sents,
          });
        }
      }
    } else {
      group.sentences.forEach((s, idx) => {
        const fallback: ReadingLesson = {
          id: `${group.id}-${s.id}`,
          order: idx + 1,
          title: s.sentence,
          title_vi: s.translation_vi,
          topic_vi: `Luyện tập ${group.level}`,
          focus_vi: 'Nghe kỹ mẫu và nhại lại rõ từng âm cuối.',
          sentence_ids: [s.id],
        };
        out.push({ ...fallback, level: group.level, sentences: [s] });
      });
    }
  }
  return out;
}

function buildPreviewScore(chunkText: string): Score {
  const tokens = chunkText.trim().split(/\s+/).filter(Boolean);
  const words: WordScore[] = tokens.map((token, idx) => {
    const isLast = idx === tokens.length - 1;
    const score = tokens.length > 1 && isLast ? 62 : 90;
    return {
      text: token,
      score,
      phones: isLast
        ? [
            { phone: 'ə', score: 82, deleted: false },
            { phone: 't', score: 42, deleted: tokens.length > 1 },
          ]
        : [{ phone: 'ə', score: 90, deleted: false }],
    };
  });
  const avg = words.length
    ? Math.round(words.reduce((acc, w) => acc + w.score, 0) / words.length)
    : 84;
  return {
    status: 'scored',
    chunk_score: avg,
    recognized_ipa: words.length > 1 ? 'pliːz weɪ_' : 'dɔːr',
    words,
  };
}

export function Shadowing({ preview = false }: { preview?: boolean }) {
  const [data, setData] = useState<Catalog | null>(preview ? demo : null);
  const [retry, setRetry] = useState(0);
  const [mode, setMode] = useState('chunks'),
    [levelFilter, setLevelFilter] = useState('all'),
    [practiceUnit, setPracticeUnit] = useState<'chunks' | 'sentence'>('chunks'),
    [showTranslation, setShowTranslation] = useState(true),
    [showLessonGrid, setShowLessonGrid] = useState(false),
    [showVideo, setShowVideo] = useState(false),
    [lessonIndex, setLessonIndex] = useState(0),
    [sentence, setSentence] = useState(0),
    [index, setIndex] = useState(0);
  const [consent, setConsent] = useState(false),
    [auto, setAuto] = useState(false),
    [slow, setSlow] = useState(false);
  const [state, setState] = useState('idle'),
    [note, setNote] = useState(''),
    [result, setResult] = useState<Score | null>(null);
  const [scores, setScores] = useState<Record<string, number>>({}),
    [badWordsBySentence, setBadWordsBySentence] = useState<Record<string, string[]>>({}),
    [url, setUrl] = useState('');
  const currentUrl = useRef(''),
    player = useRef<HTMLAudioElement | null>(null),
    replay = useRef<HTMLAudioElement | null>(null),
    job = useRef<AbortController | null>(null);
  const clips = useRef(new Map<string, string>()),
    timer = useRef<number | undefined>(undefined);
  const mic = useCapture();

  const allLevels = data?.catalog.sets.map((s) => s.level) ?? [];
  const filteredSets =
    data?.catalog.sets.filter((s) => levelFilter === 'all' || s.level === levelFilter) ?? [];
  const lessons = resolveLessons(filteredSets);
  const safeLessonIndex = lessons.length > 0 ? Math.min(lessonIndex, lessons.length - 1) : 0;
  const activeLesson = mode === 'chunks' ? lessons[safeLessonIndex] : undefined;

  const choices: Sentence[] | undefined =
    mode === 'chunks'
      ? (activeLesson?.sentences ?? [])
      : data?.catalog.words.map((w) => ({
          id: w.id,
          sentence: w.text,
          translation_vi: w.translation_vi,
          chunks: [{ id: w.id, text: w.text }],
        }));
  const safeSentence = choices && choices.length > 0 ? Math.min(sentence, choices.length - 1) : 0;
  const row = choices?.[safeSentence];
  const fullSentenceMode = mode === 'chunks' && practiceUnit === 'sentence';
  const activeTarget =
    row && fullSentenceMode ? { id: row.id, text: row.sentence } : row?.chunks[index];

  function isSentenceCompleted(s: Sentence): boolean {
    return (
      typeof scores[s.id] === 'number' ||
      (s.chunks.length > 0 && s.chunks.every((c) => typeof scores[c.id] === 'number'))
    );
  }

  function getSentenceScore(s: Sentence): number | null {
    if (typeof scores[s.id] === 'number') return scores[s.id];
    const sum = summary(s.chunks, scores);
    return sum ? sum.mean : null;
  }

  function getLessonProgress(lesson: ResolvedLesson) {
    const doneCount = lesson.sentences.filter(isSentenceCompleted).length;
    const vals = lesson.sentences
      .map(getSentenceScore)
      .filter((v): v is number => typeof v === 'number');
    const avg = vals.length
      ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10
      : null;
    return { doneCount, totalCount: lesson.sentences.length, avg };
  }

  const completedLessonsCount =
    mode === 'chunks'
      ? lessons.filter((l) => l.sentences.every(isSentenceCompleted)).length
      : (choices?.filter((w) => typeof scores[w.id] === 'number').length ?? 0);

  function clearRecording() {
    replay.current?.pause();
    if (currentUrl.current) URL.revokeObjectURL(currentUrl.current);
    currentUrl.current = '';
    setUrl('');
  }
  function cancel() {
    job.current?.abort();
    job.current = null;
    clearTimeout(timer.current);
    mic.cancel();
    if (player.current) {
      player.current.onended = null;
      player.current.onerror = null;
      player.current.pause();
      player.current = null;
    }
    clearRecording();
    setState('idle');
    setNote('');
  }
  const cleanup = useRef(cancel);
  useEffect(() => {
    cleanup.current = cancel;
  });
  useEffect(() => {
    const cached = clips.current;
    function leave() {
      cleanup.current();
      cached.forEach((u) => URL.revokeObjectURL(u));
      cached.clear();
    }
    function visibility() {
      if (document.hidden) leave();
    }
    document.addEventListener('visibilitychange', visibility);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      leave();
    };
  }, []);
  useEffect(() => {
    if (preview) return;
    const c = new AbortController();
    void loadCatalog(c.signal)
      .then((d) => {
        if (!c.signal.aborted) setData(d);
      })
      .catch((e) => {
        if (!c.signal.aborted) setNote(e.message);
      });
    return () => c.abort();
  }, [preview, retry]);

  function select(i: number) {
    cancel();
    setResult(null);
    setIndex(i);
  }
  function selectSentence(nextIdx: number) {
    cancel();
    setResult(null);
    setIndex(0);
    setSentence(nextIdx);
  }
  function selectLesson(nextLessonIdx: number) {
    cancel();
    setResult(null);
    setIndex(0);
    setSentence(0);
    setLessonIndex(nextLessonIdx);
    setShowLessonGrid(false);
  }

  function record() {
    if (!consent || !activeTarget || !row || document.hidden) return;
    const targetRef = row;
    const targetUnit = activeTarget;
    const maxRecordSecs = fullSentenceMode ? 10 : 6;
    cancel();
    setResult(null);
    const c = new AbortController();
    job.current = c;
    async function done(blob: Blob | null) {
      if (c.signal.aborted) return;
      if (!preview && !blob) {
        setState('idle');
        setNote('Chưa nghe đủ tiếng nói. Hãy nghe mẫu rồi thu lại.');
        return;
      }
      if (blob) {
        currentUrl.current = URL.createObjectURL(blob);
        setUrl(currentUrl.current);
      }
      setState('sending');
      try {
        const r: Score = preview
          ? buildPreviewScore(targetUnit.text)
          : await assess(targetRef.id, targetUnit.id, blob!, c.signal);
        if (c.signal.aborted) return;
        setResult(r);
        if (r.status === 'scored' && typeof r.chunk_score === 'number') {
          setScores((old) => ({ ...old, [targetUnit.id]: r.chunk_score! }));
          const badTokens = (r.words ?? [])
            .filter((w) => isWordMispronounced(w))
            .map((w) => normalizeWordToken(w.text))
            .filter(Boolean);
          const goodTokens = new Set(
            (r.words ?? [])
              .filter((w) => !isWordMispronounced(w))
              .map((w) => normalizeWordToken(w.text))
              .filter(Boolean),
          );
          setBadWordsBySentence((old) => {
            const prev = (old[targetRef.id] ?? []).filter((tok) => !goodTokens.has(tok));
            const merged = Array.from(new Set([...prev, ...badTokens]));
            return { ...old, [targetRef.id]: merged };
          });
        }
      } catch (e) {
        if (!c.signal.aborted)
          setNote(e instanceof Error ? e.message : 'Chưa nhận được kết quả. Hãy thu lượt mới.');
      } finally {
        if (!c.signal.aborted) setState('idle');
      }
    }
    if (preview) {
      void done(null);
      return;
    }
    setState('permission');
    mic.start(
      maxRecordSecs,
      () => setState('recording'),
      (b) => void done(b),
      () => {
        setState('idle');
        setNote(
          'Hãy kiểm tra quyền micro hoặc dùng trình duyệt hỗ trợ AudioWorklet. Bạn vẫn có thể nghe mẫu.',
        );
      },
    );
  }

  async function playSpeechSample(
    sampleText: string,
    options: { triggerAutoRecord: boolean; rateMultiplier?: number; chainUserReplay?: boolean },
  ) {
    const clean = sampleText.trim();
    if (!clean) return;
    const savedReplayUrl = options.chainUserReplay ? url : '';
    job.current?.abort();
    const c = new AbortController();
    job.current = c;
    clearTimeout(timer.current);
    mic.cancel();
    if (player.current) {
      player.current.onended = null;
      player.current.onerror = null;
      player.current.pause();
      player.current = null;
    }
    replay.current?.pause();
    setNote('');
    setState('listening');
    function ended() {
      if (c.signal.aborted) return;
      if (savedReplayUrl && replay.current) {
        setState('idle');
        replay.current.currentTime = 0;
        void replay.current.play().catch(() => undefined);
        return;
      }
      setState('idle');
      if (options.triggerAutoRecord && auto && consent) record();
    }
    try {
      if (preview) {
        timer.current = window.setTimeout(ended, 350);
        return;
      }
      const preference = Number(document.documentElement.dataset.speechRate ?? 1);
      const rate = options.rateMultiplier ?? (slow ? 0.75 : 1);
      const body = JSON.stringify({
        text: clean,
        language: 'en',
        speed: Math.max(0.5, Math.min(2, rate * preference)),
        speaker_id: document.documentElement.dataset.speechVoice || 'UK-Nu-1-TM',
      });
      let clip = clips.current.get(body);
      if (!clip) {
        const response = await apiFetch('/api/speech/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body,
          signal: c.signal,
        });
        if (!response.ok) throw new Error();
        const blob = await response.blob();
        if (c.signal.aborted) return;
        clip = URL.createObjectURL(blob);
        clips.current.set(body, clip);
      }
      const sound = new Audio(clip);
      player.current = sound;
      sound.onended = ended;
      sound.onerror = () => {
        if (!c.signal.aborted) {
          setState('idle');
          setNote('Không phát được mẫu. Bạn có thể chọn Bắt đầu thu.');
        }
      };
      await sound.play();
    } catch {
      if (!c.signal.aborted) {
        setState('idle');
        setNote('Không phát được mẫu. Bạn có thể chọn Bắt đầu thu.');
      }
    }
  }

  function listen() {
    if (!activeTarget) return Promise.resolve();
    return playSpeechSample(activeTarget.text, { triggerAutoRecord: true });
  }

  const busy = state !== 'idle',
    total = row && mode === 'chunks' ? summary(row.chunks, scores) : null;
  const lessonSummary = activeLesson ? getLessonProgress(activeLesson) : null;
  const statusLabel = (
    {
      permission: 'Đang xin quyền micro…',
      recording: 'Đang thu âm…',
      sending: 'Đang gửi chấm…',
      listening: 'Đang nghe mẫu…',
    } as Record<string, string>
  )[state];
  const scoredWords = result?.status === 'scored' ? (result.words ?? []) : [];
  const mispronouncedWords = scoredWords.filter((w) => isWordMispronounced(w));
  const chunkScoreValue = result?.chunk_score ?? 0;
  const chunkScoreTier =
    chunkScoreValue >= 80 ? 'is-good' : chunkScoreValue >= 65 ? 'is-fair' : 'is-mispronounced';

  const passageText = activeLesson?.sentences.map((s) => s.sentence).join(' ') ?? '';

  return (
    <section className="shadowing" aria-label="Shadowing theo cụm">
      <header className="shadow-header">
        <div className="shadow-title-group">
          <span className="shadow-eyebrow">SHADOWING STUDIO · A1 → B2</span>
          <h2>Luyện nói theo mẫu</h2>
        </div>
        <div className="shadow-badges">
          {(mode === 'chunks' ? lessons.length > 0 : (choices?.length ?? 0) > 0) && (
            <span className="shadow-badge is-progress">
              Hoàn thành {completedLessonsCount} /{' '}
              {mode === 'chunks' ? `${lessons.length} bài đọc` : `${choices?.length ?? 0} từ`}
            </span>
          )}
          {preview && (
            <strong className="shadow-badge is-preview">Mô phỏng · không sử dụng micro</strong>
          )}
          <small className="shadow-badge">AI tạo, chưa thẩm định</small>
        </div>
      </header>

      {data && row && activeTarget ? (
        <>
          {mode === 'chunks' && allLevels.length > 1 && (
            <div className="shadow-level-pills" role="group" aria-label="Chọn nhanh cấp độ CEFR">
              <button
                type="button"
                disabled={busy}
                aria-pressed={levelFilter === 'all'}
                className={`shadow-level-tab ${levelFilter === 'all' ? 'is-active' : ''}`}
                onClick={() => {
                  selectLesson(0);
                  setLevelFilter('all');
                }}
              >
                Tất cả ({resolveLessons(data.catalog.sets).length} bài)
              </button>
              {data.catalog.sets.map((s) => {
                const count = s.lessons?.length || s.sentences.length;
                return (
                  <button
                    type="button"
                    key={s.id}
                    disabled={busy}
                    aria-pressed={levelFilter === s.level}
                    className={`shadow-level-tab ${levelFilter === s.level ? 'is-active' : ''}`}
                    onClick={() => {
                      selectLesson(0);
                      setLevelFilter(s.level);
                    }}
                  >
                    {LEVEL_NAMES[s.level] ?? s.level} ({count} bài)
                  </button>
                );
              })}
            </div>
          )}

          <div className={`shadow-controls ${mode === 'chunks' ? 'has-four' : ''}`}>
            <label className="shadow-field">
              <span>Chế độ</span>
              <select
                value={mode}
                disabled={busy}
                onChange={(e) => {
                  select(0);
                  setSentence(0);
                  setLessonIndex(0);
                  setMode(e.target.value);
                }}
              >
                <option value="chunks">Shadowing bài đọc theo cấp độ</option>
                <option value="words">Luyện từ đơn hay phát âm sai</option>
              </select>
            </label>

            {mode === 'chunks' && (
              <>
                <label className="shadow-field">
                  <span>Trình độ</span>
                  <select
                    value={levelFilter}
                    disabled={busy}
                    onChange={(e) => {
                      selectLesson(0);
                      setLevelFilter(e.target.value);
                    }}
                  >
                    <option value="all">Tất cả cấp độ</option>
                    {allLevels.map((lvl) => (
                      <option key={lvl} value={lvl}>
                        {LEVEL_NAMES[lvl] ?? lvl}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="shadow-field">
                  <span>Bài đọc ({lessons.length} bài)</span>
                  <select
                    value={safeLessonIndex}
                    disabled={busy}
                    onChange={(e) => selectLesson(Number(e.target.value))}
                  >
                    {lessons.map((l, idx) => (
                      <option key={l.id} value={idx}>
                        [{l.level} · Bài {String(l.order).padStart(2, '0')}] {l.title_vi}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}

            <label className="shadow-field">
              <span>{mode === 'chunks' ? 'Câu luyện' : 'Từ luyện'}</span>
              <select
                value={safeSentence}
                disabled={busy}
                onChange={(e) => selectSentence(Number(e.target.value))}
              >
                {choices?.map((s, i) => (
                  <option key={s.id} value={i}>
                    {mode === 'chunks' ? `Câu ${i + 1}: ${s.sentence}` : s.sentence}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {mode === 'chunks' && (
            <div className="shadow-curriculum-bar">
              {lessons.length > 1 ? (
                <button
                  type="button"
                  disabled={busy}
                  aria-expanded={showLessonGrid}
                  className="shadow-btn is-secondary shadow-btn-compact"
                  onClick={() => setShowLessonGrid((v) => !v)}
                >
                  {showLessonGrid
                    ? 'Ẩn danh sách bài đọc'
                    : `Xem danh sách ${lessons.length} bài đọc`}
                </button>
              ) : (
                <span />
              )}
              <div className="shadow-study-toggles">
                <button
                  type="button"
                  disabled={busy}
                  aria-pressed={practiceUnit === 'chunks'}
                  className={`shadow-pill-switch ${practiceUnit === 'chunks' ? 'is-active' : ''}`}
                  onClick={() => {
                    cancel();
                    setResult(null);
                    setPracticeUnit('chunks');
                  }}
                >
                  Chấm từng cụm ngắn
                </button>
                <button
                  type="button"
                  disabled={busy}
                  aria-pressed={practiceUnit === 'sentence'}
                  className={`shadow-pill-switch ${practiceUnit === 'sentence' ? 'is-active' : ''}`}
                  onClick={() => {
                    cancel();
                    setResult(null);
                    setPracticeUnit('sentence');
                  }}
                >
                  Chấm trọn cả câu
                </button>
                <label className="shadow-toggle">
                  <input
                    type="checkbox"
                    checked={showTranslation}
                    onChange={(e) => setShowTranslation(e.target.checked)}
                  />{' '}
                  Hiện nghĩa tiếng Việt
                </label>
              </div>
            </div>
          )}

          {mode === 'chunks' && showLessonGrid && (
            <div className="shadow-lesson-grid" role="list" aria-label="Danh sách bài đọc">
              {lessons.map((l, idx) => {
                const prog = getLessonProgress(l);
                const done = prog.doneCount === prog.totalCount && prog.totalCount > 0;
                return (
                  <button
                    type="button"
                    role="listitem"
                    key={l.id}
                    disabled={busy}
                    className={`shadow-lesson-card ${idx === safeLessonIndex ? 'is-active' : ''} ${done ? 'is-completed' : ''}`}
                    onClick={() => selectLesson(idx)}
                  >
                    <div className="shadow-lesson-card-top">
                      <span className="shadow-lesson-tag">
                        {l.level} · Bài {String(l.order).padStart(2, '0')}
                      </span>
                      <span className="shadow-lesson-status">
                        {prog.avg !== null
                          ? `${prog.avg}đ`
                          : `${prog.doneCount}/${prog.totalCount} câu`}
                      </span>
                    </div>
                    <strong>{l.title_vi}</strong>
                    <span className="shadow-lesson-en" lang="en">
                      {l.title}
                    </span>
                    <small>
                      {l.topic_vi}
                      {l.youtube_channel ? ` · Video: ${l.youtube_channel}` : ''}
                    </small>
                  </button>
                );
              })}
            </div>
          )}

          {activeLesson && (
            <article className="shadow-passage-card">
              <div className="shadow-passage-head">
                <div className="shadow-passage-meta">
                  <span className="shadow-lesson-tag">
                    {activeLesson.level} · Bài {String(activeLesson.order).padStart(2, '0')} ·{' '}
                    {activeLesson.topic_vi}
                  </span>
                  <h3>
                    {activeLesson.title_vi}{' '}
                    <span className="shadow-passage-title-en" lang="en">
                      ({activeLesson.title})
                    </span>
                  </h3>
                  <p className="shadow-focus-note">
                    <strong>Trọng tâm phát âm:</strong> {activeLesson.focus_vi}
                  </p>
                </div>

                <div className="shadow-passage-tools">
                  {passageText && activeLesson.sentences.length > 1 && (
                    <button
                      type="button"
                      className="shadow-btn is-secondary shadow-btn-compact"
                      disabled={busy}
                      onClick={() =>
                        void playSpeechSample(passageText, { triggerAutoRecord: false })
                      }
                    >
                      Nghe cả bài đọc
                    </button>
                  )}
                  {activeLesson.youtube_id && (
                    <button
                      type="button"
                      aria-expanded={showVideo}
                      className={`shadow-btn shadow-btn-compact ${showVideo ? 'is-primary' : 'is-secondary'}`}
                      onClick={() => setShowVideo((v) => !v)}
                    >
                      {showVideo ? 'Ẩn Video YouTube' : 'Video YouTube mẫu'}
                    </button>
                  )}
                </div>
              </div>

              {showVideo && activeLesson.youtube_id && (
                <div className="shadow-youtube-panel">
                  <div className="shadow-youtube-frame-wrap">
                    <iframe
                      title={activeLesson.youtube_title || activeLesson.title}
                      src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(activeLesson.youtube_id)}?start=${activeLesson.youtube_start ?? 0}&rel=0`}
                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                      referrerPolicy="strict-origin-when-cross-origin"
                      allowFullScreen
                    />
                  </div>
                  <div className="shadow-youtube-caption">
                    <span>
                      Nguồn luyện nghe mở rộng: <strong>{activeLesson.youtube_channel}</strong> —{' '}
                      {activeLesson.youtube_title}
                    </span>
                    <a
                      href={`https://www.youtube.com/watch?v=${encodeURIComponent(activeLesson.youtube_id)}&t=${activeLesson.youtube_start ?? 0}s`}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Mở trên YouTube ↗
                    </a>
                  </div>
                </div>
              )}

              <div className="shadow-script-lines" role="group" aria-label="Kịch bản bài đọc">
                {activeLesson.sentences.map((sent, sIdx) => {
                  const sScore = getSentenceScore(sent);
                  const badSet = new Set(badWordsBySentence[sent.id] ?? []);
                  const isCurrent = sIdx === safeSentence;
                  return (
                    <div
                      key={sent.id}
                      className={`shadow-script-line ${isCurrent ? 'is-active' : ''}`}
                    >
                      <button
                        type="button"
                        disabled={busy}
                        className="shadow-script-select"
                        aria-current={isCurrent ? 'true' : undefined}
                        onClick={() => selectSentence(sIdx)}
                      >
                        <span className="shadow-script-num">Câu {sIdx + 1}</span>
                        <span className="shadow-script-en" lang="en">
                          {sent.sentence.split(/\s+/).map((tok, tIdx) => {
                            const isBad = badSet.has(normalizeWordToken(tok));
                            return (
                              <span
                                key={tIdx}
                                className={isBad ? 'shadow-inline-bad-word' : undefined}
                              >
                                {tok}{' '}
                              </span>
                            );
                          })}
                        </span>
                        {sScore !== null && (
                          <strong
                            className={`shadow-script-score ${sScore < WORD_PASS_THRESHOLD ? 'is-mispronounced' : 'is-correct'}`}
                          >
                            {sScore}đ
                          </strong>
                        )}
                      </button>
                      {showTranslation && <p className="shadow-script-vi">{sent.translation_vi}</p>}
                    </div>
                  );
                })}
              </div>

              {!fullSentenceMode && row.chunks.length > 1 && (
                <div className="shadow-chunk-stepper" role="group" aria-label="Tiến độ các cụm">
                  {row.chunks.map((c, i) => {
                    const s = scores[c.id];
                    const hasScore = typeof s === 'number';
                    const tone = !hasScore
                      ? ''
                      : s < WORD_PASS_THRESHOLD
                        ? 'is-mispronounced'
                        : 'is-correct';
                    return (
                      <button
                        type="button"
                        key={c.id}
                        disabled={busy}
                        aria-label={`Chọn cụm ${i + 1}: ${c.text}`}
                        aria-current={i === index ? 'step' : undefined}
                        className={`shadow-step-chip ${i === index ? 'is-active' : ''} ${tone}`}
                        onClick={() => select(i)}
                      >
                        <span className="shadow-step-index">{i + 1}</span>
                        <span lang="en">{c.text}</span>
                        {hasScore && <strong className="shadow-step-score">{s}đ</strong>}
                      </button>
                    );
                  })}
                </div>
              )}
            </article>
          )}

          {mode === 'words' && showTranslation && (
            <div className="shadow-overview-card">
              <p className="shadow-translation">Nghĩa tiếng Việt: {row.translation_vi}</p>
            </div>
          )}

          <div className={`shadow-stage ${state === 'recording' ? 'is-recording' : ''}`}>
            <div className="shadow-stage-top">
              <small className="shadow-step-pill">
                {mode === 'words'
                  ? 'Từ đơn'
                  : fullSentenceMode
                    ? `Trọn câu ${safeSentence + 1} / ${choices?.length ?? 1}`
                    : `Câu ${safeSentence + 1} · Cụm ${index + 1} / ${row.chunks.length}`}
              </small>
              {statusLabel && <span className={`shadow-live-pill is-${state}`}>{statusLabel}</span>}
            </div>

            <h3 className="shadow-target-phrase" lang="en">
              {activeTarget.text}
            </h3>

            <div className="shadow-action-grid">
              <div className="shadow-action-box">
                <span className="shadow-step-heading">Bước 1 · Nghe phát âm chuẩn</span>
                <div className="shadow-action-row">
                  <button
                    type="button"
                    className="shadow-btn is-secondary"
                    disabled={busy}
                    onClick={() => void listen()}
                  >
                    {preview ? 'Nghe mẫu mô phỏng' : 'Nghe cụm mẫu'}
                  </button>
                  {mode === 'chunks' && !fullSentenceMode && row.chunks.length > 1 && (
                    <button
                      type="button"
                      className="shadow-btn is-ghost"
                      disabled={busy}
                      onClick={() =>
                        void playSpeechSample(row.sentence, { triggerAutoRecord: false })
                      }
                    >
                      Nghe cả câu
                    </button>
                  )}
                  <label className="shadow-toggle">
                    <input
                      type="checkbox"
                      checked={slow}
                      disabled={busy}
                      onChange={(e) => setSlow(e.target.checked)}
                    />{' '}
                    Nghe chậm
                  </label>
                </div>
              </div>

              <div className="shadow-action-box">
                <span className="shadow-step-heading">Bước 2 · Nhại theo &amp; chấm điểm</span>
                {!consent ? (
                  <div className="shadow-consent-box">
                    <p>
                      {preview
                        ? 'Bạn có thể thử luồng chấm điểm bằng dữ liệu mô phỏng.'
                        : 'EngMate gửi bản ghi và cụm mẫu tới Blaze để chấm. EngMate chỉ giữ âm thanh trong RAM khi xử lý.'}
                    </p>
                    <button
                      type="button"
                      className="shadow-btn is-primary"
                      onClick={() => setConsent(true)}
                    >
                      Đồng ý luyện tập
                    </button>
                  </div>
                ) : (
                  <div className="shadow-record-controls">
                    <div className="shadow-action-row">
                      <button
                        type="button"
                        className="shadow-btn is-primary"
                        disabled={busy}
                        onClick={record}
                      >
                        {preview ? 'Thử chấm mô phỏng' : 'Bắt đầu thu'}
                      </button>
                      {state === 'recording' && (
                        <button type="button" className="shadow-btn is-danger" onClick={mic.finish}>
                          Dừng thu và gửi
                        </button>
                      )}
                      {busy && (
                        <button type="button" className="shadow-btn is-ghost" onClick={cancel}>
                          Hủy
                        </button>
                      )}
                    </div>
                    <label className="shadow-toggle">
                      <input
                        type="checkbox"
                        checked={auto}
                        disabled={busy}
                        onChange={(e) => setAuto(e.target.checked)}
                      />{' '}
                      Tự thu khi nghe mẫu xong
                    </label>
                  </div>
                )}
              </div>
            </div>

            {url && (
              <div className="shadow-replay">
                <span>Giọng thu của bạn:</span>
                <audio ref={replay} controls src={url} aria-label="Nghe lại bản ghi" />
                <button
                  type="button"
                  className="shadow-btn is-secondary shadow-btn-compact"
                  disabled={busy}
                  onClick={() =>
                    void playSpeechSample(activeTarget.text, {
                      triggerAutoRecord: false,
                      chainUserReplay: true,
                    })
                  }
                >
                  So sánh Mẫu → Giọng bạn
                </button>
              </div>
            )}

            {!fullSentenceMode && row.chunks.length > 1 && (
              <nav className="shadow-nav" aria-label="Chuyển cụm">
                <button
                  type="button"
                  className="shadow-btn is-ghost"
                  disabled={busy || !index}
                  onClick={() => select(index - 1)}
                >
                  Cụm trước
                </button>
                <button
                  type="button"
                  className="shadow-btn is-ghost"
                  disabled={busy || index === row.chunks.length - 1}
                  onClick={() => select(index + 1)}
                >
                  Cụm kế
                </button>
              </nav>
            )}
          </div>

          <div aria-live="polite" className="shadow-feedback-region">
            {statusLabel && <span className="shadow-sr-only">{statusLabel}</span>}
            {result?.status === 'retake' && (
              <div className="shadow-alert-card is-warning">
                <strong>Chưa chấm được lượt này</strong>
                <p>Cần thu lại do tín hiệu âm thanh. Bạn có thể nghe mẫu rồi thử lại.</p>
                {consent && (
                  <button
                    type="button"
                    className="shadow-btn is-primary"
                    disabled={busy}
                    onClick={record}
                  >
                    Thu lại lượt này
                  </button>
                )}
              </div>
            )}
            {result?.status === 'processing' && (
              <div className="shadow-alert-card">
                <p>Lượt này đang được xử lý.</p>
              </div>
            )}
            {result?.status === 'scored' && (
              <article className="shadow-result-card">
                <div className="shadow-score-banner">
                  <div className={`shadow-score-ring ${chunkScoreTier}`}>
                    <strong>{result.chunk_score}</strong>
                    <span>/100</span>
                  </div>
                  <div className="shadow-score-heading">
                    <h3>Gợi ý luyện tập · {result.chunk_score}/100</h3>
                    <p className="shadow-score-verdict">
                      {mispronouncedWords.length > 0
                        ? `Có ${mispronouncedWords.length} từ phát âm chưa chuẩn (được tô màu đỏ bên dưới). Hãy bấm Nghe từ trên từ đỏ rồi thu lại.`
                        : 'Tuyệt vời! Các từ bạn nói đều rõ ràng và đạt ngưỡng phát âm.'}
                    </p>
                    {result.recognized_ipa && (
                      <p className="shadow-ipa-line">
                        Âm hệ thống nghe từ giọng bạn: <code>/{result.recognized_ipa}/</code>
                      </p>
                    )}
                  </div>
                </div>

                {scoredWords.length > 0 && (
                  <div className="shadow-spoken-panel">
                    <div className="shadow-spoken-header">
                      <strong>Các từ bạn đã nói (bấm Nghe từ để nghe mẫu chậm)</strong>
                      <div className="shadow-legend" aria-label="Chú giải màu phát âm">
                        <span className="shadow-legend-item is-correct">Đạt (&ge;75)</span>
                        <span className="shadow-legend-item is-mispronounced">
                          Phát âm sai / thiếu âm (màu đỏ)
                        </span>
                      </div>
                    </div>

                    <div className="shadow-spoken-words" role="list" aria-label="Từ đã phát âm">
                      {scoredWords.map((w, i) => {
                        const bad = isWordMispronounced(w);
                        const hasDeleted = w.phones.some((p) => p.deleted);
                        return (
                          <div
                            role="listitem"
                            key={i}
                            data-mispronounced={bad ? 'true' : 'false'}
                            className={`shadow-word-token ${bad ? 'is-mispronounced' : 'is-correct'}`}
                          >
                            <span className="shadow-word-surface" lang="en">
                              {w.text}
                            </span>
                            <span className="shadow-word-badge">
                              {w.score}/100 · {bad ? (hasDeleted ? 'Thiếu âm' : 'Sai âm') : 'Đạt'}
                            </span>
                            <button
                              type="button"
                              className="shadow-word-listen"
                              disabled={busy}
                              aria-label={`Nghe riêng từ ${w.text}`}
                              onClick={() =>
                                void playSpeechSample(w.text, {
                                  triggerAutoRecord: false,
                                  rateMultiplier: 0.8,
                                })
                              }
                            >
                              Nghe từ
                            </button>
                          </div>
                        );
                      })}
                    </div>

                    {mispronouncedWords.length > 0 && (
                      <p className="shadow-mispronounced-callout">
                        Từ cần đọc lại:{' '}
                        <strong lang="en">
                          {mispronouncedWords.map((w) => w.text).join(', ')}
                        </strong>
                      </p>
                    )}

                    <div className="shadow-word-breakdown">
                      {scoredWords.map((w, i) => {
                        const bad = isWordMispronounced(w);
                        return (
                          <div
                            key={i}
                            className={`shadow-word-detail ${bad ? 'is-mispronounced' : 'is-correct'}`}
                          >
                            <div className="shadow-word-detail-head">
                              <b lang="en">{w.text}</b>
                              <span className="shadow-word-detail-score">{w.score}/100</span>
                            </div>
                            <ul className="shadow-phone-list">
                              {w.phones.map((p, j) => {
                                const phoneBad = p.deleted || p.score < WORD_PASS_THRESHOLD;
                                const tip = data.ipa_tips.tips.find(
                                  (t) => t.phone === p.phone,
                                )?.tip_vi;
                                return (
                                  <li
                                    key={j}
                                    className={`shadow-phone-item ${p.deleted ? 'shadow-deleted' : ''} ${phoneBad ? 'is-bad' : 'is-ok'}`}
                                  >
                                    <span className="shadow-phone-code">/{p.phone}/</span>
                                    <span className="shadow-phone-state">
                                      {p.deleted
                                        ? 'Âm bỏ sót'
                                        : phoneBad
                                          ? 'Âm chưa chuẩn'
                                          : 'Âm ghi nhận'}{' '}
                                      · {p.score}/100
                                    </span>
                                    {tip && <span className="shadow-phone-tip">{tip}</span>}
                                  </li>
                                );
                              })}
                            </ul>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {result.feedback && result.feedback.length > 0 && (
                  <div className="shadow-feedback-notes">
                    {result.feedback.slice(0, 3).map((f, i) => (
                      <p key={i} lang="en">
                        {f.slice(0, 240)}
                      </p>
                    ))}
                  </div>
                )}

                <div className="shadow-result-actions">
                  {consent && (
                    <button
                      type="button"
                      className={`shadow-btn ${mispronouncedWords.length > 0 ? 'is-danger' : 'is-secondary'}`}
                      disabled={busy}
                      onClick={record}
                    >
                      {mispronouncedWords.length > 0
                        ? 'Thu lại để sửa từ màu đỏ'
                        : 'Thu lại lượt này'}
                    </button>
                  )}
                  {!fullSentenceMode && index < row.chunks.length - 1 ? (
                    <button
                      type="button"
                      className="shadow-btn is-primary"
                      disabled={busy}
                      onClick={() => select(index + 1)}
                    >
                      Luyện cụm tiếp theo
                    </button>
                  ) : choices && safeSentence < choices.length - 1 ? (
                    <button
                      type="button"
                      className="shadow-btn is-primary"
                      disabled={busy}
                      onClick={() => selectSentence(safeSentence + 1)}
                    >
                      Câu tiếp theo trong bài đọc
                    </button>
                  ) : (
                    mode === 'chunks' &&
                    lessons.length > 1 && (
                      <button
                        type="button"
                        className="shadow-btn is-primary"
                        disabled={busy}
                        onClick={() => selectLesson((safeLessonIndex + 1) % lessons.length)}
                      >
                        Sang bài đọc tiếp theo
                      </button>
                    )
                  )}
                </div>

                <small className="shadow-footnote">
                  Micro và tiếng ồn có thể ảnh hưởng kết quả.
                </small>
              </article>
            )}
          </div>

          {total && (
            <article className="shadow-summary-card">
              <div className="shadow-summary-head">
                <div>
                  <h3>Điểm luyện câu · tính từ các cụm</h3>
                  <p>Gợi ý luyện tập · {total.mean}/100</p>
                </div>
                <div
                  className={`shadow-score-ring ${total.mean >= WORD_PASS_THRESHOLD ? 'is-good' : 'is-mispronounced'}`}
                >
                  <strong>{total.mean}</strong>
                  <span>TB</span>
                </div>
              </div>
              <p className="shadow-summary-sub">Ưu tiên ôn từ điểm thấp đến cao</p>
              <ol className="shadow-summary-list">
                {total.ordered.map((c) => {
                  const s = scores[c.id];
                  const low = s < WORD_PASS_THRESHOLD;
                  return (
                    <li key={c.id}>
                      <button
                        type="button"
                        className={`shadow-summary-btn ${low ? 'is-mispronounced' : 'is-correct'}`}
                        disabled={busy}
                        onClick={() => select(row.chunks.indexOf(c))}
                      >
                        <span lang="en">{c.text}</span>
                        <strong>{s}/100</strong>
                      </button>
                    </li>
                  );
                })}
              </ol>
            </article>
          )}

          {activeLesson &&
            lessonSummary &&
            lessonSummary.totalCount > 1 &&
            lessonSummary.doneCount === lessonSummary.totalCount &&
            lessonSummary.avg !== null && (
              <article className="shadow-summary-card is-lesson-complete">
                <div className="shadow-summary-head">
                  <div>
                    <span className="shadow-eyebrow">HOÀN THÀNH BÀI ĐỌC</span>
                    <h3>
                      Tổng kết {activeLesson.title_vi} · {lessonSummary.avg}/100
                    </h3>
                    <p>Bạn đã luyện xong cả {lessonSummary.totalCount} câu của bài đọc này.</p>
                  </div>
                  <div
                    className={`shadow-score-ring ${lessonSummary.avg >= WORD_PASS_THRESHOLD ? 'is-good' : 'is-mispronounced'}`}
                  >
                    <strong>{lessonSummary.avg}</strong>
                    <span>Bài</span>
                  </div>
                </div>
                {lessons.length > 1 && (
                  <button
                    type="button"
                    className="shadow-btn is-primary"
                    disabled={busy}
                    onClick={() => selectLesson((safeLessonIndex + 1) % lessons.length)}
                  >
                    Chuyển sang bài đọc kế tiếp
                  </button>
                )}
              </article>
            )}
        </>
      ) : (
        !note && (
          <p role="status" className="shadow-loading">
            Đang tải bài luyện…
          </p>
        )
      )}

      {note && (
        <p role="alert" className="shadow-error-banner">
          <span>{note}</span>{' '}
          {!data && (
            <button
              type="button"
              className="shadow-btn is-secondary"
              onClick={() => {
                setNote('');
                setRetry((n) => n + 1);
              }}
            >
              Tải lại
            </button>
          )}
        </p>
      )}
    </section>
  );
}
