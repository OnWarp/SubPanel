import { activityEventsDetail, activityEventsList, activitySettingsList, activitySettingsUpdate } from './admin-actions.js'
import { executeWebAction } from '../admin/actions/web.js'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env.js'
import { readJson } from '../platform/http.js'
import { activityEventFilters, invalidActivityFilter, missingActivityEvent } from './event-query.js'

const settingsInput = z.strictObject({ activity_log_enabled: z.boolean(), activity_log_collect_ip: z.boolean() })

export const activityRoutes = new Hono<AppEnv>()
activityRoutes.get('/activity-settings', async c => {
  c.header('Cache-Control', 'private, no-store')
  return c.json(await executeWebAction(c, activitySettingsList, {}))
})
activityRoutes.put('/activity-settings', async c => {
  c.header('Cache-Control', 'private, no-store')
  return c.json(await executeWebAction(c, activitySettingsUpdate, await readJson(c, settingsInput)))
})

activityRoutes.get('/activity-events', async c => {
  const parsed = activityEventFilters.safeParse(c.req.query())
  if (!parsed.success) throw invalidActivityFilter()
  return c.json(await executeWebAction(c, activityEventsList, parsed.data))
})

activityRoutes.get('/activity-events/:id', async c => {
  const id = z.uuid().safeParse(c.req.param('id'))
  if (!id.success) throw missingActivityEvent()
  return c.json(await executeWebAction(c, activityEventsDetail, { id: id.data }))
})
