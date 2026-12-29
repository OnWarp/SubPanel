import { describe, expect, it, vi } from 'vitest'
import { createMitceClient, MitceApiError } from '../../../worker/providers/mitce/client.js'
import type { MitceClient, MitceConditionalResult, MitceWriteOptions } from '../../../worker/providers/mitce/client.js'
import type { DashboardResponse } from '../../../worker/providers/mitce/types.js'

const apiKey = `akp_${'a'.repeat(64)}`
const base = 'https://console.mitce.io/api/v1'
const workspaceNumber = '2612-2345-6789'
const networkNumber = '2612-BCDF-GHJK'
const revision = 'd608b534-66de-4031-b97e-75c6d610e9f7'
const requestId = 'test-request-42a87b21'
const transportKey = 'contract-transport-key'
const cachedTag = 'W/"cached"'
const newTag = '"current"'
const now = 1_796_000_000_000
const regionIds = { regionId: ['jp/tokyo', 'de & eu'] }
const regionQuery = '?regionId=jp%2Ftokyo&regionId=de+%26+eu'

const workspace = {
  billing_mode: 'payg',
  billing_version: 1,
  color: 'blue',
  connection_address: 'domain',
  created: now,
  deleted: false,
  name: 'Test pool',
  network_count: 1,
  number: workspaceNumber,
  plan_name: null,
  plan_paused: false,
  subscription_active: false,
} as const
const announcements = { announcements: [], nextChangeAt: null, serverNow: now }
const dashboard: DashboardResponse = {
  announcements,
  feedbackEnabled: true,
  revision: '1'.repeat(64),
  workspaces: [workspace],
  user: {
    addressLine1: null, addressLine2: null, administrativeArea: null, balance: 100_000,
    billingHold: false, city: null, countryCode: null, created: now, departmentIds: [],
    disabled: false, district: null, email: 'contract@example.test', emailVerified: true,
    firstName: 'Test', fullAdmin: false, funded: true, groupId: null, guideStatus: 'completed',
    hasActiveBudget: false, id: 'fixture-user', language: 'en', lastName: 'User', lowBalance: null,
    networkCount: 1, networkLimit: 10, networkPrefix: 'test', onboardingStatus: 'completed',
    paygNetworkCount: 1, permissions: [], postalCode: null, preferencesRevision: '2'.repeat(64),
    profileRevision: '3'.repeat(64), profileTimeZone: 'UTC', readOnlyView: false, role: 'user',
    subscriptionActive: false, timezone: 'UTC', unreadNotifications: 0, workspaceLimit: 5,
  },
}
const option = {
  enabled: true, id: 'option-1', is_default: true, traffic_surcharge: 0, value: 1, version: 1,
}
const catalogOption = { ...option, created: now, updated: now }
const dailyBilling = {
  days: [{ amount: 10_000, bytes: 15, day: now, downloadBytes: 10, planBytes: 0, uploadBytes: 5, waivedBytes: 0 }],
}
const accountBudget = {
  amount: 100_000, charges: 20_000, notifiedThreshold: 0, pauseAtLimit: true,
  periodEnd: now, periodStart: now - 86_400_000, refunds: 0, scope: 'account',
  spent: 20_000, version: 2, workspaceName: null, workspaceNumber: null,
} as const
const workspaceBudget = { ...accountBudget, scope: 'workspace', workspaceName: workspace.name, workspaceNumber } as const
const planStatus = {
  canResetAllowance: false, canSwitchToPayAsYouGo: false, continuePayAsYouGo: null,
  mode: 'pay_as_you_go', openInvoice: null, overdue: false, planPausedNetworks: null,
  readAt: now, readOnly: false, renewalAmount: null, renewalPlan: null, renewalTermMonths: null,
  resetAmount: null, subscription: null, term: null, wallet: { available: 80_000, balance: 100_000 },
  window: null, workspaceName: workspace.name, workspaceNumber,
} as const
const ok = { ok: true } as const
const subscription = { enabled: true, revision }
const createBody = { name: workspace.name, color: 'blue', connectionAddress: 'domain', monthlyBudget: null, requestId } as const
const updateBody = {
  name: 'Updated pool', color: 'green', connectionAddress: 'ip',
  expectedName: workspace.name, expectedColor: 'blue', expectedConnectionAddress: 'domain',
} as const
const deploymentBody = {
  protocolId: revision, protocolRevision: 1, ipOptionId: option.id, ipOptionVersion: 1, workspaceNumber,
  namePrefix: 'test', requestId, items: [{ quantity: 1, rate: 10_000, regionId: 'jp/tokyo', speedOptionId: 'speed-1', speedOptionVersion: 1 }],
}
const limitBody = { limitGb: null, expectedLimitGb: 5 }
const specificationsBody = {
  requestId: revision, revision: null, billingMode: 'payg', speed: { id: 'speed-1', version: 1 }, ip: null, rate: 10_000,
} as const
const subscriptionBody = { revision }
const purchaseBody = {
  planNumber: workspaceNumber, planVersion: 1, termMonths: 3, price: 100_000, requestKey: requestId,
  payFromBalance: false, discount: { amount: 10_000, code: 'TESTCODE' },
  replaceInvoice: { number: networkNumber, paymentPending: false },
} as const
const quoteBody = {
  planNumber: workspaceNumber, planVersion: 1, termMonths: 3, subscriptionVersion: 2,
  requestKey: requestId, discountCode: 'TESTCODE',
} as const
const budgetBody = { amount: 100_000, pauseAtLimit: true, version: 1 }

