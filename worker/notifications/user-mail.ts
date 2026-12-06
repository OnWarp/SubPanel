import { userMailItemOptions } from '../../shared/user-settings-registry.js'
import type { ActivityEvent } from '../activity/events.js'
import { sendMail } from '../accounts/email.js'
import { decodeSettingJson } from '../db/settings-repository.js'
import type { DataEnv } from '../db/module-switch.js'

// User notification mail (plan §3 "邮件策略单独计算"). Delivery requires all
// three factors at send time: the site master switch
// (user_settings.user_mail_enabled), the admin-allowed item
// (user_settings.user_mail_items) and the user's own preference
// (user_mail_preferences opt-out list; no row means subscribed, matching the
// broadcast audience behaviour). Verification and password-reset mail are
// separate flows and never consult this module.

export const userMailMasterKey = 'user_settings.user_mail_enabled'
export const userMailItemsKey = 'user_settings.user_mail_items'

export type UserMailPolicy = { enabled: boolean; items: string[] }

const userMailItemKeys: readonly string[] = userMailItemOptions.map(option => option.value)

function itemLabel(item: string): string {
  return userMailItemOptions.find(option => option.value === item)?.label ?? item
}

async function readSettingJson(db: D1Database, key: string): Promise<unknown> {
  try {
    const raw = await db.prepare('SELECT value FROM system_settings WHERE key = ?').bind(key)
      .first<{ value: string }>()
    if (!raw) return undefined
    try {
      return decodeSettingJson(raw.value)
    } catch {
      return undefined
    }
  } catch {
    // Missing table (fresh install) keeps the defaults.
    return undefined
  }
}

export async function readUserMailPolicy(db: D1Database): Promise<UserMailPolicy> {
  const [enabled, items] = await Promise.all([
    readSettingJson(db, userMailMasterKey),
    readSettingJson(db, userMailItemsKey),
  ])
  const allowed = Array.isArray(items)
    ? items.filter((item): item is string => typeof item === 'string' && userMailItemKeys.includes(item))
    : []
  return { enabled: enabled === true, items: [...new Set(allowed)].sort() }
}

export async function readUserMailOptOut(db: D1Database, userId: string): Promise<string[]> {
  try {
    const row = await db.prepare('SELECT opt_out_json FROM user_mail_preferences WHERE user_id = ?')
      .bind(userId).first<{ opt_out_json: string }>()
    if (!row) return []
    try {
      const parsed = decodeSettingJson(row.opt_out_json)
      if (!Array.isArray(parsed)) return []
      return [...new Set(parsed.filter((item): item is string => typeof item === 'string'))].sort()
    } catch {
      return []
    }
  } catch {
    // Missing table (fresh install) means no stored preference.
    return []
  }
}

export async function readUserMailView(db: D1Database, userId: string) {
  const policy = await readUserMailPolicy(db)
  if (!policy.enabled) return { enabled: false, items: [] as { key: string; label: string; subscribed: boolean }[] }
  const optOut = await readUserMailOptOut(db, userId)
  return {
    enabled: true,
    items: policy.items.map(key => ({ key, label: itemLabel(key), subscribed: !optOut.includes(key) })),
  }
}

/**
 * Save the user's preference for the currently visible items. Opt-outs for
 * items the admin has closed are preserved so the original choice resurfaces
 * when the item is allowed again (plan §3).
 */
export async function saveUserMailOptOut(db: D1Database, userId: string, visibleOptOut: readonly string[]) {
  const policy = await readUserMailPolicy(db)
  const invalid = visibleOptOut.filter(item => !policy.items.includes(item))
  if (invalid.length > 0) throw new Error('UNKNOWN_MAIL_ITEM')
  const hiddenOptOut = (await readUserMailOptOut(db, userId)).filter(item => !policy.items.includes(item))
  const merged = [...new Set([...hiddenOptOut, ...visibleOptOut])].sort()
  await db.prepare(`
    INSERT INTO user_mail_preferences (user_id, opt_out_json, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET opt_out_json = excluded.opt_out_json, updated_at = excluded.updated_at
  `).bind(userId, JSON.stringify(merged), new Date().toISOString()).run()
  return merged
}

