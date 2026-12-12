import { app } from '../../../worker/app'
import { batchRevokeGuards, freezeRevokeTargets, queueBatchRevoke, runPlanRevokes } from '../../../worker/plans/batch-revoke'
import migration from '../../../migrations/0050_mcp_admin.sql?raw'
import tasks from '../../../migrations/0052_plan_mcp_tasks.sql?raw'
import { env } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import { installActivitySchema, splitSqlStatements } from './d1'
import { createFixtureAccount, jsonRequest, login, setupContractedPlansAdmin, TEST_ORIGIN, withCookie } from './helpers'

const run = (sql: string) => db.batch(splitSqlStatements(sql).map(statement => db.prepare(statement)))

const db = env.DB
const password = 'a synthetic test password'
let adminCookie: string
let member: { id: string }

const call = (path: string, cookie?: string, body?: unknown, method = 'GET') => {
  const init = body === undefined
    ? withCookie(cookie ?? '', { method, headers: { origin: TEST_ORIGIN } })
    : jsonRequest(body, withCookie(cookie ?? '', { method }))
  return app.fetch(new Request(TEST_ORIGIN + path, cookie ? init : { method, headers: { origin: TEST_ORIGIN } }), env,
    // Direct app.fetch has no execution context: sink waitUntil wakes instead of
    // crashing like the real runtime, and the tests drive the runner explicitly.
    { waitUntil: () => {}, passThroughOnException: () => {} })
}
const admin = (path: string, body?: unknown, method = 'GET') => call(`/api/admin${path}`, adminCookie, body, method)
const waitTask = async (taskId: string) => {
  for (let attempt = 0; attempt < 40; attempt++) {
    const task = await (await admin(`/user-plans/batch-revoke/${encodeURIComponent(taskId)}`)).json<{ state: string; counts: Record<string, number> }>()
    if (task.state === 'completed' || task.state === 'cancelled') return task
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error('batch revoke task did not finish')
}

async function createDefinition(name: string) {
  const response = await admin('/plan-definitions', { name, description: '', nodeGroupIds: [], durationSeconds: 3600, enabled: true }, 'POST')
  expect(response.status).toBe(201)
  return (await response.json<{ plan: { id: string } }>()).plan
}

async function assign(userId: string, planId: string) {
  const response = await admin(`/users/${encodeURIComponent(userId)}/plans`, { planId, durationMode: 'inherit' }, 'POST')
  expect([200, 201]).toContain(response.status)
  return (await response.json<{ instance: { id: string } }>()).instance.id
}

beforeEach(async () => {
  await setupContractedPlansAdmin()
  await installActivitySchema(db)
  await run(migration)
  await run(tasks)
  const created = await (await createFixtureAccount('member', password)).json<{ user: { id: string } }>()
  member = { id: created.user.id }
  adminCookie = await login()
})

it('runs the web batch revoke flow end to end and reports progress', async () => {
  const plan = await createDefinition('批量套餐')
  const first = await assign(member.id, plan.id)
  const second = await assign(member.id, plan.id)

  const submission = await admin('/user-plans/batch-revoke', { instanceIds: [first, second] }, 'POST')
  expect(submission.status).toBe(202)
  const task = await submission.json<{ taskId: string; state: string; count: number }>()
  expect(task).toMatchObject({ state: 'queued', count: 2 })

  // The submission wakes the background runner; wait for it to finish.
  const finished = await waitTask(task.taskId)
  expect(finished.state).toBe('completed')
  expect(finished.counts).toMatchObject({ queued: 0, success: 2, failed: 0 })
  const revoked = await db.prepare(`SELECT count(*) AS count FROM user_plans WHERE id IN (?, ?) AND status='revoked'`)
    .bind(first, second).first<number>('count')
  expect(revoked).toBe(2)

  const invalid = await admin('/user-plans/batch-revoke', { instanceIds: [] }, 'POST')
  expect(invalid.status).toBe(400)
})

it('keeps queued items untouched when a web batch revoke is cancelled', async () => {
  const plan = await createDefinition('取消套餐')
  const instance = await assign(member.id, plan.id)

  // Queue the task without a wake so the cancellation lands before the runner.
  const targets = await freezeRevokeTargets(db, [instance], 'all')
  const actor = (await db.prepare("SELECT id FROM users WHERE role='admin'").first<string>('id'))!
  const { taskId } = await queueBatchRevoke(db, actor, targets, { auditDetail: {}, statements: [batchRevokeGuards(db, targets)] })

  const cancellation = await admin(`/user-plans/batch-revoke/${encodeURIComponent(taskId)}/cancel`, {}, 'POST')
  expect(cancellation.status).toBe(200)
  await runPlanRevokes(env)

  const finished = await (await admin(`/user-plans/batch-revoke/${encodeURIComponent(taskId)}`)).json<{
    state: string; counts: Record<string, number>
  }>()
  expect(finished.state).toBe('cancelled')
  expect(finished.counts).toMatchObject({ cancelled: 1, success: 0 })
  const status = await db.prepare('SELECT status FROM user_plans WHERE id=?').bind(instance).first<{ status: string }>()
  expect(status?.status).toBe('active')
})
