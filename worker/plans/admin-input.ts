import { regionPreferenceInput } from './assignment-input.js'
import { z } from 'zod'
import { instanceStatuses } from './entitlements.js'

export const pagination = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
  search: z.string().trim().max(200).optional(),
})
export const instanceFilters = pagination.extend({ status: z.enum(instanceStatuses).optional() })
export const definitionFilters = pagination.extend({ status: z.enum(['enabled', 'disabled', 'archived']).optional() })

const version = z.number().int().positive()
const timestamp = z.number().int()
const seconds = z.number().int().positive()
export const instanceEditInput = z.strictObject({
  version, startsAt: timestamp.optional(), expiresAt: timestamp.nullable().optional(), remark: z.string().max(2000).nullable().optional(),
})
export const instanceRenewInput = z.strictObject({ durationSeconds: seconds, version: version.optional(), regionPreference: regionPreferenceInput })
const remark = z.string().max(2000).nullable()
const fields = z.strictObject({
  name: z.string().trim().min(1).max(200), description: z.string().max(2000),
  durationSeconds: seconds.nullable(), enabled: z.boolean(), remark, priceMinor: z.number().int().nonnegative().optional(),
})
export const createInput = fields.extend({
  description: fields.shape.description.default(''), enabled: z.boolean().default(true), remark: remark.default(null),
})
export const editInput = fields.partial().extend({ version })
export const versionInput = z.strictObject({ version })
