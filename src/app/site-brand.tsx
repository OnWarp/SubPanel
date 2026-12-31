import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { DEFAULT_SITE_BRAND, type PublicSiteConfig } from '../../shared/site-brand'
import { useTheme } from '../theme/ThemeProvider'

const BrandContext = createContext<PublicSiteConfig>(DEFAULT_SITE_BRAND)
const TitleContext = createContext<(title: string) => void>(() => {})

// eslint-disable-next-line react/only-export-components -- Shared title and site branding lifecycle.
export function usePageTitle(title: string) {
  const publish = useContext(TitleContext)
  useEffect(() => {
    publish(title)
    return () => publish('')
  }, [publish, title])
}

const defaultImage = '/logo.png'

// Stored accents from the retired indigo era map to the neutral accent instead of
// repainting the shell violet. The saved value is not rewritten.
const RETIRED_INDIGO = new Set(['#635BFF', '#5851DF', '#4F46D9', '#8B85FF', '#9A95FF', '#ECEBFF'])
// The light accent keeps white text at 4.5:1 or better; darker stored accents are
// clipped to this lightness while keeping their hue.
const MIN_ACCENT_CONTRAST = 4.5

function channels(hex: string) {
  return [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16))
}

function relativeLuminance(hex: string) {
  const [red, green, blue] = channels(hex).map((value) => {
    const channel = value / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue
}

function contrastWithWhite(hex: string) {
  return 1.05 / (relativeLuminance(hex) + 0.05)
}

function toHex(red: number, green: number, blue: number) {
  return `#${[red, green, blue]
    .map((value) => Math.max(0, Math.min(255, Math.round(value))))
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()}`
}

function mix(hex: string, target: string, amount: number) {
  const [red, green, blue] = channels(hex)
  const [targetRed, targetGreen, targetBlue] = channels(target)
  return toHex(
    red + (targetRed - red) * amount,
    green + (targetGreen - green) * amount,
    blue + (targetBlue - blue) * amount,
  )
}

// Custom accents stay in the settings data but only reach the shell through one
// derived value: hue is kept, lightness is clipped until white text passes
// 4.5:1, and hover/active are fixed 12%/24% steps toward black.
function derivedAccent(accent: string) {
  let base = accent
  for (let step = 0; step < 24 && contrastWithWhite(base) < MIN_ACCENT_CONTRAST; step += 1) {
    base = mix(base, '#000000', 0.06)
  }
  return {
    accent: base,
    hover: mix(base, '#000000', 0.12),
    active: mix(base, '#000000', 0.24),
  }
}

// The hook and provider share this private context.
// eslint-disable-next-line react/only-export-components
export function useSiteBrand() {
  return useContext(BrandContext)
}

export function SiteBrandProvider({ children }: { children: ReactNode }) {
  const [pageTitle, setPageTitle] = useState('')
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
    document.title = pageTitle ? `${pageTitle} · ${brand.siteName}` : brand.siteName
  }, [brand.siteName, pageTitle])

  useEffect(() => {
    document.documentElement.lang = brand.defaultLocale
    const style = document.documentElement.style
    const normalized = brand.accentColor.trim().toUpperCase()
    const stored = /^#[0-9A-F]{6}$/u.test(normalized) ? normalized : null
    const accent = stored === null || RETIRED_INDIGO.has(stored) ? null : derivedAccent(stored)
    const published: Array<[string, string | null]> = accent
      ? [['--site-accent', accent.accent], ['--site-accent-hover', accent.hover], ['--site-accent-active', accent.active]]
      : [['--site-accent', null], ['--site-accent-hover', null], ['--site-accent-active', null]]
    for (const [property, value] of published) {
      if (value) style.setProperty(property, value)
      else style.removeProperty(property)
    }
  }, [brand.accentColor, brand.defaultLocale])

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

  return <BrandContext value={brand}><TitleContext value={setPageTitle}>{children}</TitleContext></BrandContext>
}

function LogoImage({ sources }: { sources: string[] }) {
  const [index, setIndex] = useState(0)
  return <img width={32} height={32} fetchPriority="high" className="brand-mark" src={sources[index]} alt="" onError={() => {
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
