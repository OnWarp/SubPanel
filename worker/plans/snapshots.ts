import { z } from 'zod'
import { expiryFromDuration, type SubscriptionDuration } from '../../shared/subscription-duration.js'
import { checkWindow, durationEnd, notAssignable } from './service.js'

const ids = z.array(z.string().min(1))
const duration = z.object({ value: z.number().int().positive(), unit: z.enum(['second', 'day', 'week', 'month', 'year']) })
const configSchema = z.object({
  name: z.string(), nodeIds: ids, duration: duration.nullable(),
  quotaKind: z.enum(['finite', 'unlimited', 'unknown']), quotaBytes: z.number().int().positive().nullable(),
  templateId: z.string().nullable(), templateVersionId: z.string().nullable(),
})
export type SnapshotConfig = z.infer<typeof configSchema>

export function snapshotConfig(json: string | null) {
  return json === null ? null : configSchema.parse(JSON.parse(json))
}

export const snapshotDefinitionSql = `SELECT p.id, p.name, p.version, p.duration_seconds, p.remark, p.source_type, p.source_id,
  (SELECT json_group_array(node_id) FROM
    (SELECT node_id FROM plan_node_members WHERE plan_id=p.id AND relation='included'
     ORDER BY position, node_id)) AS members_json
  FROM plan_definitions p
  WHERE p.id=? AND p.enabled=1 AND p.archived_at IS NULL`

export async function readSnapshotDefinition(db: D1Database, id: string) {
  const row = await db.prepare(snapshotDefinitionSql).bind(id).first<{
    id: string; name: string; version: number; duration_seconds: number | null; remark: string | null
    source_type: string | null; source_id: string | null; members_json: string
  }>()
  if (!row) throw notAssignable()
  let metadata: Record<string, unknown> = {}
  try { metadata = z.record(z.string(), z.unknown()).parse(JSON.parse(row.remark ?? '{}')) } catch { /* Plain-text notes. */ }
  const storedDuration = duration.safeParse(metadata.template_duration)
  if (row.source_type === 'template' && !storedDuration.success) throw notAssignable()
  const direct = ids.safeParse(metadata.direct_node_ids ?? [])
  if (!direct.success) throw notAssignable()
  const quota = z.number().int().positive().nullable().safeParse(
    metadata.old_quota_bytes ?? null,
  )
  if (row.source_type === 'template' && !quota.success) throw notAssignable()
  const legacyBytes = row.source_type === 'legacy_plan' && typeof metadata.old_traffic_gb === 'number'
    ? metadata.old_traffic_gb * 1024 ** 3 : null
  const bytes = row.source_type === 'template' ? quota.data ?? null
    : legacyBytes !== null && Number.isSafeInteger(legacyBytes) && legacyBytes > 0 ? legacyBytes : null
  const config: SnapshotConfig = {
    name: row.name,
    nodeIds: [...new Set([...ids.parse(JSON.parse(row.members_json)), ...direct.data])],
    duration: row.duration_seconds === null ? null : { value: row.duration_seconds, unit: 'second' },
    quotaKind: bytes !== null ? 'finite' : row.source_type === 'template' || legacyBytes === 0 ? 'unlimited' : 'unknown',
    quotaBytes: bytes, templateId: row.source_type === 'template' ? row.source_id : null,
    templateVersionId: z.string().nullable().catch(null).parse(metadata.template_version_id),
  }
  const templateDuration = storedDuration.data
  if (templateDuration) {
    const seconds = { second: 1, day: 86400, week: 604800, month: 2592000, year: 31536000 }
    if (row.duration_seconds === templateDuration.value * seconds[templateDuration.unit]) config.duration = templateDuration
  }
  return { row, config }
}

export function expiryForSnapshot(start: number, duration: SnapshotConfig['duration']) {
  if (!duration) return null
  if (duration.unit === 'second') return durationEnd(start, duration.value)
  const expiry = expiryFromDuration(start, duration as SubscriptionDuration)
  checkWindow(start, expiry)
  return expiry
}
