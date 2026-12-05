import { z } from 'zod'
import { secretReference } from './telegram.js'

const name = z.string().trim().min(1).max(100)
export const connectionInput = z.strictObject({ name, secret_ref: z.string().regex(secretReference) })
export const targetInput = z.strictObject({
  name, connection_id: z.uuid(), address: z.string().trim().regex(/^-?[1-9][0-9]{0,15}$/u),
  enabled: z.boolean().default(false),
})