type MailEventDetails = { planName?: string; expiresAt?: number | null }

const mailTexts: Record<string, { subject: (planName: string) => string; body: (planName: string, expiresAt: number | null) => string }> = {
  'user_plan.assigned': {
    subject: planName => `已发放套餐：${planName}`,
    body: (planName, expiresAt) => `管理员已向你发放套餐「${planName}」。${expiryLine(expiresAt)}`,
  },
  'user_plan.redeemed': {
    subject: planName => `兑换套餐成功：${planName}`,
    body: (planName, expiresAt) => `你已成功兑换套餐「${planName}」。${expiryLine(expiresAt)}`,
  },
  'user_plan.revoked': {
    subject: planName => `套餐已撤销：${planName}`,
    body: planName => `你的套餐「${planName}」已被管理员撤销。`,
  },
  'user_plan.expiring': {
    subject: planName => `套餐即将到期：${planName}`,
    body: (planName, expiresAt) => `你的套餐「${planName}」即将到期。${expiryLine(expiresAt)}`,
  },
}

function expiryLine(expiresAt: number | null): string {
  if (expiresAt === null || expiresAt === undefined) return ''
  return `到期时间：${new Date(expiresAt).toLocaleString('zh-CN', { timeZone: 'UTC' })}（UTC）。`
}

/**
 * Enqueue user mail for a plan event. Cheap prefilter: the master switch and
 * the admin-allowed item are re-read here, but the user preference and the
 * final policy are re-checked again at delivery time (plan §3).
 */
export async function enqueueUserMail(db: D1Database, eventId: string, occurredAt: number, event: ActivityEvent) {
  const item = event.type
  // Activity events never carry `user_plan.expiring`; the scheduled expiry
  // scan enqueues that item directly.
  if (!userMailItemKeys.includes(item)) return false
  const userId = event.subjectUserId
  if (!userId) return false
  const policy = await readUserMailPolicy(db)
  if (!policy.enabled || !policy.items.includes(item)) return false
  const user = await db.prepare('SELECT email FROM users WHERE id = ? AND deleted_at IS NULL AND enabled = 1')
    .bind(userId).first<{ email: string | null }>()
  if (!user?.email) return false
  const details = (event.details ?? {}) as MailEventDetails
  const planName = typeof details.planName === 'string' && details.planName.trim() ? details.planName.trim() : '套餐'
  await db.prepare(`
    INSERT INTO user_mail_outbox (user_id, item, dedupe_key, payload, status, attempts, created_at, expires_at, next_attempt_at)
    VALUES (?, ?, ?, ?, 'pending', 0, ?, ?, ?)
    ON CONFLICT(dedupe_key) DO NOTHING
  `).bind(userId, item, `${item}:${eventId}`, JSON.stringify({ planName, expiresAt: details.expiresAt ?? null }),
    occurredAt, occurredAt + 86_400_000, occurredAt).run()
  return true
}

