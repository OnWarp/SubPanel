import { maxAttempts } from '../providers/job-retry.js'
import { inbox, type Reminder } from './distribution-inbox.js'

// Distribution ops console backend (contract 2026-12-29). All amounts are
// minor units in USD cents, the same unit as plan priceMinor and the
// estimated cost derived from pool_budget_cents. Nothing here invents
// numbers: without a provider account the supply metrics are real zeroes
// with dataReady:false, and revenue stays null because manual grants have
// no payment record to sum.

export type DistributionExceptionType =
  | 'provision_failed' | 'quota_near_full' | 'low_balance'
  | 'expiring_soon' | 'pool_full' | 'key_invalid'

export type DistributionException = {
  type: DistributionExceptionType
  severity: 'critical' | 'warning'
  title: string
  detail: string
  target: { kind: 'pool' | 'slot' | 'user' | 'account'; id: string }
  actionLabel: string
}

// Same reservation rule as pools/model reserved, qualified for joins.
const slotReserved = "(s.status IN ('pending','provisioning','active','paused') OR (s.status IN ('expired','failed') AND s.network_number IS NOT NULL))"
const DAY_MS = 86_400_000
const LIMIT = 100

async function hasTable(db: D1Database, name: string) {
  return Boolean(await db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").bind(name).first())
}

function monthStartSgt(now: number) {
  const shifted = new Date(now + 8 * 3_600_000)
  return Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), 1) - 8 * 3_600_000
}

const dateLabel = (ms: number) => new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10)

async function expiringSoon(db: D1Database, now: number): Promise<DistributionException[]> {
  const { results } = await db.prepare(`SELECT i.user_id, i.expires_at, p.name AS plan_name,
      COALESCE(u.username, i.user_id) AS user_label
    FROM user_plans i JOIN plan_definitions p ON p.id=i.plan_id
    LEFT JOIN users u ON u.id=i.user_id
    WHERE i.status='active' AND i.starts_at<=? AND i.expires_at>? AND i.expires_at<=?
    ORDER BY i.expires_at, i.id LIMIT ${LIMIT}`)
    .bind(now, now, now + 7 * DAY_MS)
    .all<{ user_id: string; expires_at: number; plan_name: string; user_label: string }>()
  return results.map(row => ({
    type: 'expiring_soon' as const,
    severity: 'warning' as const,
    title: '套餐即将到期',
    detail: `${row.user_label} 的${row.plan_name}将在 ${dateLabel(row.expires_at)} 到期`,
    target: { kind: 'user' as const, id: row.user_id },
    actionLabel: '查看用户',
  }))
}

function retryDetail(attempts: number | null) {
  if (attempts === null) return ''
  if (attempts === 0) return '，尚未重试'
  return attempts >= maxAttempts ? '，已达重试上限' : `，已重试 ${attempts - 1} 次`
}

