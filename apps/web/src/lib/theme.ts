export const themes = ['system', 'light', 'dark'] as const;
export type Theme = (typeof themes)[number];

/** A cookie rather than local storage, so that the server can send the page in the right colors from the start. */
export const themeCookie = 'theme';

export const readTheme = (value: string | undefined): Theme =>
  themes.find((theme) => theme === value) ?? 'system';

/** Changes this page, and remembers it for the next. */
export function applyTheme(theme: Theme): void {
  if (theme === 'system') delete document.documentElement.dataset['theme'];
  else document.documentElement.dataset['theme'] = theme;
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${themeCookie}=${theme}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
}

export const currentTheme = (): Theme => readTheme(document.documentElement.dataset['theme']);
