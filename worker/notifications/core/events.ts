import { z } from 'zod'
import { registerNotificationEvent, type NotificationEventDefinition } from './registry.js'

// P1 registers only the events the P0 inventory verified as implemented:
// the two live activity events (plan.created, user.registered), the four
// user plan mail items, and the two transactional mail flows. Business events
// that have no producer yet are deliberately absent and must not be shown as
// available. Event ids are stable identifiers and never change with titles.

const planPayload = z.strictObject({
  planId: z.uuid(),
  planName: z.string().min(1).max(200).optional(),
  expiresAt: z.number().int().nullable().optional(),
})

const userPlanPayload = z.strictObject({
  userId: z.string().min(1),
  planId: z.uuid().optional(),
  planName: z.string().min(1).max(200),
  expiresAt: z.number().int().nullable().optional(),
})

const definitions: NotificationEventDefinition[] = [
  registerNotificationEvent({
    id: 'plan.created',
    category: 'plan',
    title: '套餐创建',
    audience: 'admin',
    kind: 'business',
    payloadSchema: planPayload,
    variables: ['time', 'planId', 'planName'],
    defaultTemplate: 'tpl_plan_created_main_zh_v1',
    supportedChannels: ['inapp', 'email', 'telegram'],
  }),
  registerNotificationEvent({
    id: 'user.registered',
    category: 'account',
    title: '用户注册',
    audience: 'admin',
    kind: 'business',
    payloadSchema: z.strictObject({
      username: z.string().min(1).max(100).optional(),
      registrationMethod: z.enum(['invite', 'email']),
    }),
    variables: ['time', 'username', 'registrationMethod'],
    defaultTemplate: 'tpl_user_registered_main_zh_v1',
    supportedChannels: ['inapp', 'email', 'telegram'],
  }),
  registerNotificationEvent({
    id: 'user_plan.assigned',
    category: 'user_plan',
    title: '发放套餐',
    audience: 'user',
    kind: 'business',
    payloadSchema: userPlanPayload,
    variables: ['time', 'planId', 'planName', 'expiresAt'],
    defaultTemplate: 'tpl_user_plan_assigned_main_zh_v1',
    supportedChannels: ['inapp', 'email', 'telegram'],
  }),
  registerNotificationEvent({
    id: 'user_plan.redeemed',
    category: 'user_plan',
    title: '兑换套餐',
    audience: 'user',
    kind: 'business',
    payloadSchema: userPlanPayload,
    variables: ['time', 'planId', 'planName', 'expiresAt'],
    defaultTemplate: 'tpl_user_plan_redeemed_main_zh_v1',
    supportedChannels: ['inapp', 'email', 'telegram'],
  }),
  registerNotificationEvent({
    id: 'user_plan.revoked',
    category: 'user_plan',
    title: '撤销套餐',
    audience: 'user',
    kind: 'business',
    payloadSchema: userPlanPayload,
    variables: ['time', 'planId', 'planName', 'expiresAt'],
    defaultTemplate: 'tpl_user_plan_revoked_main_zh_v1',
    supportedChannels: ['inapp', 'email', 'telegram'],
  }),
  registerNotificationEvent({
    id: 'user_plan.expiring',
    category: 'user_plan',
    title: '套餐即将到期',
    audience: 'user',
    kind: 'business',
    payloadSchema: userPlanPayload,
    variables: ['time', 'planId', 'planName', 'expiresAt'],
    defaultTemplate: 'tpl_user_plan_expiring_main_zh_v1',
    supportedChannels: ['inapp', 'email', 'telegram'],
  }),
  // Transactional mail: independent policy, exempt from user preferences.
  registerNotificationEvent({
    id: 'account.verification',
    category: 'account',
    title: '邮箱验证码',
    audience: 'user',
    kind: 'transactional',
    payloadSchema: z.strictObject({
      userId: z.string().min(1).optional(),
      username: z.string().min(1).max(100).optional(),
      code: z.string().min(4).max(16),
      purpose: z.enum(['register', 'bind_email', 'change_email', 'reset_password']),
    }),
    variables: ['time', 'username', 'code', 'purpose', 'siteName'],
    defaultTemplate: 'tpl_account_verification_main_zh_v1',
    supportedChannels: ['email'],
  }),
  registerNotificationEvent({
    id: 'account.password_reset',
    category: 'account',
    title: '密码重置',
    audience: 'user',
    kind: 'transactional',
    payloadSchema: z.strictObject({
      userId: z.string().min(1).optional(),
      username: z.string().min(1).max(100).optional(),
      code: z.string().min(4).max(16),
    }),
    variables: ['time', 'username', 'code', 'siteName'],
    defaultTemplate: 'tpl_account_password_reset_main_zh_v1',
    supportedChannels: ['email'],
  }),
  // P2: hosts the migrated mail_templates('expiry_reminder') key. The producer
  // is the legacy admin expiry-reminder job, wired through the producer switch
  // (legacy/shadow/unified) like the user plan mail items.
  registerNotificationEvent({
    id: 'subscription.expiring',
    category: 'subscription',
    title: '订阅即将到期',
    audience: 'user',
    kind: 'business',
    payloadSchema: z.strictObject({
      userId: z.string().min(1),
      username: z.string().min(1).max(100).optional(),
      plan: z.string().min(1).max(200),
      expiresAt: z.number().int().nullable().optional(),
    }),
    variables: ['time', 'username', 'plan', 'expiresAt', 'siteName'],
    defaultTemplate: 'tpl_subscription_expiring_main_zh_v1',
    supportedChannels: ['inapp', 'email', 'telegram'],
  }),
  // P2: hosts the migrated mail_templates('broadcast') key. Broadcast jobs
  // keep their own job structure (p0-legacy-mapping section 2.4); the event id
  // records unified deliveries and gives the template a home.
  registerNotificationEvent({
    id: 'mail.broadcast',
    category: 'mail',
    title: '邮件群发',
    audience: 'user',
    kind: 'business',
    payloadSchema: z.strictObject({
      userId: z.string().min(1),
      username: z.string().min(1).max(100).optional(),
      subject: z.string().min(1).max(200),
      body: z.string().min(1).max(8000),
    }),
    variables: ['time', 'username', 'subject', 'body', 'siteName'],
    defaultTemplate: 'tpl_mail_broadcast_main_zh_v1',
    supportedChannels: ['email', 'telegram'],
  }),
  // Source freshness (P0-2). The producer is catalog/source-freshness.ts.
  // Business + required policy (inserted on first alert, not a migration) so
  // an enabled Telegram channel delivers without a per-admin opt-in.
  registerNotificationEvent({
    id: 'source.freshness',
    category: 'catalog',
    title: '来源新鲜度',
    audience: 'admin',
    kind: 'business',
    payloadSchema: z.strictObject({
      sourceId: z.string().regex(/^src_[1-9]\d*$/u),
      sourceName: z.string().min(1).max(128),
      problem: z.string().min(1).max(40),
      detail: z.string().min(1).max(500),
    }),
    variables: ['time', 'sourceId', 'sourceName', 'problem', 'detail'],
    defaultTemplate: 'tpl_source_freshness_main_zh_v1',
    supportedChannels: ['inapp', 'email', 'telegram'],
  }),
]

export const registeredNotificationEvents = definitions
