import { env, exports } from 'cloudflare:workers'
import { beforeAll, beforeEach, expect, it } from 'vitest'
import migration from '../../../migrations/0048_user_mobile_navigation.sql?raw'
import { defaultUserMobileNavigation } from '../../../shared/user-mobile-navigation'
import { applyMigrations } from './d1'
import { createFixtureAccount, jsonRequest, login, setupAdmin, TEST_ORIGIN, withCookie } from './helpers'

const adminPath = '/api/admin/system/user-navigation'
const userPath = '/api/user/navigation'
const request = (path: string, cookie = '', init?: RequestInit) =>
  exports.default.fetch(TEST_ORIGIN + path, withCookie(cookie, init))
const put = (cookie: string, expectedRevision: unknown, items: unknown) =>
  request(adminPath, cookie, jsonRequest({ expectedRevision, items }, { method: 'PUT' }))
const published = ['tickets', 'subscriptions', 'me']
let admin: string
let user: string

beforeAll(async () => {
  await applyMigrations()
  await env.DB.prepare(migration).run()
  await setupAdmin()
  await createFixtureAccount('reader', 'reader-test-password')
  admin = await login()
  user = await login('reader', 'reader-test-password')
})

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM user_navigation_settings'),
    env.DB.prepare("DELETE FROM audit_logs WHERE action = 'put.system.user-navigation'"),
  ])
})

it('serves identical defaults before the migration and with an empty table', async () => {
  const expected = { schemaVersion: 1, revision: 0, items: defaultUserMobileNavigation }
  expect(await (await request(userPath, user)).json()).toEqual(expected)
  await env.DB.prepare('DROP TABLE user_navigation_settings').run()
  try {
    expect(await (await request(userPath, user)).json()).toEqual(expected)
  } finally {
    await env.DB.prepare(migration).run()
  }
})

it('checks permissions and reports invalid fields', async () => {
  expect((await request(userPath)).status).toBe(401)
  expect((await request(adminPath, user)).status).toBe(403)
  expect((await put(user, 0, published)).status).toBe(403)
  for (const [revision, items, field] of [
    [-1, published, 'expectedRevision'],
    [0, ['unknown', 'me'], 'items'],
    [0, ['me', 'home'], 'items'],
    [0, ['home', 'home', 'me'], 'items'],
    [0, ['me'], 'items'],
    [0, ['home', 'subscriptions', 'nodes', 'tickets', 'notices', 'me'], 'items'],
  ] as const) {
    const response = await put(admin, revision, items)
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: { details: { fieldErrors: { [field]: expect.any(Array) } } } })
  }
})

it('accepts only one initial insert and one update at each revision and audits only winners', async () => {
  const otherSession = await login()
  for (const expectedRevision of [0, 1]) {
    const responses = await Promise.all([put(admin, expectedRevision, published), put(otherSession, expectedRevision, published)])
    expect(responses.map(response => response.status).sort()).toEqual([200, 409])
    expect(await responses.find(response => response.status === 409)?.json()).toMatchObject({
      error: { details: { currentRevision: expectedRevision + 1, current: { items: published } } },
    })
  }
  expect(await (await request(userPath, user)).json()).toEqual({ schemaVersion: 1, revision: 2, items: published })
  const restored = await put(admin, 2, defaultUserMobileNavigation)
  expect(restored.status).toBe(200)
  expect(await restored.json()).toMatchObject({ revision: 3, items: defaultUserMobileNavigation })
  const { results } = await env.DB.prepare(
    "SELECT actor_user_id, detail FROM audit_logs WHERE action = 'put.system.user-navigation'",
  ).all<{ actor_user_id: string; detail: string }>()
  expect(results).toHaveLength(3)
  expect(results.map(row => ({ actor: row.actor_user_id, detail: JSON.parse(row.detail) }))).toContainEqual({
    actor: 'usr_1', detail: {
      before: { revision: 0, items: defaultUserMobileNavigation }, after: { revision: 1, items: published },
      source: 'web', requestId: expect.any(String),
    },
  })
})

it('preserves future configuration for admins and makes user reads compatible', async () => {
  expect((await put(admin, 0, published)).status).toBe(200)
  const items = ['downloads', 'future-module', 'downloads', 'me', 'home']
  await env.DB.prepare('UPDATE user_navigation_settings SET schema_version = 2, items_json = ?').bind(JSON.stringify(items)).run()
  expect(await (await request(adminPath, admin)).json()).toMatchObject({ schemaVersion: 2, revision: 1, items })
  expect((await put(admin, 1, published)).status).toBe(409)
  expect(await (await request(userPath, user)).json()).toEqual({ schemaVersion: 2, revision: 1, items: ['downloads', 'home', 'me'] })
  await env.DB.prepare("UPDATE user_navigation_settings SET items_json = 'invalid'").run()
  expect(await (await request(userPath, user)).json()).toMatchObject({ items: defaultUserMobileNavigation })
})

it.each(['invalid', '["future-module","me"]'])('restores defaults over schema 1 items %s', async itemsJson => {
  expect((await put(admin, 0, published)).status).toBe(200)
  await env.DB.prepare('UPDATE user_navigation_settings SET items_json = ?').bind(itemsJson).run()
  const current = await (await request(adminPath, admin)).json<{ revision: number; defaultItems: string[] }>()
  expect((await put(admin, current.revision - 1, current.defaultItems)).status).toBe(409)
  const restored = await put(admin, current.revision, current.defaultItems)
  expect(restored.status).toBe(200)
  expect(await restored.json()).toMatchObject({ schemaVersion: 1, revision: 2, items: defaultUserMobileNavigation })
  expect(await (await request(userPath, user)).json()).toEqual({
    schemaVersion: 1, revision: 2, items: defaultUserMobileNavigation,
  })
})
