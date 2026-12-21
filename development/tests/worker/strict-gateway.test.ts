import wrangler from "../../../wrangler.jsonc?raw"
import { describe, expect, it, vi } from 'vitest'
import { createGatewayFetcher, fetchThroughGateway } from '../../../worker/catalog/gateway.js'
import { fetchRemoteTextWithMetadata, MAX_REMOTE_BYTES } from '../../../worker/catalog/remote.js'

const host = 'source.example'
const target = `https://${host}/subscription`
const record = (name: string, type: number, data: string) => ({ name, type, data })
const publicAnswer = record(host, 1, '8.8.8.8')

function mockFetch(resolve = (name: string, type: string) => name === host && type === 'A' ? [publicAnswer] : [], upstream = () => new Response('subscription')) {
  return vi.fn<typeof fetch>(async input => {
    const url = new URL(String(input))
    if (url.hostname === 'cloudflare-dns.com') {
      return Response.json({
        Status: 0,
        Answer: resolve(url.searchParams.get('name')!, url.searchParams.get('type')!),
      })
    }
    return upstream()
  })
}

describe('strict fetch gateway', () => {
  it('validates both families and preserves the TLS hostname, credentials and raw redirect location', async () => {
    const fetcher = mockFetch(undefined, () => new Response(null, {
      status: 307, headers: { location: '../next' },
    }))
    const response = await fetchThroughGateway(new Request(target, {
      headers: { authorization: 'test-header', cookie: 'test-cookie' },
    }), fetcher)
    expect(response.status).toBe(307)
    expect(response.headers.get('location')).toBe('../next')
    expect(fetcher).toHaveBeenCalledTimes(3)
    const [url, init] = fetcher.mock.calls[2]
    expect(String(url)).toBe(target)
    expect(init?.redirect).toBe('manual')
    expect(new Headers(init?.headers).get('authorization')).toBe('test-header')
    expect(new Headers(init?.headers).has('cookie')).toBe(false)
  })

  it.each([
    [1, '192.168.1.1'],
    [1, '127.0.0.1'],
    [1, '100.64.0.1'],
    [28, 'fe80::1'],
    [28, '::ffff:127.0.0.1'],
    [28, '2001:db8::1'],
  ])('blocks an address from a non-public range (%s %s)', async (type, address) => {
    const fetcher = mockFetch((_name, query) => query === 'A'
      ? [publicAnswer] : [record(host, type, address)])
    expect((await fetchThroughGateway(new Request(target), fetcher)).status).toBe(502)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('verifies both families at a CNAME target and blocks a private answer', async () => {
    const fetcher = mockFetch((name, type) => {
      if (name === host) return [record(host, 5, 'alias.example.')]
      return type === 'A' ? [record(name, 1, '10.0.0.1')] : []
    })
    expect((await fetchThroughGateway(new Request(target), fetcher)).status).toBe(502)
    expect(fetcher).toHaveBeenCalledTimes(4)
  })

  it('accepts a public CNAME target with only IPv6', async () => {
    const fetcher = mockFetch((name, type) => {
      if (name === host) return [record(host, 5, 'alias.example.')]
      return type === 'AAAA' ? [record(name, 28, '2606:4700::1111')] : []
    })
    const response = await fetchThroughGateway(new Request(target), fetcher)
    expect(await response.text()).toBe('subscription')
    expect(fetcher).toHaveBeenCalledTimes(5)
  })

  it('blocks an alias loop', async () => {
    const fetcher = mockFetch(name => [record(name, 5, host)])
    expect((await fetchThroughGateway(new Request(target), fetcher)).status).toBe(502)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('fails closed on DNS errors and empty answers', async () => {
    const failed = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ Status: 2 }))
    const empty = mockFetch(() => [])
    for (const fetcher of [failed, empty]) {
      expect((await fetchThroughGateway(new Request(target), fetcher)).status).toBe(502)
      expect(fetcher).toHaveBeenCalledTimes(2)
    }
  })

  it('enforces a deadline even when the resolver hangs', async () => {
    const fetcher = vi.fn<typeof fetch>(() => new Promise(() => {}))
    expect((await fetchThroughGateway(new Request(target), fetcher, 5)).status).toBe(502)
    expect(fetcher.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true)
  })

  it('blocks non-HTTPS requests and IP literals before sending a DNS query', async () => {
    const fetcher = mockFetch()
    for (const url of ['http://source.example/', 'https://8.8.8.8/']) {
      expect((await fetchThroughGateway(new Request(url), fetcher)).status).toBe(400)
    }
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('rejects an oversized upstream response even without a length header', async () => {
    const fetcher = mockFetch(undefined, () => new Response(new Uint8Array(MAX_REMOTE_BYTES + 1)))
    expect((await fetchThroughGateway(new Request(target), fetcher)).status).toBe(502)
  })

  it('preserves upstream error status and keeps its response body private', async () => {
    const fetcher = mockFetch(undefined, () => new Response('upstream error details', { status: 503 }))
    const response = await fetchThroughGateway(new Request(target), fetcher)
    expect(response.status).toBe(503)
    expect(await response.text()).toBe('')
  })
})

describe('MiSub fetch targets', () => {
  const origins = new Set(wrangler.match(/"REMOTE_FETCH_ORIGINS": "([^"]+)"/u)![1].split(','))

  it.each(['https://ls.novonet.cc', 'https://mitce.io', 'https://45.202.241.61'])('allows %s', async origin => {
    const fetcher = mockFetch(() => [record(new URL(origin).hostname, 1, '8.8.8.8')])
    const gateway = createGatewayFetcher(fetcher)
    await expect(fetchRemoteTextWithMetadata({ url: origin, headers: {} }, fetcher, undefined, undefined, undefined,
      { origins, gateway })).resolves.toMatchObject({ text: 'subscription' })
    expect(fetcher).toHaveBeenCalledTimes(origin.endsWith('.61') ? 1 : 3)
  })

  it.each(['https://8.8.8.8', 'http://45.202.241.61', 'https://45.202.241.61:8443', 'https://127.0.0.1'])(
    'blocks %s', async url => {
      const fetcher = mockFetch()
      await expect(fetchRemoteTextWithMetadata({ url, headers: {} }, fetcher, undefined, undefined, undefined,
        { origins, gateway: createGatewayFetcher(fetcher) })).rejects.toThrow()
      expect(fetcher).not.toHaveBeenCalled()
    },
  )

  it('blocks redirects outside the allowlist before fetching the next hop', async () => {
    const fetcher = mockFetch(undefined, () => new Response(null, {
      status: 302, headers: { location: 'https://other.example' },
    }))
    await expect(fetchRemoteTextWithMetadata({ url: 'https://45.202.241.61', headers: {} }, fetcher, undefined, undefined,
      undefined, { origins, gateway: createGatewayFetcher(fetcher) })).rejects.toThrow()
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
})
