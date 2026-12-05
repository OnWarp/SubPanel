import { z } from 'zod'

export const domainTarget = {
  purpose: z.enum(['panel', 'subscription']),
  id: z.string().regex(/^dom_[A-Za-z0-9_-]+$/u),
}

export const configurationSchema = z.strictObject({
  version: z.number().int().nonnegative(),
  enabledIds: z.array(domainTarget.id).min(1).max(50),
  primaryDomainId: domainTarget.id,
  subscriptionDomainId: domainTarget.id,
})

export const domainView = z.looseObject({ id: z.string(), hostname: z.string() })
