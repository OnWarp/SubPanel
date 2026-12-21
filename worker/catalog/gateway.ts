import {
  isReservedIpv4, MAX_REMOTE_BYTES, parseIpv6, validateRemoteUrl,
} from './remote.js'

const allowedLiteralOrigin = 'https://45.202.241.61'
const DNS_ENDPOINT = 'https://cloudflare-dns.com/dns-query'
const MAX_ALIASES = 8
const MAX_DNS_BYTES = 64 * 1024
const TIMEOUT_MS = 12_000

export function dnsName(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Invalid DNS name')
  const name = value.toLowerCase().replace(/\.$/u, '')
  if (name.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(name)) {
    throw new Error('Invalid DNS name')
  }
  validateRemoteUrl(`https://${name}`)
  return name
}

function isPublicAddress(type: number, address: string): boolean {
  if (type === 1) {
    const octets = address.split('.')
    return octets.length === 4
      && octets.every(part => /^(?:0|[1-9]\d{0,2})$/u.test(part) && Number(part) <= 255)
      && !isReservedIpv4(address)
  }

  const words = parseIpv6(address)
  if (!words || (words[0] & 0xe000) !== 0x2000) return false
  const [first, second] = words
  // Exclude protocol assignments, documentation and deprecated transition prefixes.
  return !(first === 0x2001 && (second < 0x0200 || second === 0x0db8))
    && first !== 0x2002
    && !(first === 0x3fff && second < 0x1000)
}

async function boundedBody(response: Response, limit: number, signal: AbortSignal): Promise<Blob | null> {
  if (!response.body) return null
  const reader = response.body.getReader()
  const chunks: Uint8Array<ArrayBuffer>[] = []
  let size = 0
  let done = false
  const abort = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', abort, { once: true })
  try {
    if (Number(response.headers.get('content-length')) > limit) throw new Error('Body too large')
    while (true) {
      signal.throwIfAborted()
      const part = await reader.read()
      signal.throwIfAborted()
      if (part.done) {
        done = true
        return new Blob(chunks)
      }
      size += part.value.byteLength
      if (size > limit) throw new Error('Body too large')
      chunks.push(new Uint8Array(part.value))
    }
  } finally {
    signal.removeEventListener('abort', abort)
    if (!done) abort()
  }
}

type DnsRecord = { name: string; type: number; data: string }

async function queryDns(name: string, type: 'A' | 'AAAA', fetcher: typeof fetch, signal: AbortSignal) {
  const url = new URL(DNS_ENDPOINT)
  url.search = new URLSearchParams({ name, type }).toString()
  const response = await fetcher(url, {
    headers: { accept: 'application/dns-json' },
    redirect: 'manual',
    cache: 'no-store',
    signal,
  })
  if (!response.ok) {
    void response.body?.cancel().catch(() => {})
    throw new Error('DNS query failed')
  }
  const body = await boundedBody(response, MAX_DNS_BYTES, signal)
  const result = JSON.parse(await body?.text() ?? '') as { Status?: number; TC?: boolean; Answer?: DnsRecord[] }
  if (result.Status !== 0 || result.TC || (result.Answer !== undefined && !Array.isArray(result.Answer))) {
    throw new Error('DNS query failed')
  }
  return result.Answer ?? []
}

export async function verifyPublicDns(hostname: string, fetcher: typeof fetch, signal: AbortSignal) {
  await resolveVerifiedAddresses(hostname, fetcher, signal)
}

// Same CNAME-chasing validation as verifyPublicDns, but returns the verified
// public address set of the final name. Security fix F04: callers that open
// a raw socket bind the connection to one of these addresses instead of
// letting the runtime re-resolve the hostname independently.
export async function resolveVerifiedAddresses(hostname: string, fetcher: typeof fetch, signal: AbortSignal): Promise<string[]> {
  let name = dnsName(hostname)
  const seen = new Set<string>()
  for (let depth = 0; depth <= MAX_ALIASES; depth++) {
    if (seen.has(name)) throw new Error('DNS alias loop')
    seen.add(name)
    const answers = await Promise.all([
      queryDns(name, 'A', fetcher, signal),
      queryDns(name, 'AAAA', fetcher, signal),
    ])
    const aliases = new Set<string>()
    const addresses: string[] = []
    for (const record of answers.flat()) {
      if (record.type === 1 || record.type === 28) {
        if (typeof record.data !== 'string' || !isPublicAddress(record.type, record.data)) {
          throw new Error('DNS address blocked')
        }
        if (dnsName(record.name) === name) addresses.push(record.data.toLowerCase())
      } else if (record.type === 5 && dnsName(record.name) === name) {
        aliases.add(dnsName(record.data))
      }
    }
    if (aliases.size > 1 || (aliases.size && addresses.length)) throw new Error('Conflicting DNS answers')
    if (!aliases.size && addresses.length) return [...new Set(addresses)]
    const [alias] = aliases
    if (!alias) throw new Error('DNS address missing')
    name = alias
  }
  throw new Error('DNS alias limit exceeded')
}

