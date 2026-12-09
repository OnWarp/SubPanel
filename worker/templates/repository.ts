import { apiError } from '../platform/api-error.js'
import { z } from 'zod'

const bindingSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('specific'), templateId: z.string().min(1), expectedRevision: z.number().int().positive() }),
  z.object({ mode: z.enum(['inherit', 'base']), templateId: z.null().optional(), expectedRevision: z.number().int().positive() }),
])

export type BindingInput = z.infer<typeof bindingSchema>

export function templateConflict() {
  return apiError(409, 'TEMPLATE_CONFLICT', '配置已被修改，请刷新后重试')
}

export function bindingWrite(db: D1Database, id: string, input: BindingInput, now: string, requireD1Subscription: boolean) {
  const templateId = input.templateId ?? null
  // A failed precondition violates NOT NULL and rolls back the surrounding D1 batch.
  return db.prepare(`
    INSERT INTO subscription_template_bindings (subscription_id, mode, template_id, revision, updated_at)
    VALUES (?, ?, ?, CASE WHEN
      COALESCE((SELECT revision FROM subscription_template_bindings WHERE subscription_id=?), 1) = ?
      AND (? IS NULL OR EXISTS (
        SELECT 1 FROM subscription_templates WHERE id=? AND archived=0 AND published_id IS NOT NULL
      ))
      AND (? = 0 OR EXISTS (SELECT 1 FROM delivery_subscriptions WHERE id=?))
      THEN ? ELSE NULL END, ?)
    ON CONFLICT(subscription_id) DO UPDATE SET
      mode=excluded.mode, template_id=excluded.template_id,
      revision=excluded.revision, updated_at=excluded.updated_at
  `).bind(id, input.mode, templateId, id, input.expectedRevision, templateId, templateId,
    Number(requireD1Subscription), id, input.expectedRevision + 1, now)
}

export function rethrowBindingError(error: unknown): never {
  if (error instanceof Error && error.message.includes('NOT NULL constraint failed: subscription_template_bindings.revision')) {
    throw templateConflict()
  }
  throw error
}

export async function requirePublished(db: D1Database, id: string) {
  const row = await db.prepare(`
    SELECT t.archived, v.id AS version_id
    FROM subscription_templates t
    LEFT JOIN subscription_template_versions v ON v.template_id=t.id AND v.id=t.published_id
    WHERE t.id=?
  `).bind(id).first<{ archived: number; version_id: string | null }>()
  if (!row) throw apiError(404, 'TEMPLATE_NOT_FOUND', '配置不存在')
  if (row.archived) throw templateConflict()
  if (!row.version_id) throw apiError(422, 'TEMPLATE_UNPUBLISHED', '请先发布配置')
}

async function getMihomoTemplate(db: D1Database, subscriptionId: string | null) {
  const row = await db.prepare(`
    SELECT CASE COALESCE(b.mode, 'inherit')
             WHEN 'specific' THEN b.template_id WHEN 'inherit' THEN d.template_id END AS selected_id,
           t.id AS template_id, t.name AS template_name, t.archived,
           v.id AS version_id, v.sequence, v.yaml, v.validator_version,
           COALESCE(b.mode, 'inherit') AS mode, b.template_id AS binding_template_id,
           COALESCE(b.revision, 1) AS revision, b.updated_at
    FROM (SELECT ? AS id) AS subscription
    LEFT JOIN subscription_template_bindings b ON b.subscription_id = subscription.id
    LEFT JOIN subscription_template_default d ON d.id = 1
    LEFT JOIN subscription_templates t ON t.id = CASE COALESCE(b.mode, 'inherit')
      WHEN 'specific' THEN b.template_id WHEN 'inherit' THEN d.template_id END
    LEFT JOIN subscription_template_versions v ON v.id = t.published_id AND v.template_id = t.id
  `).bind(subscriptionId).first<{
    selected_id: string | null
    template_id: string | null
    template_name: string | null
    archived: number | null
    version_id: string | null
    sequence: number | null
    yaml: string | null
    validator_version: string | null
    mode: BindingInput['mode']
    binding_template_id: string | null
    revision: number
    updated_at: string | null
  }>()
  if (!row || (row.selected_id && (!row.version_id || row.archived))) {
    throw apiError(500, 'TEMPLATE_OUTPUT_INVALID', '已发布配置不可用')
  }
  return { ...row, target_version: null, compiled_json: null }
}

export async function getEffectiveTemplate(db: D1Database, subscriptionId: string | null, platform: 'mihomo' | 'singbox' = 'mihomo') {
  if (platform === 'mihomo') return getMihomoTemplate(db, subscriptionId)
  const row = await db.prepare(`
    WITH binding AS (
      SELECT COALESCE(cb.mode, b.mode, 'inherit') AS mode,
             CASE WHEN cb.mode IS NULL THEN b.template_id ELSE cb.profile_id END AS binding_template_id,
             COALESCE(cb.revision, b.revision, 1) AS revision,
             COALESCE(cb.updated_at, b.updated_at) AS updated_at
      FROM (SELECT ? AS id) AS subscription
      LEFT JOIN subscription_template_bindings b ON b.subscription_id=subscription.id
      LEFT JOIN conversion_bindings cb ON cb.subscription_id=subscription.id AND cb.platform='singbox'
    )
    SELECT binding.*, t.id AS template_id, t.name AS template_name, t.archived,
           sv.id AS version_id, CASE WHEN sv.id IS NOT NULL THEN v.sequence END AS sequence,
           CASE WHEN sv.id IS NOT NULL THEN v.yaml END AS yaml, v.validator_version,
           sv.target_version, sv.compiled_json,
           CASE binding.mode WHEN 'specific' THEN binding.binding_template_id WHEN 'inherit' THEN d.template_id END AS selected_id
    FROM binding
    LEFT JOIN subscription_template_default d ON d.id=1
    LEFT JOIN subscription_templates t ON t.id=CASE binding.mode
      WHEN 'specific' THEN binding.binding_template_id WHEN 'inherit' THEN d.template_id END
    LEFT JOIN subscription_template_versions v ON v.id=t.published_id AND v.template_id=t.id
    LEFT JOIN conversion_profile_versions sv ON sv.profile_id=t.id AND sv.id=v.id AND sv.platform='singbox'
  `).bind(subscriptionId).first<{
    target_version: string | null
    compiled_json: string | null
    selected_id: string | null
    template_id: string | null
    template_name: string | null
    archived: number | null
    version_id: string | null
    sequence: number | null
    yaml: string | null
    validator_version: string | null
    mode: BindingInput['mode']
    binding_template_id: string | null
    revision: number
    updated_at: string | null
  }>()
  if (!row || (row.selected_id && row.archived)) {
    throw apiError(500, 'TEMPLATE_OUTPUT_INVALID', '已发布配置不可用')
  }
  return row
}

export function isLegacyTemplateVersion(validatorVersion: string | null) {
  return validatorVersion === null || validatorVersion === '1' || validatorVersion === '2'
}
