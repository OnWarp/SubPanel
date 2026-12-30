// Redirect targets are either a site-relative path or an absolute URL whose
// host is on an explicit allowlist. Protocol-relative URLs, backslashes, and
// any other host are rejected.

const RELATIVE_PATH = /^\/(?!\/)[A-Za-z0-9._~!$&'()*+,;=@%/-]*$/u

export function hasAsciiControlOrSpace(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) <= 0x20) return true
  }
  return false
}

function safeRelative(value: string): boolean {
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return false
  if (hasAsciiControlOrSpace(value)) return false
  const hash = value.indexOf('#')
  const withoutHash = hash === -1 ? value : value.slice(0, hash)
  const queryAt = withoutHash.indexOf('?')
  const path = queryAt === -1 ? withoutHash : withoutHash.slice(0, queryAt)
  const query = queryAt === -1 ? '' : withoutHash.slice(queryAt + 1)
  if (path.includes(':') || !RELATIVE_PATH.test(path)) return false
  if (path.split('/').some((part) => part === '.' || part === '..')) return false
  if (query && !/^[A-Za-z0-9._~!$&'()*+,;=%@/-]*$/u.test(query)) return false
  return true
}

export function safeRedirectTarget(target: string, allowedHosts: readonly string[] = []): string | null {
  if (typeof target !== 'string') return null
  const trimmed = target.trim()
  if (!trimmed || trimmed !== target || trimmed.length > 2048) return null
  if (trimmed.startsWith('/')) return safeRelative(trimmed) ? trimmed : null
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return null
  }
  if (url.username || url.password) return null
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  const allowed = new Set(allowedHosts.map((host) => host.toLowerCase()))
  if (!allowed.has(url.hostname.toLowerCase())) return null
  return trimmed
}
