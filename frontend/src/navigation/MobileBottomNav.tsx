import { useEffect, useId, useState } from 'react';
import { Home } from 'lucide-react';
import { BieuTuong } from '../components/BieuTuong';
import type { TutorView } from '../tutor/curriculum';
import styles from './MobileBottomNav.module.css';

interface MobileBottomNavProps {
  view: TutorView;
  disabled: boolean;
  busy: boolean;
  onNavigate: (view: TutorView) => void;
  onNew: () => void;
  onHistory: () => void;
  onLogout: () => Promise<void>;
}

export function MobileBottomNav({
  view,
  disabled,
  busy,
  onNavigate,
  onNew,
  onLogout,
}: MobileBottomNavProps) {
  const [mobile, setMobile] = useState(
    () => window.matchMedia?.('(max-width: 767px)').matches ?? window.innerWidth <= 767,
  );
  const [moreOpen, setMoreOpen] = useState(false);
  const sheetId = useId();

  useEffect(() => {
    const media = window.matchMedia?.('(max-width: 767px)');
    if (!media) return;
    const sync = () => {
      setMobile(media.matches);
      if (!media.matches) setMoreOpen(false);
    };
    media.addEventListener?.('change', sync);
    return () => media.removeEventListener?.('change', sync);
  }, []);

  useEffect(() => {
    if (!moreOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMoreOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [moreOpen]);

  if (!mobile) return null;

  const go = (next: TutorView) => {
    setMoreOpen(false);
    onNavigate(next);
  };

  const activeInMore =
    view === 'lesson' ||
    view === 'course' ||
    view === 'vocabulary' ||
    view === 'progress' ||
    view === 'summary' ||
    view === 'profile';

  return (
    <>
      {moreOpen && (
        <button
          type="button"
          className={styles.scrim}
          aria-label="Đóng menu thêm"
          tabIndex={-1}
          onClick={() => setMoreOpen(false)}
        />
      )}

      <div
        id={sheetId}
        className={`${styles.moreSheet} ${moreOpen ? styles.moreSheetOpen : ''}`}
        role="dialog"
        aria-label="Chức năng khác"
        aria-hidden={!moreOpen}
      >
        <div className={styles.moreGrid}>
          <button
            type="button"
            className={styles.moreItem}
            disabled={disabled}
            onClick={() => go('lesson')}
          >
            <BieuTuong ten="book" size={18} />
            <span>Bài học</span>
          </button>
          <button
            type="button"
            className={styles.moreItem}
            disabled={disabled}
            onClick={() => go('vocabulary')}
          >
            <BieuTuong ten="layers" size={18} />
            <span>Từ vựng</span>
          </button>
          <button
            type="button"
            className={styles.moreItem}
            disabled={disabled}
            onClick={() => {
              setMoreOpen(false);
              onNew();
            }}
          >
            <BieuTuong ten="plus" size={18} />
            <span>Hội thoại mới</span>
          </button>
          <button
            type="button"
            className={styles.moreItem}
            disabled={disabled}
            onClick={() => go('progress')}
          >
            <BieuTuong ten="grid" size={18} />
            <span>Tiến độ</span>
          </button>
          <button
            type="button"
            className={styles.moreItem}
            disabled={disabled}
            onClick={() => go('profile')}
          >
            <BieuTuong ten="user" size={18} />
            <span>Cá nhân</span>
          </button>
          <button
            type="button"
            className={`${styles.moreItem} ${styles.moreLogout}`}
            disabled={disabled || busy}
            onClick={() => {
              setMoreOpen(false);
              void onLogout();
            }}
          >
            <BieuTuong ten="logout" size={18} />
            <span>Đăng xuất</span>
          </button>
        </div>
      </div>

      <nav className={styles.bottomBar} aria-label="Điều hướng điện thoại">
        <button
          type="button"
          className={`${styles.tabBtn} ${view === 'dashboard' ? styles.tabActive : ''}`}
          aria-current={view === 'dashboard' ? 'page' : undefined}
          disabled={disabled}
          onClick={() => go('dashboard')}
        >
          <Home size={20} aria-hidden="true" />
          <span>Trang chủ</span>
        </button>

        <button
          type="button"
          className={`${styles.tabBtn} ${view === 'roadmap' || view === 'setup' ? styles.tabActive : ''}`}
          aria-current={view === 'roadmap' || view === 'setup' ? 'page' : undefined}
          disabled={disabled}
          onClick={() => go('roadmap')}
        >
          <BieuTuong ten="compass" size={20} />
          <span>Lộ trình</span>
        </button>

        <button
          type="button"
          className={`${styles.centerAiBtn} ${view === 'mate' ? styles.centerAiActive : ''}`}
          aria-label="Trò chuyện với AI"
          aria-current={view === 'mate' ? 'page' : undefined}
          disabled={disabled}
          onClick={() => go('mate')}
        >
          <span className={styles.breatheRing} aria-hidden="true" />
          <span className={styles.centerAiOrb}>
            <BieuTuong ten="chat" size={22} />
          </span>
          <span className={styles.centerAiLabel}>Trò chuyện AI</span>
        </button>

        <button
          type="button"
          className={`${styles.tabBtn} ${view === 'pronunciation' ? styles.tabActive : ''}`}
          aria-current={view === 'pronunciation' ? 'page' : undefined}
          disabled={disabled}
          onClick={() => go('pronunciation')}
        >
          <BieuTuong ten="mic" size={20} />
          <span>Phát âm</span>
        </button>

        <button
          type="button"
          className={`${styles.tabBtn} ${moreOpen || activeInMore ? styles.tabActive : ''}`}
          data-mobile-more
          aria-expanded={moreOpen}
          aria-controls={sheetId}
          disabled={disabled}
          onClick={() => setMoreOpen((open) => !open)}
        >
          <BieuTuong ten="menu" size={20} />
          <span>Thêm</span>
        </button>
      </nav>
    </>
  );
}
