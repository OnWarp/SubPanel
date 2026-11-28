import { env, exports } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import { assignPlan, createDefinition } from '../../../worker/plans/service'
import { jsonRequest, login, setupContractedPlansAdmin, TEST_ORIGIN, withCookie } from './helpers'

beforeEach(setupContractedPlansAdmin)

it('keeps authorization windows consistent across the user summary and public download', async () => {
  const auth = withCookie(await login())
  const summary = () => exports.default.fetch(TEST_ORIGIN + '/api/user/subscription', auth)
  const source = await exports.default.fetch(TEST_ORIGIN + '/api/admin/catalog/sources',
    jsonRequest({ type: 'manual', name: 'Lifecycle', content: `ss://${btoa('aes-128-gcm:fixture')}@lifecycle.example:8388#Lifecycle` }, auth))
  expect(source.status).toBe(201)
  const { source: { id: sourceId } } = await source.json<{ source: { id: string } }>()
  const group = await exports.default.fetch(TEST_ORIGIN + '/api/admin/catalog/groups',
    jsonRequest({ name: 'Lifecycle', sourceIds: [sourceId], includedNodeIds: [], excludedNodeIds: [], nodeOrder: [] }, auth))
  expect(group.status).toBe(201)
  const { group: { id: groupId } } = await group.json<{ group: { id: string } }>()
  expect(await (await summary()).json()).toMatchObject({ status: 'none', subscriptionUrl: null })
  const now = Date.now()
  const plan = await createDefinition(env.DB, {
    name: 'Lifecycle authorization', description: '', enabled: true, remark: null, durationSeconds: null, nodeGroupIds: [groupId],
  }, 'usr_1')
  const { instance } = await assignPlan(env, 'usr_1', plan.id, {
    durationMode: 'custom', startsAt: now + 60_000, expiresAt: now + 120_000,
  }, 'usr_1')
  const pending = await (await summary()).json<{ status: string; subscriptionUrl: string }>()
  expect(pending.status).toBe('pending')
  const path = new URL(pending.subscriptionUrl).pathname
  const pull = (tag?: string) => exports.default.fetch(TEST_ORIGIN + path + '/mihomo', {
    headers: tag ? { 'If-None-Match': tag } : undefined,
  })
  const notStarted = await pull()
  expect(notStarted.status).toBe(200)
  expect(await notStarted.text()).toMatch(/proxies: \[\]/)
  const changeWindow = (startsAt: number, expiresAt: number) =>
    env.DB.prepare('UPDATE user_plans SET starts_at=?,expires_at=? WHERE id=?')
      .bind(startsAt, expiresAt, instance.id).run()
  await changeWindow(now - 10_000, now + 60_000)
  const active = await pull()
  expect(active.status).toBe(200)
  expect(await (await summary()).json()).toMatchObject({ status: 'active', nodeCount: 1 })
  const tag = active.headers.get('etag')!
  expect((await pull(tag)).status).toBe(304)
  await changeWindow(now - 10_000, now - 1_000)
  expect(await (await summary()).json()).toMatchObject({ status: 'expired', nodeCount: 0 })
  const expired = await pull(tag)
  expect(expired.status).toBe(200)
  expect(await expired.text()).toMatch(/proxies: \[\]/)
  expect((await exports.default.fetch(TEST_ORIGIN + '/api/user/subscription/reset-token', jsonRequest({}, auth))).status).toBe(200)
  expect((await pull(tag)).status).toBe(404)
})
