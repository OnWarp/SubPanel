import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env.js'
import { logAudit } from '../admin/audit.js'
import { readJson } from '../platform/http.js'
import { parseIfMatch, SiteSettingsService, type SiteSettings } from './settings-service.js'

const patchSchema = z.object({
  siteName: z.string().optional(),
  siteShortName: z.string().optional(),
  siteDescription: z.string().optional(),
  primaryDomainId: z.string().optional(),
  subscriptionDomainId: z.string().optional(),
  basePath: z.string().optional(),
  trustedProxies: z.array(z.string()).max(32).optional(),
  version: z.number().int().nonnegative().optional(),
}).strict()

function auditView(settings: SiteSettings) {
  return {
    siteName: settings.siteName,
    siteShortName: settings.siteShortName,
    siteDescription: settings.siteDescription,
    primaryDomainId: settings.primaryDomainId,
    subscriptionDomainId: settings.subscriptionDomainId,
    basePath: settings.basePath,
    protocol: settings.protocol,
    trustedProxies: settings.trustedProxies,
    version: settings.version,
  }
}

export const adminSiteSettingsRoutes = new Hono<AppEnv>()

adminSiteSettingsRoutes.get('/site/settings', async (c) => {
  const settings = await new SiteSettingsService(c.env.DB).get()
  return c.json({ settings }, 200, { ETag: `"${settings.version}"` })
})

adminSiteSettingsRoutes.patch('/site/settings', async (c) => {
  const patch = await readJson(c, patchSchema, 400)
  const service = new SiteSettingsService(c.env.DB)
  const { previous, settings } = await service.update(c.get('principal').id, patch, {
    ifMatch: parseIfMatch(c.req.header('If-Match')),
    version: patch.version,
  })
  await logAudit(c.env.DB, c.get('principal').id, 'site.settings.update', 'site_settings', 'default', {
    before: auditView(previous),
    after: auditView(settings),
  })
  return c.json({ settings }, 200, { ETag: `"${settings.version}"` })
})
