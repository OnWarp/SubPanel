import {
  cancelCompileJobAction, createCompileJobBatch, listCompileJobsAction, previewCompileJobBatch, readCompileJob,
  readCompileJobCapabilities, readCompileJobItems, retryCompileJobAction, runCompileJob,
} from '../catalog/admin-actions.js'
import { executeWebAction } from '../admin/actions/web.js'
import { batchConfirmation, batchInput } from './subscription-batch.js'
import { Hono } from 'hono'
import type { AppEnv } from '../app-env.js'
import { readJson } from '../platform/http.js'

export const compileJobRoutes = new Hono<AppEnv>()
compileJobRoutes.get('/', async c => {
  const kind = c.req.query('kind')
  return c.json(await executeWebAction(c, listCompileJobsAction, kind === undefined ? {} : { kind }))
})
compileJobRoutes.get('/batch/capabilities', async c => c.json(await executeWebAction(c, readCompileJobCapabilities, {})))
compileJobRoutes.post('/batch/preview', async c => c.json(await executeWebAction(c, previewCompileJobBatch, await readJson(c, batchInput))))
compileJobRoutes.post('/batch', async c => {
  const result = await executeWebAction(c, createCompileJobBatch, await readJson(c, batchConfirmation))
  return c.json({ job: result.job }, result.created === true ? 201 : 200)
})
compileJobRoutes.get('/:id/items', async c => c.json(await executeWebAction(c, readCompileJobItems, { jobId: c.req.param('id') })))
compileJobRoutes.get('/:id', async c => c.json(await executeWebAction(c, readCompileJob, { jobId: c.req.param('id') })))
compileJobRoutes.post('/:id/run', async c => c.json(await executeWebAction(c, runCompileJob, { jobId: c.req.param('id') })))
compileJobRoutes.post('/:id/cancel', async c => c.json(await executeWebAction(c, cancelCompileJobAction, { jobId: c.req.param('id') })))
compileJobRoutes.post('/:id/retry', async c => c.json(await executeWebAction(c, retryCompileJobAction, { jobId: c.req.param('id') })))
