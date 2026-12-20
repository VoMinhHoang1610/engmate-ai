import { useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  LayoutGrid,
  Layers,
  RotateCw,
  Search,
  Volume2,
} from 'lucide-react';
import { BieuTuong } from '../components/BieuTuong';
import type { lessons } from './curriculum';
import styles from './VocabularyView.module.css';

interface VocabularyViewProps {
  lesson: (typeof lessons)[number];
  rememberedKeys: string[];
  canSpeak: boolean;
  onToggleWord: (key: string) => void;
  onSpeak: (text: string) => void;
  onStartReview: () => void;
  onBackToLesson: () => void;
  onComplete: () => void;
}

type VocabFilter = 'all' | 'review' | 'remembered';
type VocabMode = 'flashcard' | 'grid';

/** Modern vocabulary review screen with interactive Flashcard flip mode and searchable grid. */
export function VocabularyView({
  lesson,
  rememberedKeys,
  canSpeak,
  onToggleWord,
  onSpeak,
  onStartReview,
  onBackToLesson,
  onComplete,
}: VocabularyViewProps) {
  const [mode, setMode] = useState<VocabMode>('flashcard');
  const [filter, setFilter] = useState<VocabFilter>('all');
  const [query, setQuery] = useState('');
  const [cardIndex, setCardIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    return lesson.words
      .map(([word, ipa, meaning, example]) => {
        const key = `${lesson.id}:${word}`;
        const remembered = rememberedKeys.includes(key);
        return { key, word, ipa, meaning, example, remembered };
      })
      .filter((item) => {
        if (filter === 'review' && item.remembered) return false;
        if (filter === 'remembered' && !item.remembered) return false;
        if (!q) return true;
        return (
          item.word.toLowerCase().includes(q) ||
          item.meaning.toLowerCase().includes(q) ||
          item.example.toLowerCase().includes(q)
        );
      });
  }, [lesson.id, lesson.words, rememberedKeys, filter, query]);

  const totalCount = lesson.words.length;
  const rememberedCount = lesson.words.filter(([w]) =>
    rememberedKeys.includes(`${lesson.id}:${w}`),
  ).length;
  const reviewCount = totalCount - rememberedCount;

  const safeIndex = items.length > 0 ? Math.min(cardIndex, items.length - 1) : 0;
  const activeCard = items[safeIndex];

  const moveCard = (delta: number) => {
    if (items.length === 0) return;
    setFlipped(false);
    setCardIndex((prev) => (prev + delta + items.length) % items.length);
  };

  return (
    <div className={styles.wrap}>
      {/* Toolbar: Search, Filter & View Switcher */}
      <div className={styles.toolbar}>
        <label className={styles.searchBox}>
          <Search size={16} aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setCardIndex(0);
              setFlipped(false);
            }}
            placeholder="Tìm từ vựng hoặc nghĩa..."
            aria-label="Tìm từ vựng"
          />
        </label>

        <div className={styles.filterGroup} role="tablist" aria-label="Lọc từ vựng">
          <button
            type="button"
            role="tab"
            aria-selected={filter === 'all'}
            className={`${styles.filterPill} ${filter === 'all' ? styles.filterActive : ''}`}
            onClick={() => {
              setFilter('all');
              setCardIndex(0);
              setFlipped(false);
            }}
          >
            Tất cả ({totalCount})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={filter === 'review'}
            className={`${styles.filterPill} ${filter === 'review' ? styles.filterActive : ''}`}
            onClick={() => {
              setFilter('review');
              setCardIndex(0);
              setFlipped(false);
            }}
          >
            Cần ôn ({reviewCount})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={filter === 'remembered'}
            className={`${styles.filterPill} ${filter === 'remembered' ? styles.filterActive : ''}`}
            onClick={() => {
              setFilter('remembered');
              setCardIndex(0);
              setFlipped(false);
            }}
          >
            Đã học ({rememberedCount})
          </button>
        </div>

        <div className={styles.modeSwitch} role="group" aria-label="Chế độ xem">
          <button
            type="button"
            className={`${styles.modeBtn} ${mode === 'flashcard' ? styles.modeBtnActive : ''}`}
            aria-pressed={mode === 'flashcard'}
            onClick={() => setMode('flashcard')}
          >
            <Layers size={15} aria-hidden="true" />
            <span>Flashcard</span>
          </button>
          <button
            type="button"
            className={`${styles.modeBtn} ${mode === 'grid' ? styles.modeBtnActive : ''}`}
            aria-pressed={mode === 'grid'}
            onClick={() => setMode('grid')}
          >
            <LayoutGrid size={15} aria-hidden="true" />
            <span>Danh sách</span>
          </button>
        </div>
      </div>

      {items.length === 0 ? (
        <div className={styles.emptyCard}>
          <p>Không có từ vựng nào khớp với bộ lọc hiện tại.</p>
          <button
            type="button"
            className="tutor-button"
            onClick={() => {
              setFilter('all');
              setQuery('');
            }}
          >
            Xem tất cả từ vựng
          </button>
        </div>
      ) : mode === 'flashcard' && activeCard ? (
        <div className={styles.flashcardStage}>
          <div className={styles.flashcardMeta}>
            <span>
              Thẻ {safeIndex + 1} / {items.length}
            </span>
            <span className={activeCard.remembered ? styles.badgeDone : styles.badgePending}>
              {activeCard.remembered ? 'Đã nhớ' : 'Cần ôn tập'}
            </span>
          </div>

          <div
            className={`${styles.flashcard} ${flipped ? styles.flashcardFlipped : ''}`}
            role="button"
            tabIndex={0}
            aria-label={`Flashcard ${activeCard.word}. Bấm để lật thẻ.`}
            onClick={() => setFlipped((prev) => !prev)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setFlipped((prev) => !prev);
              }
            }}
          >
            {!flipped ? (
              <div className={styles.cardFace}>
                <span className={styles.faceHint}>MẶT TRƯỚC · BẤM ĐỂ LẬT</span>
                <h2 className={styles.cardWord} lang="en">
                  {activeCard.word}
                </h2>
                <p className={styles.cardIpa}>{activeCard.ipa}</p>
                <div className={styles.faceActions}>
                  {canSpeak && (
                    <button
                      type="button"
                      className={styles.speakBtn}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSpeak(activeCard.word);
                      }}
                    >
                      <Volume2 size={16} aria-hidden="true" />
                      Nghe phát âm
                    </button>
                  )}
                  <span className={styles.flipHint}>
                    <RotateCw size={14} aria-hidden="true" /> Xem nghĩa &amp; ví dụ
                  </span>
                </div>
              </div>
            ) : (
              <div className={`${styles.cardFace} ${styles.cardFaceBack}`}>
                <span className={styles.faceHint}>NGHĨA &amp; NGỮ CẢNH</span>
                <h3 className={styles.cardMeaning}>{activeCard.meaning}</h3>
                <p className={styles.cardExample} lang="en">
                  “{activeCard.example}”
                </p>
                <div className={styles.faceActions}>
                  {canSpeak && (
                    <button
                      type="button"
                      className={styles.speakBtn}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSpeak(activeCard.example);
                      }}
                    >
                      <Volume2 size={16} aria-hidden="true" />
                      Nghe câu ví dụ
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          <div className={styles.flashcardControls}>
            <button
              type="button"
              className="tutor-button"
              onClick={() => moveCard(-1)}
              aria-label="Thẻ trước"
            >
              <ChevronLeft size={17} aria-hidden="true" />
              Trước
            </button>

            <button
              type="button"
              className={`tutor-chip ${activeCard.remembered ? 'remembered' : ''}`}
              aria-pressed={activeCard.remembered}
              onClick={() => onToggleWord(activeCard.key)}
            >
              <CheckCircle2 size={16} aria-hidden="true" />
              {activeCard.remembered ? 'Đã nhớ' : 'Đánh dấu đã nhớ'}
            </button>

            <button
              type="button"
              className="tutor-button"
              onClick={() => moveCard(1)}
              aria-label="Thẻ tiếp theo"
            >
              Tiếp
              <ChevronRight size={17} aria-hidden="true" />
            </button>
          </div>
        </div>
      ) : (
        <div className="vocabulary-grid">
          {items.map((item) => (
            <article className="tutor-card word-card" key={item.word}>
              <div className={styles.gridCardTop}>
                <div>
                  <h2 lang="en">{item.word}</h2>
                  <p className="phonetic">{item.ipa}</p>
                </div>
                {canSpeak && (
                  <button
                    type="button"
                    className={styles.iconSpeakBtn}
                    aria-label={`Nghe phát âm ${item.word}`}
                    onClick={() => onSpeak(item.word)}
                  >
                    <Volume2 size={16} aria-hidden="true" />
                  </button>
                )}
              </div>
              <h3>{item.meaning}</h3>
              <p lang="en">{item.example}</p>
              <button
                type="button"
                className={`tutor-chip ${item.remembered ? 'remembered' : ''}`}
                aria-pressed={item.remembered}
                onClick={() => onToggleWord(item.key)}
              >
                <BieuTuong ten={item.remembered ? 'check' : 'plus'} size={14} />
                {item.remembered ? 'Đã nhớ' : 'Đánh dấu đã nhớ'}
              </button>
            </article>
          ))}
        </div>
      )}

      <div className="tutor-card vocabulary-tip">
        <div>
          <span className="eyebrow violet">MATE GỢI Ý NHỚ LÂU</span>
          <p>Thử dùng một cụm vừa học trong câu chuyện của riêng bạn cùng Mate.</p>
        </div>
        <button type="button" className="tutor-button" onClick={onStartReview}>
          Thực hành với Mate
        </button>
      </div>

      <div className="page-actions">
        <button type="button" className="tutor-button" onClick={onBackToLesson}>
          Xem lại bài giảng
        </button>
        <button type="button" className="tutor-button primary" onClick={onComplete}>
          Hoàn thành buổi học <BieuTuong ten="arrow" size={16} />
        </button>
      </div>
    </div>
  );
}
