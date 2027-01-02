import { z } from 'zod'
import type { OverviewProviderUsage, OverviewRemoteSources } from '../../../shared/admin-overview'

export const labels = {
  provision_failed: '开通失败', quota_near_full: '额度将满', low_balance: '低余额',
  expiring_soon: '到期将至', pool_full: '池满', key_invalid: '金钥失效',
}
const type = z.enum(Object.keys(labels) as (keyof typeof labels)[])
const count = z.int().nonnegative()
const overview = z.object({
  dataReady: z.boolean().optional(),
  onSalePlans: count, activeInstances: count,
  pools: z.object({ total: count, fillRate: z.number(), freeSlots: count }),
  balanceMinor: z.int().nullable(), monthCostMinor: z.int(), monthRevenueMinor: z.int().nullable(),
  providerAccounts: count.optional(),
  providerPlans: count.optional(),
  providerUsage: z.object({
    usedBytes: count, quotaBytes: count.nullable(), measuredSlots: count, latestCapturedAt: count,
  } satisfies Record<keyof OverviewProviderUsage, z.ZodType>).nullable().optional(),
  remoteSources: z.object({
    total: count, enabled: count,
    recent: z.array(z.object({ id: z.string(), name: z.string(), enabled: z.boolean(),
      lastAttemptAt: z.string().nullable(), failed: z.boolean() })),
  } satisfies Record<keyof OverviewRemoteSources, z.ZodType>).nullable().optional(),
  exceptions: z.partialRecord(type, count),
})
const exceptions = z.array(z.object({
  type, severity: z.string(), title: z.string(), detail: z.string(), actionLabel: z.string().min(1),
  target: z.object({ kind: z.enum(['pool', 'slot', 'account', 'user']), id: z.string().min(1) }),
}))

export function priority(severity: string) {
  switch (severity.toLowerCase()) {
    case 'critical': return 4
    case 'high': case 'danger': case 'error': return 3
    case 'medium': case 'warning': case 'warn': return 2
    default: return 1
  }
}

export function parseOverview(value: unknown) {
  return overview.safeParse(value).data ?? null
}

export function parseExceptions(value: unknown) {
  return exceptions.safeParse(value).data?.sort((a, b) => priority(b.severity) - priority(a.severity)) ?? null
}
