import { MITCE_API_KEY_PATTERN } from '../../../shared/provider-accounts.js'
import type {
  AnnouncementFeed,
  CatalogCountryRegionsResponse,
  CatalogProtocolsResponse,
  CatalogResponse,
  CatalogSpeedOptionsResponse,
  CustomerNetworkTraffic,
  DashboardResponse,
  GetAccountBudgetResponse,
  GetBillingOverviewResponse,
  GetDailyBillingResponse,
  GetNetworkTrafficQuery,
  GetPaygRateResponse,
  GetProtocolsQuery,
  GetTrafficPlanResponse,
  GetTrafficPlanStatusResponse,
  ListNetworkUsageQuery,
  NetworkProvisionRequest,
  NetworkProvisionResponse,
  NetworkSpecifications,
  NetworkSpecificationsUpdateRequest,
  NetworkSpecificationsUpdateResponse,
  NetworkTrafficLimitRequest,
  OkResponse,
  PublicNumber,
  PurchaseTrafficPlanRequest,
  PurchaseTrafficPlanResponse,
  QuoteTrafficPlanUpgradeRequest,
  QuoteTrafficPlanUpgradeResponse,
  UpdateAccountBudgetRequest,
  WorkspaceCreateRequest,
  WorkspaceCreateResponse,
  WorkspaceDetailResponse,
  WorkspaceListResponse,
  WorkspaceSubscriptionRevisionRequest,
  WorkspaceSubscriptionStatus,
  WorkspaceSubscriptionUrl,
  WorkspaceUpdateRequest,
  WorkspaceUsageNetworkPage,
  WorkspaceUsageOverview,
} from './types.js'

export const MITCE_API_BASE = 'https://console.mitce.io/api/v1'
export const MITCE_TIMEOUT_MS = 8_000
const maxResponseBytes = 4 * 1024 * 1024

const statusCodes = {
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  429: 'RATE_LIMITED',
} as const

type MitceErrorCode = (typeof statusCodes)[keyof typeof statusCodes]
  | 'UPSTREAM_ERROR' | 'HTTP_ERROR' | 'TIMEOUT' | 'NETWORK_ERROR' | 'INVALID_RESPONSE' | 'INVALID_API_KEY'

export class MitceApiError extends Error {
  readonly code: MitceErrorCode
  readonly status?: number
  readonly retryAfterSeconds?: number

  constructor(code: MitceErrorCode, status?: number, retryAfterSeconds?: number) {
    super(`Mitce API: ${code}${status === undefined ? '' : ` (HTTP ${status})`}`)
    this.name = 'MitceApiError'
    this.code = code
    this.status = status
    this.retryAfterSeconds = retryAfterSeconds
  }
}

export type MitceConditionalResult<T> =
  | { notModified: true; etag: string }
  | { notModified: false; etag: string | null; data: T }

export type MitceWriteOptions = {
  /** Optional transport header. Keep the body's documented requestId/requestKey stable across retries. */
  idempotencyKey?: string
}

type RequestOptions = {
  body?: unknown
  query?: Record<string, string | readonly string[] | undefined>
  idempotencyKey?: string
}

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE'

function pathSegment(value: string): string {
  if (value === '' || value === '.' || value === '..') throw new TypeError('Invalid Mitce path parameter')
  return encodeURIComponent(value)
}

function retryAfterSeconds(value: string | null): number | undefined {
  if (!value) return undefined
  if (/^\d+$/.test(value)) {
    const seconds = Number(value)
    return Number.isSafeInteger(seconds) ? seconds : undefined
  }
  if (!/^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value)) return undefined
  const date = Date.parse(value)
  return Number.isFinite(date) ? Math.max(0, Math.ceil((date - Date.now()) / 1_000)) : undefined
}

function discardBody(response: Response) {
  void response.body?.cancel().catch(() => undefined)
}

