import { appsCreate, appsDelete, appsEnabled, appsList, appsUpdate } from './admin-actions.js'
import { executeWebAction } from '../admin/actions/web.js'
import { sortedPlatforms } from './admin-view.js'
import { allowsFeature, requireFeature } from '../accounts/feature-access.js'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env.js'
import { getShowAppDownloads } from '../db/settings-repository.js'
import { apiError } from '../platform/api-error.js'
import { readJson } from '../platform/http.js'
import {
  appIdSchema,
  appWriteSchema,
  installUrlScheme,
  type App,
  type AppsSnapshot,
  type Platform,
} from './schema.js'
import {
  AppsError,
  readAppsState,
} from './service.js'

function requireAppId(value: string | undefined): string {
  const parsed = appIdSchema.safeParse(value ?? '')
  if (!parsed.success) throw apiError(404, 'APP_NOT_FOUND', '应用不存在')
  return parsed.data
}

async function run<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation()
  } catch (error) {
    if (error instanceof AppsError) {
      if (error.code === 'APP_NOT_FOUND') throw apiError(404, error.code, '应用不存在')
      if (error.code === 'APPS_SNAPSHOT_TOO_LARGE') throw apiError(413, error.code, '应用数据超过大小限制')
      throw apiError(500, 'APPS_STATE_INVALID', '应用数据不可用')
    }
    throw error
  }
}

function toPublicApp(app: App, platforms: Platform[]) {
  return {
    id: app.id,
    name: app.name,
    description: app.description,
    sortOrder: app.sortOrder,
    platforms: sortedPlatforms(platforms.filter((item) => item.appId === app.id && installUrlScheme(item.downloadUrl) !== null))
      .map((platform) => ({
        id: platform.id,
        platform: platform.platform,
        downloadUrl: platform.downloadUrl,
        documentationUrl: platform.documentationUrl ?? null,
        sortOrder: platform.sortOrder,
      })),
  }
}

function toPublicApps(snapshot: AppsSnapshot) {
  return snapshot.apps
    .filter((app) => app.enabled)
    .sort((left, right) => left.sortOrder - right.sortOrder
      || left.name.localeCompare(right.name, 'zh-CN')
      || left.id.localeCompare(right.id))
    .map((app) => toPublicApp(app, snapshot.platforms))
    .filter((app) => app.platforms.length > 0)
}

export const adminAppRoutes = new Hono<AppEnv>()

adminAppRoutes.get('/', async c => c.json(await executeWebAction(c, appsList, {})))

adminAppRoutes.post('/', async c =>
  c.json(await executeWebAction(c, appsCreate, { ...await readJson(c, appWriteSchema), key: crypto.randomUUID() }), 201))

adminAppRoutes.put('/:id', async c => {
  const id = requireAppId(c.req.param('id'))
  return c.json(await executeWebAction(c, appsUpdate, { ...await readJson(c, appWriteSchema), id }))
})

const enabledBodySchema = z.strictObject({ enabled: z.boolean() })

adminAppRoutes.post('/:id/enabled', async c => {
  const id = requireAppId(c.req.param('id'))
  return c.json(await executeWebAction(c, appsEnabled, { ...await readJson(c, enabledBodySchema), id }))
})

adminAppRoutes.delete('/:id', async c => {
  await executeWebAction(c, appsDelete, { id: requireAppId(c.req.param('id')) })
  return c.body(null, 204)
})

export const userAppRoutes = new Hono<AppEnv>()

userAppRoutes.get('/', async (c) => {
  if (!await allowsFeature(c, 'app.download') || !await getShowAppDownloads(c.env.DB)) {
    return c.json({ downloadsEnabled: false, apps: [] })
  }
  const snapshot = await run(() => readAppsState(c.env))
  return c.json({ downloadsEnabled: true, apps: toPublicApps(snapshot) })
})

userAppRoutes.get('/:id', async (c) => {
  if (!(await getShowAppDownloads(c.env.DB))) {
    throw apiError(404, 'APP_NOT_FOUND', '应用不存在')
  }
  await requireFeature(c, 'app.download')
  const id = requireAppId(c.req.param('id'))
  const snapshot = await run(() => readAppsState(c.env))
  const app = snapshot.apps.find((item) => item.id === id)
  if (!app || !app.enabled) throw apiError(404, 'APP_NOT_FOUND', '应用不存在')
  const publicApp = toPublicApp(app, snapshot.platforms)
  if (publicApp.platforms.length === 0) throw apiError(404, 'APP_NOT_FOUND', '应用不存在')
  const download = c.req.query('download')
  if (download !== undefined) {
    const platform = publicApp.platforms.find(item => item.id === download)
    if (!platform) throw apiError(404, 'APP_NOT_FOUND', '应用不存在')
    const scheme = installUrlScheme(platform.downloadUrl)
    // An `itms-services://` manifest must reach the iOS installer untouched:
    // redirecting or rewriting it drops the user gesture the installer needs,
    // so the stored URL is handed back verbatim for the native anchor to open.
    if (scheme === 'itms-services') return c.json({ url: platform.downloadUrl })
    if (scheme !== 'https') throw apiError(404, 'APP_NOT_FOUND', '应用不存在')
    const destination = new URL(platform.downloadUrl)
    if (destination.username || destination.password) throw apiError(404, 'APP_NOT_FOUND', '应用不存在')
    return c.redirect(destination.href, 302)
  }
  return c.json({ app: publicApp })
})
