import { env } from 'cloudflare:test'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  sendEmailVerificationCode,
  setEmailVerificationDeliverer,
  type EmailVerificationMessage,
} from '../../../worker/accounts/email'
import { setVerificationCodeSecret } from '../../../worker/accounts/email-verification'
import { setUserEmail } from '../../../worker/accounts/d1-repository'
import type { ActivityEvent } from '../../../worker/activity/events'
import { putSetting } from '../../../worker/db/settings-repository'
import {
  deliverUserMail,
  enqueueExpiringUserMail,
  enqueueUserMail,
  readUserMailOptOut,
  readUserMailPolicy,
  saveUserMailOptOut,
} from '../../../worker/notifications/user-mail'
import { createFixtureAccount, setupContractedPlansAdmin } from './helpers'

const NOW = new Date().toISOString()
const db = env.DB

let member: { id: string }
let captured: EmailVerificationMessage[]

const setPolicy = async (enabled: boolean, items: string[]) => {
  await putSetting(db, 'user_settings.user_mail_enabled', enabled, NOW)
  await putSetting(db, 'user_settings.user_mail_items', items, NOW)
}

const assignedEvent = (userId: string): ActivityEvent => ({
  type: 'user_plan.assigned', actorId: 'admin', actorType: 'admin', subjectUserId: userId,
  resourceType: 'user_plan', resourceId: 'inst_stage4', details: { planName: 'Stage4 plan', expiresAt: null },
} as ActivityEvent)

const resendSecrets = () => {
  const mutable = env as unknown as Record<string, unknown>
  mutable.RESEND_API_KEY = 're_secret'
  mutable.MAIL_FROM = 'noreply@example.com'
}

const sentMail: Array<{ to: string; subject: string }> = []
const stubResend = () => vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
  const body = JSON.parse(init.body as string) as { to: string; subject: string }
  sentMail.push({ to: body.to, subject: body.subject })
  return new Response('{}', { status: 200 })
}))

const outbox = async () => (await db.prepare(
  'SELECT user_id, item, status, attempts FROM user_mail_outbox ORDER BY id').all<{
  user_id: string; item: string; status: string; attempts: number }>()).results

beforeEach(async () => {
  captured = []
  sentMail.length = 0
  vi.unstubAllGlobals()
  const mutable = env as unknown as Record<string, unknown>
  delete mutable.RESEND_API_KEY
  delete mutable.SMTP_URL
  delete mutable.MAIL_FROM
  setEmailVerificationDeliverer(async (message) => { captured.push(message) })
  setVerificationCodeSecret(null)
  await setupContractedPlansAdmin()
  const created = await (await createFixtureAccount('member', 'a synthetic test password'))
    .json<{ user: { id: string } }>()
  member = { id: created.user.id }
  await setUserEmail(db, member.id, {
    email: 'member@example.com', emailNormalized: 'member@example.com', emailVerifiedAt: NOW }, NOW)
})

afterEach(() => {
  vi.unstubAllGlobals()
  setEmailVerificationDeliverer(null)
  const mutable = env as unknown as Record<string, unknown>
  delete mutable.RESEND_API_KEY
  delete mutable.SMTP_URL
  delete mutable.MAIL_FROM
})

it('keeps the default policy off and the verification flow independent of it', async () => {
  expect(await readUserMailPolicy(db)).toEqual({ enabled: false, items: [] })
  expect(await enqueueUserMail(db, 'evt_1', Date.now(), assignedEvent(member.id))).toBe(false)
  expect(await outbox()).toEqual([])
  // Identity-verification mail never consults the user mail switch.
  await sendEmailVerificationCode({ to: 'member@example.com', code: '123456', username: 'member' })
  expect(captured).toHaveLength(1)
})

it('enqueues plan events only for admin-allowed items and reachable mailboxes', async () => {
  await setPolicy(true, ['user_plan.assigned'])
  expect(await enqueueUserMail(db, 'evt_1', Date.now(), assignedEvent(member.id))).toBe(true)
  // An item outside the allowed list is refused even with the master on.
  expect(await enqueueUserMail(db, 'evt_2', Date.now(), {
    ...assignedEvent(member.id), type: 'user_plan.revoked',
  } as ActivityEvent)).toBe(false)
  // Deduped by event id and skipped without a bound mailbox.
  expect(await enqueueUserMail(db, 'evt_1', Date.now(), assignedEvent(member.id))).toBe(true)
  const noEmail = (await (await createFixtureAccount('other', 'a synthetic test password'))
    .json<{ user: { id: string } }>()).user.id
  expect(await enqueueUserMail(db, 'evt_3', Date.now(), assignedEvent(noEmail))).toBe(false)
  expect(await outbox()).toEqual([{ user_id: member.id, item: 'user_plan.assigned', status: 'pending', attempts: 0 }])
})

