import { connect as socketsConnect } from 'cloudflare:sockets'
import { resolveHostAddresses, resolveVerifiedAddresses } from './gateway.js'
import { MAX_REMOTE_BYTES, parseIpv6, validateRemoteUrl } from './remote.js'
import type { Node } from './schema.js'

// Proxy egress for subscription fetches. Only plain proxy protocols that a
// Worker can speak over cloudflare:sockets are supported; anything else is
// rejected instead of being silently tunneled. http targets stay plaintext
// through the tunnel; https targets upgrade the tunnel to end-to-end TLS via
// socket.startTls(), which validates the certificate chain and hostname
// against expectedServerHostname and fails closed on mismatch.
export const PROXY_EGRESS_PROTOCOLS: ReadonlySet<string> = new Set(['http', 'https', 'socks5'])
export const PROXY_EGRESS_TIMEOUT_MS = 12_000
export const MAX_PROXY_HEAD_BYTES = 64 * 1024
// F05: bounds for the chunked-transfer parser — chunk header lines, the
// trailer section, and the socket read buffer are all capped.
export const MAX_CHUNK_LINE_BYTES = 8 * 1024
export const MAX_CHUNK_TRAILER_BYTES = 64 * 1024
// Bound the per-sync scan when matching the triggering client address to nodes.
export const MAX_USER_EGRESS_CANDIDATES = 25

export function isProxyEgressNode(node: Pick<Node, 'protocol'>): boolean {
  return PROXY_EGRESS_PROTOCOLS.has(node.protocol)
}

export type EgressSocket = {
  readable: ReadableStream<Uint8Array>
  writable: WritableStream<Uint8Array>
  closed: Promise<unknown>
  close: () => Promise<void>
  // Present on sockets created with secureTransport: 'starttls'; upgrades the
  // plaintext tunnel to TLS toward the final target host.
  startTls?: (options: { expectedServerHostname?: string }) => EgressSocket
}

export type EgressConnect = (
  address: { hostname: string; port: number },
  options: { secureTransport: string; allowHalfOpen: boolean },
) => EgressSocket

export type ProxyEgressOptions = {
  fetcher?: typeof fetch
  connect?: EgressConnect
  timeoutMs?: number
  maxBytes?: number
}

const defaultConnect: EgressConnect = (address, options) =>
  socketsConnect(address, options) as unknown as EgressSocket

const scrubbedHeader = /^(?:host|connection|content-length|transfer-encoding|cookie|set-cookie|accept-encoding|forwarded|x-forwarded-.*|proxy-.*|cf-.*)$/iu

function proxyCredentials(node: Node): { username?: string; password?: string } {
  const credentials = node.credentials
  const username = typeof credentials.username === 'string' ? credentials.username : undefined
  const password = typeof credentials.password === 'string' ? credentials.password : undefined
  return { username, password }
}

function authorizationHeader(node: Node): string | null {
  const { username, password } = proxyCredentials(node)
  if (username === undefined) return null
  const encoder = new TextEncoder()
  const token = btoa(String.fromCharCode(...encoder.encode(`${username}:${password ?? ''}`)))
  return `Basic ${token}`
}

function isIpLiteral(host: string): boolean {
  return host.includes(':') || /^\d{1,3}(?:\.\d{1,3}){3}$/u.test(host)
}

function assertProxyServerAllowed(node: Node): void {
  const host = node.server.replace(/^\[|\]$/gu, '')
  if (!isIpLiteral(host)) return
  if (host.includes(':')) {
    const words = parseIpv6(host)
    if (words && (words.every(word => word === 0) || (words[0] & 0xfe00) === 0xfc00 || (words[0] & 0xffc0) === 0xfe80)) {
      throw new Error('Proxy node address is reserved')
    }
    return
  }
  const octets = host.split('.').map(Number)
  if (octets.length !== 4 || octets.some(octet => !Number.isInteger(octet) || octet < 0 || octet > 255)) return
  const [first, second] = octets
  if (first === 0 || first === 10 || first === 127 || first >= 224) throw new Error('Proxy node address is reserved')
  if (first === 172 && second >= 16 && second <= 31) throw new Error('Proxy node address is reserved')
  if (first === 192 && second === 168) throw new Error('Proxy node address is reserved')
  if (first === 169 && second === 254) throw new Error('Proxy node address is reserved')
  if (first === 100 && second >= 64 && second <= 127) throw new Error('Proxy node address is reserved')
}

