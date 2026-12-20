export type Theme = 'light' | 'dark';
const themeListeners = new Set<() => void>();

export function readTheme(): Theme {
  return 'dark';
}

export function readAppliedTheme(): Theme {
  const applied = document.documentElement.dataset.theme;
  return applied === 'light' || applied === 'dark' ? applied : readTheme();
}

/** Keep every visible theme control in sync with the applied preference. */
export function subscribeTheme(listener: () => void) {
  themeListeners.add(listener);
  return () => {
    themeListeners.delete(listener);
  };
}

export function applyTheme(theme: Theme) {
  const resolved: Theme = theme === 'dark' ? 'dark' : 'dark';
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.colorScheme = resolved;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', '#1C2D46');
  themeListeners.forEach((listener) => listener());
}
