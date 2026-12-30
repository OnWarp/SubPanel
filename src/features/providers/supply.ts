import { useEffect, useRef, useState } from 'react'
import { api } from '../../app/api'

export const root = '/api/admin/providers'
export const money = (cents: number) => cents == null ? '—' : '$' + (cents / 100).toFixed(2)
// Same rounding as worker/plans/service.ts. A spending cap is not a quote.
export function slotCost(monthlyCents: number | undefined, slots: number, seconds?: number | null) {
  if (!monthlyCents || monthlyCents < 0 || !Number.isSafeInteger(slots) || slots <= 0) return null
  return Math.ceil(monthlyCents / slots * ((seconds ?? 30 * 86400) / 86400) / 30)
}

export const rate = (n: number) => (n * 100).toLocaleString('zh-CN', { maximumFractionDigits: 1 }) + '%'
export const gib = 2 ** 30
export const traffic = (n: number) => n >= gib ? (n / gib).toFixed(2) + ' GiB' : (n / 2 ** 20).toFixed(2) + ' MiB'
export const failure = (e: unknown) => e instanceof Error ? e.message : '操作失败，请重试'

export type Template = {
  id: string; accountId: string; planId: string | null; name: string; billingMode: 'plan' | 'payg'
  slotsPerPool: number; slotTrafficBytes: number; slotDeviceLimit: number; candidateRegions: string[]
  estimatedMonthlyCostCents: number; enabled: boolean
  protocolId: string; speedOptionId: string; ipOptionId: string; trafficPlanNumber: string | null
}
export type Pool = {
  id: string; templateId: string; workspaceNumber: string | null; status: string; billingMode: string
  slotCapacity: number; slotsUsed: number; fillRate: number; allowanceBytes: number; usedBytes: number
  monthlyCostCents: number; renewStatus: 'auto' | 'manual' | 'cancelled'; cycleEndAt: string | null
}
export type Slot = {
  id: string; poolId: string; templateId: string; userLabel: string; userId: string; expiresAt: string | null; region: string; status: string
  trafficQuotaBytes: number; usedBytes: number; deviceLimit: number; costCents: number
}
type Usage = { usedBytes: number; costCents: number }
export type Summary = {
  pools: (Usage & { poolId: string; fillRate: number })[]
  slots: (Usage & { slotId: string })[]
}

const readSupply = <T,>(path: string, signal: AbortSignal) => api<T>(path.startsWith('/api/') ? path : root + path, { signal })

export function useSupply<T>(path: string, version = 0, read = readSupply<T>, onRefreshError?: (message: string) => void): { data?: T; error?: string } {
  const [result, setResult] = useState<{ path: string; version: number; data?: T; error?: string }>()
  const latest = useRef<typeof result>(undefined)
  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    const { signal } = controller
    void read(path, signal).then(data => {
      if (signal.aborted) return
      latest.current = { path, version, data }
      setResult(latest.current)
    }, cause => {
      if (signal.aborted) return
      const error = failure(cause).trim().replace(/[。.]$/, '')
      if (onRefreshError && latest.current?.path === path && latest.current.data !== undefined) onRefreshError(error)
      else {
        latest.current = { path, version, error }
        setResult(latest.current)
      }
    })
    return () => controller.abort()
  }, [path, version, read, onRefreshError])
  return result?.path === path && (result.version === version || (onRefreshError && result.data !== undefined)) ? result : {}
}
