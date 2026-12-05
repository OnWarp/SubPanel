import { BRAND_IMAGE_KINDS } from '../../shared/site-brand.js'
import { apiError } from '../platform/api-error.js'
import { sha256Base64Url } from '../platform/hash.js'
import { AssetService } from './asset-service.js'
import { PublicSiteConfigService } from './public-config-service.js'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env.js'
import { executeWebAction } from '../admin/actions/web.js'
import { updateMaintenance, uploadSiteAsset } from './settings-admin-actions.js'
import { maintenanceWebSchema, updateSiteSettings } from './admin-contract.js'
import { readJson } from '../platform/http.js'
import { parseIfMatch, SiteSettingsService } from './settings-service.js'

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

export const adminSiteSettingsRoutes = new Hono<AppEnv>()

adminSiteSettingsRoutes.get('/site/settings', async (c) => {
  const settings = await new SiteSettingsService(c.env.DB).get()
  return c.json({ settings }, 200, { ETag: `"${settings.version}"` })
})

adminSiteSettingsRoutes.patch('/site/settings', async (c) => {
  const { confirmMaintenance, ...patch } = await readJson(c, patchSchema, 400)
  const settings = await updateSiteSettings(c.env.DB, c.get('principal').id, patch, {
    ifMatch: parseIfMatch(c.req.header('If-Match')),
    version: patch.version,
    confirmMaintenance,
  })
  return c.json({ settings }, 200, { ETag: `"${settings.version}"` })
})

adminSiteSettingsRoutes.patch('/site/maintenance', async (c) => {
  const result = await executeWebAction(c, updateMaintenance, await readJson(c, maintenanceWebSchema, 400))
  return c.json(result)
})

adminSiteSettingsRoutes.post('/site/assets', async (c) => {
  const kind = z.enum(BRAND_IMAGE_KINDS).safeParse(c.req.query('kind'))
  if (!kind.success) throw apiError(400, 'VALIDATION_FAILED', '图片用途无效', { field: 'kind' })
  const result = await executeWebAction(c, uploadSiteAsset, { kind: kind.data }, undefined, undefined, c.req.raw.body)
  return c.json(result, 201)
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
  // An edge hit must revalidate with D1 before serving site settings changed by any writer.
  c.header('CDN-Cache-Control', 'no-cache')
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
