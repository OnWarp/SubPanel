import { Hono } from 'hono'
import type { AppEnv } from '../app-env.js'
import { executeWebAction } from '../admin/actions/web.js'
import { apiError } from '../platform/api-error.js'
import { readJson } from '../platform/http.js'
import {
  clientAppsDelete,
  clientAppsEnabled,
  clientAppsCreate,
  clientAppsList,
  clientAppsReorder,
  clientAppsUpdate,
} from './admin-actions.js'
import {
  clientAppEnabledSchema,
  clientAppIdSchema,
  clientAppReorderSchema,
  clientAppWriteSchema,
} from './schema.js'
import { readClientApps } from './service.js'

function requireClientAppId(value: string | undefined): string {
  const parsed = clientAppIdSchema.safeParse(value ?? '')
  if (!parsed.success) throw apiError(404, 'CLIENT_APP_NOT_FOUND', '客户端不存在')
  return parsed.data
}

export const adminClientAppRoutes = new Hono<AppEnv>()

adminClientAppRoutes.get('/', async c => c.json(await executeWebAction(c, clientAppsList, {})))

adminClientAppRoutes.post('/', async c => c.json(
  await executeWebAction(c, clientAppsCreate, { ...await readJson(c, clientAppWriteSchema), key: crypto.randomUUID() }),
  201,
))

// Registered before `/:id` so the literal path is not read as an identifier.
adminClientAppRoutes.put('/order', async c =>
  c.json(await executeWebAction(c, clientAppsReorder, await readJson(c, clientAppReorderSchema))))

adminClientAppRoutes.put('/:id', async c => {
  const id = requireClientAppId(c.req.param('id'))
  return c.json(await executeWebAction(c, clientAppsUpdate, { ...await readJson(c, clientAppWriteSchema), id }))
})

adminClientAppRoutes.post('/:id/enabled', async c => {
  const id = requireClientAppId(c.req.param('id'))
  return c.json(await executeWebAction(c, clientAppsEnabled, { ...await readJson(c, clientAppEnabledSchema), id }))
})

adminClientAppRoutes.delete('/:id', async c =>
  c.json(await executeWebAction(c, clientAppsDelete, { id: requireClientAppId(c.req.param('id')) })))

export const userClientAppRoutes = new Hono<AppEnv>()

userClientAppRoutes.get('/', async (c) => {
  // Signed-in users only (requireAuth sits in front of this route); disabled
  // links are filtered in SQL, so they are absent from the payload entirely.
  c.header('Cache-Control', 'private, no-store')
  const apps = await readClientApps(c.env.DB, { enabledOnly: true })
  return c.json({
    apps: apps.map(app => ({
      id: app.id,
      name: app.name,
      platform: app.platform,
      url: app.url,
      description: app.description,
      iconUrl: app.iconUrl,
      sortOrder: app.sortOrder,
    })),
  })
})
