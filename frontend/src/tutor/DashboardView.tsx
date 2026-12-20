import {
  ArrowRight,
  BookOpen,
  Compass,
  Flame,
  Layers,
  MessageCircle,
  Mic,
  Target,
} from 'lucide-react';
import { LinhThu } from '../components/LinhThu';
import type { EnglishLevel } from '../profile/api';
import type { TutorView } from './curriculum';
import styles from './DashboardView.module.css';

interface DashboardViewProps {
  displayName: string;
  level: EnglishLevel;
  goalTitle: string;
  dailyMinutes: number;
  completedCount: number;
  totalLessons: number;
  toeicCompleted?: number;
  toeicTotal?: number;
  rememberedCount: number;
  streakDays: number;
  conversationsCount: number;
  currentCourseTitle?: string;
  onNavigate: (view: TutorView) => void;
  onStartChat: () => void;
}

export function DashboardView({
  displayName,
  level,
  goalTitle,
  dailyMinutes,
  completedCount,
  totalLessons,
  toeicCompleted = 0,
  toeicTotal = 100,
  rememberedCount,
  streakDays,
  conversationsCount,
  currentCourseTitle,
  onNavigate,
  onStartChat,
}: DashboardViewProps) {
  const completionPct =
    totalLessons > 0 ? Math.min(100, Math.round((completedCount / totalLessons) * 100)) : 0;
  const ringRadius = 32;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringOffset = ringCircumference * (1 - completionPct / 100);

  return (
    <section className={styles.dashboard} aria-label="Bảng điều khiển học tập">
      {/* Open Cosmic Hero — zero nested boxes */}
      <header className={styles.hero}>
        <div className={styles.heroCopy}>
          <div className={styles.heroMeta}>
            <span className={styles.metaPill}>Cấp độ {level}</span>
            <span
              className={`${styles.metaPill} ${streakDays > 0 ? styles.metaSuccess : styles.metaWarning}`}
            >
              <Flame size={13} aria-hidden="true" />
              {streakDays > 0 ? `Chuỗi ${streakDays} ngày` : 'Bắt đầu chuỗi hôm nay'}
            </span>
          </div>
          <h1 className={styles.heroTitle}>Chào {displayName}, hôm nay mình luyện chút nhé!</h1>
          <p className={styles.heroDesc}>
            Mục tiêu: <strong>{goalTitle}</strong> · {dailyMinutes} phút/ngày cùng Mate.
          </p>
          <div className={styles.heroActions}>
            <button type="button" className={styles.ctaPrimary} onClick={onStartChat}>
              <MessageCircle size={18} aria-hidden="true" />
              <span>Trò chuyện cùng Mate</span>
              <ArrowRight size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={styles.ctaSecondary}
              onClick={() => onNavigate('pronunciation')}
            >
              <Mic size={17} aria-hidden="true" />
              <span>Luyện phát âm</span>
            </button>
          </div>
        </div>

        <div className={styles.heroMascot}>
          <div className={styles.mascotGlow} aria-hidden="true" />
          <LinhThu size={186} camXuc="welcome" />
        </div>
      </header>

      {/* Cosmic Glass Bento Grid */}
      <div className={styles.bentoGrid}>
        {/* Featured pronunciation card */}
        <button
          type="button"
          className={`${styles.glassTile} ${styles.tileFeatured}`}
          onClick={() => onNavigate('pronunciation')}
        >
          <div className={styles.tileHead}>
            <span className={`${styles.iconBadge} ${styles.iconSky}`}>
              <Mic size={20} aria-hidden="true" />
            </span>
            <span className={styles.tileTag}>Nổi bật</span>
          </div>
          <div className={styles.tileBody}>
            <h2>Phát âm chuẩn US / UK</h2>
            <p>Thu âm và xem điểm chi tiết từng âm vị qua Blaze AI.</p>
          </div>
          <span className={styles.tileLink}>
            Kiểm tra âm ngay <ArrowRight size={15} aria-hidden="true" />
          </span>
        </button>

        {/* Roadmap */}
        <button type="button" className={styles.glassTile} onClick={() => onNavigate('roadmap')}>
          <span className={`${styles.iconBadge} ${styles.iconMint}`}>
            <Compass size={19} aria-hidden="true" />
          </span>
          <div className={styles.tileBody}>
            <h2>Lộ trình CEFR</h2>
            <p>5 chặng TOEIC từ nền tảng đến 900+.</p>
          </div>
          <span className={styles.tileLink}>
            Mở lộ trình <ArrowRight size={14} aria-hidden="true" />
          </span>
        </button>

        {/* Lessons */}
        <button type="button" className={styles.glassTile} onClick={() => onNavigate('lesson')}>
          <span className={`${styles.iconBadge} ${styles.iconIndigo}`}>
            <BookOpen size={19} aria-hidden="true" />
          </span>
          <div className={styles.tileBody}>
            <h2>Bài học</h2>
            <p>{currentCourseTitle ?? '100 bài giao tiếp & TOEIC ngắn gọn.'}</p>
          </div>
          <span className={styles.tileLink}>
            Vào bài học <ArrowRight size={14} aria-hidden="true" />
          </span>
        </button>

        {/* Vocabulary */}
        <button type="button" className={styles.glassTile} onClick={() => onNavigate('vocabulary')}>
          <span className={`${styles.iconBadge} ${styles.iconAmber}`}>
            <Layers size={19} aria-hidden="true" />
          </span>
          <div className={styles.tileBody}>
            <h2>Từ vựng</h2>
            <p>Ôn Flashcard lật mặt theo ngữ cảnh.</p>
          </div>
          <span className={styles.tileLink}>
            Ôn từ vựng <ArrowRight size={14} aria-hidden="true" />
          </span>
        </button>

        {/* Progress Ring Card */}
        <div className={`${styles.glassCard} ${styles.progressCard}`}>
          <div className={styles.cardHeader}>
            <h2>Tiến độ học tập</h2>
            <button type="button" className={styles.linkBtn} onClick={() => onNavigate('progress')}>
              Xem chi tiết
            </button>
          </div>
          <div className={styles.progressBody}>
            <div className={styles.ringWrap} aria-label={`Hoàn thành ${completionPct}%`}>
              <svg width="82" height="82" viewBox="0 0 82 82" aria-hidden="true">
                <circle
                  cx="41"
                  cy="41"
                  r={ringRadius}
                  fill="none"
                  stroke="rgba(139, 210, 255, 0.16)"
                  strokeWidth="7"
                />
                <circle
                  cx="41"
                  cy="41"
                  r={ringRadius}
                  fill="none"
                  stroke="#55b8f5"
                  strokeWidth="7"
                  strokeLinecap="round"
                  strokeDasharray={ringCircumference}
                  strokeDashoffset={ringOffset}
                  transform="rotate(-90 41 41)"
                />
              </svg>
              <span className={styles.ringLabel}>{completionPct}%</span>
            </div>
            <div className={styles.statsList}>
              <div className={styles.statRow}>
                <strong>
                  {completedCount}/{totalLessons}
                </strong>
                <span>bài giao tiếp</span>
              </div>
              <div className={styles.statRow}>
                <strong>
                  {toeicCompleted}/{toeicTotal}
                </strong>
                <span>bài TOEIC</span>
              </div>
              <div className={styles.statRow}>
                <strong>{rememberedCount}</strong>
                <span>từ đã nhớ</span>
              </div>
              <div className={styles.statRow}>
                <strong>{conversationsCount}</strong>
                <span>cuộc hội thoại</span>
              </div>
            </div>
          </div>
        </div>

        {/* Compact Daily Goal Card */}
        <div className={`${styles.glassCard} ${styles.goalCard}`}>
          <div className={styles.cardHeader}>
            <h2>Mục tiêu ngày</h2>
            <Target size={18} className={styles.goalIcon} aria-hidden="true" />
          </div>
          <p className={styles.goalValue}>
            {dailyMinutes} <span>phút / ngày</span>
          </p>
          <p className={styles.goalHint}>Duy trì trò chuyện ngắn mỗi ngày để giữ nhịp phản xạ.</p>
          <button
            type="button"
            className={styles.goalEditBtn}
            onClick={() => onNavigate('profile')}
          >
            Điều chỉnh mục tiêu
          </button>
        </div>
      </div>
    </section>
  );
}
