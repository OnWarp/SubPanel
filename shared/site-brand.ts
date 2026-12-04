export const SITE_LOCALES = ['zh-CN', 'zh-TW', 'en'] as const

export type SiteLocale = (typeof SITE_LOCALES)[number]

export const DEFAULT_SITE_LOCALE: SiteLocale = 'zh-CN'

export const SITE_LOCALE_LABELS: Record<SiteLocale, string> = {
  'zh-CN': '简体中文',
  'zh-TW': '繁体中文',
  en: 'English',
}

export function isSiteLocale(value: string): value is SiteLocale {
  return (SITE_LOCALES as readonly string[]).includes(value)
}
