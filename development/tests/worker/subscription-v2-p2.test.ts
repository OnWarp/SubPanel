import { env, exports } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import { readCatalog } from '../../../worker/catalog/repository'
import { bindFixtureTemplate, createFixtureAccount, jsonRequest, login, setupContractedPlansAdmin, TEST_ORIGIN, withCookie } from './helpers'

const ROOT = '/api/admin/plan-templates'
const CATALOG = '/api/admin/catalog'
const GIB = 1024 ** 3
const config = {
  duration: { value: 1, unit: 'month' },
  quotaBytes: 15 * GIB,
  resetPolicy: 'none',
  limits: { speedLimitMbps: 0 },
  nodeIds: [] as string[],
}

beforeEach(setupContractedPlansAdmin)

async function setup() {
  const admin = await login()
  const password = crypto.randomUUID()
  const userResponse = await createFixtureAccount('template-holder', password)
  expect(userResponse.status).toBe(201)
  const { user } = await userResponse.json<{ user: { id: string } }>()
  const cookie = await login('template-holder', password)
  const get = (path: string, session = admin) => exports.default.fetch(TEST_ORIGIN + path, withCookie(session))
  const mutate = (path: string, body: object, method = 'POST', key?: string) =>
    exports.default.fetch(TEST_ORIGIN + path, jsonRequest(body, withCookie(admin, {
      method, headers: key ? { 'Idempotency-Key': key } : undefined,
    })))
  const ss = (name: string) => `ss://${btoa(`aes-128-gcm:${crypto.randomUUID()}`)}@${name}.example.test:8388#${name}`
  const source = await mutate(`${CATALOG}/sources`, { type: 'manual', name: 'Catalog fixture', content: [ss('Alpha'), ss('Beta'), ss('Gamma')].join('\n') })
  expect(source.status).toBe(201)
  const snapshot = await readCatalog(env)
  const nodes = ['Alpha', 'Beta', 'Gamma'].map((name) => snapshot.nodes.find((node) => node.displayName === name)!)
  return { get, mutate, userId: user.id, cookie, nodes }
}

type Template = { id: string; description: string; allowRedemption: boolean; revision: number; subscriptionCount: number; currentVersion: { id: string; number: number; config: typeof config } }
const templateData = (response: Response) => response.json<{ template: Template }>().then((value) => value.template)
it('updates plan template revisions and supports archive and copy', async () => {
  const { get, mutate, cookie, nodes } = await setup()
  expect((await get(ROOT, cookie)).status).toBe(403)
  const created = await mutate(ROOT, { name: 'Standard', description: 'Initial', allowRedemption: true, config: { ...config, nodeIds: [nodes[0].id] } })
  expect(created.status).toBe(201)
  const template = await templateData(created)
  const path = `${ROOT}/${template.id}`
  const [notes, stale] = await Promise.all([
    mutate(path, { expectedRevision: template.revision, description: 'Updated' }, 'PATCH'),
    mutate(path, { expectedRevision: template.revision, description: 'Concurrent' }, 'PATCH'),
  ])
  expect([notes.status, stale.status].sort()).toEqual([200, 409])
  const changedMetadata = await templateData(notes.ok ? notes : stale)
  expect(changedMetadata).toMatchObject({ allowRedemption: true, currentVersion: { number: template.revision + 1, config: template.currentVersion.config } })
  expect(changedMetadata.currentVersion.id).not.toBe(template.currentVersion.id)
  const change = await mutate(path, { expectedRevision: changedMetadata.revision, config: {
    ...config, nodeIds: [nodes[0].id], duration: { value: 2, unit: 'week' }, quotaBytes: 22 * GIB,
  } }, 'PATCH')
  expect(change.status).toBe(200)
  const latest = await templateData(change)
  expect(latest.currentVersion.number).toBe(changedMetadata.revision + 1)
  const { versions } = await (await get(`${path}/versions`)).json<{ versions: { number: number }[] }>()
  expect(versions).toMatchObject([{ number: latest.revision, config: latest.currentVersion.config }])
  expect((await mutate(path, { expectedRevision: changedMetadata.revision, config: latest.currentVersion.config }, 'PATCH')).status).toBe(409)
  const disabled = await templateData(await mutate(path, { expectedRevision: latest.revision, status: 'disabled' }, 'PATCH'))
  const archived = await mutate(path, { expectedRevision: disabled.revision }, 'DELETE')
  expect(await templateData(archived)).toMatchObject({ status: 'archived' })
  const copied = await mutate(`${path}/copy`, {})
  expect(copied.status).toBe(201)
  expect(await templateData(copied)).toMatchObject({ status: 'disabled', currentVersion: { number: 1, config: latest.currentVersion.config } })
})

it('updates template node output while retaining ordered explicit assignments', async () => {
  const { get, mutate, userId, cookie, nodes: [alpha, beta, gamma] } = await setup()
  const mixed = await bindFixtureTemplate(userId, { name: 'Mixed', nodeIds: [alpha.id, beta.id] })
  const direct = await bindFixtureTemplate(userId, { name: 'Explicit', nodeIds: [alpha.id, beta.id] })
  const instanceId = (planId: string) => env.DB.prepare('SELECT id FROM user_plans WHERE user_id=? AND plan_id=?')
    .bind(userId, planId).first<string>('id')
  const [mixedInstance, directInstance] = await Promise.all([instanceId(mixed.id), instanceId(direct.id)])
  expect(mixedInstance).toBeTruthy()
  expect(directInstance).toBeTruthy()
  const output = async () => {
    const { nodes } = await (await get('/api/user/nodes', cookie)).json<{
      nodes: { id: string; subscriptions: { id: string }[] }[]
    }>()
    return nodes
  }
  expect((await output()).map(node => node.id)).toEqual([alpha.id, beta.id])
  const updated = await mutate(`${ROOT}/${mixed.id}`, {
    expectedRevision: mixed.revision,
    config: { ...mixed.currentVersion.config, nodeIds: [alpha.id, beta.id, gamma.id] },
  }, 'PATCH')
  expect(updated.status).toBe(200)
  const visible = await output()
  expect(visible.map(node => node.id)).toEqual([alpha.id, beta.id, gamma.id])
  expect(visible.find(node => node.id === alpha.id)?.subscriptions.map(ref => ref.id)).toEqual(expect.arrayContaining([mixedInstance, directInstance]))
  expect(visible.find(node => node.id === gamma.id)?.subscriptions.map(ref => ref.id)).toEqual([mixedInstance])
  expect((await mutate(`${CATALOG}/nodes/${beta.id}`, { enabled: false }, 'PATCH')).status).toBe(200)
  expect((await output()).map(node => node.id)).toEqual([alpha.id, gamma.id])
})