function withAbort<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new Error('aborted'))
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
    void pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

// Buffered reader over a socket stream: readExactly consumes exactly count
// bytes and keeps any overflow for the next read. The buffer is bounded
// (security fix F05): a peer cannot make the Worker accumulate unbounded
// memory by streaming without the parser consuming it.
class SocketReader {
  private buffered = new Uint8Array(0)
  private reader: ReadableStreamDefaultReader<Uint8Array>
  private signal: AbortSignal
  private maxBuffered: number

  constructor(reader: ReadableStreamDefaultReader<Uint8Array>, signal: AbortSignal, maxBuffered: number) {
    this.reader = reader
    this.signal = signal
    this.maxBuffered = maxBuffered
  }

  async fill(): Promise<boolean> {
    const part = await withAbort(this.reader.read(), this.signal)
    if (part.done) return false
    if (this.buffered.byteLength + part.value.byteLength > this.maxBuffered) {
      throw new Error('Proxy response buffer limit exceeded')
    }
    const next = new Uint8Array(this.buffered.byteLength + part.value.byteLength)
    next.set(this.buffered, 0)
    next.set(part.value, this.buffered.byteLength)
    this.buffered = next
    return true
  }

  async readExactly(count: number): Promise<Uint8Array> {
    while (this.buffered.byteLength < count) {
      if (!await this.fill()) throw new Error('Proxy connection closed early')
    }
    const out = this.buffered.subarray(0, count)
    this.buffered = this.buffered.subarray(count)
    return out
  }

  peek(): Uint8Array {
    return this.buffered
  }

  release(): void {
    this.reader.releaseLock()
  }

  consume(count: number): Uint8Array {
    const out = this.buffered.subarray(0, count)
    this.buffered = this.buffered.subarray(count)
    return out
  }
}

function targetPort(url: URL): number {
  if (url.port !== '') return Number(url.port)
  return url.protocol === 'https:' ? 443 : 80
}

// F04: the tunnel target is pinned to an address from the DoH-verified set
// instead of letting the proxy re-resolve the hostname. TLS SNI, certificate
// validation and the HTTP Host header still use the original hostname, so
// virtual hosting and end-to-end TLS are unaffected.
type PinnedTarget = { atyp: 0x01 | 0x03 | 0x04; address: string; bytes: Uint8Array }

function ipv6Bytes(address: string): Uint8Array {
  const words = parseIpv6(address)
  if (!words) throw new Error('Invalid IPv6 address')
  const bytes = new Uint8Array(16)
  words.forEach((word, index) => { bytes[index * 2] = word >> 8; bytes[index * 2 + 1] = word & 0xff })
  return bytes
}

function pinTarget(hostname: string, addresses: readonly string[]): PinnedTarget {
  const host = hostname.replace(/^\[|\]$/gu, '')
  const asIp = normalizeAddress(host)
  if (asIp) {
    if (asIp.includes(':')) return { atyp: 0x04, address: asIp, bytes: ipv6Bytes(asIp) }
    return { atyp: 0x01, address: asIp, bytes: new Uint8Array(asIp.split('.').map(Number)) }
  }
  const ipv4 = addresses.find(address => !address.includes(':'))
  if (ipv4) return { atyp: 0x01, address: ipv4, bytes: new Uint8Array(ipv4.split('.').map(Number)) }
  const ipv6 = addresses.find(address => address.includes(':'))
  if (ipv6) return { atyp: 0x04, address: ipv6, bytes: ipv6Bytes(ipv6) }
  const hostBytes = new TextEncoder().encode(host)
  if (hostBytes.byteLength > 255) throw new Error('Target host too long')
  return { atyp: 0x03, address: host, bytes: hostBytes }
}