type CallOptions = MitceWriteOptions & { etag?: string; pathValue: string }
type Endpoint = {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE'
  path: string
  query?: string
  body?: unknown
  status?: 200 | 201
  conditional?: true
  data: unknown
  invoke: (client: MitceClient, options: CallOptions) => Promise<unknown>
}

type Endpoints = {
  [Method in keyof MitceClient]: Endpoint & {
    data: Awaited<ReturnType<MitceClient[Method]>> extends MitceConditionalResult<infer Data>
      ? Data
      : Awaited<ReturnType<MitceClient[Method]>>
  }
}

const endpoints: Endpoints = {
  getDashboard: {
    method: 'GET', path: '/dashboard', conditional: true, data: dashboard,
    invoke: (client, { etag }) => client.getDashboard(etag),
  },
  getCatalog: {
    method: 'GET', path: '/catalog', conditional: true,
    data: { countries: [{ code: 'JP', name: 'Japan' }], ipOptions: [catalogOption] },
    invoke: (client, { etag }) => client.getCatalog(etag),
  },
  getCountryRegions: {
    method: 'GET', path: '/catalog/countries/{code}', conditional: true,
    data: { regions: [{ available: true, baseRate: 10_000, city: 'Tokyo', code: 'JP', id: 'jp/tokyo' }] },
    invoke: (client, { pathValue, etag }) => client.getCountryRegions(pathValue, etag),
  },
  getProtocols: {
    method: 'GET', path: '/catalog/protocols', query: regionQuery,
    data: { protocols: [{
      appliedRevision: 1, description: { en: 'Test protocol', ja: '', 'zh-TW': '' },
      id: revision, name: 'Test', protocol: 'hysteria2',
    }] },
    invoke: client => client.getProtocols(regionIds),
  },
  getSpeedOptions: {
    method: 'GET', path: '/catalog/speed-options', query: regionQuery, conditional: true,
    data: { regions: [{ id: 'jp/tokyo', speedOptions: [catalogOption] }] },
    invoke: (client, { etag }) => client.getSpeedOptions(regionIds, etag),
  },
  getPaygRate: {
    method: 'GET', path: '/billing/traffic-plans/payg-rate', data: { lowestRatePerGb: 10_000 },
    invoke: client => client.getPaygRate(),
  },
  listWorkspaces: {
    method: 'GET', path: '/workspaces', data: { limit: 5, workspaces: [workspace] },
    invoke: client => client.listWorkspaces(),
  },
  getWorkspace: {
    method: 'GET', path: '/workspaces/{workspaceNumber}', data: { workspace },
    invoke: (client, { pathValue }) => client.getWorkspace(pathValue),
  },
  getTrafficPlan: {
    method: 'GET', path: '/workspaces/{workspaceNumber}/traffic-plan',
    data: {
      ...planStatus, allowanceResets: [], channels: [], currentPlan: null, deletedWorkspacesChargedAmount: 0,
      discount: null, payAsYouGo: { chargedPeriodEnd: now, chargedPeriodStart: now - 86_400_000 },
      planNetworks: { count: 0, maxConcurrentIps: 0, maxSpeedMbps: 0 }, plans: [], purchases: [], workspaces: [],
    },
    invoke: (client, { pathValue }) => client.getTrafficPlan(pathValue),
  },
  getTrafficPlanStatus: {
    method: 'GET', path: '/workspaces/{workspaceNumber}/traffic-plan/status', data: planStatus,
    invoke: (client, { pathValue }) => client.getTrafficPlanStatus(pathValue),
  },
  getUsageOverview: {
    method: 'GET', path: '/workspaces/{workspaceNumber}/usage/overview',
    data: {
      count: 1, country: { remainderBytes: null, top: [{ bytes: '15', code: 'JP', label: 'Japan' }] },
      downloadBytes: '10', network: { remainderBytes: null, top: [{ bytes: '15', label: 'Test network', number: networkNumber }] },
      uploadBytes: '5',
    },
    invoke: (client, { pathValue }) => client.getUsageOverview(pathValue),
  },
  listNetworkUsage: {
    method: 'GET', path: '/workspaces/{workspaceNumber}/usage/networks', query: '?locale=zh-TW&page=2&q=%E6%9D%B1%E4%BA%AC+%26%2B',
    data: { hasNetworks: true, networks: [], page: 2, total: 1 },
    invoke: (client, { pathValue }) => client.listNetworkUsage(pathValue, { locale: 'zh-TW', page: '2', q: '東京 &+' }),
  },
  getNetworkTraffic: {
    method: 'GET', path: '/networks/{networkNumber}/traffic', query: '?resolution=hour',
    data: {
      asOf: now, buckets: [{ current: true, downloadBytes: null, end: now, start: now - 3_600_000, uploadBytes: 5 }],
      end: now, networkNumber, resolution: 'hour', start: now - 3_600_000,
      summary: { downloadBytes: null, uploadBytes: 5 },
    },
    invoke: (client, { pathValue }) => client.getNetworkTraffic(pathValue, { resolution: 'hour' }),
  },
  getNetworkSpecifications: {
    method: 'GET', path: '/networks/{networkNumber}/specifications',
    data: { baseRate: 10_000, billingMode: 'payg', ip: option, ips: [option], limits: null, revision: null, speed: option, speeds: [option] },
    invoke: (client, { pathValue }) => client.getNetworkSpecifications(pathValue),
  },
  getBillingOverview: {
    method: 'GET', path: '/billing/overview',
    data: {
      available: 80_000, balance: 100_000, charges: 20_000, currentStatementNumber: null,
      outstanding: 20_000, periodEnd: now, periodStart: now - 86_400_000, purchases: 0, refunds: 0, total: 20_000,
    },
    invoke: client => client.getBillingOverview(),
  },
  getDailyBilling: {
    method: 'GET', path: '/billing/daily', data: dailyBilling,
    invoke: client => client.getDailyBilling(),
  },
  getWorkspaceDailyBilling: {
    method: 'GET', path: '/workspaces/{workspaceNumber}/billing/daily', data: dailyBilling,
    invoke: (client, { pathValue }) => client.getWorkspaceDailyBilling(pathValue),
  },
  getAnnouncements: {
    method: 'GET', path: '/announcements', data: announcements, invoke: client => client.getAnnouncements(),
  },
  getSubscriptionStatus: {
    method: 'GET', path: '/workspaces/{workspaceNumber}/subscription', data: subscription,
    invoke: (client, { pathValue }) => client.getSubscriptionStatus(pathValue),
  },
  getAccountBudget: {
    method: 'GET', path: '/account/budget', data: accountBudget, invoke: client => client.getAccountBudget(),
  },
  getWorkspaceBudget: {
    method: 'GET', path: '/workspaces/{workspaceNumber}/budget', data: workspaceBudget,
    invoke: (client, { pathValue }) => client.getWorkspaceBudget(pathValue),
  },
  createWorkspace: {
    method: 'POST', path: '/workspaces', body: createBody, data: { number: workspaceNumber },
    invoke: (client, options) => client.createWorkspace(createBody, options),
  },
  updateWorkspace: {
    method: 'PATCH', path: '/workspaces/{workspaceNumber}', body: updateBody, data: ok,
    invoke: (client, options) => client.updateWorkspace(options.pathValue, updateBody, options),
  },
  deleteWorkspace: {
    method: 'DELETE', path: '/workspaces/{workspaceNumber}', data: ok,
    invoke: (client, options) => client.deleteWorkspace(options.pathValue, options),
  },
  deployNetworks: {
    method: 'POST', path: '/networks', body: deploymentBody, status: 201, data: { count: 1, numbers: [networkNumber] },
    invoke: (client, options) => client.deployNetworks(deploymentBody, options),
  },
  pauseNetwork: {
    method: 'POST', path: '/networks/{networkNumber}/pause', data: ok,
    invoke: (client, options) => client.pauseNetwork(options.pathValue, options),
  },
  resumeNetwork: {
    method: 'POST', path: '/networks/{networkNumber}/resume', data: ok,
    invoke: (client, options) => client.resumeNetwork(options.pathValue, options),
  },
  deleteNetwork: {
    method: 'DELETE', path: '/networks/{networkNumber}', data: ok,
    invoke: (client, options) => client.deleteNetwork(options.pathValue, options),
  },
  setNetworkTrafficLimit: {
    method: 'PATCH', path: '/networks/{networkNumber}/traffic-limit', body: limitBody, data: ok,
    invoke: (client, options) => client.setNetworkTrafficLimit(options.pathValue, limitBody, options),
  },
  updateNetworkSpecifications: {
    method: 'PATCH', path: '/networks/{networkNumber}/specifications', body: specificationsBody, data: { revision },
    invoke: (client, options) => client.updateNetworkSpecifications(options.pathValue, specificationsBody, options),
  },
  enableSubscription: {
    method: 'POST', path: '/workspaces/{workspaceNumber}/subscription/enable', body: subscriptionBody, data: subscription,
    invoke: (client, options) => client.enableSubscription(options.pathValue, subscriptionBody, options),
  },
  disableSubscription: {
    method: 'POST', path: '/workspaces/{workspaceNumber}/subscription/disable', body: subscriptionBody, data: { ...subscription, enabled: false },
    invoke: (client, options) => client.disableSubscription(options.pathValue, subscriptionBody, options),
  },
  rotateSubscription: {
    method: 'POST', path: '/workspaces/{workspaceNumber}/subscription/rotate', body: subscriptionBody, data: subscription,
    invoke: (client, options) => client.rotateSubscription(options.pathValue, subscriptionBody, options),
  },
  getSubscriptionUrl: {
    method: 'GET', path: '/workspaces/{workspaceNumber}/subscription/url',
    data: { ...subscription, url: 'https://example.test/subscription/fixture' },
    invoke: (client, { pathValue }) => client.getSubscriptionUrl(pathValue),
  },
  purchaseTrafficPlan: {
    method: 'POST', path: '/workspaces/{workspaceNumber}/traffic-plan', body: purchaseBody,
    data: { invoiceNumber: networkNumber, purchase: null, status: 'open' },
    invoke: (client, options) => client.purchaseTrafficPlan(options.pathValue, purchaseBody, options),
  },
  quoteTrafficPlanUpgrade: {
    method: 'POST', path: '/workspaces/{workspaceNumber}/traffic-plan/upgrade/quote', body: quoteBody,
    data: {
      allowanceBytes: 1_000_000_000, amount: 80_000, created: now, discount: null,
      expiresAt: now + 60_000, listPrice: 100_000, maxConcurrentIps: 5, maxSpeedMbps: 100,
      networkLimit: 10, number: networkNumber, planName: 'Test plan', planNumber: workspaceNumber,
      planVersion: 1, subscriptionVersion: 2, termMonths: 3, termNumber: networkNumber,
      windowNumber: workspaceNumber, workspaceNumber,
    },
    invoke: (client, options) => client.quoteTrafficPlanUpgrade(options.pathValue, quoteBody, options),
  },
  updateAccountBudget: {
    method: 'PATCH', path: '/account/budget', body: budgetBody, data: accountBudget,
    invoke: (client, options) => client.updateAccountBudget(budgetBody, options),
  },
  updateWorkspaceBudget: {
    method: 'PATCH', path: '/workspaces/{workspaceNumber}/budget', body: budgetBody, data: workspaceBudget,
    invoke: (client, options) => client.updateWorkspaceBudget(options.pathValue, budgetBody, options),
  },
}

