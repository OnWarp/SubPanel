import { z } from 'zod'

export const mailTemplateKeySchema = z.enum(['verification', 'expiry_reminder', 'broadcast'])
export const mailContentSchema = z.object({
  subject: z.string().trim().min(1).max(500).refine(subject => !/[\r\n]/u.test(subject)),
  body: z.string().trim().min(1).max(50_000),
})