async function socks5Handshake(
  reader: SocketReader,
  writer: WritableStreamDefaultWriter<Uint8Array>,
  node: Node,
  url: URL,
  signal: AbortSignal,
  pinned: PinnedTarget,
): Promise<void> {
  const { username, password } = proxyCredentials(node)
  const auth = username !== undefined
  await withAbort(writer.write(new Uint8Array([0x05, 0x01, auth ? 0x02 : 0x00])), signal)
  const method = await reader.readExactly(2)
  if (method[0] !== 0x05) throw new Error('SOCKS5 handshake failed')
  if (method[1] === 0xff) throw new Error('SOCKS5 auth not accepted')
  if (method[1] === 0x02) {
    if (!auth) throw new Error('SOCKS5 server requires auth')
    const user = new TextEncoder().encode(username ?? '')
    const pass = new TextEncoder().encode(password ?? '')
    const authRequest = new Uint8Array(3 + user.byteLength + pass.byteLength)
    authRequest[0] = 0x01
    authRequest[1] = user.byteLength
    authRequest.set(user, 2)
    authRequest[2 + user.byteLength] = pass.byteLength
    authRequest.set(pass, 3 + user.byteLength)
    await withAbort(writer.write(authRequest), signal)
    const authReply = await reader.readExactly(2)
    if (authReply[1] !== 0x00) throw new Error('SOCKS5 auth rejected')
  } else if (auth) {
    throw new Error('SOCKS5 server does not offer username auth')
  }
  const port = targetPort(url)
  const request = new Uint8Array(4 + (pinned.atyp === 0x03 ? 1 + pinned.bytes.byteLength : pinned.bytes.byteLength) + 2)
  request[0] = 0x05
  request[1] = 0x01
  request[2] = 0x00
  request[3] = pinned.atyp
  let offset = 4
  if (pinned.atyp === 0x03) {
    request[offset] = pinned.bytes.byteLength
    offset += 1
  }
  request.set(pinned.bytes, offset)
  offset += pinned.bytes.byteLength
  request[offset] = port >> 8
  request[offset + 1] = port & 0xff
  await withAbort(writer.write(request), signal)
  const reply = await reader.readExactly(4)
  if (reply[0] !== 0x05 || reply[1] !== 0x00) throw new Error('SOCKS5 connect failed')
  const addressLength = reply[3] === 0x01 ? 4 : reply[3] === 0x03 ? (await reader.readExactly(1))[0] : reply[3] === 0x04 ? 16 : -1
  if (addressLength === -1) throw new Error('SOCKS5 reply malformed')
  await reader.readExactly(addressLength + 2)
}

function requestHead(node: Node, url: URL, requestHeaders: Headers, absoluteForm: boolean, proxyAuth: boolean): Uint8Array {
  const headers = new Headers(requestHeaders)
  for (const name of [...headers.keys()]) {
    if (scrubbedHeader.test(name)) headers.delete(name)
  }
  headers.set('host', url.host)
  headers.set('accept-encoding', 'identity')
  headers.set('connection', 'close')
  if (proxyAuth) {
    const authorization = authorizationHeader(node)
    if (authorization) headers.set('proxy-authorization', authorization)
  }
  const target = absoluteForm ? url.href : `${url.pathname}${url.search}`
  const lines = [`GET ${target} HTTP/1.1`]
  for (const [name, value] of headers) lines.push(`${name}: ${value}`)
  return new TextEncoder().encode(`${lines.join('\r\n')}\r\n\r\n`)
}

