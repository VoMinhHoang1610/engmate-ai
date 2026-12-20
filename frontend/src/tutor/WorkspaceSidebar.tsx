import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { ChevronDown, Flame, Home } from 'lucide-react';
import { BieuTuong } from '../components/BieuTuong';
import { Logo } from '../components/Logo';
import { learnSubItems } from '../navigation/navConfig';
import type { Account } from '../types';
import type { TutorView } from './curriculum';
import styles from './WorkspaceSidebar.module.css';

interface Props {
  account: Account;
  displayName?: string;
  avatar?: string;
  view: TutorView;
  streakDays?: number;
  disabled: boolean;
  busy: boolean;
  onNavigate: (view: TutorView) => void;
  onNew: () => void;
  onHistory: () => void;
  onLogout: () => Promise<void>;
}

/** Desktop collapsible sidebar grouped by learner goals with sliding active background. */
export function WorkspaceSidebar(props: Props) {
  const { account, displayName, avatar, view, streakDays = 0, disabled, busy } = props;
  const [hovered, setHovered] = useState(false);
  const [learnOpen, setLearnOpen] = useState(true);
  const expanded = hovered;
  const navRef = useRef<HTMLElement>(null);
  const itemRefs = useRef<Partial<Record<TutorView, HTMLButtonElement | null>>>({});
  const [indicator, setIndicator] = useState<{ top: number; height: number; visible: boolean }>({
    top: 0,
    height: 46,
    visible: false,
  });

  const name = displayName || account.username;
  const active: TutorView =
    view === 'course'
      ? 'lesson'
      : view === 'setup'
        ? 'roadmap'
        : view === 'summary'
          ? 'progress'
          : view;
  const isLearnActive =
    active === 'roadmap' ||
    active === 'lesson' ||
    active === 'pronunciation' ||
    active === 'vocabulary';
  const learnMenuOpen = learnOpen || isLearnActive;

  useLayoutEffect(() => {
    const updateIndicator = () => {
      const target = itemRefs.current[active];
      const nav = navRef.current;
      if (!target || !nav || target.offsetHeight === 0) {
        setIndicator((prev) => (prev.visible ? { ...prev, visible: false } : prev));
        return;
      }
      const navRect = nav.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      setIndicator({
        top: targetRect.top - navRect.top,
        height: targetRect.height,
        visible: true,
      });
    };
    updateIndicator();
    const timer = window.setTimeout(updateIndicator, 490);
    return () => window.clearTimeout(timer);
  }, [active, expanded, learnMenuOpen]);

  return (
    <aside
      className={`${styles.sidebar} ${expanded ? styles.sidebarExpanded : styles.sidebarCollapsed}`}
      data-expanded={expanded}
      aria-label="Thanh bên học tập"
      onMouseEnter={() => {
        if (!disabled) setHovered(true);
      }}
      onMouseLeave={() => setHovered(false)}
    >
      <div className={styles.inner}>
        <div className={styles.top}>
          <button
            className={styles.brandBtn}
            type="button"
            aria-label="EngMate AI"
            title="EngMate AI · Trang chủ"
            disabled={disabled}
            onClick={() => props.onNavigate('dashboard')}
          >
            <Logo compact />
            <span className={styles.label}>EngMate AI</span>
          </button>
        </div>

        <button
          className={styles.newChatBtn}
          type="button"
          disabled={disabled}
          aria-label="Hội thoại mới"
          data-tooltip="Hội thoại mới"
          title="Hội thoại mới"
          onClick={props.onNew}
        >
          <BieuTuong ten="plus" size={18} />
          <span className={styles.label}>Hội thoại mới</span>
        </button>

        <nav ref={navRef} className={styles.nav} aria-label="Điều hướng học tập">
          <span
            className={styles.slidingIndicator}
            aria-hidden="true"
            style={{
              transform: `translateY(${indicator.top}px)`,
              height: `${indicator.height}px`,
              opacity: indicator.visible ? 1 : 0,
            }}
          />

          <button
            ref={(el) => {
              itemRefs.current.dashboard = el;
            }}
            type="button"
            className={`${styles.navItem} ${active === 'dashboard' ? styles.navItemActive : ''}`}
            aria-label="Trang chủ"
            data-tooltip="Trang chủ"
            title="Trang chủ"
            aria-current={active === 'dashboard' ? 'page' : undefined}
            disabled={disabled}
            onClick={() => props.onNavigate('dashboard')}
          >
            <Home size={19} aria-hidden="true" />
            <span className={styles.label}>Trang chủ</span>
          </button>

          <button
            ref={(el) => {
              itemRefs.current.mate = el;
            }}
            type="button"
            className={`${styles.navItem} ${styles.aiNavItem} ${active === 'mate' ? styles.navItemActive : ''}`}
            aria-label="Cùng Mate"
            data-tooltip="Trò chuyện AI"
            title="Trò chuyện AI · Cùng Mate"
            aria-current={active === 'mate' ? 'page' : undefined}
            disabled={disabled}
            onClick={() => props.onNavigate('mate')}
          >
            <span className={styles.aiPulse}>
              <BieuTuong ten="chat" size={19} />
            </span>
            <span className={styles.label}>Trò chuyện AI</span>
          </button>

          <div className={styles.groupWrap}>
            <button
              type="button"
              className={styles.groupBtn}
              aria-expanded={learnMenuOpen}
              disabled={disabled}
              data-tooltip="Học & Luyện"
              title="Học & Luyện"
              onClick={() => setLearnOpen((open) => !open)}
            >
              <span className={styles.groupLeft}>
                <BieuTuong ten="book" size={15} />
                <span className={styles.label}>Học &amp; Luyện</span>
              </span>
              <ChevronDown
                size={15}
                className={`${styles.chevron} ${learnMenuOpen ? styles.chevronOpen : ''}`}
                aria-hidden="true"
              />
            </button>

            <div className={`${styles.subMenu} ${learnMenuOpen ? styles.subMenuOpen : ''}`}>
              {learnSubItems.map((item, index) => (
                <button
                  key={item.id}
                  ref={(el) => {
                    itemRefs.current[item.id] = el;
                  }}
                  type="button"
                  className={`${styles.navItem} ${styles.subMenuItem} ${active === item.id ? styles.navItemActive : ''}`}
                  style={{ '--stagger': index } as CSSProperties}
                  aria-label={item.label}
                  data-tooltip={item.label}
                  title={item.label}
                  aria-current={active === item.id ? 'page' : undefined}
                  disabled={disabled}
                  onClick={() => props.onNavigate(item.id)}
                >
                  <BieuTuong ten={item.icon} size={19} />
                  <span className={styles.label}>{item.label}</span>
                </button>
              ))}
            </div>
          </div>

          <button
            ref={(el) => {
              itemRefs.current.progress = el;
            }}
            type="button"
            className={`${styles.navItem} ${active === 'progress' ? styles.navItemActive : ''}`}
            aria-label="Tiến độ"
            data-tooltip="Tiến độ"
            title="Tiến độ"
            aria-current={active === 'progress' ? 'page' : undefined}
            disabled={disabled}
            onClick={() => props.onNavigate('progress')}
          >
            <BieuTuong ten="grid" size={19} />
            <span className={styles.label}>Tiến độ</span>
            {streakDays > 0 && (
              <span className={styles.streakPill}>
                <Flame size={12} aria-hidden="true" />
                {streakDays}
              </span>
            )}
          </button>
        </nav>

        <div className={styles.footer}>
          <button
            className={`${styles.navItem} ${active === 'profile' ? styles.navItemActive : ''}`}
            type="button"
            aria-label="Hồ sơ học tập"
            data-tooltip={name}
            title={`Hồ sơ học tập · ${name}`}
            aria-current={view === 'profile' ? 'page' : undefined}
            disabled={disabled}
            onClick={() => props.onNavigate('profile')}
          >
            <span className={styles.avatar} aria-hidden="true">
              {avatar ? <img src={avatar} alt="" /> : name.slice(0, 1).toUpperCase()}
            </span>
            <span className={`${styles.label} ${styles.profileText}`}>
              <strong>{name}</strong>
              <small>Cá nhân</small>
            </span>
          </button>

          <button
            className={`${styles.navItem} ${styles.logoutBtn}`}
            type="button"
            aria-label="Đăng xuất"
            data-tooltip="Đăng xuất"
            title="Đăng xuất"
            disabled={disabled || busy}
            onClick={() => void props.onLogout()}
          >
            <BieuTuong ten="logout" size={19} />
            <span className={styles.label}>Đăng xuất</span>
          </button>
        </div>
      </div>
    </aside>
  );
}
