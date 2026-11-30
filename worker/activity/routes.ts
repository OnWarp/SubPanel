import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env.js'
import { upsertSettingStatement } from '../db/module-switch.js'
import { clientIdSchema } from '../delivery/schema.js'
import { apiError } from '../platform/api-error.js'
import { readJson } from '../platform/http.js'
import { activityDay, activityTypes, outcomes, readActivitySettings, subscriptionTypes } from './events.js'

const filters = z.strictObject({
  from: z.coerce.number().int().nonnegative().optional(),
  to: z.coerce.number().int().nonnegative().optional(),
  userId: z.string().regex(/^usr_\d+$/u).optional(),
  host: z.string().max(253).regex(/^(?:[a-z\d.-]+|\[[a-f\d:]+\])$/iu).transform(s => s.toLowerCase()).optional(),
  subscriptionType: z.enum(subscriptionTypes).optional(),
  format: clientIdSchema.optional(),
  outcome: z.enum(outcomes).optional(),
  category: z.enum(['subscription', 'account', 'management']).default('subscription'),
  cursor: z.string().max(2048).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
})
const cursorSchema = z.tuple([z.number().int(), z.number().int(), z.number().int(), z.number().int(), z.uuid(), z.string()])
const settingsInput = z.strictObject({ activity_log_enabled: z.boolean(), activity_log_collect_ip: z.boolean() })
const invalid = () => apiError(400, 'INVALID_ACTIVITY_FILTER', '操作记录筛选条件无效')
const missing = () => apiError(404, 'ACTIVITY_EVENT_NOT_FOUND', '操作记录不存在')

type Row = {
  id: string
  occurred_at: number
  details_json: string
  ip: string | null
}

function maskIp(ip: string | null) {
  if (ip === null) return null
  if (!ip.includes(':')) return ip.replace(/\.\d+$/u, '.*')
  const [prefix] = ip.split('::')
  const groups = prefix.split(':').filter(group => /^[a-f\d]{1,4}$/iu.test(group)).slice(0, 2)
  return groups.length ? `${groups.join(':')}:*` : '::*'
}

function view({ details_json, ip, ...row }: Row, reveal = false) {
  return { ...row, details: JSON.parse(details_json), ip: reveal ? ip : maskIp(ip) }
}

const select = `SELECT e.*, u.username AS subject_username, ip.ip
  FROM activity_events e LEFT JOIN users u ON u.id=e.subject_user_id
  LEFT JOIN activity_event_ips ip ON ip.event_id=e.id AND ip.collected_at>?`

export const activityRoutes = new Hono<AppEnv>()
activityRoutes.get('/activity-settings', async c => {
  c.header('Cache-Control', 'private, no-store')
  return c.json(await readActivitySettings(c.env.DB))
})
activityRoutes.put('/activity-settings', async c => {
  c.header('Cache-Control', 'private, no-store')
  const input = await readJson(c, settingsInput)
  const db = c.env.DB
  const now = new Date().toISOString()
  await db.batch(Object.entries(input).map(([key, value]) => upsertSettingStatement(db, key, value, now)))
  return c.json(input)
})

activityRoutes.get('/activity-events', async c => {
  const now = Date.now()
  const parsed = filters.safeParse(c.req.query())
  if (!parsed.success) throw invalid()
  const { cursor, ...query } = parsed.data
  const signature = JSON.stringify(query)
  let parsedCursor: z.infer<typeof cursorSchema> | undefined
  if (cursor) {
    try {
      parsedCursor = cursorSchema.parse(JSON.parse(atob(cursor)))
    } catch {
      throw invalid()
    }
    if (parsedCursor[5] !== signature) throw invalid()
  }
  const to = parsedCursor?.[1] ?? Math.min(query.to ?? now, now)
  const from = parsedCursor?.[0] ?? query.from ?? to - activityDay
  if (from > to || to > now || to - from > 30 * activityDay) throw invalid()
  const db = c.env.DB
  const watermark = await db.prepare('SELECT sequence FROM activity_event_watermark').first<number>('sequence') ?? 0
  const sequence = parsedCursor?.[2] ?? watermark
  if (sequence < 0 || sequence > watermark) throw invalid()
  const clauses = ['e.occurred_at BETWEEN ? AND ?', 'e.rowid<=?']
  const params: (string | number)[] = [now - 7 * activityDay, Math.max(from, now - 30 * activityDay + 1), to, sequence]
  const types = activityTypes[query.category]
  clauses.push(`e.type IN (${types.map(() => '?').join(',')})`)
  params.push(...types)
  for (const [column, value] of [
    ['e.subject_user_id', query.userId], ['e.request_host', query.host],
    ["json_extract(e.details_json, '$.subscriptionType')", query.subscriptionType],
    ['e.output_format', query.format], ['e.outcome', query.outcome],
  ] as const) {
    if (value === undefined) continue
    clauses.push(`${column}=?`)
    params.push(value)
  }
  if (parsedCursor) {
    clauses.push('(e.occurred_at, e.id)<(?,?)')
    params.push(parsedCursor[3], parsedCursor[4])
  }
  const { results } = await db.prepare(`${select} WHERE ${clauses.join(' AND ')}
    ORDER BY e.occurred_at DESC, e.id DESC LIMIT ?`).bind(...params, query.limit + 1).all<Row>()
  const rows = results.slice(0, query.limit)
  const last = rows.at(-1)
  return c.json({ events: rows.map(row => view(row)), nextCursor: last && results.length > query.limit
    ? btoa(JSON.stringify([from, to, sequence, last.occurred_at, last.id, signature])) : null })
})

activityRoutes.get('/activity-events/:id', async c => {
  const id = z.uuid().safeParse(c.req.param('id'))
  if (!id.success) throw missing()
  const now = Date.now()
  const row = await c.env.DB.prepare(`${select} WHERE e.id=? AND e.occurred_at>?`)
    .bind(now - 7 * activityDay, id.data, now - 30 * activityDay).first<Row>()
  if (!row) throw missing()
  return c.json({ event: view(row, true) })
})
