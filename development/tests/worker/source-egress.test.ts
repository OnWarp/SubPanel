import { env, exports } from 'cloudflare:workers'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchRemoteTextWithMetadata, RemoteFetchError } from '../../../worker/catalog/remote.js'
import {
  createProxyEgressFetcher, isProxyEgressNode, resolveUserEgressNode, type EgressConnect, type EgressSocket,
} from '../../../worker/catalog/proxy-egress.js'
import { sourceEgressSchema, sourceSchema, type Node } from '../../../worker/catalog/schema.js'
import { enableD1Modules, jsonRequest, login, resetData, setupAdmin, TEST_ORIGIN, withCookie } from './helpers'

const targetHost = 'proxy-target.example'
const target = `http://${targetHost}/feed`
const dnsRecord = (name: string, type: number, data: string) => ({ name, type, data })

function dnsFetcher(handler: (name: string, type: string) => Array<{ name: string; type: number; data: string }>) {
  return vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input))
    if (url.hostname === 'cloudflare-dns.com') {
      return Response.json({ Status: 0, Answer: handler(url.searchParams.get('name')!, url.searchParams.get('type')!) })
    }
    throw new Error('unexpected fetch')
  })
}

const publicDns = dnsFetcher((name, type) => {
  if (name === targetHost && type === 'A') return [dnsRecord(targetHost, 1, '93.184.216.34')]
  if (name === 'proxy.example.com' && type === 'A') return [dnsRecord('proxy.example.com', 1, '93.184.216.35')]
  return []
})

function concat(chunks: Uint8Array[]): Uint8Array {
  const size = chunks.reduce((total, chunk) => total + chunk.byteLength, 0)
  const merged = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return merged
}

type FakeSocket = { socket: EgressSocket; writtenText: () => string }
type FakeSocketApi = { enqueue: (chunk: Uint8Array) => void; close: () => void }

function fakeSocket(
  respond: (data: Uint8Array, api: FakeSocketApi) => void,
  startTls?: (options: { expectedServerHostname?: string }) => EgressSocket,
): FakeSocket {
  const chunks: Uint8Array[] = []
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const readable = new ReadableStream<Uint8Array>({ start(c) { controller = c } })
  const api: FakeSocketApi = {
    enqueue: (chunk) => controller.enqueue(chunk),
    close: () => { try { controller.close() } catch { /* already closed */ } },
  }
  const writable = new WritableStream<Uint8Array>({
    write(chunk) {
      chunks.push(chunk)
      respond(concat(chunks), api)
    },
  })
  const socket: EgressSocket = {
    readable,
    writable,
    closed: Promise.resolve(),
    close: async () => api.close(),
    ...(startTls ? { startTls } : {}),
  }
  return { socket, writtenText: () => new TextDecoder().decode(concat(chunks)) }
}

const httpHead = (body: string, extra = 'Content-Length: ' + new TextEncoder().encode(body).byteLength) =>
  new TextEncoder().encode(`HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n${extra}\r\n\r\n${body}`)

function proxyNode(overrides: Partial<Node> = {}): Node {
  return {
    id: 'node_1',
    protocol: 'http',
    displayName: 'Proxy node',
    server: 'proxy.example.com',
    port: 8080,
    credentials: { username: 'user', password: 'pass' },
    extensions: {},
    fingerprint: 'fp',
    sourceIds: [],
    rawVariants: [],
    enabled: true,
    retained: true,
    order: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  } as Node
}

const httpProxyConnect = (fake: FakeSocket): EgressConnect => () => fake.socket

