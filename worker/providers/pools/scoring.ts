import { classifyCatalogName } from '../../catalog/regions.js'
import type { Pool } from './model.js'

const eastAsia = new Set(['jp', 'sg', 'tw', 'hk', 'apac'])
const normalized = (region: string) => region.toLowerCase().replaceAll('_', '-')

export function regionDistance(requested: string | undefined, candidate: string) {
  if (!requested || normalized(requested) === normalized(candidate)) return 0
  const from = classifyCatalogName(requested)
  const to = classifyCatalogName(candidate)
  if (from && from !== 'other' && from === to) return 1
  if (from && to && eastAsia.has(from) && eastAsia.has(to)) return 2
  return 3
}

export function nearestRegion(candidates: readonly string[], requested?: string) {
  return candidates.reduce((best, region) => regionDistance(requested, region) < regionDistance(requested, best) ? region : best)
}

export type Candidate<P extends Pool = Pool> = {
  pool: P
  region: string
  slotsUsed: number
  reservedBytes: number
  expiryDistanceDays: number
}

export function rankCandidates<P extends Pool>(candidates: Candidate<P>[], requested?: string) {
  return [...candidates].sort((a, b) => {
    const mode = Number(a.pool.billing_mode === 'payg') - Number(b.pool.billing_mode === 'payg')
    const distance = regionDistance(requested, a.region) - regionDistance(requested, b.region)
    const fill = b.slotsUsed / b.pool.slot_capacity - a.slotsUsed / a.pool.slot_capacity
    const ready = Number(b.pool.status === 'active') - Number(a.pool.status === 'active')
    return mode || distance || fill || a.expiryDistanceDays - b.expiryDistanceDays || ready || a.pool.id.localeCompare(b.pool.id)
  })
}

// SQLite uses the equivalent integer expression at the write boundary.
export function quotaLimit(allowance: number) {
  return allowance - Math.ceil(allowance / 20)
}

export function plannedAllowance(slotsPerPool: number, slotTrafficBytes: number) {
  const reserved = BigInt(slotsPerPool) * BigInt(slotTrafficBytes)
  return Number((reserved * 20n + 18n) / 19n)
}
