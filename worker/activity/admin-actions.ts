import { z } from 'zod'
import { defineAdminAction } from '../admin/actions/registry.js'
import { auditStatement } from '../admin/audit.js'
import { upsertSettingStatement } from '../db/module-switch.js'
import { activePlanGuard, planAudit, requireGlobalScope } from '../plans/admin-runtime.js'
import { activityEventFilters, listActivityEvents, readActivityEvent } from './event-query.js'
import { readActivitySettings } from './events.js'

const eventPage = z.strictObject({
  events: z.array(z.looseObject({})),
  nextCursor: z.string().nullable(),
})

const settings = z.strictObject({ activity_log_enabled: z.boolean(), activity_log_collect_ip: z.boolean() })

export const activitySettingsList = defineAdminAction({
  id: 'activity_settings_list', title: '查看活动记录配置', description: '读取活动记录和 IP 采集开关',
  permission: 'activity.settings.read', risk: 'read', retry: 'safe',
  input: z.strictObject({}), output: settings,
  async handler(context) {
    requireGlobalScope(context.userScope)
    return readActivitySettings(context.env.DB)
  },
})

export const activitySettingsUpdate = defineAdminAction({
  id: 'activity_settings_update', title: '设置活动记录配置', description: '改变活动记录和 IP 采集开关',
  permission: 'activity.settings.write', risk: 'write', retry: 'safe',
  input: settings, output: settings,
  async handler(context, input) {
    requireGlobalScope(context.userScope)
    const { DB: db } = context.env
    const now = new Date().toISOString()
    await db.batch([
      ...activePlanGuard(context),
      ...Object.entries(input).map(([key, value]) => upsertSettingStatement(db, key, value, now)),
      auditStatement(db, context.principal.id, 'activity_settings_update', 'system', null,
        { ...planAudit(context), ...input }),
    ])
    return input
  },
})

export const activityEventsList = defineAdminAction({
  id: 'activity_events_list', title: '查看操作记录',
  description: '按分类、时间和筛选条件分页读取操作记录。地址已脱敏，可用原游标续页',
  permission: 'activity.events.read', risk: 'read', retry: 'safe',
  input: activityEventFilters, output: eventPage,
  async handler(context, input) {
    requireGlobalScope(context.userScope)
    return listActivityEvents(context.env.DB, input)
  },
})

export const activityEventsDetail = defineAdminAction({
  id: 'activity_events_detail', title: '查看一条操作记录',
  description: '读取一条操作记录。网页可看采集到的地址，委托结果只保留脱敏地址',
  permission: 'activity.events.read', risk: 'read', retry: 'safe',
  input: z.strictObject({ id: z.uuid() }), output: z.strictObject({ event: z.looseObject({}) }),
  async handler(context, { id }) {
    requireGlobalScope(context.userScope)
    return readActivityEvent(context.env.DB, id, !context.grantId)
  },
})