describe('proxy egress fetcher constraints', () => {
  it('tunnels an http target through an http proxy with absolute-form request and auth', async () => {
    const fake = fakeSocket((data, api) => {
      if (new TextDecoder().decode(data).includes('\r\n\r\n')) api.enqueue(httpHead('proxied body'))
    })
    const fetcher = createProxyEgressFetcher(proxyNode(), { fetcher: publicDns, connect: httpProxyConnect(fake) })
    const response = await fetcher.fetch(new Request(target, { headers: { cookie: 'secret', authorization: 'Bearer x' } }))
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('proxied body')
    const sent = fake.writtenText()
    expect(sent).toContain(`GET ${target} HTTP/1.1`)
    expect(sent).toContain('proxy-authorization: Basic dXNlcjpwYXNz')
    expect(sent).toContain('accept-encoding: identity')
    expect(sent).toContain('connection: close')
    expect(sent).toContain('authorization: Bearer x')
    expect(sent).not.toContain('cookie')
  })

  it('speaks SOCKS5 with username auth and origin-form requests', async () => {
    // Cumulative write sizes: greeting 3, auth 2+4+1+4=11 (total 14), then the
    // F04-pinned connect request 4+4+2=10 bytes (total 24) carrying the verified
    // IPv4 target instead of the hostname.
    const fake = fakeSocket((data, api) => {
      const text = new TextDecoder().decode(data)
      if (data.byteLength === 3) { api.enqueue(new Uint8Array([0x05, 0x02])); return }
      if (data.byteLength === 14) { api.enqueue(new Uint8Array([0x01, 0x00])); return }
      if (data.byteLength === 24) { api.enqueue(new Uint8Array([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0])); return }
      if (text.includes('\r\n\r\n')) api.enqueue(httpHead('socks body'))
    })
    const fetcher = createProxyEgressFetcher(proxyNode({ protocol: 'socks5', credentials: { username: 'user', password: 'pass' } }),
      { fetcher: publicDns, connect: httpProxyConnect(fake) })
    const response = await fetcher.fetch(new Request(target))
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('socks body')
    expect(fake.writtenText()).toContain('GET /feed HTTP/1.1')
  })

  it('decodes chunked responses and preserves redirect locations unfollowed', async () => {
    const connect: EgressConnect = () => fakeSocket((data, api) => {
      const text = new TextDecoder().decode(data)
      if (!text.includes('\r\n\r\n')) return
      if (text.includes('/feed')) {
        api.enqueue(new TextEncoder().encode('HTTP/1.1 302 Found\r\nLocation: /next\r\nContent-Length: 0\r\n\r\n'))
      } else {
        api.enqueue(new TextEncoder().encode('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n0\r\n\r\n'))
      }
    }).socket
    const fetcher = createProxyEgressFetcher(proxyNode(), { fetcher: publicDns, connect })
    const redirect = await fetcher.fetch(new Request(target))
    expect(redirect.status).toBe(302)
    expect(redirect.headers.get('location')).toBe('/next')
    const next = await fetcher.fetch(new Request(`http://${targetHost}/next`))
    expect(await next.text()).toBe('hello')
  })

  it('enforces the response size cap with and without content-length', async () => {
    const big = fakeSocket((data, api) => {
      if (new TextDecoder().decode(data).includes('\r\n\r\n')) {
        api.enqueue(new TextEncoder().encode(`HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\n${'x'.repeat(100)}`))
      }
    })
    const capped = createProxyEgressFetcher(proxyNode(), { fetcher: publicDns, connect: httpProxyConnect(big), maxBytes: 16 })
    expect((await capped.fetch(new Request(target))).status).toBe(502)
    const streamed = fakeSocket((data, api) => {
      if (new TextDecoder().decode(data).includes('\r\n\r\n')) {
        api.enqueue(new TextEncoder().encode('HTTP/1.1 200 OK\r\n\r\n'))
        api.enqueue(new Uint8Array(64))
        api.close()
      }
    })
    const cappedStream = createProxyEgressFetcher(proxyNode(), { fetcher: publicDns, connect: httpProxyConnect(streamed), maxBytes: 16 })
    expect((await cappedStream.fetch(new Request(target))).status).toBe(502)
  })

  it('fails closed on timeout, non-GET methods, bad URLs, blocked DNS and reserved proxy IPs', async () => {
    const hanging: EgressConnect = () => ({
      readable: new ReadableStream({ start() {} }),
      writable: new WritableStream({ write() {} }),
      closed: Promise.resolve(),
      close: async () => {},
    })
    const timedOut = createProxyEgressFetcher(proxyNode(), { fetcher: publicDns, connect: hanging, timeoutMs: 5 })
    expect((await timedOut.fetch(new Request(target))).status).toBe(502)

    const ok = createProxyEgressFetcher(proxyNode(), { fetcher: publicDns, connect: httpProxyConnect(fakeSocket(() => {})) })
    expect((await ok.fetch(new Request(target, { method: 'POST' }))).status).toBe(405)
    expect((await ok.fetch(new Request('ftp://example.com/x'))).status).toBe(400)

    const blockedDns = dnsFetcher(() => [dnsRecord(targetHost, 1, '192.168.0.1')])
    const connectSpy = vi.fn(httpProxyConnect(fakeSocket(() => {})))
    const blocked = createProxyEgressFetcher(proxyNode(), { fetcher: blockedDns, connect: connectSpy })
    expect((await blocked.fetch(new Request(target))).status).toBe(502)
    expect(connectSpy).not.toHaveBeenCalled()

    const reservedProxy = createProxyEgressFetcher(proxyNode({ server: '127.0.0.1' }), { fetcher: publicDns, connect: connectSpy })
    expect((await reservedProxy.fetch(new Request(target))).status).toBe(502)
    expect(connectSpy).not.toHaveBeenCalled()
  })

  it('rejects unsupported proxy protocols at construction', () => {
    expect(isProxyEgressNode(proxyNode({ protocol: 'vmess' }))).toBe(false)
    expect(isProxyEgressNode(proxyNode({ protocol: 'socks5' }))).toBe(true)
    expect(() => createProxyEgressFetcher(proxyNode({ protocol: 'shadowsocks' }))).toThrow('Unsupported proxy egress protocol')
  })
})