export function createMitceClient({
  apiKey,
  fetcher = fetch,
  timeoutMs = MITCE_TIMEOUT_MS,
}: {
  apiKey: string
  fetcher?: typeof fetch
  timeoutMs?: number
}) {
  if (!MITCE_API_KEY_PATTERN.test(apiKey)) throw new MitceApiError('INVALID_API_KEY')

  async function send(method: Method, path: string, options: RequestOptions, etag?: string) {
    const url = new URL(`${MITCE_API_BASE}/${path}`)
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (typeof value === 'string') url.searchParams.append(key, value)
      else for (const item of value ?? []) url.searchParams.append(key, item)
    }

    const headers = new Headers({ Accept: 'application/json', Authorization: `Bearer ${apiKey}` })
    if (etag) headers.set('If-None-Match', etag)
    if (options.idempotencyKey !== undefined) headers.set('Idempotency-Key', options.idempotencyKey)
    const body = options.body === undefined ? undefined : JSON.stringify(options.body)
    if (body !== undefined) headers.set('Content-Type', 'application/json')

    const signal = AbortSignal.timeout(timeoutMs)
    // Node honors credentials explicitly. Workers have no ambient cookie jar.
    const init: RequestInit & { credentials: 'omit' } = {
      method, headers, body, signal, credentials: 'omit', redirect: 'manual',
    }
    let response: Response
    try {
      response = await fetcher(url.href, init)
    } catch {
      throw new MitceApiError(signal.aborted ? 'TIMEOUT' : 'NETWORK_ERROR')
    }

    if (response.status === 304 && etag) return { response, signal }
    if (!response.ok) {
      discardBody(response)
      const { status } = response
      const code = statusCodes[status as keyof typeof statusCodes] ?? (status >= 500 ? 'UPSTREAM_ERROR' : 'HTTP_ERROR')
      // The caller decides when to retry. Each client invocation makes one request.
      throw new MitceApiError(code, status, retryAfterSeconds(response.headers.get('Retry-After')))
    }
    return { response, signal }
  }

  async function readJson<T>(response: Response, signal: AbortSignal): Promise<T> {
    const reader = response.body?.getReader()
    try {
      if (!reader) throw new MitceApiError('INVALID_RESPONSE', response.status)
      const decoder = new TextDecoder()
      let bytes = 0
      let json = ''
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        bytes += value.byteLength
        if (bytes > maxResponseBytes) {
          void reader.cancel().catch(() => undefined)
          throw new MitceApiError('INVALID_RESPONSE', response.status)
        }
        json += decoder.decode(value, { stream: true })
      }
      return JSON.parse(json + decoder.decode()) as T
    } catch {
      throw new MitceApiError(signal.aborted ? 'TIMEOUT' : 'INVALID_RESPONSE', response.status)
    } finally {
      reader?.releaseLock()
    }
  }

  async function request<T>(method: Method, path: string, options: RequestOptions = {}): Promise<T> {
    const { response, signal } = await send(method, path, options)
    return readJson<T>(response, signal)
  }

  async function conditional<T>(
    method: 'GET',
    path: string,
    { etag, ...options }: RequestOptions & { etag?: string },
  ): Promise<MitceConditionalResult<T>> {
    const { response, signal } = await send(method, path, options, etag)
    const responseEtag = response.headers.get('ETag')
    if (response.status === 304 && etag) return { notModified: true, etag: responseEtag ?? etag }
    return { notModified: false, etag: responseEtag, data: await readJson<T>(response, signal) }
  }

  return {
    getDashboard(etag?: string) {
      return conditional<DashboardResponse>('GET', 'dashboard', { etag })
    },
    getCatalog(etag?: string) {
      return conditional<CatalogResponse>('GET', 'catalog', { etag })
    },
    getCountryRegions(code: string, etag?: string) {
      return conditional<CatalogCountryRegionsResponse>('GET', `catalog/countries/${pathSegment(code)}`, { etag })
    },
    getProtocols(query: GetProtocolsQuery) {
      return request<CatalogProtocolsResponse>('GET', 'catalog/protocols', { query })
    },
    getSpeedOptions(query: GetProtocolsQuery, etag?: string) {
      return conditional<CatalogSpeedOptionsResponse>('GET', 'catalog/speed-options', { query, etag })
    },
    getPaygRate() {
      return request<GetPaygRateResponse>('GET', 'billing/traffic-plans/payg-rate')
    },
    listWorkspaces() {
      return request<WorkspaceListResponse>('GET', 'workspaces')
    },
    getWorkspace(workspaceNumber: PublicNumber) {
      return request<WorkspaceDetailResponse>('GET', `workspaces/${pathSegment(workspaceNumber)}`)
    },
    getTrafficPlan(workspaceNumber: PublicNumber) {
      return request<GetTrafficPlanResponse>('GET', `workspaces/${pathSegment(workspaceNumber)}/traffic-plan`)
    },
    getTrafficPlanStatus(workspaceNumber: PublicNumber) {
      return request<GetTrafficPlanStatusResponse>('GET', `workspaces/${pathSegment(workspaceNumber)}/traffic-plan/status`)
    },
    getUsageOverview(workspaceNumber: PublicNumber) {
      return request<WorkspaceUsageOverview>('GET', `workspaces/${pathSegment(workspaceNumber)}/usage/overview`)
    },
    listNetworkUsage(workspaceNumber: PublicNumber, query: ListNetworkUsageQuery = {}) {
      return request<WorkspaceUsageNetworkPage>('GET', `workspaces/${pathSegment(workspaceNumber)}/usage/networks`, { query })
    },
    getNetworkTraffic(networkNumber: PublicNumber, query: GetNetworkTrafficQuery) {
      return request<CustomerNetworkTraffic>('GET', `networks/${pathSegment(networkNumber)}/traffic`, { query })
    },
    getNetworkSpecifications(networkNumber: PublicNumber) {
      return request<NetworkSpecifications>('GET', `networks/${pathSegment(networkNumber)}/specifications`)
    },
    getBillingOverview() {
      return request<GetBillingOverviewResponse>('GET', 'billing/overview')
    },
    getDailyBilling() {
      return request<GetDailyBillingResponse>('GET', 'billing/daily')
    },
    getWorkspaceDailyBilling(workspaceNumber: PublicNumber) {
      return request<GetDailyBillingResponse>('GET', `workspaces/${pathSegment(workspaceNumber)}/billing/daily`)
    },
    getAnnouncements() {
      return request<AnnouncementFeed>('GET', 'announcements')
    },
    getSubscriptionStatus(workspaceNumber: PublicNumber) {
      return request<WorkspaceSubscriptionStatus>('GET', `workspaces/${pathSegment(workspaceNumber)}/subscription`)
    },
    getAccountBudget() {
      return request<GetAccountBudgetResponse>('GET', 'account/budget')
    },
    getWorkspaceBudget(workspaceNumber: PublicNumber) {
      return request<GetAccountBudgetResponse>('GET', `workspaces/${pathSegment(workspaceNumber)}/budget`)
    },
    createWorkspace(body: WorkspaceCreateRequest, options: MitceWriteOptions = {}) {
      return request<WorkspaceCreateResponse>('POST', 'workspaces', { body, idempotencyKey: options.idempotencyKey })
    },
    updateWorkspace(workspaceNumber: PublicNumber, body: WorkspaceUpdateRequest, options: MitceWriteOptions = {}) {
      return request<OkResponse>('PATCH', `workspaces/${pathSegment(workspaceNumber)}`, { body, idempotencyKey: options.idempotencyKey })
    },
    deleteWorkspace(workspaceNumber: PublicNumber, options: MitceWriteOptions = {}) {
      return request<OkResponse>('DELETE', `workspaces/${pathSegment(workspaceNumber)}`, { idempotencyKey: options.idempotencyKey })
    },
    deployNetworks(body: NetworkProvisionRequest, options: MitceWriteOptions = {}) {
      return request<NetworkProvisionResponse>('POST', 'networks', { body, idempotencyKey: options.idempotencyKey })
    },
    pauseNetwork(networkNumber: PublicNumber, options: MitceWriteOptions = {}) {
      return request<OkResponse>('POST', `networks/${pathSegment(networkNumber)}/pause`, { idempotencyKey: options.idempotencyKey })
    },
    resumeNetwork(networkNumber: PublicNumber, options: MitceWriteOptions = {}) {
      return request<OkResponse>('POST', `networks/${pathSegment(networkNumber)}/resume`, { idempotencyKey: options.idempotencyKey })
    },
    deleteNetwork(networkNumber: PublicNumber, options: MitceWriteOptions = {}) {
      return request<OkResponse>('DELETE', `networks/${pathSegment(networkNumber)}`, { idempotencyKey: options.idempotencyKey })
    },
    setNetworkTrafficLimit(networkNumber: PublicNumber, body: NetworkTrafficLimitRequest, options: MitceWriteOptions = {}) {
      return request<OkResponse>('PATCH', `networks/${pathSegment(networkNumber)}/traffic-limit`, { body, idempotencyKey: options.idempotencyKey })
    },
    updateNetworkSpecifications(networkNumber: PublicNumber, body: NetworkSpecificationsUpdateRequest, options: MitceWriteOptions = {}) {
      return request<NetworkSpecificationsUpdateResponse>('PATCH', `networks/${pathSegment(networkNumber)}/specifications`, { body, idempotencyKey: options.idempotencyKey })
    },
    enableSubscription(workspaceNumber: PublicNumber, body: WorkspaceSubscriptionRevisionRequest, options: MitceWriteOptions = {}) {
      return request<WorkspaceSubscriptionStatus>('POST', `workspaces/${pathSegment(workspaceNumber)}/subscription/enable`, { body, idempotencyKey: options.idempotencyKey })
    },
    disableSubscription(workspaceNumber: PublicNumber, body: WorkspaceSubscriptionRevisionRequest, options: MitceWriteOptions = {}) {
      return request<WorkspaceSubscriptionStatus>('POST', `workspaces/${pathSegment(workspaceNumber)}/subscription/disable`, { body, idempotencyKey: options.idempotencyKey })
    },
    rotateSubscription(workspaceNumber: PublicNumber, body: WorkspaceSubscriptionRevisionRequest, options: MitceWriteOptions = {}) {
      return request<WorkspaceSubscriptionStatus>('POST', `workspaces/${pathSegment(workspaceNumber)}/subscription/rotate`, { body, idempotencyKey: options.idempotencyKey })
    },
    getSubscriptionUrl(workspaceNumber: PublicNumber) {
      return request<WorkspaceSubscriptionUrl>('GET', `workspaces/${pathSegment(workspaceNumber)}/subscription/url`)
    },
    purchaseTrafficPlan(workspaceNumber: PublicNumber, body: PurchaseTrafficPlanRequest, options: MitceWriteOptions = {}) {
      return request<PurchaseTrafficPlanResponse>('POST', `workspaces/${pathSegment(workspaceNumber)}/traffic-plan`, { body, idempotencyKey: options.idempotencyKey })
    },
    quoteTrafficPlanUpgrade(workspaceNumber: PublicNumber, body: QuoteTrafficPlanUpgradeRequest, options: MitceWriteOptions = {}) {
      return request<QuoteTrafficPlanUpgradeResponse>('POST', `workspaces/${pathSegment(workspaceNumber)}/traffic-plan/upgrade/quote`, { body, idempotencyKey: options.idempotencyKey })
    },
    updateAccountBudget(body: UpdateAccountBudgetRequest, options: MitceWriteOptions = {}) {
      return request<GetAccountBudgetResponse>('PATCH', 'account/budget', { body, idempotencyKey: options.idempotencyKey })
    },
    updateWorkspaceBudget(workspaceNumber: PublicNumber, body: UpdateAccountBudgetRequest, options: MitceWriteOptions = {}) {
      return request<GetAccountBudgetResponse>('PATCH', `workspaces/${pathSegment(workspaceNumber)}/budget`, { body, idempotencyKey: options.idempotencyKey })
    },
  }
}

export type MitceClient = ReturnType<typeof createMitceClient>
