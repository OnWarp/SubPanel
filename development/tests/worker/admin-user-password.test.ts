import { env, exports } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import { adminActionRegistry } from '../../../worker/admin/actions/catalog'
import { createFixtureAccount, jsonRequest, login, setupContractedPlansAdmin, TEST_ORIGIN, withCookie } from './helpers'

const db = env.DB
const password = 'panel entered password'

const adminApi = (cookie: string, path: string, body?: unknown, method = 'GET') => exports.default.fetch(TEST_ORIGIN + '/api/admin' + path,
  withCookie(cookie, body === undefined && method === 'GET' ? { method } : jsonRequest(body ?? {}, { method })))

beforeEach(async () => {
  await setupContractedPlansAdmin()
  await db.prepare("DELETE FROM audit_logs WHERE action IN ('users_password','users_reset_password')").run()
})

it('exposes no MCP password-entry tools or staging endpoint', async () => {
  expect(adminActionRegistry.has('users_password')).toBe(false)
  expect(adminActionRegistry.has('users_reset_password')).toBe(false)
  const cookie = await login()
  const staged = await adminApi(cookie, '/system/password-materials',
    { userId: 'usr_2', actionId: 'users_password', newPassword: password }, 'POST')
  expect(staged.status).toBe(404)
})

it('keeps the web password responses and records one audit without the secret', async () => {
  const cookie = await login()
  await createFixtureAccount('member', 'member old password')
  const created = await db.prepare("SELECT id FROM users WHERE username='member'").first<{ id: string }>()
  const userId = created!.id
  const set = await adminApi(cookie, `/users/${userId}/password`, { newPassword: password }, 'POST')
  expect(set.status).toBe(200)
  const setBody = await set.json<{ user: { username: string } }>()
  expect(setBody).toEqual({ user: expect.objectContaining({ username: 'member' }) })
  expect(setBody).not.toHaveProperty('temporaryPassword')
  expect(JSON.stringify(setBody)).not.toContain(password)
  await login('member', password)
  const audits = await db.prepare("SELECT detail FROM audit_logs WHERE action='users_password' AND target_id=?").bind(userId).all<{ detail: string }>()
  expect(audits.results).toHaveLength(1)
  expect(JSON.parse(audits.results[0].detail).source).toBe('web')
  expect(audits.results[0].detail).not.toContain(password)

  const reset = await adminApi(cookie, `/users/${userId}/reset-password`, { newPassword: 'member reset password' }, 'POST')
  expect(reset.status).toBe(200)
  expect(await reset.json()).toMatchObject({ user: { username: 'member' }, temporaryPassword: 'member reset password' })
  const denied = await adminApi(cookie, '/users/usr_1/reset-password', { newPassword: 'another password 1' }, 'POST')
  expect(denied.status).toBe(409)
  expect(await denied.json()).toMatchObject({ error: { code: 'ADMIN_PASSWORD_SELF_SERVICE' } })
})