describe('proxy egress https targets', () => {
  const httpsTarget = `https://${targetHost}/feed`
  const connectEstablished = 'HTTP/1.1 200 Connection established\r\n\r\n'

  const socks5Tunnel = (upgrade: (options: { expectedServerHostname?: string }) => EgressSocket) =>
    // Cumulative write sizes: greeting 3, auth 14, then the CONNECT request.
    fakeSocket((data, api) => {
      if (data.byteLength === 3) { api.enqueue(new Uint8Array([0x05, 0x02])); return }
      if (data.byteLength === 14) { api.enqueue(new Uint8Array([0x01, 0x00])); return }
      if (data.byteLength > 14) { api.enqueue(new Uint8Array([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0])) }
    }, upgrade)

  it('upgrades a SOCKS5 tunnel to TLS for https targets with certificate hostname validation', async () => {
    const tls = fakeSocket((data, api) => {
      if (new TextDecoder().decode(data).includes('\r\n\r\n')) api.enqueue(httpHead('encrypted body'))
    })
    const seenHostnames: Array<string | undefined> = []
    const fetcher = createProxyEgressFetcher(proxyNode({ protocol: 'socks5' }), {
      fetcher: publicDns,
      connect: () => socks5Tunnel((options) => {
        seenHostnames.push(options.expectedServerHostname)
        if (options.expectedServerHostname !== targetHost) throw new Error('certificate not valid for name')
        return tls.socket
      }).socket,
    })
    const response = await fetcher.fetch(new Request(httpsTarget))
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('encrypted body')
    expect(seenHostnames).toEqual([targetHost])
    const inner = tls.writtenText()
    expect(inner).toContain('GET /feed HTTP/1.1')
    expect(inner).toContain(`host: ${targetHost}`)
    // Proxy credentials stay in the SOCKS5 handshake, never on the tunneled request.
    expect(inner).not.toContain('proxy-authorization')
  })

  it('tunnels https through an http proxy via CONNECT with auth on the CONNECT only', async () => {
    const tls = fakeSocket((data, api) => {
      if (new TextDecoder().decode(data).includes('\r\n\r\n')) api.enqueue(httpHead('connect body'))
    })
    const fake = fakeSocket((data, api) => {
      if (new TextDecoder().decode(data).startsWith('CONNECT')) api.enqueue(new TextEncoder().encode(connectEstablished))
    }, () => tls.socket)
    const fetcher = createProxyEgressFetcher(proxyNode(), { fetcher: publicDns, connect: () => fake.socket })
    const response = await fetcher.fetch(new Request(httpsTarget))
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('connect body')
    const sent = fake.writtenText()
    // F04: CONNECT goes to the DoH-verified address, not the re-resolvable hostname.
    expect(sent).toContain('CONNECT 93.184.216.34:443 HTTP/1.1')
    expect(sent).not.toContain(`CONNECT ${targetHost}:443`)
    expect(sent).toContain('proxy-authorization: Basic dXNlcjpwYXNz')
    const inner = tls.writtenText()
    expect(inner).toContain('GET /feed HTTP/1.1')
    expect(inner).not.toContain('proxy-authorization')
  })

  it('fails closed when the certificate does not match the target hostname', async () => {
    const fetcher = createProxyEgressFetcher(proxyNode({ protocol: 'socks5' }), {
      fetcher: publicDns,
      connect: () => socks5Tunnel(() => { throw new Error('certificate not valid for name') }).socket,
    })
    expect((await fetcher.fetch(new Request(httpsTarget))).status).toBe(502)
  })

  it('fails closed when the proxy rejects CONNECT', async () => {
    const fetcher = createProxyEgressFetcher(proxyNode(), {
      fetcher: publicDns,
      connect: () => fakeSocket((data, api) => {
        if (new TextDecoder().decode(data).startsWith('CONNECT')) {
          api.enqueue(new TextEncoder().encode('HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n'))
        }
      }).socket,
    })
    expect((await fetcher.fetch(new Request(httpsTarget))).status).toBe(502)
  })

  it('fails closed when the tunnel socket cannot upgrade to TLS', async () => {
    const fetcher = createProxyEgressFetcher(proxyNode(), {
      fetcher: publicDns,
      connect: () => fakeSocket((data, api) => {
        if (new TextDecoder().decode(data).startsWith('CONNECT')) api.enqueue(new TextEncoder().encode(connectEstablished))
      }).socket,
    })
    expect((await fetcher.fetch(new Request(httpsTarget))).status).toBe(502)
  })

  it('fails closed on https targets through TLS proxy nodes and on data pipelined ahead of the upgrade', async () => {
    const connectSpy = vi.fn(() => { throw new Error('unexpected connect') })
    const tlsProxyNode = createProxyEgressFetcher(proxyNode({ protocol: 'https' }), { fetcher: publicDns, connect: connectSpy })
    expect((await tlsProxyNode.fetch(new Request(httpsTarget))).status).toBe(502)
    expect(connectSpy).not.toHaveBeenCalled()

    const pipelined = createProxyEgressFetcher(proxyNode(), {
      fetcher: publicDns,
      connect: () => fakeSocket((data, api) => {
        if (new TextDecoder().decode(data).startsWith('CONNECT')) {
          api.enqueue(new TextEncoder().encode(`${connectEstablished}EXTRA`))
        }
      }, () => { throw new Error('upgrade must not run') }).socket,
    })
    expect((await pipelined.fetch(new Request(httpsTarget))).status).toBe(502)
  })
})