const cases = Object.entries<Endpoint>(endpoints)
const pathParameters = { code: 'JP', workspaceNumber, networkNumber }
const pathCases = cases.filter(([, endpoint]) => endpoint.path.includes('{'))
const conditionalCases = cases.filter(([, endpoint]) => endpoint.conditional)
const writeCases = cases.filter(([, endpoint]) => endpoint.method !== 'GET')

function setup(timeoutMs?: number) {
  const fetcher = vi.fn<typeof fetch>()
  return { fetcher, client: createMitceClient({ apiKey, fetcher, timeoutMs }) }
}

function expectedRequest(
  endpoint: Endpoint,
  { etag, idempotencyKey, pathOverride }: MitceWriteOptions & { etag?: string; pathOverride?: [string, string] } = {},
) {
  const pathParam = Object.entries(pathParameters).find(([param]) => endpoint.path.includes(`{${param}}`))
  const [pathValue, encoded] = pathOverride ?? [pathParam?.[1] ?? '', pathParam?.[1] ?? '']
  const path = pathParam ? endpoint.path.replace(`{${pathParam[0]}}`, encoded) : endpoint.path
  const body = endpoint.body === undefined ? undefined : JSON.stringify(endpoint.body)
  const headers = {
    accept: 'application/json',
    authorization: `Bearer ${apiKey}`,
    ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    ...(idempotencyKey === undefined ? {} : { 'idempotency-key': idempotencyKey }),
    ...(etag === undefined ? {} : { 'if-none-match': etag }),
  }
  return {
    options: { pathValue, etag, idempotencyKey },
    assert(fetcher: ReturnType<typeof setup>['fetcher']) {
      expect(fetcher).toHaveBeenCalledExactlyOnceWith(
        `${base}${path}${endpoint.query ?? ''}`,
        expect.objectContaining({ method: endpoint.method, body, credentials: 'omit', redirect: 'manual', signal: expect.any(AbortSignal) }),
      )
      expect(Object.fromEntries(new Headers(fetcher.mock.calls[0]?.[1]?.headers))).toEqual(headers)
    },
  }
}

