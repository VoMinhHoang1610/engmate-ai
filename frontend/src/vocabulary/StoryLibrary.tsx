import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  Check,
  Clock,
  Languages,
  Lightbulb,
  Square,
  Volume2,
  X,
} from 'lucide-react';
import { docVanBan, dungDoc } from '../speech/audio';
import { getVocabularyStories, getVocabularyStory } from './api';
import { splitParagraphTokens } from './storyTokens';
import type { StoryWord, VocabularyStory, VocabularyStoryCatalog, VocabularyWord } from './types';

const normalizeText = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase();

const parts: Record<VocabularyWord['part_of_speech'], string> = {
  noun: 'Danh từ',
  verb: 'Động từ',
  adjective: 'Tính từ',
  adverb: 'Trạng từ',
  phrase: 'Cụm từ',
};

const READ_STORAGE_KEY = 'engmate_read_stories_v1';

function loadReadStories(): string[] {
  try {
    const raw = window.localStorage.getItem(READ_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string')
      : [];
  } catch {
    return [];
  }
}

function saveReadStories(ids: string[]) {
  try {
    window.localStorage.setItem(READ_STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // Ignore storage quota or private-mode failures.
  }
}

interface StoryLibraryProps {
  speech: boolean;
  onPractice: (words: VocabularyWord[]) => void;
}

export function StoryLibrary({ speech, onPractice }: StoryLibraryProps) {
  const [catalog, setCatalog] = useState<VocabularyStoryCatalog | null>(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [category, setCategory] = useState('');
  const [cefr, setCefr] = useState('');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [readIds, setReadIds] = useState<string[]>(() => loadReadStories());

  useEffect(() => {
    const controller = new AbortController();
    void getVocabularyStories(controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) {
          setCatalog(data);
          setError('');
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setError('Chưa tải được thư viện truyện học từ vựng. Hãy thử lại.');
        }
      });
    return () => controller.abort();
  }, [revision]);

  function markRead(storyId: string) {
    setReadIds((previous) => {
      if (previous.includes(storyId)) return previous;
      const next = [...previous, storyId];
      saveReadStories(next);
      return next;
    });
  }

  const visible = useMemo(() => {
    if (!catalog) return [];
    const needle = normalizeText(query);
    return catalog.stories.filter(
      (story) =>
        (!category || story.category === category) &&
        (!cefr || story.cefr === cefr) &&
        (!needle ||
          normalizeText(`${story.title_vi} ${story.title_en} ${story.summary_vi}`).includes(
            needle,
          )),
    );
  }, [catalog, category, cefr, query]);

  if (selectedId) {
    return (
      <StoryReader
        key={selectedId}
        id={selectedId}
        speech={speech}
        isRead={readIds.includes(selectedId)}
        onMarkRead={() => markRead(selectedId)}
        onBack={() => setSelectedId(null)}
        onPractice={onPractice}
      />
    );
  }

  return (
    <section className="vocabulary-stories" aria-label="Thư viện truyện học từ vựng">
      <div className="story-library-header">
        <div>
          <h2>Truyện ngắn học từ vựng</h2>
          <p className="vocabulary-source">
            Đọc truyện song ngữ và bấm vào từ nổi bật để xem nghĩa, IPA cùng mẹo ghi nhớ.
          </p>
        </div>
        {catalog && (
          <p className="story-read-counter" role="status">
            Đã hoàn thành {readIds.filter((id) => catalog.stories.some((s) => s.id === id)).length}/
            {catalog.total} truyện
          </p>
        )}
      </div>

      {!catalog && !error && <p role="status">Đang tải thư viện truyện…</p>}
      {error && (
        <div role="alert">
          <p>{error}</p>
          <button
            className="tutor-button"
            onClick={() => {
              setError('');
              setRevision((value) => value + 1);
            }}
          >
            Thử tải lại thư viện truyện
          </button>
        </div>
      )}

      {catalog && (
        <>
          <div className="story-category-bar" role="group" aria-label="Lọc theo mảng chủ đề">
            <button
              className="story-chip"
              aria-pressed={category === ''}
              onClick={() => setCategory('')}
            >
              Tất cả ({catalog.total})
            </button>
            {catalog.categories.map((item) => (
              <button
                className="story-chip"
                key={item.id}
                aria-pressed={category === item.id}
                onClick={() => setCategory(item.id)}
              >
                {item.label_vi} ({item.count})
              </button>
            ))}
          </div>

          <section className="vocabulary-filters" aria-label="Tìm và lọc truyện">
            <label>
              Tìm truyện
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Tiêu đề tiếng Việt, tiếng Anh hoặc tóm tắt"
              />
            </label>
            <label>
              Trình độ CEFR
              <select value={cefr} onChange={(event) => setCefr(event.target.value)}>
                <option value="">Tất cả</option>
                {['A1', 'A2', 'B1', 'B2', 'C1'].map((level) => (
                  <option key={level}>{level}</option>
                ))}
              </select>
            </label>
          </section>

          <p className="vocabulary-source" role="status">
            Hiển thị {visible.length}/{catalog.total} truyện
          </p>

          <div className="story-card-grid" aria-label="Danh sách truyện học từ vựng">
            {visible.map((story) => {
              const completed = readIds.includes(story.id);
              return (
                <button
                  className="story-card"
                  key={story.id}
                  onClick={() => setSelectedId(story.id)}
                >
                  <div className="story-card-meta">
                    <span className="story-category-tag">{story.category_vi}</span>
                    <span className="vocabulary-level">{story.cefr}</span>
                  </div>
                  <strong>{story.title_vi}</strong>
                  <p>{story.summary_vi}</p>
                  <div className="story-card-footer">
                    <span>
                      <BookOpen size={15} aria-hidden="true" /> {story.word_count} từ
                    </span>
                    <span>
                      <Clock size={15} aria-hidden="true" /> {story.reading_minutes} phút
                    </span>
                    {completed && (
                      <span className="story-done-badge">
                        <Check size={14} aria-hidden="true" /> Đã đọc
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          {visible.length === 0 && (
            <div>
              <p>Không có truyện nào khớp bộ lọc hiện tại.</p>
              <button
                className="tutor-button"
                onClick={() => {
                  setCategory('');
                  setCefr('');
                  setQuery('');
                }}
              >
                Xóa bộ lọc truyện
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

interface StoryReaderProps {
  id: string;
  speech: boolean;
  isRead: boolean;
  onMarkRead: () => void;
  onBack: () => void;
  onPractice: (words: VocabularyWord[]) => void;
}

function StoryReader({ id, speech, isRead, onMarkRead, onBack, onPractice }: StoryReaderProps) {
  const [story, setStory] = useState<VocabularyStory | null>(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [showTranslation, setShowTranslation] = useState(false);
  const [activeWord, setActiveWord] = useState<StoryWord | null>(null);
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const [audioError, setAudioError] = useState('');
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const playback = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    heading.current?.focus();
    const controller = new AbortController();
    void getVocabularyStory(id, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) {
          setStory(data);
          setActiveWord(data.words[0] ?? null);
          setError('');
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setError('Chưa tải được nội dung truyện. Hãy thử lại hoặc quay về thư viện.');
        }
      });
    return () => controller.abort();
  }, [id, revision]);

  useEffect(() => {
    if (!speech) {
      playback.current?.abort();
      dungDoc();
      queueMicrotask(() => setPlayingKey(null));
    }
    return () => {
      playback.current?.abort();
      dungDoc();
    };
  }, [speech]);

  function stopAudio() {
    playback.current?.abort();
    dungDoc();
    setPlayingKey(null);
  }

  async function speakText(key: string, text: string) {
    if (!speech) return;
    if (playingKey === key) {
      stopAudio();
      return;
    }
    stopAudio();
    const controller = new AbortController();
    playback.current = controller;
    setPlayingKey(key);
    setAudioError('');
    const finish = (reason?: Error) => {
      if (!controller.signal.aborted) {
        setPlayingKey(null);
        if (reason) setAudioError(reason.message);
      }
    };
    try {
      await docVanBan(text, 1, controller.signal, finish);
    } catch (reason) {
      finish(reason instanceof Error ? reason : new Error('Chưa phát được âm thanh.'));
    }
  }

  const answeredCount = Object.keys(answers).length;
  const correctCount = story
    ? story.quiz.filter((item, idx) => answers[idx] === item.answer_word_id).length
    : 0;

  return (
    <section className="story-reader" aria-label="Đọc truyện học từ vựng">
      <div className="vocabulary-actions">
        <button className="tutor-button" onClick={onBack}>
          <ArrowLeft size={16} aria-hidden="true" /> Thư viện truyện
        </button>
        {story && (
          <button className="tutor-button" aria-pressed={isRead} onClick={onMarkRead}>
            <Check size={16} aria-hidden="true" />{' '}
            {isRead ? 'Đã đánh dấu hoàn thành' : 'Đánh dấu đã đọc'}
          </button>
        )}
      </div>

      <h2 ref={heading} tabIndex={-1}>
        {story?.title_vi ?? 'Đang tải truyện…'}
      </h2>

      {!story && !error && <p role="status">Đang tải nội dung truyện…</p>}
      {error && (
        <div role="alert">
          <p>{error}</p>
          <button
            className="tutor-button"
            onClick={() => {
              setError('');
              setRevision((value) => value + 1);
            }}
          >
            Thử tải lại truyện
          </button>
        </div>
      )}

      {story && (
        <>
          <p className="vocabulary-source">
            <span lang="en">{story.title_en}</span> · {story.category_vi} · {story.cefr} ·{' '}
            {story.reading_minutes} phút đọc · {story.words.length} từ trọng tâm
          </p>

          <div className="vocabulary-actions" role="group" aria-label="Tùy chọn đọc truyện">
            <button
              className="tutor-button"
              aria-pressed={showTranslation}
              onClick={() => setShowTranslation((value) => !value)}
            >
              <Languages size={16} aria-hidden="true" />{' '}
              {showTranslation ? 'Ẩn bản dịch tiếng Việt' : 'Hiện bản dịch tiếng Việt'}
            </button>
            {speech && (
              <button
                className="tutor-button"
                aria-pressed={playingKey === 'story-full'}
                onClick={() =>
                  void speakText(
                    'story-full',
                    story.paragraphs.map((paragraph) => paragraph.en).join(' '),
                  )
                }
              >
                {playingKey === 'story-full' ? (
                  <>
                    <Square size={16} aria-hidden="true" /> Dừng đọc truyện
                  </>
                ) : (
                  <>
                    <Volume2 size={16} aria-hidden="true" /> Nghe đọc cả truyện
                  </>
                )}
              </button>
            )}
            <button className="tutor-button primary" onClick={() => onPractice(story.words)}>
              Luyện nói với từ trong truyện
            </button>
          </div>
          {audioError && <p role="alert">{audioError}</p>}

          <div className="story-reading-layout">
            <article className="story-passage" aria-label="Nội dung truyện tiếng Anh">
              {story.paragraphs.map((paragraph, index) => (
                <div className="story-paragraph" key={index}>
                  <p className="story-paragraph-en" lang="en">
                    {splitParagraphTokens(paragraph.en, story.words).map((segment, segIdx) =>
                      segment.word ? (
                        <button
                          key={segIdx}
                          type="button"
                          className="story-token"
                          aria-pressed={activeWord?.id === segment.word.id}
                          onClick={() => setActiveWord(segment.word)}
                        >
                          {segment.text}
                        </button>
                      ) : (
                        <span key={segIdx}>{segment.text}</span>
                      ),
                    )}
                  </p>
                  {showTranslation && <p className="story-paragraph-vi">{paragraph.vi}</p>}
                </div>
              ))}
            </article>

            {activeWord && (
              <aside className="story-inspector" aria-label="Chi tiết từ vựng đang chọn">
                <div className="vocabulary-word-title">
                  <h3 lang="en">{activeWord.term}</h3>
                  <span className="vocabulary-level">{activeWord.cefr}</span>
                </div>
                <small>{parts[activeWord.part_of_speech]}</small>
                <p className="phonetic" lang="en-GB">
                  {activeWord.ipa}
                </p>
                <p className="story-inspector-meaning">
                  <strong>{activeWord.meaning_vi}</strong>
                </p>
                <div className="story-memory-tip">
                  <Lightbulb size={16} aria-hidden="true" />
                  <p>
                    <strong>Mẹo ghi nhớ:</strong> {activeWord.memory_tip_vi}
                  </p>
                </div>
                <p lang="en">{activeWord.example_en}</p>
                <p className="vocabulary-translation">{activeWord.example_vi}</p>
                {speech && (
                  <button
                    className="tutor-button"
                    aria-pressed={playingKey === activeWord.id}
                    onClick={() => void speakText(activeWord.id, activeWord.term)}
                  >
                    {playingKey === activeWord.id ? (
                      <>
                        <Square size={16} aria-hidden="true" /> Dừng nghe
                      </>
                    ) : (
                      <>
                        <Volume2 size={16} aria-hidden="true" /> Nghe phát âm
                      </>
                    )}
                  </button>
                )}
              </aside>
            )}
          </div>

          <section className="story-quiz" aria-label="Ôn tập điền từ theo ngữ cảnh">
            <div className="story-section-head">
              <h3>Ôn tập theo ngữ cảnh</h3>
              {answeredCount === story.quiz.length && (
                <button className="text-button" onClick={() => setAnswers({})}>
                  Làm lại bài tập
                </button>
              )}
            </div>
            <div className="story-quiz-list">
              {story.quiz.map((item, qIdx) => {
                const chosen = answers[qIdx];
                const isCorrect = chosen === item.answer_word_id;
                const answerWord = story.words.find((w) => w.id === item.answer_word_id);
                return (
                  <article className="story-quiz-item" key={qIdx}>
                    <p lang="en">
                      <strong>Câu {qIdx + 1}:</strong> {item.prompt_en}
                    </p>
                    <div className="story-quiz-options">
                      {story.words.map((word) => {
                        const isPicked = chosen === word.id;
                        const isRight = word.id === item.answer_word_id;
                        const answerState =
                          chosen === undefined
                            ? undefined
                            : isRight
                              ? 'correct'
                              : isPicked
                                ? 'wrong'
                                : undefined;
                        return (
                          <button
                            key={word.id}
                            type="button"
                            className="tutor-button quiz-choice-button"
                            data-answer-state={answerState}
                            disabled={chosen !== undefined}
                            aria-pressed={isPicked}
                            onClick={() => {
                              setAnswers((prev) => ({ ...prev, [qIdx]: word.id }));
                              if (Object.keys(answers).length + 1 === story.quiz.length) {
                                onMarkRead();
                              }
                            }}
                          >
                            <span lang="en">{word.term}</span>
                            {answerState === 'correct' && <Check size={15} aria-hidden="true" />}
                            {answerState === 'wrong' && <X size={15} aria-hidden="true" />}
                          </button>
                        );
                      })}
                    </div>
                    {chosen !== undefined && (
                      <p
                        role="status"
                        className="quiz-feedback"
                        data-answer-state={isCorrect ? 'correct' : 'wrong'}
                      >
                        {isCorrect
                          ? `Chính xác! ${item.explanation_vi}`
                          : `Đáp án đúng là “${answerWord?.term ?? item.answer_word_id}”. ${item.explanation_vi}`}
                      </p>
                    )}
                  </article>
                );
              })}
            </div>
            {answeredCount === story.quiz.length && (
              <p
                role="status"
                className="story-quiz-summary"
                data-answer-state={correctCount === story.quiz.length ? 'correct' : undefined}
              >
                Hoàn thành {correctCount}/{story.quiz.length} câu ngữ cảnh.
              </p>
            )}
          </section>
        </>
      )}
    </section>
  );
}