describe('user access node resolution', () => {
  const nodes = [
    proxyNode({ id: 'node_1', server: '93.184.216.10' }),
    proxyNode({ id: 'node_2', server: 'proxy.example.com', protocol: 'socks5' }),
    proxyNode({ id: 'node_3', server: '198.51.100.20', enabled: false }),
    proxyNode({ id: 'node_4', server: '10.0.0.9', protocol: 'vmess' }),
  ]

  it('selects the single node whose server matches the triggering client address', async () => {
    const signal = AbortSignal.timeout(5000)
    const fetcher = dnsFetcher((name, type) => name === 'proxy.example.com' && type === 'A' ? [dnsRecord(name, 1, '93.184.216.10')] : [])
    // node_2 resolves to the same address as node_1, so no unique match.
    expect(await resolveUserEgressNode(nodes, '93.184.216.10', fetcher, signal)).toBeUndefined()
    const single = dnsFetcher((name, type) => name === 'proxy.example.com' && type === 'A' ? [dnsRecord(name, 1, '198.51.100.99')] : [])
    const node = await resolveUserEgressNode(nodes, '93.184.216.10', single, signal)
    expect(node?.id).toBe('node_1')
  })

  it('fails closed without a client address, on no match, and on ambiguous matches', async () => {
    const signal = AbortSignal.timeout(5000)
    expect(await resolveUserEgressNode(nodes, undefined, publicDns, signal)).toBeUndefined()
    expect(await resolveUserEgressNode(nodes, '203.0.113.1', publicDns, signal)).toBeUndefined()
    const duplicate = [...nodes, proxyNode({ id: 'node_5', server: '93.184.216.10' })]
    expect(await resolveUserEgressNode(duplicate, '93.184.216.10', publicDns, signal)).toBeUndefined()
  })
})

