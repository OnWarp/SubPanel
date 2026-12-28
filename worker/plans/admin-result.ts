import { z } from 'zod'

const nullableText = z.string().nullable()
const nullableNumber = z.number().nullable()
const flag = z.union([z.literal(0), z.literal(1)])
const planStats = z.strictObject({
  userCount: z.number(), instanceCount: z.number(), total: z.number(), active: z.number(),
  paused: z.number(), expired: z.number(), revoked: z.number(), pending: z.number(),
})
const planSummary = z.strictObject({
  id: z.string(), name: z.string(), nodeCount: z.number(), userCount: z.number(),
  instanceCount: z.number(), stats: planStats,
})

export const planDefinitionResult = planSummary.extend({
  description: z.string(), remark: nullableText, duration_seconds: nullableNumber, enabled: flag,
  archived_at: nullableText, owner_user_id: nullableText, source_type: nullableText, source_id: nullableText,
  version: z.number(), created_at: z.string(), updated_at: z.string(), note: nullableText,
  outbound_rename: nullableText.optional(),
  status: z.enum(['enabled', 'disabled', 'archived']),
  regions: z.array(z.string()), trafficGb: nullableNumber, deviceLimit: nullableNumber,
  durationDays: nullableNumber, priceMinor: nullableNumber, estimatedCostMinor: z.number(), marginMinor: nullableNumber,
})

export const planInstanceResult = z.strictObject({
  id: z.string(), user_id: z.string(), plan_id: z.string(), starts_at: z.number(), expires_at: nullableNumber,
  status: z.enum(['active', 'paused', 'revoked']), source: z.enum(['admin', 'redeem', 'manual', 'migration', 'trial']),
  source_id: nullableText, remark: nullableText, created_at: z.string(), updated_at: z.string(), version: z.number(),
  p5_snapshot_id: nullableText.optional(),
})

export const pageMetaResult = z.strictObject({
  total: z.number().int(), limit: z.number().int(), offset: z.number().int(), hasMore: z.boolean(),
})

export const definitionUsersResult = z.strictObject({
  plan: planSummary,
  instances: z.array(planInstanceResult.extend({
    name: z.string(), plan_enabled: z.number(), deadline_at: nullableNumber.optional(), activated_at: nullableNumber.optional(),
    activation_redemption_id: nullableText.optional(), activationDeadline: z.number().optional(), activatedAt: nullableNumber.optional(),
    activationStatus: z.enum(['activated', 'activationExpired', 'pending']).optional(), nodeCount: z.number(), username: z.string(),
  })),
  ...pageMetaResult.shape,
})
