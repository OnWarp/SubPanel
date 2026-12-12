import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchThroughGateway as gatewayExport } from '../../../gateway/index.js'
import { createGatewayFetcher, fetchThroughGateway } from '../../../worker/catalog/gateway.js'
import { fetchRemoteTextWithMetadata, MAX_REMOTE_BYTES } from '../../../worker/catalog/remote.js'
import { fetchRemoteTextWithPolicy } from '../../../worker/catalog/egress-policy.js'

const host = 'feed.example.com'
const target = `https://${host}/subscription`
const record = (name: string, type: number, data: string) => ({ name, type, data })
const publicAnswer = record(host, 1, '93.184.216.34')

function dnsFetch(handler: (name: string, type: string) => Array<{ name: string; type: number; data: string }>, upstream: (url: string) => Response | Promise<Response> = () => new Response('subscription body')) {
  return vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input))
    if (url.hostname === 'cloudflare-dns.com') {
      return Response.json({ Status: 0, Answer: handler(url.searchParams.get('name')!, url.searchParams.get('type')!) })
    }
    return upstream(String(input))
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('fetch gateway merge equivalence', () => {
  it('keeps the standalone gateway entrypoint identical to the merged in-process module', () => {
    expect(gatewayExport).toBe(fetchThroughGateway)
  })

  it('routes a whitelisted origin through the in-process gateway with per-hop DoH validation', async () => {
    const upstream = vi.fn(() => new Response('merged gateway body'))
    const fetcher = dnsFetch(
      (name, type) => name === host && type === 'A' ? [publicAnswer] : [],
      (url) => upstream(url),
    )
    vi.stubGlobal('fetch', fetcher)
    const bindings = { REQUIRE_WORKER_SECRETS: env.REQUIRE_WORKER_SECRETS, REMOTE_FETCH_ORIGINS: env.REMOTE_FETCH_ORIGINS }
    try {
      Object.assign(env, { REQUIRE_WORKER_SECRETS: 'true', REMOTE_FETCH_ORIGINS: `https://${host}` })
      const result = await fetchRemoteTextWithPolicy({ url: target, headers: { authorization: 'Bearer token' } })
      expect(result).toMatchObject({ notModified: false, text: 'merged gateway body', status: 200 })
      // Two DoH queries (A + AAAA) plus the upstream fetch.
      expect(fetcher).toHaveBeenCalledTimes(3)
      const [upstreamUrl, upstreamInit] = fetcher.mock.calls[2]
      expect(String(upstreamUrl)).toBe(target)
      expect(upstreamInit?.redirect).toBe('manual')
      expect(new Headers(upstreamInit?.headers).get('authorization')).toBe('Bearer token')
      expect(new Headers(upstreamInit?.headers).get('accept-encoding')).toBe('identity')
    } finally {
      Object.assign(env, bindings)
    }
  })

  it('re-checks the allowlist on every redirect hop after the merge', async () => {
    const upstreamFetch = vi.fn((url: string) => new Response(null, {
      status: 302,
      headers: { location: url === target ? 'https://evil.example.com/steal' : 'https://evil.example.com/steal' },
    }))
    const fetcher = dnsFetch(
      (name, type) => name === host && type === 'A' ? [publicAnswer] : [],
      (url) => upstreamFetch(url),
    )
    vi.stubGlobal('fetch', fetcher)
    const bindings = { REQUIRE_WORKER_SECRETS: env.REQUIRE_WORKER_SECRETS, REMOTE_FETCH_ORIGINS: env.REMOTE_FETCH_ORIGINS }
    try {
      Object.assign(env, { REQUIRE_WORKER_SECRETS: 'true', REMOTE_FETCH_ORIGINS: `https://${host}` })
      await expect(fetchRemoteTextWithPolicy({ url: target, headers: {} }))
        .rejects.toMatchObject({ code: 'REMOTE_FETCH_FAILED' })
      // The gateway only ever fetched the whitelisted first hop.
      expect(upstreamFetch).toHaveBeenCalledTimes(1)
      expect(upstreamFetch).toHaveBeenCalledWith(target)
    } finally {
      Object.assign(env, bindings)
    }
  })

  it('keeps the 5 MiB body cap and fail-closed behavior through the merged path', async () => {
    const big = dnsFetch(
      (name, type) => name === host && type === 'A' ? [publicAnswer] : [],
      () => new Response(new Uint8Array(MAX_REMOTE_BYTES + 1)),
    )
    vi.stubGlobal('fetch', big)
    const bindings = { REQUIRE_WORKER_SECRETS: env.REQUIRE_WORKER_SECRETS, REMOTE_FETCH_ORIGINS: env.REMOTE_FETCH_ORIGINS }
    try {
      Object.assign(env, { REQUIRE_WORKER_SECRETS: 'true', REMOTE_FETCH_ORIGINS: `https://${host}` })
      await expect(fetchRemoteTextWithPolicy({ url: target, headers: {} }))
        .rejects.toMatchObject({ code: 'REMOTE_HTTP_ERROR', httpStatus: 502 })
    } finally {
      Object.assign(env, bindings)
    }
  })

  it('fails closed for non-whitelisted origins without any upstream or DNS call', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response('should not happen'))
    vi.stubGlobal('fetch', fetcher)
    const bindings = { REQUIRE_WORKER_SECRETS: env.REQUIRE_WORKER_SECRETS, REMOTE_FETCH_ORIGINS: env.REMOTE_FETCH_ORIGINS }
    try {
      Object.assign(env, { REQUIRE_WORKER_SECRETS: 'true', REMOTE_FETCH_ORIGINS: 'https://raw.githubusercontent.com' })
      await expect(fetchRemoteTextWithPolicy({ url: 'https://unlisted.example.com/feed', headers: {} }))
        .rejects.toMatchObject({ code: 'REMOTE_FETCH_FAILED' })
      expect(fetcher).not.toHaveBeenCalled()
      // Non-HTTPS targets stay rejected at URL validation, before any fetch.
      await expect(fetchRemoteTextWithPolicy({ url: 'http://raw.githubusercontent.com/x', headers: {} }))
        .rejects.toMatchObject({ code: 'REMOTE_URL_INVALID' })
      expect(fetcher).not.toHaveBeenCalled()
    } finally {
      Object.assign(env, bindings)
    }
  })

  it('keeps non-strict direct fetch behavior unchanged (no allowlist, injected fetcher)', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response('direct body'))
    const result = await fetchRemoteTextWithPolicy({ url: 'https://anything.example.com/feed', headers: {} }, fetcher)
    expect(result).toMatchObject({ notModified: false, text: 'direct body' })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('enforces the gateway deadline inside the merged worker', async () => {
    const hanging = vi.fn<typeof fetch>(() => new Promise<Response>(() => {}))
    const gateway = createGatewayFetcher(hanging, 5)
    const response = await gateway.fetch(new Request(target))
    expect(response.status).toBe(502)
    expect(hanging.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true)
  })

  it('maps a gateway failure to REMOTE_HTTP_ERROR and a remote deadline to REMOTE_TIMEOUT', async () => {
    const hanging = vi.fn<typeof fetch>(() => new Promise<Response>(() => {}))
    const egress = { origins: new Set([`https://${host}`]), gateway: createGatewayFetcher(hanging) }
    await expect(fetchRemoteTextWithMetadata({ url: target, headers: {} }, fetch, 5, undefined, undefined, egress))
      .rejects.toMatchObject({ code: 'REMOTE_TIMEOUT' })
    const failing = createGatewayFetcher(dnsFetch(() => [], () => new Response('x', { status: 502 })))
    await expect(fetchRemoteTextWithMetadata({ url: target, headers: {} }, fetch, undefined, undefined, undefined,
      { origins: new Set([`https://${host}`]), gateway: failing }))
      .rejects.toMatchObject({ code: 'REMOTE_HTTP_ERROR', httpStatus: 502 })
  })
})