async function expectApiError(call: Promise<unknown>, expected: {
  code: string
  status?: number
  retryAfterSeconds?: number
}) {
  await expect(call).rejects.toBeInstanceOf(MitceApiError)
  await expect(call).rejects.toMatchObject({
    status: undefined, retryAfterSeconds: undefined, ...expected,
    message: `Mitce API: ${expected.code}${expected.status === undefined ? '' : ` (HTTP ${expected.status})`}`,
  })
}

describe('Mitce endpoint contracts', () => {
  it.each(cases)('%s sends the exact request and returns its success payload', async (_name, endpoint) => {
    const { client, fetcher } = setup()
    const request = expectedRequest(endpoint)
    fetcher.mockResolvedValue(Response.json(endpoint.data, { status: endpoint.status ?? 200 }))
    await expect(endpoint.invoke(client, request.options)).resolves.toEqual(endpoint.conditional
      ? { notModified: false, etag: null, data: endpoint.data }
      : endpoint.data)
    request.assert(fetcher)
  })

  it.each(pathCases)('%s percent-encodes the path argument as one segment', async (_name, endpoint) => {
    const { client, fetcher } = setup()
    // Transport-only input exercises delimiters beyond the server's identifier format.
    const request = expectedRequest(endpoint, { pathOverride: ['東京 /?#%+', '%E6%9D%B1%E4%BA%AC%20%2F%3F%23%25%2B'] })
    fetcher.mockResolvedValue(Response.json(endpoint.data, { status: endpoint.status ?? 200 }))
    await endpoint.invoke(client, request.options)
    request.assert(fetcher)
  })

  it.each(writeCases)('%s forwards a supplied Idempotency-Key without changing the body', async (_name, endpoint) => {
    const { client, fetcher } = setup()
    const request = expectedRequest(endpoint, { idempotencyKey: transportKey })
    fetcher.mockResolvedValue(Response.json(endpoint.data, { status: endpoint.status ?? 200 }))
    await endpoint.invoke(client, request.options)
    request.assert(fetcher)
  })

  it('omits unspecified usage query parameters', async () => {
    const { client, fetcher } = setup()
    const endpoint = endpoints.listNetworkUsage
    const request = expectedRequest({ ...endpoint, query: undefined })
    fetcher.mockImplementation(async () => Response.json(endpoint.data))
    await client.listNetworkUsage(workspaceNumber)
    request.assert(fetcher)
    fetcher.mockClear()
    await client.listNetworkUsage(workspaceNumber, { locale: undefined, page: undefined, q: undefined })
    request.assert(fetcher)
  })

  describe.each(conditionalCases)('%s conditional requests', (_name, endpoint) => {
    it.each([undefined, cachedTag])('returns the data and current ETag from 200 with request ETag %s', async etag => {
      const { client, fetcher } = setup()
      const request = expectedRequest(endpoint, { etag })
      fetcher.mockResolvedValue(Response.json(endpoint.data, { headers: { ETag: newTag } }))
      await expect(endpoint.invoke(client, request.options)).resolves.toEqual({
        notModified: false, etag: newTag, data: endpoint.data,
      })
      request.assert(fetcher)
    })

    it.each([newTag, null])('returns notModified on 304 with response ETag %s', async responseTag => {
      const { client, fetcher } = setup()
      const request = expectedRequest(endpoint, { etag: cachedTag })
      fetcher.mockResolvedValue(new Response(null, {
        status: 304, headers: responseTag === null ? {} : { ETag: responseTag },
      }))
      await expect(endpoint.invoke(client, request.options)).resolves.toEqual({
        notModified: true, etag: responseTag ?? cachedTag,
      })
      request.assert(fetcher)
    })

    it('rejects an unsolicited 304 when no ETag was sent', async () => {
      const { client, fetcher } = setup()
      const request = expectedRequest(endpoint)
      fetcher.mockResolvedValue(new Response(null, { status: 304, headers: { ETag: newTag } }))
      await expectApiError(endpoint.invoke(client, request.options), { code: 'HTTP_ERROR', status: 304 })
      request.assert(fetcher)
    })
  })
})

