// Shared contract for the client app install links (migration 0074).
//
// The worker and the React app both import this module so the platform list,
// the URL whitelist and the sorting rule cannot drift apart. The URL rule is
// the security boundary: only https and the iOS `itms-services://` manifest
// scheme are accepted, and everything else (`javascript:`, `data:`, `file:`,
// relative paths, stray whitespace) is rejected before it is stored.

export const clientAppPlatforms = ['ios', 'android', 'windows', 'macos', 'linux', 'generic'] as const

export type ClientAppPlatform = typeof clientAppPlatforms[number]

export const clientAppPlatformLabels: Record<ClientAppPlatform, string> = {
  ios: 'iOS',
  android: 'Android',
  windows: 'Windows',
  macos: 'macOS',
  linux: 'Linux',
  generic: '通用',
}

export const CLIENT_APP_URL_MAX = 2048
export const CLIENT_APP_ICON_URL_MAX = 2048
export const CLIENT_APP_NAME_MAX = 128
export const CLIENT_APP_DESCRIPTION_MAX = 2000

const itmsServicesPrefix = 'itms-services://?'

export type ClientAppUrlCheck =
  | { ok: true, scheme: 'https' | 'itms-services' }
  | { ok: false, reason: 'empty' | 'too_long' | 'scheme' | 'shape' | 'insecure' }

/**
 * Classifies an install URL. `https` links open in a new tab; an
 * `itms-services://?action=download-manifest&url=…` link must point at an
 * https manifest so the iOS installer never fetches plaintext.
 */
export function checkClientAppUrl(raw: string): ClientAppUrlCheck {
  const value = raw.trim()
  if (!value) return { ok: false, reason: 'empty' }
  if (value.length > CLIENT_APP_URL_MAX) return { ok: false, reason: 'too_long' }
  if (/[\s\\]/u.test(value)) return { ok: false, reason: 'shape' }

  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return { ok: false, reason: 'shape' }
  }

  if (parsed.protocol === 'https:') {
    return parsed.hostname ? { ok: true, scheme: 'https' } : { ok: false, reason: 'shape' }
  }

  if (parsed.protocol === 'itms-services:') {
    // The manifest form is the only itms-services shape that installs an app:
    // every parameter must be present once and the manifest must be https.
    if (!value.startsWith(itmsServicesPrefix)) return { ok: false, reason: 'shape' }
    const action = parsed.searchParams.get('action')
    const manifest = parsed.searchParams.get('url')
    if (action !== 'download-manifest' || !manifest) return { ok: false, reason: 'shape' }
    try {
      const manifestUrl = new URL(manifest)
      if (manifestUrl.protocol !== 'https:' || !manifestUrl.hostname) return { ok: false, reason: 'insecure' }
    } catch {
      return { ok: false, reason: 'shape' }
    }
    return { ok: true, scheme: 'itms-services' }
  }

  return { ok: false, reason: parsed.protocol === 'http:' ? 'insecure' : 'scheme' }
}

export function isClientAppIconUrl(raw: string): boolean {
  const value = raw.trim()
  if (!value || value.length > CLIENT_APP_ICON_URL_MAX || /[\s\\]/u.test(value)) return false
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password && parsed.hostname.length > 0
  } catch {
    return false
  }
}

export type ClientAppLink = {
  id: string
  name: string
  platform: ClientAppPlatform
  url: string
  description: string
  iconUrl: string | null
  sortOrder: number
}

export function clientAppScheme(url: string): 'https' | 'itms-services' | null {
  const check = checkClientAppUrl(url)
  return check.ok ? check.scheme : null
}

/** Stable display order: sort_order, then name, then id. */
export function compareClientApps(
  left: Pick<ClientAppLink, 'id' | 'name' | 'sortOrder'>,
  right: Pick<ClientAppLink, 'id' | 'name' | 'sortOrder'>,
): number {
  return left.sortOrder - right.sortOrder
    || left.name.localeCompare(right.name, 'zh-CN')
    || left.id.localeCompare(right.id)
}

/** Sorts whatever the API returned; unknown platforms keep the generic label. */
export function platformLabel(platform: string): string {
  return clientAppPlatformLabels[platform as ClientAppPlatform] ?? clientAppPlatformLabels.generic
}
