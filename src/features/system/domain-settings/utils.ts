import { ApiClientError } from '../../../app/api'

import type { Challenge, DomainHealth, DomainItem, DomainKind, DomainPayload, DomainsResponse, ProbeState, VerificationStatus } from './types'
import { PASSING, FAILING, WAITING, REASON_TEXT } from './types'

export function errorText(cause: unknown): string {
  if (cause instanceof DOMException && cause.name === 'AbortError') return ''
  if (cause instanceof ApiClientError) return stripPeriod(cause.message)
  if (cause instanceof Error && cause.message) return stripPeriod(cause.message)
  return '操作失败'
}

/** 400 names the offending field and key; 422 means the body shape itself was rejected. */
export function platformErrorText(cause: unknown): string {
  if (cause instanceof ApiClientError) {
    if (cause.status === 400) return stripPeriod(cause.message) || '平台配置无效'
    if (cause.status === 422) return `请求格式无效：${stripPeriod(cause.message) || '请稍后重试'}`
    return stripPeriod(cause.message) || '保存平台设置失败'
  }
  return errorText(cause) || '保存平台设置失败'
}

export function formatTime(value: string | null): string {
  if (!value) return '未记录'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString('zh-CN', { hour12: false })
}

export function domainTabTo(kind: DomainKind, search: string, pathname: string): string {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search)
  if (kind === 'subscription') params.set('domainKind', 'subscription')
  else params.delete('domainKind')
  const next = params.toString()
  return `${pathname}${next ? `?${next}` : ''}`
}

export function verificationOf(value: string | undefined): VerificationStatus {
  return value === 'verified' || value === 'failed' || value === 'pending' ? value : 'pending'
}

/** Unknown probe payloads stay unchecked. A missing check must not look healthy. */
export function readProbe(value: unknown): ProbeState {
  if (typeof value === 'string') {
    const key = value.trim().toLowerCase()
    if (PASSING.has(key)) return 'ok'
    if (FAILING.has(key)) return 'failed'
    if (WAITING.has(key)) return 'pending'
    return 'unchecked'
  }
  if (value && typeof value === 'object') {
    const record = value as { status?: unknown; state?: unknown; ok?: unknown }
    if ('status' in record || 'state' in record) return readProbe(record.status ?? record.state)
    if (record.ok === true) return 'ok'
    if (record.ok === false) return 'failed'
  }
  return 'unchecked'
}

export function probeOf(health: DomainHealth, key: 'https' | 'service'): ProbeState {
  if (!health || typeof health !== 'object') return 'unchecked'
  if (key === 'service') return readProbe(health.service ?? health.reachability)
  return readProbe(health[key])
}

export function stripPeriod(text: string): string {
  return text.replace(/。+$/u, '')
}

export function reasonOf(cause: unknown): string | null {
  if (!(cause instanceof ApiClientError) || !cause.details || typeof cause.details !== 'object') return null
  const reason = (cause.details as { reason?: unknown }).reason
  return typeof reason === 'string' && reason ? reason : null
}

export function failureText(reason: string, fallback = ''): string {
  const known = REASON_TEXT[reason]
  const detail = stripPeriod(known ?? fallback)
  return detail ? `验证失败：${detail}（${reason}）` : `验证失败（${reason}）`
}

/** Same acceptance rule as the backend drawer: 43-char nonce, plus challenge id and expiry. */
export function acceptedChallenge(value: unknown): value is Challenge {
  if (!value || typeof value !== 'object') return false
  const record = value as { nonce?: unknown; challengeId?: unknown; expiresAt?: unknown }
  return typeof record.nonce === 'string' && /^[A-Za-z0-9_-]{43}$/u.test(record.nonce)
    && typeof record.challengeId === 'string' && record.challengeId !== ''
    && typeof record.expiresAt === 'string' && record.expiresAt !== ''
}

export function asHealth(value: unknown): DomainHealth {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as DomainHealth
}

