import type { ActivationState } from '../plans/my-plan-model'
import type { TrafficLedgerData } from '../plans/traffic-model'
import { useCallback, useEffect, useState } from 'react'
import { api, ApiClientError } from '../../app/api'

export const unifiedSubscriptionPath = '/api/user/subscription'
export const subscriptionStatus = { active: '有效', expired: '已过期', pending: '待生效', disabled: '已停用', none: '未开通' }

export type PlanSubscriptionPackage = ActivationState & TrafficLedgerData & {
  instanceId: string
  planId: string
  name: string
  status: string
  bucket: string
  startsAt: number
  expiresAt: number | null
  permanent: boolean
  nodeCount: number
  providerUsage?: { usedBytes: number; quotaBytes: number | null; capturedAt: number | null }
}

export type UnifiedSubscription = {
  /** 'plans' once the user holds plan instances; 'templates' is the earlier model. */
  source?: 'plans' | 'templates'
  status: keyof typeof subscriptionStatus
  /** 聚合订阅展示名（品牌名.用户名）。 */
  name?: string | null
  expiresAt: string | null
  lastExpiredAt: string | null
  permanent: boolean
  subscriptionUrl: string | null
  supportedFormats: string[]
  importPlatforms: { platform: string; displayName: string }[]
  hasAvailableNodes: boolean
  nodeCount: number
  /** Per-instance list; absent on the template-derived model. */
  packages?: PlanSubscriptionPackage[]
  nextExpiryAt?: string | null
  expiringSoonCount?: number
}

export type SubscriptionNode = { name: string; protocol: string }

export function subscriptionError(error: unknown, fallback: string) {
  if (error instanceof ApiClientError) {
    if (error.status === 429) return '请求过于频繁，请稍后重试'
    if (error.code === 'BINDING_CONFLICT') return '授权已更新，请刷新后重试'
  }
  return fallback
}

type State = { kind: 'loading' } | { kind: 'legacy' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; summary: UnifiedSubscription }

export function useUnifiedSubscription() {
  const [state, setState] = useState<State>({ kind: 'loading' })
  const [revision, setRevision] = useState(0)
  const reload = useCallback(() => setRevision(value => value + 1), [])
  useEffect(() => {
    const controller = new AbortController()
    void api<UnifiedSubscription>(unifiedSubscriptionPath, { signal: controller.signal, cache: 'no-store' })
      .then(summary => {
        if (!controller.signal.aborted) setState({ kind: 'ready', summary })
      })
      .catch(error => {
        if (controller.signal.aborted) return
        setState(error instanceof ApiClientError && error.code === 'UNIFIED_SUBSCRIPTION_DISABLED'
          ? { kind: 'legacy' }
          : { kind: 'error', message: subscriptionError(error, '加载订阅失败') })
      })
    return () => controller.abort()
  }, [revision])
  return { state, reload }
}

export type SubscriptionPresentation = Pick<UnifiedSubscription, 'importPlatforms'> & { ownsInstances: boolean }

export function useSubscriptionPresentation() {
  const [state, setState] = useState<
    { kind: 'loading' } | { kind: 'legacy' } | { kind: 'error' } |
    { kind: 'ready'; presentation: SubscriptionPresentation }
  >({ kind: 'loading' })
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    void api<SubscriptionPresentation>(`${unifiedSubscriptionPath}/presentation`, { signal: controller.signal, cache: 'no-store' })
      .then(presentation => {
        if (!controller.signal.aborted) setState({ kind: 'ready', presentation })
      })
      .catch(cause => {
        if (!controller.signal.aborted) setState({ kind: cause instanceof ApiClientError &&
          cause.code === 'UNIFIED_SUBSCRIPTION_DISABLED' ? 'legacy' : 'error' })
      })
    return () => controller.abort()
  }, [revision])
  return { state, reload: () => setRevision(value => value + 1) }
}