// Best-effort address set for egress-node matching; never used to authorize a fetch.
export async function resolveHostAddresses(hostname: string, fetcher: typeof fetch, signal: AbortSignal): Promise<Set<string>> {
  const name = dnsName(hostname)
  const answers = await Promise.all([
    queryDns(name, 'A', fetcher, signal).catch(() => [] as DnsRecord[]),
    queryDns(name, 'AAAA', fetcher, signal).catch(() => [] as DnsRecord[]),
  ])
  const addresses = new Set<string>()
  for (const record of answers.flat()) {
    if ((record.type === 1 || record.type === 28) && typeof record.data === 'string') addresses.add(record.data.toLowerCase())
  }
  return addresses
}

const redirectStatuses = new Set([301, 302, 303, 307, 308])

export async function fetchThroughGateway(request: Request, fetcher: typeof fetch = fetch, timeoutMs = TIMEOUT_MS): Promise<Response> {
  let url: URL
  try {
    url = validateRemoteUrl(request.url)
    if (url.origin !== allowedLiteralOrigin) dnsName(url.hostname)
  } catch {
    return new Response('Invalid gateway target', { status: 400 })
  }
  if (request.method !== 'GET') return new Response('Method not allowed', { status: 405 })

  const controller = new AbortController()
  const signal = AbortSignal.any([request.signal, controller.signal])
  let timer: ReturnType<typeof setTimeout> | null = null
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(new Error('Gateway deadline exceeded'))
    }, timeoutMs)
  })
  try {
    return await Promise.race([timeout, (async () => {
      // F04: resolve through DoH first and pin the connection to a verified
      // address via cf.resolveOverride, keeping the URL hostname for TLS SNI,
      // Host and certificate validation. Platform boundary: Workers ignores
      // resolveOverride for hosts outside the request's own zone, so for
      // arbitrary third-party origins the runtime may still re-resolve; that
      // residual is documented and is why proxy-egress sockets bind instead.
      const addresses = url.origin === allowedLiteralOrigin
        ? []
        : await resolveVerifiedAddresses(url.hostname, fetcher, signal)
      signal.throwIfAborted()
      const headers = new Headers(request.headers)
      for (const name of [...headers.keys()]) {
        if (/^(?:host|connection|content-length|transfer-encoding|cookie|set-cookie|accept-encoding|forwarded|x-forwarded-.*|proxy-.*|cf-.*)$/iu.test(name)) {
          headers.delete(name)
        }
      }
      headers.set('accept-encoding', 'identity')
      const upstream = await fetcher(url, {
        headers, redirect: 'manual', cache: 'no-store', signal,
        ...(addresses.length && { cf: { resolveOverride: addresses[0] } }),
      })
      const responseHeaders = new Headers()
      for (const name of ['location', 'etag', 'last-modified', 'content-type']) {
        const value = upstream.headers.get(name)
        if (value !== null) responseHeaders.set(name, value)
      }
      if (redirectStatuses.has(upstream.status) || !upstream.ok) {
        void upstream.body?.cancel().catch(() => {})
        return new Response(null, { status: upstream.status, headers: responseHeaders })
      }
      const encoding = upstream.headers.get('content-encoding')
      if (encoding && encoding.toLowerCase() !== 'identity') {
        void upstream.body?.cancel().catch(() => {})
        throw new Error('Unexpected content encoding')
      }
      const body = await boundedBody(upstream, MAX_REMOTE_BYTES, signal)
      return new Response(body, { status: upstream.status, headers: responseHeaders })
    })()])
  } catch {
    return new Response('Gateway upstream validation or fetch failed', { status: 502 })
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
}

// In-process replacement for the former REMOTE_FETCH_GATEWAY service binding:
// same per-hop validation and fail-closed behavior, executed inside this Worker.
export function createGatewayFetcher(fetcher: typeof fetch = fetch, timeoutMs = TIMEOUT_MS): Fetcher {
  return {
    fetch: (input: RequestInfo | URL, init?: RequestInit) =>
      fetchThroughGateway(input instanceof Request ? input : new Request(input, init), fetcher, timeoutMs),
  } as Fetcher
}