async function readHttpResponse(
  reader: SocketReader,
  maxBytes: number,
): Promise<Response> {
  const decoder = new TextDecoder()
  let headEnd = -1
  while (headEnd < 0) {
    if (reader.peek().byteLength > MAX_PROXY_HEAD_BYTES + maxBytes) throw new Error('Response too large')
    const buffered = reader.peek()
    for (let i = 0; i + 3 < buffered.byteLength; i++) {
      if (buffered[i] === 0x0d && buffered[i + 1] === 0x0a && buffered[i + 2] === 0x0d && buffered[i + 3] === 0x0a) {
        headEnd = i
        break
      }
    }
    if (headEnd >= 0) break
    if (!await reader.fill()) throw new Error('Proxy closed before response head')
  }
  const head = decoder.decode(reader.consume(headEnd))
  reader.consume(4) // CRLFCRLF
  const lines = head.split('\r\n')
  const statusMatch = /^HTTP\/\d(?:\.\d)?\s+(\d{3})/i.exec(lines[0] ?? '')
  if (!statusMatch) throw new Error('Invalid proxy response status line')
  const status = Number(statusMatch[1])
  const headers = new Headers()
  for (const line of lines.slice(1)) {
    const separator = line.indexOf(':')
    if (separator <= 0) continue
    headers.append(line.slice(0, separator).trim().toLowerCase(), line.slice(separator + 1).trim())
  }
  const transferEncoding = (headers.get('transfer-encoding') ?? '').toLowerCase()
  const contentLength = headers.get('content-length')
  let body: Uint8Array
  if (transferEncoding.includes('chunked')) {
    const chunks: Uint8Array[] = []
    let size = 0
    for (;;) {
      const line = await readChunkLine(reader, decoder)
      // F05: strict hex parse, and the remaining body budget is checked
      // BEFORE the chunk bytes are read, so an oversized chunk is rejected
      // without allocating or buffering it.
      const hex = line.split(';')[0].trim()
      if (!/^[0-9a-fA-F]{1,16}$/u.test(hex)) throw new Error('Invalid chunk size')
      const chunkSize = Number.parseInt(hex, 16)
      if (chunkSize === 0) {
        await readChunkTrailer(reader, decoder)
        break
      }
      if (size + chunkSize > maxBytes) throw new Error('Body too large')
      const chunk = await reader.readExactly(chunkSize)
      const crlf = await reader.readExactly(2) // CRLF after the chunk
      if (crlf[0] !== 0x0d || crlf[1] !== 0x0a) throw new Error('Invalid chunk terminator')
      size += chunk.byteLength
      chunks.push(chunk)
    }
    body = concatBytes(chunks)
  } else if (contentLength !== null) {
    const length = Number(contentLength)
    if (!Number.isFinite(length) || length < 0) throw new Error('Invalid content length')
    if (length > maxBytes) throw new Error('Body too large')
    body = await reader.readExactly(length)
  } else {
    // Read until EOF (Connection: close).
    const chunks: Uint8Array[] = [reader.consume(reader.peek().byteLength)]
    let size = chunks[0].byteLength
    if (size > maxBytes) throw new Error('Body too large')
    while (await reader.fill()) {
      const chunk = reader.consume(reader.peek().byteLength)
      size += chunk.byteLength
      if (size > maxBytes) throw new Error('Body too large')
      chunks.push(chunk)
    }
    body = concatBytes(chunks)
  }
  const responseHeaders = new Headers()
  for (const name of ['location', 'etag', 'last-modified', 'content-type']) {
    const value = headers.get(name)
    if (value !== null) responseHeaders.set(name, value)
  }
  return new Response(body, { status, headers: responseHeaders })
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const size = chunks.reduce((total, chunk) => total + chunk.byteLength, 0)
  const merged = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return merged
}

// F05: chunk header lines are length-capped so a peer cannot stream an
// endless "line" to grow the buffer.
async function readChunkLine(reader: SocketReader, decoder: TextDecoder): Promise<string> {
  for (;;) {
    const text = decoder.decode(reader.peek())
    const lineEnd = text.indexOf('\r\n')
    if (lineEnd >= 0) {
      if (lineEnd > MAX_CHUNK_LINE_BYTES) throw new Error('Chunk line too long')
      const line = text.slice(0, lineEnd)
      reader.consume(lineEnd + 2)
      return line
    }
    if (reader.peek().byteLength > MAX_CHUNK_LINE_BYTES) throw new Error('Chunk line too long')
    if (!await reader.fill()) throw new Error('Proxy closed inside chunked body')
  }
}

// F05: trailer fields after the last chunk are consumed with a byte cap.
async function readChunkTrailer(reader: SocketReader, decoder: TextDecoder): Promise<void> {
  let total = 0
  for (;;) {
    const line = await readChunkLine(reader, decoder)
    total += line.length + 2
    if (total > MAX_CHUNK_TRAILER_BYTES) throw new Error('Chunk trailer too large')
    if (line === '') return
  }
}

