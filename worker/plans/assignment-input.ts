import { z } from 'zod'

const id = z.string().min(1).max(512)
const timestamp = z.number().int()
const seconds = z.number().int().positive()
const remark = z.string().max(2000).nullable()
export const regionPreferenceInput = z.string().trim().max(64).optional()

const assignment = {
  regionPreference: regionPreferenceInput,
  planId: id, startsAt: timestamp.optional(), remark: remark.optional(), idempotencyKey: z.uuid().optional(),
}
export const assignmentInput = z.union([
  z.strictObject({ ...assignment, durationMode: z.enum(['inherit', 'permanent']) }),
  z.strictObject({ ...assignment, durationMode: z.literal('custom'), expiresAt: timestamp }),
  z.strictObject({ ...assignment, durationMode: z.literal('custom'), durationSeconds: seconds }),
])