describe('remote fetch through proxy egress', () => {
  it('fetches http targets through the proxy and revalidates every redirect hop', async () => {
    const connects: FakeSocket[] = []
    const connect: EgressConnect = () => {
      const fake = fakeSocket((data, api) => {
        const text = new TextDecoder().decode(data)
        if (!text.includes('\r\n\r\n')) return
        if (text.includes('/feed')) {
          api.enqueue(new TextEncoder().encode('HTTP/1.1 302 Found\r\nLocation: http://proxy-target.example/next\r\nContent-Length: 0\r\n\r\n'))
        } else {
          api.enqueue(httpHead('second hop'))
        }
      })
      connects.push(fake)
      return fake.socket
    }
    const proxy = createProxyEgressFetcher(proxyNode(), { fetcher: publicDns, connect })
    const egress = { origins: new Set<string>(), proxy, allowHttp: true }
    const result = await fetchRemoteTextWithMetadata({ url: target, headers: {} }, fetch, undefined, undefined, undefined, egress)
    expect(result).toMatchObject({ notModified: false, text: 'second hop' })
    expect(connects).toHaveLength(2)
  })

  it('revalidates https redirect hops with a fresh tunnel and TLS upgrade per hop', async () => {
    const secondHost = 'redirect-target.example'
    const dns = dnsFetcher((name, type) => {
      if (name === targetHost && type === 'A') return [dnsRecord(targetHost, 1, '93.184.216.34')]
      if (name === secondHost && type === 'A') return [dnsRecord(secondHost, 1, '93.184.216.35')]
      if (name === 'proxy.example.com' && type === 'A') return [dnsRecord('proxy.example.com', 1, '93.184.216.36')]
      return []
    })
    const upgradedHostnames: string[] = []
    const connect: EgressConnect = () => fakeSocket((data, api) => {
      if (data.byteLength === 3) { api.enqueue(new Uint8Array([0x05, 0x02])); return }
      if (data.byteLength === 14) { api.enqueue(new Uint8Array([0x01, 0x00])); return }
      if (data.byteLength > 14) { api.enqueue(new Uint8Array([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0])) }
    }, (options) => {
      const hostname = options.expectedServerHostname ?? ''
      upgradedHostnames.push(hostname)
      return fakeSocket((data, api) => {
        if (!new TextDecoder().decode(data).includes('\r\n\r\n')) return
        if (hostname === targetHost) {
          api.enqueue(new TextEncoder().encode(`HTTP/1.1 302 Found\r\nLocation: https://${secondHost}/next\r\nContent-Length: 0\r\n\r\n`))
        } else {
          api.enqueue(httpHead('second hop'))
        }
      }).socket
    }).socket
    const proxy = createProxyEgressFetcher(proxyNode({ protocol: 'socks5' }), { fetcher: dns, connect })
    const egress = { origins: new Set<string>(), proxy, allowHttp: true }
    const result = await fetchRemoteTextWithMetadata({ url: `https://${targetHost}/feed`, headers: {} }, fetch, undefined, undefined, undefined, egress)
    expect(result).toMatchObject({ notModified: false, text: 'second hop' })
    // Every hop gets its own tunnel and its own hostname-validated TLS.
    expect(upgradedHostnames).toEqual([targetHost, secondHost])
  })

  it('blocks redirect hops to reserved targets, non-http(s) schemes and enforces the redirect cap', async () => {
    const redirectTo = (location: string) => createProxyEgressFetcher(proxyNode(), {
      fetcher: publicDns,
      connect: () => fakeSocket((data, api) => {
        if (new TextDecoder().decode(data).includes('\r\n\r\n')) {
          api.enqueue(new TextEncoder().encode(`HTTP/1.1 302 Found\r\nLocation: ${location}\r\nContent-Length: 0\r\n\r\n`))
        }
      }).socket,
    })
    const egressFor = (proxy: Fetcher) => ({ origins: new Set<string>(), proxy, allowHttp: true })
    await expect(fetchRemoteTextWithMetadata({ url: target, headers: {} }, fetch, undefined, undefined, undefined,
      egressFor(redirectTo('http://127.0.0.1/x')))).rejects.toMatchObject({ code: 'REMOTE_TARGET_BLOCKED' })
    await expect(fetchRemoteTextWithMetadata({ url: target, headers: {} }, fetch, undefined, undefined, undefined,
      egressFor(redirectTo('ftp://proxy-target.example/x')))).rejects.toMatchObject({ code: 'REMOTE_URL_INVALID' })
    await expect(fetchRemoteTextWithMetadata({ url: target, headers: {} }, fetch, undefined, undefined, undefined,
      egressFor(redirectTo('http://proxy-target.example/loop')))).rejects.toMatchObject({ code: 'REMOTE_TOO_MANY_REDIRECTS' })
    // Proxy failures surface as fail-closed HTTP errors, never as open egress.
    await expect(fetchRemoteTextWithMetadata({ url: target, headers: {} }, fetch, undefined, undefined, undefined,
      egressFor(createProxyEgressFetcher(proxyNode(), { fetcher: publicDns, connect: () => { throw new Error('no socket') } }))))
      .rejects.toBeInstanceOf(RemoteFetchError)
  })
})