// Establish an HTTP CONNECT tunnel through a plain http proxy. The reply head
// is bounded; anything the proxy sends past the head before the TLS upgrade is
// treated as protocol corruption and fails closed.
async function connectHandshake(
  reader: SocketReader,
  writer: WritableStreamDefaultWriter<Uint8Array>,
  node: Node,
  url: URL,
  signal: AbortSignal,
  pinned: PinnedTarget,
): Promise<void> {
  // F04: CONNECT to the pinned verified address; the original hostname
  // still travels in TLS SNI / the HTTP Host header.
  const host = pinned.address
  const port = targetPort(url)
  const lines = [`CONNECT ${host}:${port} HTTP/1.1`, `host: ${host}:${port}`]
  const authorization = authorizationHeader(node)
  if (authorization) lines.push(`proxy-authorization: ${authorization}`)
  await withAbort(writer.write(new TextEncoder().encode(`${lines.join('\r\n')}\r\n\r\n`)), signal)
  let headEnd = -1
  while (headEnd < 0) {
    const buffered = reader.peek()
    for (let i = 0; i + 3 < buffered.byteLength; i++) {
      if (buffered[i] === 0x0d && buffered[i + 1] === 0x0a && buffered[i + 2] === 0x0d && buffered[i + 3] === 0x0a) {
        headEnd = i
        break
      }
    }
    if (headEnd >= 0) break
    if (buffered.byteLength > MAX_PROXY_HEAD_BYTES) throw new Error('Proxy response head too large')
    if (!await reader.fill()) throw new Error('Proxy closed before response head')
  }
  const statusLine = new TextDecoder().decode(reader.consume(headEnd)).split('\r\n')[0] ?? ''
  reader.consume(4) // CRLFCRLF
  const statusMatch = /^HTTP\/\d(?:\.\d)?\s+(\d{3})/i.exec(statusLine)
  if (!statusMatch) throw new Error('Invalid proxy response status line')
  const status = Number(statusMatch[1])
  if (status < 200 || status >= 300) throw new Error('Proxy CONNECT failed')
}

async function exchangeThroughProxy(
  node: Node,
  url: URL,
  requestHeaders: Headers,
  options: Required<Pick<ProxyEgressOptions, 'connect' | 'maxBytes' | 'fetcher'>> & { signal: AbortSignal; targetAddresses: string[] },
): Promise<Response> {
  assertProxyServerAllowed(node)
  const secure = url.protocol === 'https:'
  // A TLS proxy node would need TLS inside TLS, which cloudflare:sockets
  // cannot do: startTls only upgrades a plaintext ('starttls') socket.
  if (secure && node.protocol === 'https') throw new Error('TLS-in-TLS proxy egress is unsupported')
  // F04: bind the proxy socket to an address from the DoH-verified set instead
  // of letting the runtime re-resolve the node hostname. A TLS ('https')
  // proxy node keeps the hostname because its own certificate is validated
  // against it; that residual boundary is documented in the report.
  let connectHost = node.server
  if (!isIpLiteral(node.server) && node.protocol !== 'https') {
    const addresses = await resolveVerifiedAddresses(node.server, options.fetcher, options.signal)
    if (addresses.length === 0) throw new Error('Proxy node has no verified public address')
    connectHost = addresses[0]
  }
  const socket = options.connect(
    { hostname: connectHost, port: node.port },
    {
      secureTransport: secure ? 'starttls' : node.protocol === 'https' ? 'on' : 'off',
      allowHalfOpen: false,
    },
  )
  const maxBuffered = options.maxBytes + MAX_PROXY_HEAD_BYTES + MAX_CHUNK_LINE_BYTES + MAX_CHUNK_TRAILER_BYTES
  // F04: pin the proxy-side connection to a DoH-verified address of the
  // target; the original hostname remains in TLS SNI and the Host header.
  const pinned = pinTarget(url.hostname, options.targetAddresses)
  let active = socket
  try {
    let socketReader = new SocketReader(socket.readable.getReader(), options.signal, maxBuffered)
    let writer = socket.writable.getWriter()
    try {
      if (node.protocol === 'socks5') {
        await socks5Handshake(socketReader, writer, node, url, options.signal, pinned)
      } else if (secure) {
        await connectHandshake(socketReader, writer, node, url, options.signal, pinned)
      }
      if (secure) {
        // TLS never has the server speak first, so any buffered bytes here are
        // proxy-injected and would be dropped by the upgrade: fail closed.
        if (socketReader.peek().byteLength > 0) throw new Error('Unexpected proxy data before TLS upgrade')
        socketReader.release()
        writer.releaseLock()
        if (typeof socket.startTls !== 'function') throw new Error('Proxy socket cannot upgrade to TLS')
        // End-to-end TLS to the target host; the runtime validates the
        // certificate chain and hostname against expectedServerHostname and
        // fails the handshake on mismatch. Redirects open a fresh tunnel and
        // repeat this upgrade per hop.
        active = socket.startTls({ expectedServerHostname: url.hostname.replace(/^\[|\]$/gu, '') })
        socketReader = new SocketReader(active.readable.getReader(), options.signal, maxBuffered)
        writer = active.writable.getWriter()
      }
      // Proxy credentials never ride the tunneled https request: SOCKS5
      // carries them in its handshake and CONNECT already sent its own.
      await withAbort(writer.write(requestHead(node, url, requestHeaders, node.protocol !== 'socks5' && !secure, !secure)), options.signal)
      return await readHttpResponse(socketReader, options.maxBytes)
    } finally {
      writer.releaseLock()
      socketReader.release()
    }
  } finally {
    await active.close().catch(() => {})
    if (active !== socket) await socket.close().catch(() => {})
  }
}

