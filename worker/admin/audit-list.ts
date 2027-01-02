import { decodeCursor, encodeCursor } from '../platform/cursor.js'

const secretKey = /password|passwd|secret|token|api[-_]?key|authorization|credential|smtp|cookie/i
const cursorKey = /^[^\u001f]{1,40}\u001f[^\u001f]{1,80}$/

export type AuditQuery = {
  page?: number
  pageSize?: number
  action?: string
  actor?: string
  from?: string
  to?: string
  cursor?: string
  source?: 'web' | 'mcp'
  connectionId?: string
  result?: string
}

type AuditRow = {
  id: string
  actor_user_id: string | null
  action: string
  target_type: string
  target_id: string | null
  detail: string
  created_at: string
}

function redactValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactValue)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [
    key,
    secretKey.test(key) && (typeof item === 'string' || typeof item === 'number') ? '••••••••' : redactValue(item),
  ]))
}

function presentDetail(detail: string, redactSecrets: boolean) {
  if (!redactSecrets) return detail
  try {
    return JSON.stringify(redactValue(JSON.parse(detail)))
  } catch {
    return secretKey.test(detail) ? '{"redacted":true}' : detail
  }
}

function filters(input: AuditQuery, hideWebReads: boolean) {
  const where: string[] = []
  const values: unknown[] = []
  if (hideWebReads) where.push("target_type <> 'admin_action'")
  if (input.action) {
    where.push('action = ?')
    values.push(input.action)
  }
  if (input.actor) {
    where.push('actor_user_id = ?')
    values.push(input.actor)
  }
  if (input.from) {
    where.push('created_at >= ?')
    values.push(input.from)
  }
  if (input.to) {
    where.push('created_at <= ?')
    values.push(input.to)
  }
  if (input.source) {
    where.push("json_extract(detail, '$.source') = ?")
    values.push(input.source)
  }
  if (input.connectionId) {
    where.push("json_extract(detail, '$.grantId') = ?")
    values.push(input.connectionId)
  }
  if (input.result) {
    where.push("(json_extract(detail, '$.result') = ? OR CAST(json_extract(detail, '$.status') AS TEXT) = ?)")
    values.push(input.result, input.result)
  }
  return { where, values }
}

export async function listAuditLogs(db: D1Database, input: AuditQuery, redactSecrets: boolean, hideWebReads = false) {
  const page = input.page ?? 1
  const pageSize = input.pageSize ?? 20
  const { where, values } = filters(input, hideWebReads)
  const cursor = input.cursor ? decodeCursor(input.cursor, cursorKey) : ''
  const listedWhere = [...where]
  const listedValues = [...values]
  if (cursor) {
    const split = cursor.indexOf('\u001f')
    const createdAt = cursor.slice(0, split)
    const id = cursor.slice(split + 1)
    listedWhere.push('(created_at < ? OR (created_at = ? AND id < ?))')
    listedValues.push(createdAt, createdAt, id)
  }
  const clause = where.length ? ` WHERE ${where.join(' AND ')}` : ''
  const listedClause = listedWhere.length ? ` WHERE ${listedWhere.join(' AND ')}` : ''
  const total = (await db.prepare(`SELECT COUNT(*) total FROM audit_logs${clause}`).bind(...values).first<{ total: number }>())!.total
  const offset = cursor ? 0 : (page - 1) * pageSize
  const logs = (await db.prepare(`SELECT id, actor_user_id, action, target_type, target_id, detail, created_at
    FROM audit_logs${listedClause} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`)
    .bind(...listedValues, pageSize + 1, offset).all<AuditRow>()).results
  const pageRows = logs.slice(0, pageSize)
  const last = pageRows.at(-1)
  const nextCursor = logs.length > pageSize && last ? encodeCursor(`${last.created_at}\u001f${last.id}`) : undefined
  return {
    logs: pageRows.map(row => ({ ...row, detail: presentDetail(row.detail, redactSecrets) })),
    total,
    page,
    pageSize,
    pagination: { page, pageSize, total, pageCount: Math.max(1, Math.ceil(total / pageSize)) },
    ...(nextCursor ? { nextCursor } : {}),
  }
}