describe('source egress schema', () => {
  const encrypted = { version: 1 as const, algorithm: 'AES-GCM' as const, iv: 'aaaaaaaaaaaaaaaa', ciphertext: 'bbbbbbbbbbbbbbbbbbbbbb' }
  const remoteBase = {
    id: 'src_1', name: 'Feed', type: 'remote' as const, enabled: true, keepOnFailure: true,
    encryptedUrl: encrypted, encryptedHeaders: encrypted, refreshIntervalMinutes: 15,
    warnings: [], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  }

  it('accepts egress only on remote sources and requires nodeId for node mode', () => {
    expect(sourceSchema.safeParse({ ...remoteBase, egress: { mode: 'node', nodeId: 'node_1' } }).success).toBe(true)
    expect(sourceSchema.safeParse({ ...remoteBase, egress: { mode: 'user' } }).success).toBe(true)
    expect(sourceSchema.safeParse({ ...remoteBase, egress: { mode: 'direct' } }).success).toBe(true)
    expect(sourceSchema.safeParse({ ...remoteBase, egress: { mode: 'node' } }).success).toBe(false)
    expect(sourceSchema.safeParse({ ...remoteBase, egress: { mode: 'user', nodeId: 'node_1' } }).success).toBe(false)
    const manual = {
      id: 'src_2', name: 'Manual', type: 'manual' as const, enabled: true, keepOnFailure: true,
      encryptedContent: encrypted, warnings: [], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    }
    expect(sourceSchema.safeParse({ ...manual, egress: { mode: 'user' } }).success).toBe(false)
    expect(sourceEgressSchema.safeParse({ mode: 'node', nodeId: 'bad' }).success).toBe(false)
  })
})

