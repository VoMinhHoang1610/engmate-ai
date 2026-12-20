import { ChevronRight, Flame, History } from 'lucide-react';
import type { EnglishLevel } from '../profile/api';
import type { TutorView } from '../tutor/curriculum';
import { buildBreadcrumbs } from './navConfig';
import styles from './WorkspaceTopbar.module.css';

interface WorkspaceTopbarProps {
  view: TutorView;
  canGoBack?: boolean;
  disabled: boolean;
  level: EnglishLevel;
  nextLevel: EnglishLevel;
  streakDays: number;
  courseTitle?: string;
  lessonTopic?: string;
  onBack?: () => void;
  onHistory?: () => void;
  onNavigate: (view: TutorView) => void;
}

export function WorkspaceTopbar({
  view,
  disabled,
  level,
  nextLevel,
  streakDays,
  courseTitle,
  lessonTopic,
  onHistory,
  onNavigate,
}: WorkspaceTopbarProps) {
  const crumbs = buildBreadcrumbs(view, courseTitle, lessonTopic);

  return (
    <header className={styles.topbar}>
      <div className={styles.left}>
        <nav className={styles.breadcrumb} aria-label="Vị trí hiện tại">
          <ol>
            {crumbs.map((crumb, index) => {
              const isLast = index === crumbs.length - 1;
              return (
                <li key={`${crumb.label}-${index}`}>
                  {index > 0 && (
                    <ChevronRight size={14} className={styles.separator} aria-hidden="true" />
                  )}
                  {crumb.view && !isLast ? (
                    <button
                      type="button"
                      className={styles.crumbLink}
                      aria-label={`Về ${crumb.label}`}
                      disabled={disabled}
                      onClick={() => onNavigate(crumb.view!)}
                    >
                      {crumb.label}
                    </button>
                  ) : (
                    <span
                      className={isLast ? styles.crumbCurrent : styles.crumbGroup}
                      aria-current={isLast ? 'location' : undefined}
                    >
                      {crumb.label}
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
        </nav>
      </div>

      <div className={styles.right}>
        {onHistory && (
          <button
            type="button"
            className={styles.historyBtn}
            data-workspace-history
            disabled={disabled}
            onClick={onHistory}
            aria-label="Lịch sử trò chuyện"
            title="Lịch sử trò chuyện"
          >
            <History size={17} aria-hidden="true" />
          </button>
        )}
        {streakDays > 0 && (
          <button
            type="button"
            className={styles.streakBadge}
            disabled={disabled}
            onClick={() => onNavigate('progress')}
            title={`Chuỗi ${streakDays} ngày học liên tiếp`}
            aria-label={`Chuỗi ${streakDays} ngày học liên tiếp`}
          >
            <Flame size={16} aria-hidden="true" />
            <span>{streakDays} ngày</span>
          </button>
        )}
        <button
          type="button"
          className={styles.levelPill}
          onClick={() => onNavigate('profile')}
          disabled={disabled}
          aria-label={`${level} → ${nextLevel}`}
          title="Đổi mục tiêu và trình độ tự chọn"
        >
          <span>{level}</span>
          <span className={styles.levelArrow} aria-hidden="true">
            →
          </span>
          <span>{nextLevel}</span>
        </button>
      </div>
    </header>
  );
}
