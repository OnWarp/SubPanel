import { env, exports } from 'cloudflare:workers'
import { beforeAll, beforeEach, expect, it } from 'vitest'
import migration from '../../../migrations/0049_home_shortcuts.sql?raw'
import { defaultHomeShortcuts } from '../../../shared/home-shortcuts'
import { createFixtureAccount, jsonRequest, login, setupContractedAdmin, TEST_ORIGIN, withCookie } from './helpers'

const adminPath = '/api/admin/system/home-shortcuts'
const userPath = '/api/me/home-shortcuts'
const downloadsPath = '/api/admin/system/app-downloads'
const nodes = defaultHomeShortcuts[0]
const external = { id: 'docs', type: 'external', enabled: true, target: 'https://example.test/docs', label: '帮助文档' }
let admin: string
let user: string

const request = (path: string, cookie: string, init?: RequestInit) =>
  exports.default.fetch(TEST_ORIGIN + path, withCookie(cookie, init))
const publish = (expectedRevision: number, items: unknown, cookie = admin) =>
  request(adminPath, cookie, jsonRequest({ expectedRevision, items }, { method: 'PUT' }))
const setDownloads = (enabled: boolean) => request(downloadsPath, admin, jsonRequest({ enabled }, { method: 'PUT' }))
const read = async () => {
  const response = await request(userPath, user)
  expect(response.status).toBe(200)
  expect(response.headers.get('Cache-Control')).toContain('no-store')
  return response.json()
}

beforeAll(async () => {
  await setupContractedAdmin()
  await env.DB.prepare(migration).run()
  await createFixtureAccount('reader', 'reader-test-password')
  admin = await login()
  user = await login('reader', 'reader-test-password')
})

beforeEach(async () => {
  await env.DB.prepare('DELETE FROM home_shortcuts_settings').run()
  expect((await setDownloads(true)).status).toBe(200)
})

it('rejects unauthorized writes and invalid shortcut lists', async () => {
  expect((await request(userPath, '')).status).toBe(401)
  expect((await request(adminPath, user)).status).toBe(403)
  expect((await publish(0, [nodes], user)).status).toBe(403)
  for (const items of [
    Array.from({ length: 7 }, (_, index) => ({ ...nodes, id: String(index) })),
    [{ ...nodes, target: 'home' }],
    [{ ...external, target: 'http://example.test' }],
    [{ ...external, target: 'https://reader:password@example.test' }],
    [{ ...external, label: undefined }],
    [{ ...external, label: '  ' }],
  ]) expect((await publish(0, items)).status).toBe(400)
  expect(await read()).toEqual({ schemaVersion: 1, revision: 0, items: defaultHomeShortcuts })
})

it('preserves the winning configuration after a conflicting write and accepts a fresh revision', async () => {
  const first = await publish(0, [nodes])
  expect(first.status).toBe(200)
  const results = await Promise.all([publish(1, [nodes]), publish(1, [external])])
  expect(results.map(response => response.status).sort()).toEqual([200, 409])
  const winner = await results.find(response => response.status === 200)!.json<{ revision: number; items: unknown }>()
  const conflict = results.find(response => response.status === 409)!
  expect(await conflict.json()).toMatchObject({ error: { details: { currentRevision: winner.revision, current: { items: winner.items } } } })
  expect(await read()).toMatchObject({ revision: 2, items: winner.items })
  expect((await publish(winner.revision, [])).status).toBe(200)
  expect(await read()).toEqual({ schemaVersion: 1, revision: 3, items: [] })
})

it('filters disabled and unavailable items without changing order or adding account data to external links', async () => {
  const items = [external, defaultHomeShortcuts[1], nodes, { ...external, id: 'disabled', enabled: false }]
  expect((await publish(0, items)).status).toBe(200)
  expect(await read()).toEqual({ schemaVersion: 1, revision: 1, items: items.slice(0, 3) })
  expect((await setDownloads(false)).status).toBe(200)
  expect(await read()).toMatchObject({ revision: 1, items: [external, nodes] })
  expect((await setDownloads(true)).status).toBe(200)
  expect(await read()).toMatchObject({ revision: 1, items: items.slice(0, 3) })
})

it('uses the knowledge permission override and restores inherited access without republishing', async () => {
  const knowledge = { ...nodes, id: 'kb', target: 'knowledge' }
  const actor = await env.DB.prepare("SELECT id FROM users WHERE username = 'admin'").first<string>('id')
  const reader = await env.DB.prepare("SELECT id FROM users WHERE username = 'reader'").first<string>('id')
  expect(actor).toBeTruthy()
  expect(reader).toBeTruthy()
  expect((await publish(0, [knowledge, nodes])).status).toBe(200)
  await env.DB.prepare("UPDATE permission_defaults SET effect = 'allow' WHERE permission_key = 'knowledge.read'").run()
  expect(await read()).toMatchObject({ revision: 1, items: [knowledge, nodes] })
  await env.DB.prepare(`INSERT INTO user_permission_overrides(user_id, permission_key, effect, updated_by, updated_at)
    VALUES (?, 'knowledge.read', 'deny', ?, ?)`).bind(reader, actor, new Date().toISOString()).run()
  expect(await read()).toMatchObject({ revision: 1, items: [nodes] })
  await env.DB.prepare("DELETE FROM user_permission_overrides WHERE user_id = ? AND permission_key = 'knowledge.read'").bind(reader).run()
  expect(await read()).toMatchObject({ revision: 1, items: [knowledge, nodes] })
})