describe('admin source egress endpoint', () => {
  beforeEach(async () => {
    await resetData()
    await enableD1Modules()
    await setupAdmin()
  })

  const createRemoteSource = async (cookie: string) => {
    const response = await exports.default.fetch(`${TEST_ORIGIN}/api/admin/catalog/sources`,
      jsonRequest({
        type: 'remote', name: 'Feed', url: 'https://feed.example.com/source',
        headers: {}, refreshIntervalMinutes: 15,
      }, withCookie(cookie)))
    expect(response.status).toBe(201)
    return (await response.json<{ source: { id: string } }>()).source.id
  }

  const createNode = async (cookie: string, protocol: string) => {
    const response = await exports.default.fetch(`${TEST_ORIGIN}/api/admin/catalog/nodes`,
      jsonRequest({
        displayName: `${protocol} node`, protocol, server: 'proxy.example.com', port: 8080,
        credentials: protocol === 'socks5' || protocol === 'http' ? { username: 'u', password: 'p' } : { method: 'aes-128-gcm', password: 'secret' },
      }, withCookie(cookie)))
    expect(response.status).toBe(201)
    return (await response.json<{ node: { id: string } }>()).node.id
  }

  const setEgress = (cookie: string, sourceId: string, egress: unknown) => exports.default.fetch(
    `${TEST_ORIGIN}/api/admin/catalog/sources/${sourceId}/egress`,
    jsonRequest({ egress }, withCookie(cookie)))

  it('sets, reads back and clears a node egress, and rejects unsupported nodes', async () => {
    const cookie = await login()
    const sourceId = await createRemoteSource(cookie)
    const nodeId = await createNode(cookie, 'socks5')
    const badNode = await createNode(cookie, 'shadowsocks')

    const set = await setEgress(cookie, sourceId, { mode: 'node', nodeId })
    expect(set.status).toBe(200)
    const catalog = await exports.default.fetch(`${TEST_ORIGIN}/api/admin/catalog`, withCookie(cookie))
    const sources = (await catalog.json<{ sources: Array<{ id: string; egress?: { mode: string } }> }>()).sources
    expect(sources.find((source) => source.id === sourceId)?.egress).toEqual({ mode: 'node', nodeId })

    const unsupported = await setEgress(cookie, sourceId, { mode: 'node', nodeId: badNode })
    expect(unsupported.status).toBe(422)
    expect((await unsupported.json<{ error: { code: string } }>()).error.code).toBe('EGRESS_NODE_UNSUPPORTED')

    const missing = await setEgress(cookie, sourceId, { mode: 'node', nodeId: 'node_999' })
    expect(missing.status).toBe(422)

    const userMode = await setEgress(cookie, sourceId, { mode: 'user' })
    expect(userMode.status).toBe(200)
    const cleared = await setEgress(cookie, sourceId, null)
    expect(cleared.status).toBe(200)
    const after = await exports.default.fetch(`${TEST_ORIGIN}/api/admin/catalog`, withCookie(cookie))
    const afterSources = (await after.json<{ sources: Array<{ id: string; egress?: unknown }> }>()).sources
    expect(afterSources.find((source) => source.id === sourceId)?.egress).toBeUndefined()
  })

  it('rejects egress on non-remote sources and requires admin', async () => {
    const cookie = await login()
    const manual = await exports.default.fetch(`${TEST_ORIGIN}/api/admin/catalog/sources`,
      jsonRequest({ type: 'manual', name: 'Manual', content: `ss://${btoa('aes-128-gcm:secret')}@ss.example.com:8388#M` }, withCookie(cookie)))
    expect(manual.status).toBe(201)
    const manualId = (await manual.json<{ source: { id: string } }>()).source.id
    const response = await setEgress(cookie, manualId, { mode: 'user' })
    expect(response.status).toBe(409)
    const anonymous = await setEgress('', 'src_1', { mode: 'user' })
    expect(anonymous.status).toBe(401)
  })
})

describe('F04 proxy socket binds to the DoH-verified address', () => {
  it('connects to the verified IP literal instead of re-resolving the node hostname', async () => {
    const seen: Array<{ hostname: string; port: number }> = []
    const connect: EgressConnect = (address) => {
      seen.push(address)
      return fakeSocket((data, api) => {
        if (new TextDecoder().decode(data).includes('\r\n\r\n')) api.enqueue(httpHead('bound body'))
      }).socket
    }
    const fetcher = createProxyEgressFetcher(proxyNode(), { fetcher: publicDns, connect })
    const response = await fetcher.fetch(new Request(target))
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('bound body')
    expect(seen).toEqual([{ hostname: '93.184.216.35', port: 8080 }])
  })

  it('fails closed when the proxy node hostname has no verified public address', async () => {
    const noNodeDns = dnsFetcher((name, type) => name === targetHost && type === 'A' ? [dnsRecord(targetHost, 1, '93.184.216.34')] : [])
    const connectSpy = vi.fn(httpProxyConnect(fakeSocket(() => {})))
    const fetcher = createProxyEgressFetcher(proxyNode(), { fetcher: noNodeDns, connect: connectSpy })
    expect((await fetcher.fetch(new Request(target))).status).toBe(502)
    expect(connectSpy).not.toHaveBeenCalled()

    const reservedNodeDns = dnsFetcher((name, type) => {
      if (name === targetHost && type === 'A') return [dnsRecord(targetHost, 1, '93.184.216.34')]
      if (name === 'proxy.example.com' && type === 'A') return [dnsRecord('proxy.example.com', 1, '10.1.2.3')]
      return []
    })
    const reserved = createProxyEgressFetcher(proxyNode(), { fetcher: reservedNodeDns, connect: connectSpy })
    expect((await reserved.fetch(new Request(target))).status).toBe(502)
    expect(connectSpy).not.toHaveBeenCalled()
  })

  it('keeps the hostname connection for TLS proxy nodes (certificate validation needs it)', async () => {
    const seen: Array<{ hostname: string; port: number }> = []
    const connect: EgressConnect = (address) => {
      seen.push(address)
      return fakeSocket((data, api) => {
        if (new TextDecoder().decode(data).includes('\r\n\r\n')) api.enqueue(httpHead('tls proxy body'))
      }).socket
    }
    const fetcher = createProxyEgressFetcher(proxyNode({ protocol: 'https' }), { fetcher: publicDns, connect })
    const response = await fetcher.fetch(new Request(target))
    expect(response.status).toBe(200)
    expect(seen).toEqual([{ hostname: 'proxy.example.com', port: 8080 }])
  })
})

