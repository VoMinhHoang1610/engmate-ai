import type { TutorView } from '../tutor/curriculum';

export interface NavItem {
  id: TutorView;
  label: string;
  shortLabel: string;
  icon: string;
  group: 'ai' | 'learn' | 'progress' | 'personal';
}

export const learnSubItems: NavItem[] = [
  { id: 'roadmap', label: 'Lộ trình', shortLabel: 'Lộ trình', icon: 'compass', group: 'learn' },
  { id: 'lesson', label: 'Bài học', shortLabel: 'Bài học', icon: 'book', group: 'learn' },
  { id: 'pronunciation', label: 'Phát âm', shortLabel: 'Phát âm', icon: 'mic', group: 'learn' },
  { id: 'vocabulary', label: 'Từ vựng', shortLabel: 'Từ vựng', icon: 'layers', group: 'learn' },
];

export const primaryNavItems: NavItem[] = [
  { id: 'mate', label: 'Cùng Mate', shortLabel: 'Trò chuyện AI', icon: 'chat', group: 'ai' },
  ...learnSubItems,
  { id: 'progress', label: 'Tiến độ', shortLabel: 'Tiến độ', icon: 'grid', group: 'progress' },
];

export interface BreadcrumbSegment {
  label: string;
  view?: TutorView;
}

export function buildBreadcrumbs(
  view: TutorView,
  courseTitle?: string,
  lessonTopic?: string,
): BreadcrumbSegment[] {
  switch (view) {
    case 'dashboard':
      return [{ label: 'Tổng quan' }, { label: 'Trang chủ' }];
    case 'mate':
      return [{ label: 'Trò chuyện AI' }, { label: 'Cùng Mate' }];
    case 'roadmap':
      return [{ label: 'Học & Luyện', view: 'roadmap' }, { label: 'Lộ trình TOEIC' }];
    case 'setup':
      return [
        { label: 'Học & Luyện', view: 'roadmap' },
        { label: 'Lộ trình', view: 'roadmap' },
        { label: 'Mục tiêu học tập' },
      ];
    case 'lesson':
      return [{ label: 'Học & Luyện', view: 'roadmap' }, { label: 'Bài học' }];
    case 'course':
      return [
        { label: 'Học & Luyện', view: 'roadmap' },
        { label: 'Bài học', view: 'lesson' },
        { label: courseTitle || 'Lớp học TOEIC' },
      ];
    case 'pronunciation':
      return [
        { label: 'Học & Luyện', view: 'roadmap' },
        { label: 'Phát âm' },
        ...(lessonTopic ? [{ label: lessonTopic }] : []),
      ];
    case 'vocabulary':
      return [
        { label: 'Học & Luyện', view: 'roadmap' },
        { label: 'Từ vựng' },
        ...(lessonTopic ? [{ label: lessonTopic }] : []),
      ];
    case 'progress':
      return [{ label: 'Tiến độ' }];
    case 'summary':
      return [{ label: 'Tiến độ', view: 'progress' }, { label: 'Kết quả buổi học' }];
    case 'profile':
      return [{ label: 'Cá nhân' }, { label: 'Hồ sơ học tập' }];
    case 'settings':
      return [{ label: 'Cá nhân' }, { label: 'Cài đặt' }];
  }
}

export function fallbackBackView(view: TutorView): TutorView | null {
  switch (view) {
    case 'course':
      return 'lesson';
    case 'setup':
      return 'roadmap';
    case 'summary':
      return 'progress';
    case 'profile':
    case 'settings':
      return 'dashboard';
    default:
      return null;
  }
}

/** Count consecutive active study days ending today (or yesterday) from YYYY-MM-DD strings. */
export function computeStreakDays(days: string[]): number {
  if (!days.length) return 0;
  const unique = new Set(days);
  const cursor = new Date();
  const format = (date: Date) =>
    `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
      date.getDate(),
    ).padStart(2, '0')}`;

  if (!unique.has(format(cursor))) {
    cursor.setDate(cursor.getDate() - 1);
    if (!unique.has(format(cursor))) return 0;
  }

  let streak = 0;
  while (unique.has(format(cursor))) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}