describe('Mitce error contracts', () => {
  it.each([
    [400, 'HTTP_ERROR'], [401, 'UNAUTHORIZED'], [403, 'FORBIDDEN'], [404, 'NOT_FOUND'],
    [409, 'CONFLICT'], [413, 'HTTP_ERROR'], [415, 'HTTP_ERROR'], [422, 'HTTP_ERROR'],
    [500, 'UPSTREAM_ERROR'], [502, 'UPSTREAM_ERROR'], [503, 'UPSTREAM_ERROR'],
  ])('maps HTTP %i to %s with one fetch', async (status, code) => {
    const { client, fetcher } = setup()
    fetcher.mockResolvedValue(Response.json({
      error: 'provider_error', requestId, fieldErrors: [{ field: 'name', code: 'invalid' }],
    }, { status, headers: status === 401 ? { 'WWW-Authenticate': 'Bearer' } : {} }))
    await expectApiError(client.updateWorkspace(workspaceNumber, updateBody), { code, status })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['45', 45],
    ['Thu, 01 Jan 2026 00:00:45 GMT', 45],
    ['Wed, 31 Dec 2025 23:59:59 GMT', 0],
    ['0', 0],
    ['-1', undefined],
    ['invalid', undefined],
    ['9007199254740992', undefined],
    [null, undefined],
  ] as const)('maps 429 Retry-After %s to %s seconds without retrying', async (header, retryAfterSeconds) => {
    const { client, fetcher } = setup()
    const dateNow = vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 0, 1))
    try {
      fetcher.mockResolvedValue(Response.json({ error: 'rate_limited', retryAfter: 45 }, {
        status: 429, headers: header === null ? {} : { 'Retry-After': header },
      }))
      await expectApiError(client.deployNetworks(deploymentBody, { idempotencyKey: transportKey }), {
        code: 'RATE_LIMITED', status: 429, retryAfterSeconds,
      })
      expect(fetcher).toHaveBeenCalledTimes(1)
    } finally {
      dateNow.mockRestore()
    }
  })

  it('maps an aborted fetch to TIMEOUT with one fetch', async () => {
    const { client, fetcher } = setup(5)
    fetcher.mockImplementation(async (_url, init) => {
      const signal = init?.signal
      if (!signal) throw new Error('Expected an AbortSignal')
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    })
    await expectApiError(client.getDashboard(), { code: 'TIMEOUT' })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
  })

  it('maps a fetch rejection to NETWORK_ERROR with one fetch', async () => {
    const { client, fetcher } = setup()
    fetcher.mockRejectedValue(new TypeError('fetch failed'))
    await expectApiError(client.getCatalog(), { code: 'NETWORK_ERROR' })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('maps an abort during response JSON reading to TIMEOUT with the response status', async () => {
    const { client, fetcher } = setup(5)
    fetcher.mockImplementation(async (_url, init) => {
      const signal = init?.signal
      if (!signal) throw new Error('Expected an AbortSignal')
      return new Response(new ReadableStream({
        start(controller) {
          signal.addEventListener('abort', () => controller.error(signal.reason), { once: true })
        },
      }), { status: 200 })
    })
    await expectApiError(client.getPaygRate(), { code: 'TIMEOUT', status: 200 })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('maps malformed success JSON to INVALID_RESPONSE with one fetch', async () => {
    const { client, fetcher } = setup()
    fetcher.mockResolvedValue(new Response('{"lowestRatePerGb":', {
      status: 200, headers: { 'Content-Type': 'application/json' },
    }))
    await expectApiError(client.getPaygRate(), { code: 'INVALID_RESPONSE', status: 200 })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it.each(['', 'invalid', `akp_${'a'.repeat(63)}`, `akp_${'A'.repeat(64)}`])('rejects an invalid API key before fetching (%#)', async invalidKey => {
    const fetcher = vi.fn<typeof fetch>()
    const create = async () => createMitceClient({ apiKey: invalidKey, fetcher })
    await expectApiError(create(), { code: 'INVALID_API_KEY' })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it.each(pathCases)('%s rejects empty and dot path arguments before fetching', (_name, endpoint) => {
    const { client, fetcher } = setup()
    for (const pathValue of ['', '.', '..']) {
      expect(() => endpoint.invoke(client, { pathValue })).toThrow(TypeError)
    }
    expect(fetcher).not.toHaveBeenCalled()
  })
})