/** One reminder per instance expiry, enqueued by the scheduled expiry scan. */
export async function enqueueExpiringUserMail(db: D1Database, now = Date.now(), windowMs = 7 * 24 * 3600_000) {
  const policy = await readUserMailPolicy(db)
  if (!policy.enabled || !policy.items.includes('user_plan.expiring')) return 0
  const { results } = await db.prepare(`
    SELECT i.id, i.user_id, i.expires_at, p.name AS plan_name
    FROM user_plans i JOIN plan_definitions p ON p.id = i.plan_id
    WHERE i.status = 'active' AND i.expires_at IS NOT NULL AND i.expires_at > ? AND i.expires_at <= ?
    ORDER BY i.expires_at LIMIT 200
  `).bind(now, now + windowMs).all<{ id: string; user_id: string; expires_at: number; plan_name: string }>()
  if (results.length === 0) return 0
  const rows = results.filter(row => row.expires_at !== null)
  if (rows.length === 0) return 0
  const users = await db.prepare(`
    SELECT id, email FROM users WHERE id IN (${rows.map(() => '?').join(', ')}) AND deleted_at IS NULL AND enabled = 1
  `).bind(...rows.map(row => row.user_id)).all<{ id: string; email: string | null }>()
  const emails = new Map(users.results.map(user => [user.id, user.email]))
  let queued = 0
  for (const row of rows) {
    if (!emails.get(row.user_id)) continue
    const inserted = await db.prepare(`
      INSERT INTO user_mail_outbox (user_id, item, dedupe_key, payload, status, attempts, created_at, expires_at, next_attempt_at)
      VALUES (?, 'user_plan.expiring', ?, ?, 'pending', 0, ?, ?, ?)
      ON CONFLICT(dedupe_key) DO NOTHING
    `).bind(row.user_id, `user_plan.expiring:${row.id}:${row.expires_at}`,
      JSON.stringify({ planName: row.plan_name, expiresAt: row.expires_at }),
      now, now + 86_400_000, now).run()
    if (inserted.meta.changes === 1) queued += 1
  }
  return queued
}

type OutboxRow = { id: number; user_id: string; item: string; payload: string; attempts: number }

/** Send-time re-judgement of all three factors (plan §3) before delivery. */
async function userMailStillAllowed(db: D1Database, userId: string, item: string): Promise<boolean> {
  const policy = await readUserMailPolicy(db)
  if (!policy.enabled || !policy.items.includes(item)) return false
  const optOut = await readUserMailOptOut(db, userId)
  return !optOut.includes(item)
}

export async function deliverUserMail(db: D1Database, limit = 20) {
  const now = Date.now()
  const { results } = await db.prepare(`SELECT id FROM user_mail_outbox
    WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY id LIMIT ?`).bind(now, limit).all<{ id: number }>()
  for (const { id } of results) {
    const claim = await db.prepare(`UPDATE user_mail_outbox
      SET status = 'sending', attempts = attempts + 1
      WHERE id = ? AND status = 'pending' AND next_attempt_at <= ?`).bind(id, Date.now()).run()
    if (!claim.meta.changes) continue
    const row = await db.prepare(`SELECT id, user_id, item, payload, attempts FROM user_mail_outbox
      WHERE id = ? AND status = 'sending'`).bind(id).first<OutboxRow>()
    if (!row) continue
    let status: 'sent' | 'skipped' | 'failed' | 'pending' = 'skipped'
    let nextAttempt = 0
    const user = await db.prepare('SELECT email FROM users WHERE id = ? AND deleted_at IS NULL AND enabled = 1')
      .bind(row.user_id).first<{ email: string | null }>()
    if (user?.email && await userMailStillAllowed(db, row.user_id, row.item)) {
      const details = JSON.parse(row.payload) as { planName: string; expiresAt: number | null }
      const text = mailTexts[row.item]
      if (text) {
        const message = {
          to: user.email,
          subject: text.subject(details.planName),
          text: text.body(details.planName, details.expiresAt),
          html: `<p>${text.body(details.planName, details.expiresAt)}</p>`,
        }
        const result = await sendMail(message, `user-mail-${row.id}`).catch(() => null)
        if (result?.ok) {
          status = 'sent'
        } else if (row.attempts < 2) {
          // One retry, then the failure is final.
          status = 'pending'
          nextAttempt = Date.now() + 300_000
        } else {
          status = 'failed'
        }
      }
    }
    await db.prepare(`UPDATE user_mail_outbox
      SET status = ?, delivered_at = ?, next_attempt_at = ?
      WHERE id = ? AND status = 'sending'`)
      .bind(status, status === 'sent' ? Date.now() : null, nextAttempt, row.id).run()
  }
}

export async function runUserMailExpiryScan(env: DataEnv, now = Date.now()) {
  await enqueueExpiringUserMail(env.DB, now).catch(() => console.warn('user_mail_expiry_scan_failed'))
  await deliverUserMail(env.DB).catch(() => console.warn('user_mail_dispatch_failed'))
}