export async function distributionExceptions(db: D1Database, now = Date.now()): Promise<DistributionException[]> {
  const exceptions = await expiringSoon(db, now)
  if (!await hasTable(db, 'provider_accounts')) return sortExceptions(exceptions)

  const [failedSlots, failedPools, quota, pools, accounts] = await Promise.all([
    db.prepare(`SELECT s.id, s.region, u.username AS user_label, p.name AS plan_name,
        (SELECT j.attempts FROM provider_jobs j WHERE j.slot_id=s.id AND j.kind='provision_slot'
          ORDER BY j.created_at DESC, j.id DESC LIMIT 1) AS attempts
      FROM provider_slots s LEFT JOIN users u ON u.id=s.user_id
      LEFT JOIN user_plans i ON i.id=s.user_plan_instance_id
      LEFT JOIN plan_definitions p ON p.id=i.plan_id
      WHERE s.status='failed' ORDER BY s.updated_at DESC, s.id LIMIT ${LIMIT}`)
      .all<{ id: string; region: string; user_label: string | null; plan_name: string | null; attempts: number | null }>(),
    db.prepare(`SELECT p.id,
        (SELECT j.attempts FROM provider_jobs j WHERE j.pool_id=p.id AND j.kind='create_pool'
          ORDER BY j.created_at DESC, j.id DESC LIMIT 1) AS attempts
      FROM provider_pools p WHERE status='failed' ORDER BY updated_at DESC, id LIMIT ${LIMIT}`)
      .all<{ id: string; attempts: number | null }>(),
    db.prepare(`SELECT s.id, s.region, s.used_bytes, s.traffic_quota_bytes,
        u.username AS user_label, p.cycle_start_at
      FROM provider_slots s LEFT JOIN users u ON u.id=s.user_id JOIN provider_pools p ON p.id=s.pool_id
      WHERE s.status IN ('active','paused') AND s.traffic_quota_bytes>0
        AND s.used_bytes * 100 >= s.traffic_quota_bytes * 85
      ORDER BY s.used_bytes * 1.0 / s.traffic_quota_bytes DESC, s.id LIMIT ${LIMIT}`)
      .all<{ id: string; region: string; used_bytes: number; traffic_quota_bytes: number; user_label: string | null; cycle_start_at: string | null }>(),
    db.prepare(`SELECT p.id, p.slot_capacity,
        (SELECT count(*) FROM provider_slots s WHERE s.pool_id=p.id AND ${slotReserved}) AS occupied
      FROM provider_pools p WHERE p.status IN ('provisioning','active','paused','exhausted')
      ORDER BY p.created_at, p.id`)
      .all<{ id: string; slot_capacity: number; occupied: number }>(),
    db.prepare(`SELECT a.id, a.name, a.status, a.balance_micro_usd, a.last_test_message,
        (SELECT COALESCE(sum(p.monthly_cost_cents), 0) FROM provider_pools p
          WHERE p.provider_account_id=a.id AND p.status IN ('provisioning','active','paused','exhausted')) AS monthly_cost
      FROM provider_accounts a ORDER BY a.created_at, a.id`)
      .all<{ id: string; name: string; status: string; balance_micro_usd: number | null; last_test_message: string | null; monthly_cost: number }>(),
  ])

  const alerts: Omit<Reminder, 'id'>[] = []
  function alert(item: DistributionException, cycle: string | number, body = item.detail) {
    exceptions.push(item)
    const key = JSON.stringify([item.type, item.target.kind, item.target.id, cycle])
    alerts.push({ key, type: item.type, title: item.title, body })
  }
  for (const slot of failedSlots.results) {
    const subject = `${slot.user_label ?? '用户'} 的${slot.plan_name ?? '套餐'}`
    const failure = `开通失败${retryDetail(slot.attempts)}，请检查后重新开通`
    alert({
      type: 'provision_failed', severity: 'critical', title: '开通失败',
      detail: `${subject}在 ${slot.region} ${failure}`,
      target: { kind: 'slot', id: slot.id }, actionLabel: '查看槽位',
    }, slot.id, subject + failure)
  }
  for (const pool of failedPools.results) alert({
    type: 'provision_failed', severity: 'critical', title: '供应池开通失败',
    detail: `供应池创建失败${retryDetail(pool.attempts)}，池内套餐暂时无法开通，请检查供应账户后重试`,
    target: { kind: 'pool', id: pool.id }, actionLabel: '查看供应池',
  }, pool.id)
  for (const slot of quota.results) {
    const usage = `流量已使用 ${Math.floor(slot.used_bytes * 100 / slot.traffic_quota_bytes)}%`
    const user = slot.user_label ?? '用户'
    alert({
      type: 'quota_near_full', severity: 'warning', title: '流量额度将满',
      detail: `${user} 在 ${slot.region} 的${usage}`,
      target: { kind: 'slot', id: slot.id }, actionLabel: '查看槽位',
    }, slot.cycle_start_at ?? new Date(now).toISOString().slice(0, 7), `${user} 本期${usage}，请留意剩余额度`)
  }
  for (const pool of pools.results) {
    if (pool.occupied < pool.slot_capacity) continue
    exceptions.push({
      type: 'pool_full', severity: 'warning', title: '供应池已满',
      detail: `供应池槽位已占满（${pool.occupied} / ${pool.slot_capacity}），新套餐需要新池或按量池承接`,
      target: { kind: 'pool', id: pool.id }, actionLabel: '查看供应池',
    })
  }
  for (const account of accounts.results) {
    if (account.status === 'failed') exceptions.push({
      type: 'key_invalid', severity: 'critical', title: '供应金钥失效',
      detail: `${account.name} 连接测试失败${account.last_test_message ? `：${account.last_test_message}` : '，请检查金钥'}`,
      target: { kind: 'account', id: account.id }, actionLabel: '查看账户',
    })
    if (account.balance_micro_usd === null) continue
    const balanceMinor = Math.round(account.balance_micro_usd / 10_000)
    const weekCost = Math.ceil(account.monthly_cost / 4)
    if (balanceMinor > 0 && (weekCost === 0 || balanceMinor >= weekCost)) continue
    alert({
      type: 'low_balance', severity: balanceMinor <= 0 ? 'critical' : 'warning', title: '供应余额不足',
      detail: balanceMinor <= 0
        ? `${account.name} 余额已用完，新套餐暂时无法开通`
        : `${account.name} 余额低于活跃供应池一周预估成本，请及时充值`,
      target: { kind: 'account', id: account.id }, actionLabel: '查看账户',
    }, monthStartSgt(now))
  }
  if (alerts.length) {
    const admins = await db.prepare("SELECT id FROM users WHERE role='admin' AND enabled=1 AND deleted_at IS NULL").all<{ id: string }>()
    for (const admin of admins.results) {
      await inbox(db, admin.id, alerts.map(item => ({
        ...item, key: JSON.stringify(['distribution', admin.id, item.key]), id: crypto.randomUUID(),
      })), now)
    }
  }
  return sortExceptions(exceptions)
}

