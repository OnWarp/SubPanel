import { env, exports } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { app } from '../../../worker/app.js'
import { PLAN_NODES_BACKFILL_OPS_PATH } from '../../../worker/operations/plan-nodes-backfill-ops.js'
import { createDefinition } from '../../../worker/plans/service.js'
import { jsonRequest, login, setupContractedPlansAdmin, TEST_ORIGIN, withCookie } from './helpers.js'

const secret = 'fixture-ops-secret-that-is-over-32-characters'
let cookie: string

beforeEach(async () => {
  await setupContractedPlansAdmin()
  cookie = await login()
})

const admin = (path: string, body: unknown, method = 'POST') =>
  exports.default.fetch(`${TEST_ORIGIN}${path}`, withCookie(cookie, jsonRequest(body, { method })))

async function ops(supplied?: string, configured: string | null = secret) {
  const response = await app.request(TEST_ORIGIN + PLAN_NODES_BACKFILL_OPS_PATH, {
    method: 'POST',
    headers: {
      origin: TEST_ORIGIN,
      'content-type': 'application/json',
      ...(supplied && { 'x-ops-secret': supplied }),
    },
    body: JSON.stringify({ action: 'backfill' }),
  }, { ...env, OPS_ONE_TIME_KEY: configured ?? undefined })
  const text = await response.text()
  return { status: response.status, json: <T>() => JSON.parse(text) as T }
}

const ss = (host: string, name: string) =>
  `ss://${btoa('aes-128-gcm:password')}@${host}:8388#${encodeURIComponent(name)}`

async function fixture() {
  const sourceResponse = await admin('/api/admin/catalog/sources', {
    type: 'manual',
    name: 'Source',
    content: [ss('jp.example.com', '日本东京 01'), ss('sg.example.com', '新加坡 01')].join('\n'),
  })
  expect(sourceResponse.status).toBe(201)
  const catalogResponse = await exports.default.fetch(
    `${TEST_ORIGIN}/api/admin/catalog`, withCookie(cookie))
  const { nodes } = await catalogResponse.json() as any
  const groupResponse = await admin('/api/admin/catalog/groups', {
    name: 'JP+SG',
    sourceIds: [],
    includedNodeIds: nodes.map((node: any) => node.id),
    excludedNodeIds: [],
    nodeOrder: [],
  })
  expect(groupResponse.status).toBe(201)
  const groupId = (await groupResponse.json() as any).group.id
  const plan = await createDefinition(env.DB, {
    name: 'AI订阅', description: '', enabled: true, remark: null,
    durationSeconds: null, nodeGroupIds: [groupId],
  }, 'usr_1')
  return { plan }
}

describe('plan nodes backfill ops (one-time)', () => {
  it('hides the endpoint from missing, mismatched or short secrets', async () => {
    await fixture()
    for (const [incoming, configured] of [[undefined, secret], [secret + 'wrong', secret],
      ['short', 'short'], [secret, null], [undefined, null]] as const) {
      expect((await ops(incoming, configured)).status).toBe(404)
    }
    const members = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM plan_node_members').first<{ n: number }>()
    expect(members?.n).toBe(0)
  })

  it('backfills once, reports no missing nodes and refuses replay', async () => {
    const { plan } = await fixture()
    const first = await ops(secret)
    expect(first.status).toBe(200)
    const report = first.json<any>()
    expect(report.consumed).toBe(true)
    expect(report.plans.find((row: any) => row.planId === plan.id))
      .toMatchObject({ legacyNodeCount: 2, memberNodeCount: 2, missingNodeIds: [] })

    const replay = await ops(secret)
    expect(replay.status).toBe(409)
    expect(replay.json<any>().error.code).toBe('OPS_ALREADY_CONSUMED')

    const members = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM plan_node_members').first<{ n: number }>()
    expect(members?.n).toBe(2)
  })
})
