import { Hono } from 'hono'
import { z } from 'zod'
import { executeWebAction } from '../admin/actions/web.js'
import type { AppEnv } from '../app-env.js'
import { CATALOG_D1_READY_KEY, isModuleReady } from '../db/module-switch.js'
import { apiError } from '../platform/api-error.js'
import { readJson } from '../platform/http.js'
import {
  copyPlanTemplate, createPlanTemplate, deletePlanTemplate, listPlanTemplates, listPlanTemplateVersions,
  readPlanTemplate, updatePlanTemplate,
} from '../plans/admin-actions.js'
import { templateInputSchema, templatePatchSchema, templateStatusSchema } from './entitlement-templates.js'

export const entitlementTemplateRoutes = new Hono<AppEnv>()

entitlementTemplateRoutes.get('/', async (c) => {
  const status = templateStatusSchema.optional().safeParse(c.req.query('status'))
  if (!status.success) throw apiError(422, 'VALIDATION_FAILED', '模板状态无效')
  return c.json(await executeWebAction(c, listPlanTemplates, { status: status.data }))
})

entitlementTemplateRoutes.post('/', async (c) => {
  const input = await readJson(c, templateInputSchema)
  if (!await isModuleReady(c.env.DB, CATALOG_D1_READY_KEY)) throw apiError(409, 'CATALOG_STORAGE_NOT_READY', '请先完成目录 D1 迁移')
  return c.json(await executeWebAction(c, createPlanTemplate, { ...input, key: crypto.randomUUID() }), 201)
})

entitlementTemplateRoutes.get('/:id', async (c) =>
  c.json(await executeWebAction(c, readPlanTemplate, { templateId: c.req.param('id') })))

entitlementTemplateRoutes.patch('/:id', async (c) => {
  const input = await readJson(c, templatePatchSchema)
  return c.json(await executeWebAction(c, updatePlanTemplate, { templateId: c.req.param('id'), ...input }))
})

entitlementTemplateRoutes.post('/:id/copy', async (c) =>
  c.json(await executeWebAction(c, copyPlanTemplate, { templateId: c.req.param('id'), key: crypto.randomUUID() }), 201))

entitlementTemplateRoutes.delete('/:id', async (c) => {
  const input = await readJson(c, z.object({ expectedRevision: z.number().int().positive() }).strict())
  return c.json(await executeWebAction(c, deletePlanTemplate, { templateId: c.req.param('id'), ...input }))
})

entitlementTemplateRoutes.get('/:id/versions', async (c) =>
  c.json(await executeWebAction(c, listPlanTemplateVersions, { templateId: c.req.param('id') })))
