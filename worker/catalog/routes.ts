import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env.js'
import { executeWebAction } from '../admin/actions/web.js'
import { readJson } from '../platform/http.js'
import {
  cancelCatalogSyncAction, confirmCatalogSyncAction, createCatalogGroupAction, createCatalogNodeAction,
  createCatalogSourceAction, deleteCatalogGroupAction, deleteCatalogSourceAction, listCatalogAction,
  listGroupPlansAction, listSourceSyncRunsAction, previewCatalogAction, previewCatalogGroupAction,
  previewSourceDiffAction, readCatalogGroupAction, readNodeDetailsAction, refreshCatalogSourceAction,
  renderNodeTestAction, updateCatalogGroupAction, updateCatalogNodeAction, updateCatalogSourceAction,
  updateCatalogSourceEgressAction,
} from './admin-actions.js'
import {
  createSourceSchema, groupInputSchema, groupPreviewSchema, nodeCreateSchema, nodePatchSchema, previewSchema,
  stageCatalogPreview, stageNodeCreate, stageNodeUpdate, stageSourceCreate, stageSourceUpdate, updateSourceSchema,
} from './admin-service.js'
import { sourceEgressSchema } from './schema.js'
import { inboundFilterSchema, regionLabelSchema, renameRuleSchema } from './node-rules.js'
import { updateNodeRegionAction, updateSourceInboundAction } from '../plans/plan-node-admin-actions.js'
import { CLIENT_IDS } from '../renderers/index.js'

export const catalogRoutes = new Hono<AppEnv>()

catalogRoutes.get('/', async (c) => c.json(await executeWebAction(c, listCatalogAction, {})))

catalogRoutes.post('/preview', async (c) => {
  const input = await readJson(c, previewSchema)
  return c.json(await executeWebAction(c, previewCatalogAction, await stageCatalogPreview(c.env, input)))
})

catalogRoutes.post('/sources', async (c) => {
  const input = await readJson(c, createSourceSchema)
  return c.json(await executeWebAction(c, createCatalogSourceAction, {
    key: crypto.randomUUID(), ...await stageSourceCreate(c.env, input),
  }), 201)
})

catalogRoutes.put('/sources/:sourceId', async (c) => {
  const input = await readJson(c, updateSourceSchema)
  return c.json(await executeWebAction(c, updateCatalogSourceAction, {
    sourceId: c.req.param('sourceId'), ...await stageSourceUpdate(c.env, input),
  }))
})

catalogRoutes.delete('/sources/:sourceId', async (c) => {
  await executeWebAction(c, deleteCatalogSourceAction, { sourceId: c.req.param('sourceId') })
  return c.body(null, 204)
})

catalogRoutes.post('/sources/:sourceId/refresh', async (c) => {
  const refreshJobId = c.req.query('refreshJobId')
  const result = await executeWebAction(c, refreshCatalogSourceAction, {
    sourceId: c.req.param('sourceId'), ...(refreshJobId !== undefined ? { refreshJobId } : {}),
  }, undefined, undefined, undefined, { clientIp: c.req.header('CF-Connecting-IP') ?? undefined })
  return c.json(result, result.pending === true ? 202 : 200)
})

catalogRoutes.post('/sources/:sourceId/preview-diff', async (c) => c.json(await executeWebAction(
  c, previewSourceDiffAction, { sourceId: c.req.param('sourceId') },
  undefined, undefined, undefined, { clientIp: c.req.header('CF-Connecting-IP') ?? undefined },
)))

catalogRoutes.post('/sources/:sourceId/confirm-sync', async (c) => {
  const { previewId } = await readJson(c, z.object({ previewId: z.uuid() }))
  return c.json(await executeWebAction(c, confirmCatalogSyncAction, { sourceId: c.req.param('sourceId'), previewId },
    undefined, undefined, undefined, { clientIp: c.req.header('CF-Connecting-IP') ?? undefined }))
})