// A Fetcher that tunnels a single http or https target through the given proxy
// node. https targets upgrade the tunnel to end-to-end TLS with certificate
// validation. Redirects are returned unfollowed so the caller revalidates
// every hop; any failure is fail-closed and there is deliberately no internal
// retry loop.
export function createProxyEgressFetcher(node: Node, options: ProxyEgressOptions = {}): Fetcher {
  if (!isProxyEgressNode(node)) throw new Error('Unsupported proxy egress protocol')
  const fetcher = options.fetcher ?? fetch
  const connectFn = options.connect ?? defaultConnect
  const timeoutMs = options.timeoutMs ?? PROXY_EGRESS_TIMEOUT_MS
  const maxBytes = options.maxBytes ?? MAX_REMOTE_BYTES
  return {
    async fetch(input: RequestInfo | URL): Promise<Response> {
      const request = input instanceof Request ? input : new Request(input)
      let url: URL
      try {
        url = validateRemoteUrl(request.url, { allowHttp: true })
      } catch {
        return new Response('Invalid proxy target', { status: 400 })
      }
      if (request.method !== 'GET') return new Response('Method not allowed', { status: 405 })
      const controller = new AbortController()
      const signal = AbortSignal.any([request.signal, controller.signal])
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      try {
        // Same per-hop DoH validation as the direct gateway path; the
        // verified address set also pins the proxy-side connection (F04).
        const targetAddresses = await resolveVerifiedAddresses(url.hostname, fetcher, signal)
        return await exchangeThroughProxy(node, url, request.headers, { connect: connectFn, fetcher, maxBytes, signal, targetAddresses })
      } catch {
        return new Response('Proxy egress fetch failed', { status: 502 })
      } finally {
        clearTimeout(timer)
        controller.abort()
      }
    },
  } as Fetcher
}

function normalizeAddress(value: string): string | null {
  const host = value.trim().replace(/^\[|\]$/gu, '').toLowerCase()
  if (host.includes(':')) {
    const words = parseIpv6(host)
    return words ? words.map(word => word.toString(16)).join(':') : null
  }
  return /^\d{1,3}(?:\.\d{1,3}){3}$/u.test(host) ? host : null
}

// "User actual access node": the egress node whose server address matches the
// triggering request's client address (the egress IP seen when the triggering
// user reaches the panel through that node). Exactly one match is required;
// anything else fails closed.
export async function resolveUserEgressNode(
  nodes: readonly Node[],
  clientIp: string | undefined,
  fetcher: typeof fetch,
  signal: AbortSignal,
): Promise<Node | undefined> {
  const wanted = clientIp ? normalizeAddress(clientIp) : null
  if (!wanted) return undefined
  const candidates = nodes
    .filter(node => node.enabled && isProxyEgressNode(node))
    .slice(0, MAX_USER_EGRESS_CANDIDATES)
  const matches: Node[] = []
  for (const node of candidates) {
    if (isIpLiteral(node.server)) {
      if (normalizeAddress(node.server) === wanted) matches.push(node)
      continue
    }
    try {
      const addresses = await resolveHostAddresses(node.server, fetcher, signal)
      for (const address of addresses) {
        if (normalizeAddress(address) === wanted) {
          matches.push(node)
          break
        }
      }
    } catch {
      // Unresolvable candidate is skipped, never selected.
    }
  }
  return matches.length === 1 ? matches[0] : undefined
}
