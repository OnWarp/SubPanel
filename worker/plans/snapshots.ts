import { z } from 'zod'
import { expiryFromDuration, type SubscriptionDuration } from '../../shared/subscription-duration.js'
import { entitlementConfigSchema } from '../delivery/entitlement-templates.js'
import { checkWindow, durationEnd, notAssignable } from './service.js'

const ids = z.array(z.string().min(1))
const duration = z.object({ value: z.number().int().positive(), unit: z.enum(['second', 'day', 'week', 'month', 'year']) })
const configSchema = z.object({
  name: z.string(), groupIds: ids, nodeIds: ids, duration: duration.nullable(),
  quotaKind: z.enum(['finite', 'unlimited', 'unknown']), quotaBytes: z.number().int().positive().nullable(),
  templateId: z.string().nullable(), templateVersionId: z.string().nullable(),
})
export type SnapshotConfig = z.infer<typeof configSchema>

export function snapshotConfig(json: string | null) {
  return json === null ? null : configSchema.parse(JSON.parse(json))
}

export const snapshotDefinitionSql = `SELECT p.id, p.name, p.version, p.duration_seconds, p.remark, p.source_type, p.source_id,
  (SELECT json_group_array(group_id) FROM
    (SELECT group_id FROM plan_node_groups WHERE plan_id=p.id ORDER BY group_id)) AS groups_json,
  v.id AS template_version_id, v.config_json AS template_config
  FROM plan_definitions p
  LEFT JOIN entitlement_templates t ON p.source_type='template' AND t.id=p.source_id AND t.status='enabled'
  LEFT JOIN entitlement_template_versions v ON v.template_id=t.id AND v.schema_version=1
    AND v.id=json_extract(CASE WHEN json_valid(p.remark) THEN p.remark END, '$.template_version_id')
    AND json_type(CASE WHEN json_valid(p.remark) THEN p.remark END, '$.template_duration') IS NULL
  WHERE p.id=? AND p.enabled=1 AND p.archived_at IS NULL`

export async function readSnapshotDefinition(db: D1Database, id: string) {
  const row = await db.prepare(snapshotDefinitionSql).bind(id).first<{
    id: string; name: string; version: number; duration_seconds: number | null; remark: string | null
    source_type: string | null; source_id: string | null; groups_json: string
    template_version_id: string | null; template_config: string | null
  }>()
  if (!row) throw notAssignable()
  const template = row.template_config ? entitlementConfigSchema.safeParse(JSON.parse(row.template_config)) : null
  let metadata: Record<string, unknown> = {}
  try { metadata = z.record(z.string(), z.unknown()).parse(JSON.parse(row.remark ?? '{}')) } catch { /* Plain-text notes. */ }
  const storedDuration = duration.safeParse(metadata.template_duration)
  if (row.source_type === 'template' && !template?.success && !storedDuration.success) throw notAssignable()
  const direct = ids.safeParse(metadata.direct_node_ids ?? [])
  if (!direct.success) throw notAssignable()
  const quota = z.number().int().positive().nullable().safeParse(
    template?.success ? template.data.quotaBytes : metadata.old_quota_bytes ?? null,
  )
  if (row.source_type === 'template' && !quota.success) throw notAssignable()
  const legacyBytes = row.source_type === 'legacy_plan' && typeof metadata.old_traffic_gb === 'number'
    ? metadata.old_traffic_gb * 1024 ** 3 : null
  const bytes = row.source_type === 'template' ? quota.data ?? null
    : legacyBytes !== null && Number.isSafeInteger(legacyBytes) && legacyBytes > 0 ? legacyBytes : null
  const config: SnapshotConfig = {
    name: row.name, groupIds: ids.parse(JSON.parse(row.groups_json)), nodeIds: direct.data,
    duration: row.duration_seconds === null ? null : { value: row.duration_seconds, unit: 'second' },
    quotaKind: bytes !== null ? 'finite' : row.source_type === 'template' || legacyBytes === 0 ? 'unlimited' : 'unknown',
    quotaBytes: bytes, templateId: row.source_type === 'template' ? row.source_id : null,
    templateVersionId: row.template_version_id ?? z.string().nullable().catch(null).parse(metadata.template_version_id),
  }
  const templateDuration = template?.data?.duration ?? storedDuration.data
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
