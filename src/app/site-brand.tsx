import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { DEFAULT_SITE_BRAND, type PublicSiteConfig } from '../../shared/site-brand'
import { useTheme } from '../theme/ThemeProvider'

const BrandContext = createContext<PublicSiteConfig>(DEFAULT_SITE_BRAND)
const defaultImage = '/logo.png'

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
    const accent = /^#[0-9A-F]{6}$/u.test(brand.accentColor) ? brand.accentColor : null
    for (const [property, value] of [
      ['--site-accent', accent],
      ['--site-accent-hover', accent && `color-mix(in srgb, ${accent} 90%, black)`],
      ['--site-accent-active', accent && `color-mix(in srgb, ${accent} 80%, black)`],
    ] as const) {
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
