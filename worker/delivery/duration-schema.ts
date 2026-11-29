import { z } from 'zod'

export const durationSchema = z.object({
  value: z.number().int().min(1).max(36_500),
  unit: z.enum(['day', 'week', 'month', 'year']),
}).strict()
