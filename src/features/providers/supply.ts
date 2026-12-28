import { useEffect, useState } from 'react'
import { api } from '../../app/api'

export const root = '/api/admin/providers'
export const money = (cents: number) => cents == null ? '—' : '$' + (cents / 100).toFixed(2)
export const rate = (n: number) => (n * 100).toLocaleString('zh-CN', { maximumFractionDigits: 1 }) + '%'
export const gib = 2 ** 30
export const traffic = (n: number) => n >= gib ? (n / gib).toFixed(2) + ' GiB' : (n / 2 ** 20).toFixed(2) + ' MiB'
export const failure = (e: unknown) => e instanceof Error ? e.message : '操作失败，请重试'

export type Template = {
  id: string; accountId: string; planId: string | null; name: string; billingMode: 'plan' | 'payg'
  slotsPerPool: number; slotTrafficBytes: number; slotDeviceLimit: number; candidateRegions: string[]
  estimatedMonthlyCostCents: number; enabled: boolean
}
export type Pool = {
  id: string; templateId: string; workspaceNumber: number | null; status: string; billingMode: string
  slotCapacity: number; slotsUsed: number; fillRate: number; allowanceBytes: number; usedBytes: number
  monthlyCostCents: number; renewStatus: 'auto' | 'manual' | 'cancelled'; cycleEndAt: string | null
}
export type Slot = {
  id: string; poolId: string; templateId: string; userLabel: string; region: string; status: string
  trafficQuotaBytes: number; usedBytes: number; deviceLimit: number; costCents: number
}
type Usage = { usedBytes: number; costCents: number }
export type Summary = {
  pools: (Usage & { poolId: string; fillRate: number })[]
  slots: (Usage & { slotId: string })[]
}

export function useSupply<T>(path: string, version = 0): { data?: T; error?: string } {
  const key = path + ':' + version
  const [result, setResult] = useState<{ key: string; data?: T; error?: string }>()
  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    const { signal } = controller
    void api<T>(root + path, { signal }).then(
      data => { if (!signal.aborted) setResult({ key, data }) },
      cause => { if (!signal.aborted) setResult({ key, error: failure(cause) }) },
    )
    return () => controller.abort()
  }, [path, key])
  return result?.key === key ? result : {}
}

export function templateBody(t: Template) {
  const { accountId, planId, name, billingMode, slotsPerPool, slotTrafficBytes, slotDeviceLimit, candidateRegions, enabled } = t
  return { accountId, planId, name, billingMode, slotsPerPool, slotTrafficBytes, slotDeviceLimit, candidateRegions, enabled }
}
