import { z } from 'zod'

const baseExample = { outcome: 'success', time: '2026-01-15T12:00:00Z' }

function entry(label: string, extra: Record<string, string> = {}, outcomes = ['success']) {
  return {
    label,
    payloadVersion: 1,
    outcomes,
    example: { ...baseExample, outcome: outcomes[0], ...extra },
    templates: { telegram: `${label} · {{time}} · {{outcome}}${Object.keys(extra).map(key => ` · {{${key}}}`).join('')}` },
  }
}

export const notificationEvents = {
  'admin.login': entry('管理员登录'),
  'user.login': entry('用户登录'),
  'user.registered': entry('用户注册', { registrationMethod: 'invite' }),
  'plan.created': entry('套餐创建', { planId: 'plan_example' }),
  'user_plan.assigned': entry('发放套餐'),
  'user_plan.redeemed': entry('兑换套餐'),
  'user_plan.revoked': entry('撤销套餐'),
  'subscription.fetch': entry('订阅获取', { subscriptionType: 'package' }, ['returned', 'empty', 'not_modified', 'denied', 'failed']),
  'user_plan.expiring': entry('套餐即将到期'),
}

export type NotificationEventKey = keyof typeof notificationEvents
export const liveNotificationEvents = ['plan.created', 'user.registered'] as const

export function isNotificationEvent(key: string): key is NotificationEventKey {
  return Object.hasOwn(notificationEvents, key)
}

export function renderNotification(key: NotificationEventKey, template: string | null, values: Record<string, string>, timeZone: string) {
  const text = (template ?? notificationEvents[key].templates.telegram).replace(/\{\{\s*(\w+)\s*\}\}/gu, (_, field: string) => {
    if (!Object.hasOwn(notificationEvents[key].example, field)) return ''
    if (field !== 'time') return Object.hasOwn(values, field) ? values[field] : ''
    return new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium', timeZone }).format(new Date(values.time))
  })
  return text.slice(0, 4000)
}

export const notificationRuleSchema = z.object({
  enabled: z.boolean(),
  outcome: z.string(),
  mode: z.enum(['immediate', 'cooldown', 'digest']),
  interval_minutes: z.number().int().min(0).max(10_080),
  time_zone: z.string().max(100).refine(value => {
    try { new Intl.DateTimeFormat('zh-CN', { timeZone: value }); return true } catch { return false }
  }),
  template: z.string().trim().min(1).max(2000).nullable(),
}).refine(rule => rule.mode === 'immediate' || rule.interval_minutes > 0)

export type NotificationRule = z.infer<typeof notificationRuleSchema>

export function validNotificationRule(key: NotificationEventKey, rule: NotificationRule) {
  if (rule.outcome !== 'any' && !notificationEvents[key].outcomes.includes(rule.outcome)) return false
  if (rule.enabled && rule.mode !== 'immediate' && liveNotificationEvents.some(event => event === key)) return false
  const remainder = (rule.template ?? '').replace(/\{\{\s*(\w+)\s*\}\}/gu, (match, field: string) =>
    Object.hasOwn(notificationEvents[key].example, field) ? '' : match)
  return !remainder.includes('{{') && !remainder.includes('}}')
}
