import { BRAND_IMAGE_KINDS } from '../../shared/site-brand.js'
import { apiError } from '../platform/api-error.js'
import { sha256Base64Url } from '../platform/hash.js'
import { AssetService } from './asset-service.js'
import { PublicSiteConfigService } from './public-config-service.js'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env.js'
import { logAudit } from '../admin/audit.js'
import { readJson } from '../platform/http.js'
import { parseIfMatch, SiteSettingsService, type SiteSettings } from './settings-service.js'

const patchSchema = z.object({
  siteName: z.string().optional(),
  logoAssetId: z.string().nullable().optional(),
  logoDarkAssetId: z.string().nullable().optional(),
  faviconAssetId: z.string().nullable().optional(),
  accentColor: z.string().optional(),
  supportUrl: z.string().optional(),
  contactEmail: z.string().optional(),
  footerText: z.string().optional(),
  defaultLocale: z.string().optional(),
  indexingEnabled: z.boolean().optional(),
  maintenanceEnabled: z.boolean().optional(),
  maintenanceMessage: z.string().optional(),
  confirmMaintenance: z.literal(true).optional(),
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
    logoAssetId: settings.logoAssetId,
    logoDarkAssetId: settings.logoDarkAssetId,
    faviconAssetId: settings.faviconAssetId,
    accentColor: settings.accentColor,
    supportUrl: settings.supportUrl,
    contactEmail: settings.contactEmail,
    footerText: settings.footerText,
    defaultLocale: settings.defaultLocale,
    indexingEnabled: settings.indexingEnabled,
    maintenanceEnabled: settings.maintenanceEnabled,
    maintenanceMessage: settings.maintenanceMessage,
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
  const { confirmMaintenance, ...patch } = await readJson(c, patchSchema, 400)
  const service = new SiteSettingsService(c.env.DB)
  const { previous, settings } = await service.update(c.get('principal').id, patch, {
    ifMatch: parseIfMatch(c.req.header('If-Match')),
    version: patch.version,
    confirmMaintenance,
  })
  await logAudit(c.env.DB, c.get('principal').id, 'site.settings.update', 'site_settings', 'default', {
    before: auditView(previous),
    after: auditView(settings),
  })
  return c.json({ settings }, 200, { ETag: `"${settings.version}"` })
})

adminSiteSettingsRoutes.post('/site/assets', async (c) => {
  const kind = z.enum(BRAND_IMAGE_KINDS).safeParse(c.req.query('kind'))
  if (!kind.success) throw apiError(400, 'VALIDATION_FAILED', '图片用途无效', { field: 'kind' })
  const asset = await new AssetService(c.env.DB, c.env.DATA).upload(kind.data, c.req.raw.body)
  await logAudit(c.env.DB, c.get('principal').id, 'site.asset.upload', 'site_asset', asset.id, { kind: kind.data })
  return c.json({ asset }, 201)
})

export const publicSiteRoutes = new Hono<AppEnv>()

function etagMatches(header: string | undefined, etag: string) {
  return header?.split(',').some((value) => {
    const tag = value.trim().replace(/^W\//u, '')
    return tag === '*' || tag === etag
  })
}

publicSiteRoutes.get('/public/site', async (c) => {
  const config = await new PublicSiteConfigService(c.env.DB).get()
  const etag = `"${await sha256Base64Url(JSON.stringify(config))}"`
  c.header('ETag', etag)
  c.header('Cache-Control', 'public, max-age=0, s-maxage=15, must-revalidate')
  if (etagMatches(c.req.header('If-None-Match'), etag)) return c.body(null, 304)
  return c.json(config)
})

publicSiteRoutes.get('/public/site/assets/:hash', async (c) => {
  const hash = c.req.param('hash')
  const asset = await new AssetService(c.env.DB, c.env.DATA).get(hash)
  if (!asset) throw apiError(404, 'NOT_FOUND', '图片资源不存在')
  const etag = `"${hash}"`
  c.header('ETag', etag)
  c.header('Cache-Control', 'public, max-age=31536000, immutable')
  if (etagMatches(c.req.header('If-None-Match'), etag)) return c.body(null, 304)
  return c.body(asset.body, 200, { 'Content-Type': asset.mime })
})
