import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { DEFAULT_SITE_BRAND, type PublicSiteConfig } from '../../shared/site-brand'
import { useTheme } from '../theme/ThemeProvider'

const BrandContext = createContext<PublicSiteConfig>(DEFAULT_SITE_BRAND)
const defaultImage = '/logo.png'
const LEGACY_ORANGE = new Set(['#F54E00', '#DE4700', '#C43D00', '#FF6A2B', '#FF5F14'])

// Stored brand orange is rendered as the locked indigo. The saved value is not rewritten.
function isLegacyOrange(hex: string) {
  const normalized = hex.toUpperCase()
  if (LEGACY_ORANGE.has(normalized)) return true
  const red = Number.parseInt(normalized.slice(1, 3), 16)
  const green = Number.parseInt(normalized.slice(3, 5), 16)
  const blue = Number.parseInt(normalized.slice(5, 7), 16)
  const max = Math.max(red, green, blue)
  const min = Math.min(red, green, blue)
  const delta = max - min
  if (delta === 0) return false
  const saturation = delta / max
  const lightness = (max + min) / 510
  let hue = 0
  if (max === red) hue = ((green - blue) / delta) % 6
  else if (max === green) hue = (blue - red) / delta + 2
  else hue = (red - green) / delta + 4
  hue *= 60
  if (hue < 0) hue += 360
  return hue >= 12 && hue <= 48 && saturation >= 0.45 && lightness >= 0.28 && lightness <= 0.72
}

// The hook and provider share this private context.
// eslint-disable-next-line react/only-export-components
export function useSiteBrand() {
  return useContext(BrandContext)
}

export function SiteBrandProvider({ children }: { children: ReactNode }) {
  const [brand, setBrand] = useState(DEFAULT_SITE_BRAND)

  useEffect(() => {
    const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('subpanel-site-brand') : null
    let current: AbortController | undefined
    async function refresh(bypassCache = false) {
      current?.abort()
      const request = new AbortController()
      current = request
      try {
        const response = await fetch('/api/public/site', {
          credentials: 'omit',
          cache: bypassCache ? 'no-cache' : 'default',
          signal: request.signal,
        })
        if (!response.ok) throw new Error('Public site configuration unavailable')
        const config: PublicSiteConfig = await response.json()
        if (!request.signal.aborted) setBrand(config)
      } catch {
        if (!request.signal.aborted) setBrand(DEFAULT_SITE_BRAND)
      }
    }
    const saved = () => {
      channel?.postMessage('saved')
      void refresh(true)
    }
    const message = () => { void refresh(true) }
    const visible = () => {
      if (document.visibilityState === 'visible') void refresh(true)
    }
    void refresh()
    window.addEventListener('site-settings-saved', saved)
    document.addEventListener('visibilitychange', visible)
    if (channel) channel.onmessage = message
    return () => {
      current?.abort()
      channel?.close()
      window.removeEventListener('site-settings-saved', saved)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [])

  useEffect(() => {
    document.title = brand.siteName
    document.documentElement.lang = brand.defaultLocale
    const style = document.documentElement.style
    const normalized = brand.accentColor.trim().toUpperCase()
    const stored = /^#[0-9A-F]{6}$/u.test(normalized) ? normalized : null
    // v1 locks the shell to #635BFF. A legacy orange is published as that indigo
    // so nothing can paint the stored orange. Other custom accents stay in settings
    // data and are not applied until accent derivation reopens.
    const migrated = stored !== null && isLegacyOrange(stored)
    const published: Array<[string, string | null]> = migrated
      ? [['--site-accent', '#635BFF'], ['--site-accent-hover', '#5851DF'], ['--site-accent-active', '#4F46D9']]
      : [['--site-accent', null], ['--site-accent-hover', null], ['--site-accent-active', null]]
    for (const [property, value] of published) {
      if (value) style.setProperty(property, value)
      else style.removeProperty(property)
    }
  }, [brand.accentColor, brand.defaultLocale, brand.siteName])

  useEffect(() => {
    const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
    if (!icon) return
    const source = brand.faviconUrl
    if (!source) {
      icon.href = defaultImage
      return
    }
    const image = new Image()
    image.onload = () => { icon.href = source }
    image.onerror = () => { icon.href = defaultImage }
    image.src = source
    return () => { image.onload = null; image.onerror = null }
  }, [brand.faviconUrl])

  return <BrandContext value={brand}>{children}</BrandContext>
}

function LogoImage({ sources }: { sources: string[] }) {
  const [index, setIndex] = useState(0)
  return <img className="brand-mark" src={sources[index]} alt="" onError={() => {
    setIndex((previous) => Math.min(previous + 1, sources.length - 1))
  }} />
}

export function SiteLogo() {
  const { mode } = useTheme()
  const brand = useSiteBrand()
  const sources = [...new Set([mode === 'dark' ? brand.logoDarkUrl : null, brand.logoUrl, defaultImage]
    .filter((source): source is string => Boolean(source)))]
  return <LogoImage key={sources.join('|')} sources={sources} />
}