function sortExceptions(exceptions: DistributionException[]) {
  const rank = (item: DistributionException) => item.severity === 'critical' ? 0 : 1
  return exceptions.sort((a, b) => rank(a) - rank(b) || a.type.localeCompare(b.type))
}

export async function distributionOverview(db: D1Database, now = Date.now()) {
  const [plans, exceptions] = await Promise.all([
    db.prepare(`SELECT
      (SELECT count(*) FROM plan_definitions WHERE enabled=1 AND archived_at IS NULL) AS on_sale,
      (SELECT count(*) FROM user_plans WHERE status='active' AND starts_at<=?
        AND (expires_at IS NULL OR expires_at>?)) AS active`)
      .bind(now, now).first<{ on_sale: number; active: number }>(),
    distributionExceptions(db, now),
  ])
  const counts: Record<DistributionExceptionType, number> = {
    provision_failed: 0, quota_near_full: 0, low_balance: 0,
    expiring_soon: 0, pool_full: 0, key_invalid: 0,
  }
  for (const item of exceptions) counts[item.type] += 1
  const base = {
    onSalePlans: plans?.on_sale ?? 0,
    activeInstances: plans?.active ?? 0,
    monthRevenueMinor: null,
    exceptions: counts,
  }
  if (!await hasTable(db, 'provider_accounts')) {
    return { ...base, dataReady: false, pools: { total: 0, fillRate: 0, freeSlots: 0 }, balanceMinor: null, monthCostMinor: 0 }
  }
  const [account, pools, cost] = await Promise.all([
    db.prepare(`SELECT count(*) AS total,
      CASE WHEN count(balance_micro_usd)=0 THEN NULL
        ELSE CAST(round(sum(balance_micro_usd) / 10000.0) AS INTEGER) END AS balance
      FROM provider_accounts`).first<{ total: number; balance: number | null }>(),
    db.prepare(`SELECT count(*) AS total, COALESCE(sum(p.slot_capacity), 0) AS capacity,
        (SELECT count(*) FROM provider_slots s JOIN provider_pools q ON q.id=s.pool_id
          WHERE q.status IN ('provisioning','active','paused','exhausted') AND ${slotReserved}) AS occupied
      FROM provider_pools p WHERE p.status IN ('provisioning','active','paused','exhausted')`)
      .first<{ total: number; capacity: number; occupied: number }>(),
    hasTable(db, 'provider_usage_snapshots').then(ready => ready
      ? db.prepare(`SELECT COALESCE(sum(cost_cents), 0) AS cost FROM provider_usage_snapshots s
          WHERE s.captured_at>=? AND s.id=(SELECT x.id FROM provider_usage_snapshots x
            WHERE x.slot_id=s.slot_id AND x.captured_at>=?
            ORDER BY x.captured_at DESC, x.id DESC LIMIT 1)`)
        .bind(monthStartSgt(now), monthStartSgt(now)).first<{ cost: number }>()
      : null),
  ])
  const capacity = pools?.capacity ?? 0
  const occupied = pools?.occupied ?? 0
  return {
    ...base,
    dataReady: (account?.total ?? 0) > 0,
    pools: {
      total: pools?.total ?? 0,
      fillRate: capacity > 0 ? occupied / capacity : 0,
      freeSlots: Math.max(0, capacity - occupied),
    },
    balanceMinor: account?.balance ?? null,
    monthCostMinor: Math.round(cost?.cost ?? 0),
  }
}
