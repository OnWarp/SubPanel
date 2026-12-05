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

export const BRAND_ASSET_FIELDS = ['logoAssetId', 'logoDarkAssetId', 'faviconAssetId'] as const
export const BRAND_IMAGE_KINDS = ['logo', 'logoDark', 'favicon'] as const

export const DEFAULT_MAINTENANCE_MESSAGE = '站点正在维护，请稍后再试。'

export type PublicSiteConfig = {
  siteName: string
  siteShortName: string
  siteDescription: string
  logoUrl: string | null
  logoDarkUrl: string | null
  faviconUrl: string | null
  accentColor: string
  supportUrl: string
  contactEmail: string
  footerText: string
  defaultLocale: SiteLocale
  indexingEnabled: boolean
  maintenanceMessage: string
  maintenanceEnabled: boolean
}

export const DEFAULT_SITE_BRAND: PublicSiteConfig = {
  siteName: 'SubPanel',
  siteShortName: '',
  siteDescription: '',
  logoUrl: null,
  logoDarkUrl: null,
  faviconUrl: null,
  accentColor: '',
  supportUrl: '',
  contactEmail: '',
  footerText: '',
  defaultLocale: DEFAULT_SITE_LOCALE,
  indexingEnabled: false,
  maintenanceMessage: DEFAULT_MAINTENANCE_MESSAGE,
  maintenanceEnabled: false,
}
