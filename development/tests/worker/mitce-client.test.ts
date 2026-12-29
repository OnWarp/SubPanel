import { describe, expect, it, vi } from 'vitest'
import { createMitceClient, MITCE_API_BASE } from '../../../worker/providers/mitce/client.js'

const apiKey = `akp_${'a'.repeat(64)}`
const workspaceNumber = '2612-2345-6789'

function setup() {
  const fetcher = vi.fn<typeof fetch>()
  return { fetcher, client: createMitceClient({ apiKey, fetcher }) }
}

describe('Mitce client', () => {
  it('uses bearer authentication without cookies or credential-bearing redirects', async () => {
    const { client, fetcher } = setup()
    fetcher.mockResolvedValue(Response.json({ lowestRatePerGb: 12 }))
    await expect(client.getPaygRate()).resolves.toEqual({ lowestRatePerGb: 12 })
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      `${MITCE_API_BASE}/billing/traffic-plans/payg-rate`,
      expect.objectContaining({ method: 'GET', credentials: 'omit', redirect: 'manual' }),
    )
    const headers = new Headers(fetcher.mock.calls[0]?.[1]?.headers)
    expect(headers.get('Authorization')).toBe(`Bearer ${apiKey}`)
    expect(headers.has('Cookie')).toBe(false)
  })

  it.each([
    [401, 'UNAUTHORIZED'], [403, 'FORBIDDEN'], [404, 'NOT_FOUND'], [409, 'CONFLICT'],
    [500, 'UPSTREAM_ERROR'], [503, 'UPSTREAM_ERROR'], [302, 'HTTP_ERROR'], [422, 'HTTP_ERROR'],
  ])('maps HTTP %i to %s without exposing the response payload', async (status, code) => {
    const { client, fetcher } = setup()
    fetcher.mockResolvedValue(new Response('sensitive upstream content', { status }))
    await expect(client.getDashboard()).rejects.toMatchObject({
      status, code, message: `Mitce API: ${code} (HTTP ${status})`,
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('surfaces Retry-After on a rate-limited write without retrying', async () => {
    const { client, fetcher } = setup()
    fetcher.mockResolvedValue(new Response(null, { status: 429, headers: { 'Retry-After': '30' } }))
    await expect(client.pauseNetwork(workspaceNumber)).rejects.toMatchObject({
      status: 429, code: 'RATE_LIMITED', retryAfterSeconds: 30,
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('accepts HTTP-date Retry-After and preserves zero seconds', async () => {
    const { client, fetcher } = setup()
    fetcher.mockResolvedValue(new Response(null, {
      status: 429, headers: { 'Retry-After': 'Thu, 01 Jan 1970 00:00:00 GMT' },
    }))
    await expect(client.getCatalog()).rejects.toMatchObject({ retryAfterSeconds: 0 })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('forwards the documented body idempotency fields and optional header', async () => {
    const { client, fetcher } = setup()
    fetcher.mockImplementation(async () => Response.json({ number: workspaceNumber }))
    const requestId = 'a77ca542-7f66-4efe-980b-6603b799cbea'
    const createBody = { name: 'pool', color: 'gray', connectionAddress: 'domain', monthlyBudget: 100_000, requestId } as const
    await client.createWorkspace(createBody, { idempotencyKey: requestId })
    const createInit = fetcher.mock.calls[0]?.[1]
    expect(new Headers(createInit?.headers).get('Idempotency-Key')).toBe(requestId)
    expect(createInit?.body).toBe(JSON.stringify(createBody))

    const quoteBody = { planNumber: workspaceNumber, planVersion: 1, termMonths: 3, subscriptionVersion: 2, requestKey: requestId } as const
    await client.quoteTrafficPlanUpgrade(workspaceNumber, quoteBody)
    expect(fetcher.mock.calls[1]?.[1]?.body).toBe(JSON.stringify(quoteBody))
  })

  it.each(['getDashboard', 'getCatalog'] as const)('uses ETag and handles an empty 304 for %s', async method => {
    const { client, fetcher } = setup()
    const etag = 'W/"revision"'
    const data = { example: true }
    fetcher.mockResolvedValueOnce(Response.json(data, { headers: { ETag: etag } }))
    fetcher.mockResolvedValueOnce(new Response(null, { status: 304 }))
    await expect(client[method]()).resolves.toEqual({ notModified: false, data, etag })
    await expect(client[method](etag)).resolves.toEqual({ notModified: true, etag })
    expect(new Headers(fetcher.mock.calls[1]?.[1]?.headers).get('If-None-Match')).toBe(etag)
  })

  it('serializes each regionId as a separate query parameter', async () => {
    const { client, fetcher } = setup()
    fetcher.mockResolvedValue(Response.json({ protocols: [] }))
    await client.getProtocols({ regionId: ['asia/1', 'eu&2'] })
    expect(new URL(String(fetcher.mock.calls[0]?.[0])).searchParams.getAll('regionId')).toEqual(['asia/1', 'eu&2'])
  })

  it('enforces the 4 MiB JSON response budget in bytes without a Content-Length header', async () => {
    const { client, fetcher } = setup()
    const fixture = JSON.stringify('é'.repeat(2 * 1024 * 1024 - 1))
    fetcher.mockResolvedValueOnce(new Response(fixture))
    fetcher.mockResolvedValueOnce(new Response(`${fixture} `))

    const accepted = await client.getCatalog()
    expect(accepted.notModified).toBe(false)
    const oversized = await client.getCatalog().then(() => null, (error: unknown) => error)
    expect(oversized).toMatchObject({ code: 'INVALID_RESPONSE', status: 200 })
  })

  it('maps a fetch deadline to a timeout without exposing the underlying error', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      await new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('sensitive fetch details')), { once: true })
      })
      throw new Error('Expected the abort event to reject the fetch')
    })
    const client = createMitceClient({ apiKey, fetcher, timeoutMs: 5 })
    await expect(client.getDashboard()).rejects.toMatchObject({ code: 'TIMEOUT', message: 'Mitce API: TIMEOUT' })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
})