export function asDomain(input: DomainPayload, kind: DomainKind, primaryId: string | null, base?: DomainItem | null): DomainItem | null {
  const id = input.id ?? base?.id
  const hostname = input.hostname ?? base?.hostname
  if (!id || !hostname) return null
  const purpose = input.purpose === 'panel' || input.purpose === 'subscription' ? input.purpose : base?.purpose ?? kind
  return {
    id,
    hostname,
    purpose,
    note: input.note ?? base?.note ?? '',
    enabled: typeof input.enabled === 'boolean' ? input.enabled : base?.enabled ?? false,
    isPrimary: id === primaryId || input.isPrimary === true,
    verificationStatus: input.verificationStatus ? verificationOf(input.verificationStatus) : base?.verificationStatus ?? 'pending',
    health: input.health === undefined ? base?.health ?? null : asHealth(input.health),
    verifiedAt: input.verifiedAt === undefined ? base?.verifiedAt ?? null : input.verifiedAt,
    updatedAt: input.updatedAt ?? base?.updatedAt ?? '',
    createdAt: input.createdAt ?? base?.createdAt ?? '',
    lastCheckAt: input.lastCheckAt === undefined ? base?.lastCheckAt ?? null : input.lastCheckAt,
    lastCheckError: input.lastCheckError === undefined ? base?.lastCheckError ?? null : input.lastCheckError,
  }
}

export function normalizeList(items: DomainPayload[] | undefined, kind: DomainKind, primaryId: string | null) {
  const source = items ?? []
  const resolved = primaryId && source.some((item) => item.id === primaryId)
    ? primaryId
    : source.find((item) => item.isPrimary)?.id ?? null
  const normalized = source.flatMap((item) => {
    const domain = asDomain(item, kind, resolved)
    return domain ? [domain] : []
  })
  return { items: normalized, primaryId: resolved }
}

export function normalizeResponse(data: {
  panel?: DomainPayload[]
  subscription?: DomainPayload[]
  primaryPanelDomainId?: string | null
  primarySubscriptionDomainId?: string | null
  restrictionEnabled?: boolean
}): DomainsResponse {
  const panel = normalizeList(data.panel, 'panel', data.primaryPanelDomainId ?? null)
  const subscription = normalizeList(data.subscription, 'subscription', data.primarySubscriptionDomainId ?? null)
  return {
    panel: panel.items,
    subscription: subscription.items,
    primaryPanelDomainId: panel.primaryId,
    primarySubscriptionDomainId: subscription.primaryId,
    restrictionEnabled: data.restrictionEnabled === true,
  }
}

export function sortDomains(items: DomainItem[]): DomainItem[] {
  return [...items].sort((a, b) => {
    if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1
    const created = a.createdAt.localeCompare(b.createdAt)
    if (created !== 0) return created
    return a.id.localeCompare(b.id)
  })
}

export function primaryIdOf(data: DomainsResponse, kind: DomainKind): string | null {
  return kind === 'panel' ? data.primaryPanelDomainId : data.primarySubscriptionDomainId
}

export function withKind(current: DomainsResponse, kind: DomainKind, items: DomainItem[], primaryId: string | null): DomainsResponse {
  return kind === 'panel'
    ? { ...current, panel: items, primaryPanelDomainId: primaryId }
    : { ...current, subscription: items, primarySubscriptionDomainId: primaryId }
}

export function replaceItem(items: DomainItem[], domain: DomainItem): DomainItem[] {
  return items.some((item) => item.id === domain.id)
    ? items.map((item) => item.id === domain.id ? domain : item)
    : [...items, domain]
}

export function canBePrimary(item: DomainItem): boolean {
  return item.verificationStatus === 'verified' && item.enabled
}

// A verified domain can be switched on even while another domain holds the
// primary role — that is the documented path to promoting it afterwards. Only
// an unverified domain cannot be enabled, and the primary never toggles off
// from this control.
export function canToggleEnabled(item: DomainItem): boolean {
  return !item.isPrimary && item.verificationStatus === 'verified'
}

export function switchReason(item: DomainItem): string {
  if (item.isPrimary) return '请先切换主链接'
  if (item.verificationStatus !== 'verified' && !item.enabled) return '请先验证'
  return ''
}

export async function readDomainProof(hostname: string, nonce: string, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(`https://${hostname}/.well-known/subpanel-verify?challenge=${nonce}`, {
    method: 'GET',
    mode: 'cors',
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  })
  if (response.status !== 200 || !response.body) throw new Error('无法读取该域名上的验证证明')
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let size = 0
  let json = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > 4096) {
        void reader.cancel().catch(() => undefined)
        throw new Error('域名验证响应超过 4 KiB')
      }
      json += decoder.decode(value, { stream: true })
    }
    return JSON.parse(json + decoder.decode()) as unknown
  } finally {
    reader.releaseLock()
  }
}
