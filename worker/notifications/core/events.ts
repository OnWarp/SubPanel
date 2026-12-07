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
    supportedChannels: ['inapp', 'email'],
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
    supportedChannels: ['inapp', 'email'],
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
    supportedChannels: ['inapp', 'email'],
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
    supportedChannels: ['inapp', 'email'],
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
    supportedChannels: ['inapp', 'email'],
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
    supportedChannels: ['inapp', 'email'],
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
    variables: ['time', 'username', 'code', 'purpose'],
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
    variables: ['time', 'username', 'code'],
    defaultTemplate: 'tpl_account_password_reset_main_zh_v1',
    supportedChannels: ['email'],
  }),
]

export const registeredNotificationEvents = definitions
