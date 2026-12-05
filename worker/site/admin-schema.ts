import { z } from 'zod'

export const sitePatchSchema = z.strictObject({
  siteName: z.string().optional(), siteShortName: z.string().optional(), siteDescription: z.string().optional(),
  primaryDomainId: z.string().optional(), subscriptionDomainId: z.string().optional(), basePath: z.string().optional(),
  logoAssetId: z.string().nullable().optional(), logoDarkAssetId: z.string().nullable().optional(),
  faviconAssetId: z.string().nullable().optional(), accentColor: z.string().optional(),
  supportUrl: z.string().optional(), contactEmail: z.string().optional(), footerText: z.string().optional(),
  defaultLocale: z.string().optional(), indexingEnabled: z.boolean().optional(),
  maintenanceEnabled: z.boolean().optional(), maintenanceMessage: z.string().optional(),
  confirmMaintenance: z.literal(true).optional(), trustedProxies: z.array(z.string()).max(32).optional(),
  version: z.number().int().nonnegative().optional(),
})