it('delivers only when all three factors hold at send time (§6)', async () => {
  await setPolicy(true, ['user_plan.assigned'])
  await enqueueUserMail(db, 'evt_1', Date.now(), assignedEvent(member.id))
  resendSecrets()
  stubResend()
  await deliverUserMail(db)
  expect(await outbox()).toEqual([{ user_id: member.id, item: 'user_plan.assigned', status: 'sent', attempts: 1 }])
  expect(sentMail).toEqual([{ to: 'member@example.com', subject: '已发放套餐：Stage4 plan' }])

  // The user opted out: the pending mail is skipped, not sent.
  await saveUserMailOptOut(db, member.id, ['user_plan.assigned'])
  await enqueueUserMail(db, 'evt_2', Date.now(), assignedEvent(member.id))
  await deliverUserMail(db)
  expect(await outbox()).toEqual([
    { user_id: member.id, item: 'user_plan.assigned', status: 'sent', attempts: 1 },
    { user_id: member.id, item: 'user_plan.assigned', status: 'skipped', attempts: 1 },
  ])
  expect(sentMail).toHaveLength(1)

  // The admin closes the item after enqueue: the pending mail is skipped.
  await saveUserMailOptOut(db, member.id, [])
  await setPolicy(true, ['user_plan.redeemed'])
  await enqueueUserMail(db, 'evt_3', Date.now(), assignedEvent(member.id))
  await setPolicy(true, ['user_plan.redeemed'])
  await deliverUserMail(db)
  expect((await outbox()).at(-1)).toMatchObject({ item: 'user_plan.assigned', status: 'skipped' })

  // Master switch closed between enqueue and send: skipped as well.
  await setPolicy(true, ['user_plan.assigned'])
  await enqueueUserMail(db, 'evt_4', Date.now(), assignedEvent(member.id))
  await setPolicy(false, ['user_plan.assigned'])
  await deliverUserMail(db)
  expect((await outbox()).at(-1)).toMatchObject({ status: 'skipped' })
  expect(sentMail).toHaveLength(1)
})

it('keeps the stored opt-out readable and scoped per user', async () => {
  await setPolicy(true, ['user_plan.assigned', 'user_plan.redeemed'])
  await saveUserMailOptOut(db, member.id, ['user_plan.assigned'])
  expect(await readUserMailOptOut(db, member.id)).toEqual(['user_plan.assigned'])
  const other = (await (await createFixtureAccount('other', 'a synthetic test password'))
    .json<{ user: { id: string } }>()).user.id
  expect(await readUserMailOptOut(db, other)).toEqual([])
})

it('enqueues the expiring reminder once per instance expiry and delivers it', async () => {
  await setPolicy(true, ['user_plan.expiring'])
  const now = Date.now()
  await db.prepare(`INSERT INTO plan_definitions (id, name, description, enabled, version, created_at, updated_at)
    VALUES ('plan_stage4', 'Expiring plan', '', 1, 1, ?, ?)`).bind(NOW, NOW).run()
  await db.prepare(`INSERT INTO user_plans
    (id, user_id, plan_id, starts_at, expires_at, status, source, created_at, updated_at, version)
    VALUES ('inst_soon', ?, 'plan_stage4', ?, ?, 'active', 'admin', ?, ?, 1)`)
    .bind(member.id, now - 8 * 86400_000, now + 3 * 86400_000, NOW, NOW).run()
  await db.prepare(`INSERT INTO user_plans
    (id, user_id, plan_id, starts_at, expires_at, status, source, created_at, updated_at, version)
    VALUES ('inst_far', ?, 'plan_stage4', ?, ?, 'active', 'admin', ?, ?, 1)`)
    .bind(member.id, now - 8 * 86400_000, now + 30 * 86400_000, NOW, NOW).run()

  expect(await enqueueExpiringUserMail(db, now)).toBe(1)
  // A repeated scan does not duplicate the reminder.
  expect(await enqueueExpiringUserMail(db, now + 60_000)).toBe(0)
  resendSecrets()
  stubResend()
  await deliverUserMail(db)
  expect(await outbox()).toEqual([{ user_id: member.id, item: 'user_plan.expiring', status: 'sent', attempts: 1 }])
  expect(sentMail[0]?.subject).toBe('套餐即将到期：Expiring plan')
})

it('does not enqueue expiring reminders while the policy is off', async () => {
  const now = Date.now()
  await db.prepare(`INSERT INTO plan_definitions (id, name, description, enabled, version, created_at, updated_at)
    VALUES ('plan_stage4', 'Expiring plan', '', 1, 1, ?, ?)`).bind(NOW, NOW).run()
  await db.prepare(`INSERT INTO user_plans
    (id, user_id, plan_id, starts_at, expires_at, status, source, created_at, updated_at, version)
    VALUES ('inst_soon', ?, 'plan_stage4', ?, ?, 'active', 'admin', ?, ?, 1)`)
    .bind(member.id, now - 8 * 86400_000, now + 3 * 86400_000, NOW, NOW).run()
  expect(await enqueueExpiringUserMail(db, now)).toBe(0)
  expect(await outbox()).toEqual([])
})