describe('F05 chunked transfer parsing bounds', () => {
  const chunkedResponse = (body: string) => `HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n${body}`
  const chunkedFetcher = (body: string, maxBytes = 1024) => createProxyEgressFetcher(proxyNode(), {
    fetcher: publicDns,
    connect: () => fakeSocket((data, api) => {
      if (new TextDecoder().decode(data).includes('\r\n\r\n')) api.enqueue(new TextEncoder().encode(chunkedResponse(body)))
    }).socket,
    maxBytes,
  })

  it('rejects a chunk larger than the remaining budget before reading it', async () => {
    // Chunk header claims 100 bytes with maxBytes=16: must fail without the body.
    const fetcher = chunkedFetcher('64\r\n' + 'x'.repeat(100) + '\r\n0\r\n\r\n', 16)
    expect((await fetcher.fetch(new Request(target))).status).toBe(502)
  })

  it('rejects non-hex and overlong chunk-size lines', async () => {
    expect((await chunkedFetcher('zz\r\nhello\r\n0\r\n\r\n').fetch(new Request(target))).status).toBe(502)
    const hugeHex = 'f'.repeat(17)
    expect((await chunkedFetcher(`${hugeHex}\r\nhello\r\n0\r\n\r\n`).fetch(new Request(target))).status).toBe(502)
  })

  it('rejects an overlong chunk header line without CRLF', async () => {
    const fetcher = createProxyEgressFetcher(proxyNode(), {
      fetcher: publicDns,
      connect: () => fakeSocket((data, api) => {
        if (new TextDecoder().decode(data).includes('\r\n\r\n')) {
          api.enqueue(new TextEncoder().encode('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n'))
          api.enqueue(new TextEncoder().encode('5'.repeat(9 * 1024))) // no CRLF, exceeds line cap
        }
      }).socket,
    })
    expect((await fetcher.fetch(new Request(target))).status).toBe(502)
  })

  it('rejects an oversized trailer section after the last chunk', async () => {
    const trailer = 'x'.repeat(70 * 1024)
    const fetcher = chunkedFetcher(`0\r\n${trailer}\r\n\r\n`)
    expect((await fetcher.fetch(new Request(target))).status).toBe(502)
  })

  it('rejects a malformed chunk terminator', async () => {
    const fetcher = chunkedFetcher('5\r\nhelloXX0\r\n\r\n')
    expect((await fetcher.fetch(new Request(target))).status).toBe(502)
  })

  it('accepts a well-formed chunked body with trailers within caps', async () => {
    const fetcher = chunkedFetcher('5;ext=1\r\nhello\r\n6\r\n world\r\n0\r\nX-Check: ok\r\n\r\n')
    const response = await fetcher.fetch(new Request(target))
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('hello world')
  })

  it('bounds the socket read buffer when the parser is not consuming', async () => {
    const fetcher = createProxyEgressFetcher(proxyNode(), {
      fetcher: publicDns,
      maxBytes: 16,
      connect: () => fakeSocket((data, api) => {
        if (new TextDecoder().decode(data).includes('\r\n\r\n')) {
          // No content-length and no chunked: EOF body larger than the buffer cap.
          api.enqueue(new TextEncoder().encode('HTTP/1.1 200 OK\r\n\r\n'))
          api.enqueue(new Uint8Array(64 * 1024 + 16 * 1024))
        }
      }).socket,
    })
    expect((await fetcher.fetch(new Request(target))).status).toBe(502)
  })
})
