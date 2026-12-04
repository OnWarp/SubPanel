// Active probes must not reach loopback, private, link-local, reserved, or
// cloud metadata addresses. Workers fetch re-resolves the hostname, so a
// public answer is still not safe to connect to. Callers record the decision
// and use the domain-side challenge instead of opening a socket.

const TXT_NAME = /^_subpanel-challenge\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u

export type ProbeReason = 'SSRF_BLOCKED' | 'UNRESOLVED' | 'PROBE_UNSAFE'

export function isIpAddress(value: string): boolean {
  return parseV4(value) !== null || expandV6(value) !== null
}

export function isBlockedAddress(input: string): boolean {
  const value = input.trim().toLowerCase().replace(/^\[|\]$/gu, '')
  if (!value) return true
  const mapped = value.startsWith('::ffff:') ? value.slice('::ffff:'.length) : ''
  const v4 = parseV4(mapped || value)
  if (v4) return isBlockedV4(v4)
  if (value.includes(':')) return isBlockedV6(value)
  return true
}

export function assessResolution(addresses: readonly string[]): { ok: true } | { ok: false; reason: 'SSRF_BLOCKED' | 'UNRESOLVED' } {
  if (addresses.length === 0) return { ok: false, reason: 'UNRESOLVED' }
  if (addresses.some((address) => isBlockedAddress(address))) return { ok: false, reason: 'SSRF_BLOCKED' }
  return { ok: true }
}

// A public resolution is still not enough: the runtime resolves again when it
// connects, which is the DNS rebinding window. Production code must not fetch.
export async function runActiveProbe(input: {
  hostname: string
  addresses: readonly string[]
  fetchImpl?: typeof fetch
}): Promise<{ ok: false; reason: ProbeReason }> {
  const decision = assessResolution(input.addresses)
  if (!decision.ok) return decision
  void input.hostname
  void input.fetchImpl
  return { ok: false, reason: 'PROBE_UNSAFE' }
}

export function assertFixedResolverName(name: string): void {
  if (!TXT_NAME.test(name) || name.includes('..')) {
    throw new Error('Refusing to resolve an unexpected DNS name')
  }
}

const MAX_PROBE = 4
let probeInFlight = 0

export async function withProbeSlot<T>(run: () => Promise<T>): Promise<T> {
  if (probeInFlight >= MAX_PROBE) {
    const error = new Error('PROBE_BUSY')
    error.name = 'ProbeBusyError'
    throw error
  }
  probeInFlight += 1
  try {
    return await run()
  } finally {
    probeInFlight -= 1
  }
}

export function buildSafeProbeInit(): RequestInit {
  // No Cookie or Authorization header. Workers fetch does not attach the
  // admin session unless the caller sets one.
  return {
    method: 'GET',
    redirect: 'error',
    headers: { accept: 'application/dns-json' },
    signal: AbortSignal.timeout(3_000),
  }
}

function parseV4(value: string): number[] | null {
  const parts = value.split('.')
  if (parts.length !== 4) return null
  const octets = parts.map((part) => (/^(?:0|[1-9]\d{0,2})$/u.test(part) ? Number(part) : Number.NaN))
  if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) return null
  return octets
}

function isBlockedV4(octets: number[]): boolean {
  const [a, b, c, d] = octets
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  if (a === 198 && b === 51 && c === 100) return true
  if (a === 203 && b === 0 && c === 113) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a >= 224) return true
  if (a === 255 && b === 255 && c === 255 && d === 255) return true
  return false
}

function isBlockedV6(value: string): boolean {
  const expanded = expandV6(value)
  if (!expanded) return true
  if (expanded === '0000:0000:0000:0000:0000:0000:0000:0000') return true
  if (expanded === '0000:0000:0000:0000:0000:0000:0000:0001') return true
  const first = Number.parseInt(expanded.slice(0, 4), 16)
  if ((first & 0xfe00) === 0xfc00) return true
  if ((first & 0xffc0) === 0xfe80) return true
  if ((first & 0xff00) === 0xff00) return true
  if (expanded.startsWith('2001:0db8')) return true
  if (expanded.startsWith('0000:0000:0000:0000:0000:ffff:')) {
    const tail = expanded.slice(-9).replace(':', '')
    const packed = Number.parseInt(tail, 16)
    return isBlockedV4([(packed >>> 24) & 255, (packed >>> 16) & 255, (packed >>> 8) & 255, packed & 255])
  }
  return false
}

function expandV6(value: string): string | null {
  if (!value.includes(':') || value.includes(':::')) return null
  const zone = value.indexOf('%')
  const clean = (zone === -1 ? value : value.slice(0, zone)).toLowerCase()
  if (clean.includes('.')) return null
  const halves = clean.split('::')
  if (halves.length > 2) return null
  const left = halves[0] ? halves[0].split(':') : []
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  if ([...left, ...right].some((part) => !/^[0-9a-f]{1,4}$/u.test(part))) return null
  const missing = 8 - left.length - right.length
  if (halves.length === 1 && missing !== 0) return null
  if (halves.length === 2 && missing < 1) return null
  const parts = [...left, ...Array.from({ length: Math.max(missing, 0) }, () => '0'), ...right]
  if (parts.length !== 8) return null
  return parts.map((part) => part.padStart(4, '0')).join(':')
}
