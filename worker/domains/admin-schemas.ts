import { z } from 'zod'

export const domainPatch = z.strictObject({ note: z.string().max(200).optional(), enabled: z.boolean().optional() })
  .refine(value => Object.keys(value).length > 0, 'At least one field is required')

export const proofSchema = z.strictObject({
  version: z.literal(1), hostname: z.string().min(1).max(253), challengeId: z.uuid(), expiresAt: z.iso.datetime(),
  instanceId: z.string().min(1).max(128), signature: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
})