catalogRoutes.post('/sources/:sourceId/egress', async (c) => {
  const { egress } = await readJson(c, z.object({ egress: sourceEgressSchema.nullable() }))
  return c.json(await executeWebAction(c, updateCatalogSourceEgressAction, {
    sourceId: c.req.param('sourceId'), egress,
  }))
})

catalogRoutes.put('/sources/:sourceId/inbound', async (c) => {
  const input = await readJson(c, z.object({
    filter: inboundFilterSchema.nullable().optional(),
    rename: renameRuleSchema.nullable().optional(),
  }))
  return c.json(await executeWebAction(c, updateSourceInboundAction, {
    sourceId: c.req.param('sourceId'), ...input,
  }))
})

catalogRoutes.put('/nodes/:nodeId/region', async (c) => {
  const { regionLabel } = await readJson(c, z.object({ regionLabel: regionLabelSchema.nullable() }))
  return c.json(await executeWebAction(c, updateNodeRegionAction, {
    nodeId: c.req.param('nodeId'), regionLabel,
  }))
})

catalogRoutes.post('/sources/:sourceId/cancel-sync', async (c) => {
  const { previewId } = c.req.header('Content-Type') ? await readJson(c, z.object({ previewId: z.uuid().optional() })) : {}
  return c.json(await executeWebAction(c, cancelCatalogSyncAction, {
    sourceId: c.req.param('sourceId'), ...(previewId !== undefined ? { previewId } : {}),
  }))
})

catalogRoutes.get('/sources/:sourceId/sync-runs', async (c) => c.json(await executeWebAction(
  c, listSourceSyncRunsAction, { sourceId: c.req.param('sourceId') },
)))

catalogRoutes.post('/nodes', async (c) => {
  const input = await readJson(c, nodeCreateSchema)
  return c.json(await executeWebAction(c, createCatalogNodeAction, {
    key: crypto.randomUUID(), ...await stageNodeCreate(c.env, input),
  }), 201)
})

catalogRoutes.post('/nodes/:nodeId/details', async (c) => {
  c.header('Cache-Control', 'no-store')
  return c.json(await executeWebAction(c, readNodeDetailsAction, { nodeId: c.req.param('nodeId') }))
})

catalogRoutes.post('/nodes/:nodeId/test-output', async (c) => {
  const { client } = await readJson(c, z.object({ client: z.enum(CLIENT_IDS) }))
  c.header('Cache-Control', 'no-store')
  return c.json(await executeWebAction(c, renderNodeTestAction, { nodeId: c.req.param('nodeId'), client }))
})

catalogRoutes.patch('/nodes/:nodeId', async (c) => {
  const input = await readJson(c, nodePatchSchema)
  return c.json(await executeWebAction(c, updateCatalogNodeAction, {
    nodeId: c.req.param('nodeId'), ...await stageNodeUpdate(c.env, input),
  }))
})

catalogRoutes.post('/groups/preview', async (c) => c.json(await executeWebAction(
  c, previewCatalogGroupAction, await readJson(c, groupPreviewSchema),
)))

catalogRoutes.post('/groups', async (c) => {
  const input = await readJson(c, groupInputSchema)
  return c.json(await executeWebAction(c, createCatalogGroupAction, { ...input, key: crypto.randomUUID() }), 201)
})

catalogRoutes.put('/groups/:groupId', async (c) => c.json(await executeWebAction(
  c, updateCatalogGroupAction, { groupId: c.req.param('groupId'), ...await readJson(c, groupInputSchema) },
)))

catalogRoutes.get('/groups/:groupId', async (c) => c.json(await executeWebAction(
  c, readCatalogGroupAction, { groupId: c.req.param('groupId') },
)))

catalogRoutes.get('/groups/:groupId/plans', async (c) => c.json(await executeWebAction(
  c, listGroupPlansAction, { groupId: c.req.param('groupId') },
)))

catalogRoutes.delete('/groups/:groupId', async (c) => {
  await executeWebAction(c, deleteCatalogGroupAction, { groupId: c.req.param('groupId') })
  return c.body(null, 204)
})
