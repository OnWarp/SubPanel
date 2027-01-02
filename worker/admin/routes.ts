import { auditLogsList, jobsExpiryRemindersCreate, mailBroadcastsCreate, mailBroadcastsList, mailTemplatesDelete, mailTemplatesList, mailTemplatesUpdate, remindersList, remindersUpdate, statsList } from './admin-actions.js'
import { executeWebAction } from './actions/web.js'
import { mailContentSchema, mailTemplateKeySchema } from './mail-schema.js'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env.js'
import { apiError } from '../platform/api-error.js'
import { readJson } from '../platform/http.js'
export const adminManagementRoutes=new Hono<AppEnv>()
adminManagementRoutes.get('/stats', async c => c.json(await executeWebAction(c, statsList, {})))
adminManagementRoutes.get('/audit-logs', async c => {
  const q = c.req.query()
  const page = Math.max(1, Number.parseInt(q.page ?? '', 10) || 1)
  const pageSize = Math.min(100, Math.max(1, Number.parseInt(q.pageSize ?? '', 10) || 20))
  const input = {
    page, pageSize,
    ...(q.action ? { action: q.action } : {}),
    ...(q.actor ? { actor: q.actor } : {}),
    ...(q.from ? { from: q.from } : {}),
    ...(q.to ? { to: q.to } : {}),
  }
  const { logs, total, page: pageOut, pageSize: sizeOut, pagination } = await executeWebAction(
    c, auditLogsList, input, undefined, undefined, undefined, q.view === 'overview' ? 'overview' : undefined,
  )
  return c.json({ logs, total, page: pageOut, pageSize: sizeOut, pagination })
})
function requireTemplateKey(raw: string) {
  const key = mailTemplateKeySchema.safeParse(raw)
  if (!key.success) throw apiError(404, 'TEMPLATE_NOT_FOUND', '模板不存在')
  return key.data
}

adminManagementRoutes.get('/mail-templates', async c =>
  c.json(await executeWebAction(c, mailTemplatesList, {})))

adminManagementRoutes.put('/mail-templates/:key', async c => {
  const key = requireTemplateKey(c.req.param('key'))
  return c.json(await executeWebAction(c, mailTemplatesUpdate, { ...await readJson(c, mailContentSchema), key }))
})

adminManagementRoutes.delete('/mail-templates/:key', async c => {
  await executeWebAction(c, mailTemplatesDelete, { key: requireTemplateKey(c.req.param('key')) })
  return c.body(null, 204)
})

adminManagementRoutes.get('/mail-broadcasts', async c =>
  c.json(await executeWebAction(c, mailBroadcastsList, {})))

adminManagementRoutes.post('/mail-broadcasts', async c =>
  c.json(await executeWebAction(c, mailBroadcastsCreate, await readJson(c,
    mailContentSchema.extend({ target: z.enum(['all','active','expiring']) }))), 201))
adminManagementRoutes.get('/system/reminders', async c =>
  c.json(await executeWebAction(c, remindersList, {})))
adminManagementRoutes.put('/system/reminders', async c =>
  c.json(await executeWebAction(c, remindersUpdate, await readJson(c, z.object({ reminder_days: z.number().int().min(1).max(365) })))))
adminManagementRoutes.post('/jobs/expiry-reminders', async c => c.json(await executeWebAction(c, jobsExpiryRemindersCreate, {})))
