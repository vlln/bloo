export type UiLocale = 'zh' | 'en'

export function detectLocale(
  language = typeof document !== 'undefined' && document.documentElement.lang
    ? document.documentElement.lang
    : typeof navigator === 'undefined'
      ? 'zh'
      : navigator.language,
): UiLocale {
  return String(language || '').toLowerCase().startsWith('en') ? 'en' : 'zh'
}
