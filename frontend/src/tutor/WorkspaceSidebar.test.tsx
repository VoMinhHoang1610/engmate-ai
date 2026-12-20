import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MobileBottomNav } from '../navigation/MobileBottomNav';
import { WorkspaceSidebar } from './WorkspaceSidebar';
import { tutorTabs, type TutorView } from './curriculum';

let mobile = false;
let resize: (() => void) | undefined;

function open(overrides: Partial<Parameters<typeof WorkspaceSidebar>[0]> = {}) {
  const props = {
    account: { username: 'learner', email: 'learner@example.test' },
    displayName: 'Mai Nguyễn',
    view: 'mate' as TutorView,
    disabled: false,
    busy: false,
    onNavigate: vi.fn(),
    onNew: vi.fn(),
    onHistory: vi.fn(),
    onLogout: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
  const result = render(<WorkspaceSidebar {...props} />);
  const rail = result.container.querySelector('aside')!;
  return { ...result, props, rail };
}

beforeEach(() => {
  mobile = false;
  resize = undefined;
  vi.stubGlobal('matchMedia', () => ({
    get matches() {
      return mobile;
    },
    addEventListener: (_event: string, listener: () => void) => (resize = listener),
    removeEventListener: vi.fn(),
  }));
});
afterEach(() => {
  document.body.style.overflow = '';
  vi.unstubAllGlobals();
});

describe('workspace navigation', () => {
  it('starts pinned and only collapses after the learner unpins it', () => {
    const { rail } = open();
    expect(rail).toHaveAttribute('data-expanded', 'true');
    expect(screen.queryByRole('button', { name: 'Mở menu điều hướng' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Đóng thanh bên' })).not.toBeInTheDocument();
    fireEvent.mouseEnter(rail);
    expect(rail).toHaveAttribute('data-expanded', 'true');
    fireEvent.mouseLeave(rail);
    expect(rail).toHaveAttribute('data-expanded', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Thu gọn thanh bên' }));
    expect(rail).toHaveAttribute('data-expanded', 'false');
  });

  it('keeps the logo as the collapsed expand control and ignores hover and focus', () => {
    const { rail, props } = open();
    fireEvent.click(screen.getByRole('button', { name: 'Thu gọn thanh bên' }));
    const outside = document.createElement('button');
    outside.textContent = 'Nội dung học';
    document.body.append(outside);
    act(() => screen.getByRole('button', { name: 'Lộ trình' }).focus());
    expect(rail).toHaveAttribute('data-expanded', 'false');
    fireEvent.mouseEnter(rail);
    expect(rail).toHaveAttribute('data-expanded', 'false');
    fireEvent.mouseLeave(rail);
    act(() => outside.focus());
    expect(rail).toHaveAttribute('data-expanded', 'false');
    const toggle = screen.getByRole('button', { name: 'Mở rộng thanh bên' });
    expect(within(toggle).getByRole('img', { name: 'EngMate AI' })).toBeInTheDocument();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(rail).toHaveAttribute('data-expanded', 'true');
    expect(props.onNavigate).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Thu gọn thanh bên' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    outside.remove();
  });

  it('keeps every learning destination once and marks the active course as Bài học', () => {
    const { props } = open({ view: 'course' });
    const nav = screen.getByRole('navigation', { name: 'Điều hướng học tập' });
    expect(within(nav).getByRole('button', { name: 'Bài học' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    for (const tab of tutorTabs) {
      fireEvent.click(within(nav).getByRole('button', { name: tab.label }));
      expect(props.onNavigate).toHaveBeenLastCalledWith(tab.id);
    }
  });

  it('connects new chat, history, profile, settings, landing and logout to existing actions', () => {
    const { props } = open();
    fireEvent.click(screen.getByRole('button', { name: 'Hội thoại mới' }));
    fireEvent.click(screen.getByRole('button', { name: 'Hồ sơ học tập' }));
    expect(props.onNavigate).toHaveBeenLastCalledWith('profile');
    fireEvent.click(screen.getByRole('button', { name: 'Cài đặt' }));
    expect(props.onNavigate).toHaveBeenLastCalledWith('settings');
    fireEvent.click(screen.getByRole('button', { name: 'EngMate AI' }));
    expect(props.onNavigate).toHaveBeenLastCalledWith('dashboard');
    fireEvent.click(screen.getByRole('button', { name: 'Đăng xuất' }));
    expect(props.onNew).toHaveBeenCalledOnce();
    expect(props.onLogout).toHaveBeenCalledOnce();
  });

  it('protects navigation during recording and logout while busy', () => {
    const { props, rerender } = open({ disabled: true });
    for (const name of ['Hội thoại mới', 'Lộ trình', 'Hồ sơ học tập', 'Cài đặt', 'Đăng xuất']) {
      const button = screen.getByRole('button', { name });
      expect(button).toBeDisabled();
      fireEvent.click(button);
    }
    expect(props.onNavigate).not.toHaveBeenCalled();
    expect(props.onLogout).not.toHaveBeenCalled();
    rerender(<WorkspaceSidebar {...props} disabled={false} busy />);
    expect(screen.getByRole('button', { name: 'Đăng xuất' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Lộ trình' })).toBeEnabled();
  });

  it('omits the theme toggle and falls back to the account name and dashboard', () => {
    const { props } = open({ displayName: undefined });
    expect(screen.getByText('learner')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'EngMate AI' }));
    expect(props.onNavigate).toHaveBeenCalledWith('dashboard');
    expect(
      screen.queryByRole('button', { name: 'Chuyển sang giao diện tối' }),
    ).not.toBeInTheDocument();
  });

  it('renders a saved avatar without duplicating the profile button name', () => {
    open({ avatar: '/api/account/avatar?v=2' });
    const profile = screen.getByRole('button', { name: 'Hồ sơ học tập' });
    expect(profile.querySelector('img')).toHaveAttribute('src', '/api/account/avatar?v=2');
  });
});

describe('mobile navigation bar and more sheet', () => {
  function openMobile(overrides: Partial<Parameters<typeof MobileBottomNav>[0]> = {}) {
    mobile = true;
    const props = {
      view: 'dashboard' as TutorView,
      disabled: false,
      busy: false,
      onNavigate: vi.fn(),
      onNew: vi.fn(),
      onHistory: vi.fn(),
      onLogout: vi.fn().mockResolvedValue(undefined),
      ...overrides,
    };
    const result = render(<MobileBottomNav {...props} />);
    return { ...result, props };
  }

  it('opens the more sheet on click and closes on Escape', () => {
    openMobile();
    const moreBtn = screen.getByRole('button', { name: 'Thêm' });
    expect(moreBtn).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(moreBtn);
    expect(moreBtn).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('dialog', { name: 'Chức năng khác' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(moreBtn).toHaveAttribute('aria-expanded', 'false');
  });

  it('closes the more sheet on navigation and on scrim click', () => {
    const { props } = openMobile();
    const moreBtn = screen.getByRole('button', { name: 'Thêm' });
    fireEvent.click(moreBtn);
    fireEvent.click(screen.getByRole('button', { name: 'Bài học' }));
    expect(props.onNavigate).toHaveBeenCalledWith('lesson');
    expect(moreBtn).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(moreBtn);
    fireEvent.click(screen.getByRole('button', { name: 'Đóng menu thêm' }));
    expect(moreBtn).toHaveAttribute('aria-expanded', 'false');
  });

  it('hands off to history and unmounts on desktop resize', () => {
    const { props } = openMobile();
    const moreBtn = screen.getByRole('button', { name: 'Thêm' });
    fireEvent.click(moreBtn);
    fireEvent.click(screen.getByRole('button', { name: 'Lịch sử' }));
    expect(props.onHistory).toHaveBeenCalledOnce();
    expect(moreBtn).toHaveAttribute('aria-expanded', 'false');
    mobile = false;
    act(() => resize?.());
    expect(
      screen.queryByRole('navigation', { name: 'Điều hướng điện thoại' }),
    ).not.toBeInTheDocument();
  });
});
