import { createFixtureAccount, setupContractedPlansAdmin } from './helpers'
import { env, exports } from 'cloudflare:workers'
import { installActivitySchema } from './d1'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  ADMIN_PASSWORD,
  jsonRequest,
  login,
  TEST_ORIGIN,
  withCookie,
} from './helpers'

beforeEach(async () => {
  // Account mutations (password change/reset) are single-row D1 updates since
  // the F01 security fix; the contracted fixture runs the same D1 mode as
  // production, with the full schema the admin user list joins against.
  await setupContractedPlansAdmin()
  await installActivitySchema()
})

describe('account security', () => {
  it('changes the password, refreshes the current cookie, and revokes older sessions', async () => {
    const firstCookie = await login()
    const secondCookie = await login()
    const rejected = await exports.default.fetch(
      `${TEST_ORIGIN}/api/account/password`,
      jsonRequest({ currentPassword: 'incorrect password', newPassword: 'new correct horse password' }, withCookie(firstCookie)),
    )
    expect(rejected.status).toBe(401)
    expect((await exports.default.fetch(`${TEST_ORIGIN}/api/account`, withCookie(secondCookie))).status).toBe(200)
    const response = await exports.default.fetch(
      `${TEST_ORIGIN}/api/account/password`,
      jsonRequest(
        { currentPassword: ADMIN_PASSWORD, newPassword: 'new correct horse password' },
        withCookie(firstCookie),
      ),
    )
    expect(response.status).toBe(200)
    const refreshedCookie = response.headers.get('set-cookie')!.split(';', 1)[0]

    expect((await exports.default.fetch(`${TEST_ORIGIN}/api/account`, withCookie(firstCookie))).status).toBe(401)
    expect((await exports.default.fetch(`${TEST_ORIGIN}/api/account`, withCookie(secondCookie))).status).toBe(401)
    expect((await exports.default.fetch(`${TEST_ORIGIN}/api/account`, withCookie(refreshedCookie))).status).toBe(200)

    const oldLogin = await exports.default.fetch(
      `${TEST_ORIGIN}/api/login`,
      jsonRequest({ username: 'admin', password: ADMIN_PASSWORD }),
    )
    expect(oldLogin.status).toBe(401)
    await expect(login('admin', 'new correct horse password')).resolves.toContain('subpanel_session=')
  })

  it('lists and revokes another session owned by the administrator', async () => {
    const current = await login()
    const other = await login()
    const root = `${TEST_ORIGIN}/api/account`
    const listed = await exports.default.fetch(`${root}/sessions`, withCookie(current))
    expect(listed.status).toBe(200)
    const { sessions } = await listed.json() as { sessions: Array<{ id: string | null }> }
    expect(sessions.map(session => session.id)).toEqual([null, expect.any(String)])
    const revoke = (id: string) => exports.default.fetch(`${root}/sessions/${id}`, {
      ...withCookie(current, { method: 'DELETE', headers: { origin: TEST_ORIGIN } }),
    })
    expect((await revoke(crypto.randomUUID())).status).toBe(404)
    expect((await revoke(sessions[1].id!)).status).toBe(200)
    expect((await exports.default.fetch(root, withCookie(other))).status).toBe(401)
    expect((await exports.default.fetch(root, withCookie(current))).status).toBe(200)
    await expect.poll(async () => {
      const history = await exports.default.fetch(`${root}/login-history`, withCookie(current))
      return history.json()
    }).toEqual({ logins: [
      expect.objectContaining({ result: 'success', occurredAt: expect.any(String) }),
      expect.objectContaining({ result: 'success', occurredAt: expect.any(String) }),
    ] })

    const account = await createFixtureAccount('another-admin', 'another administrator password')
    const { user } = await account.json<{ user: { id: string } }>()
    await env.DB.prepare("UPDATE users SET role='admin' WHERE id=?").bind(user.id).run()
    const foreign = await login('another-admin', 'another administrator password')
    const foreignSession = await env.DB.prepare('SELECT id FROM admin_sessions WHERE user_id=?').bind(user.id).first<string>('id')
    expect(foreignSession).toBeTruthy()
    expect((await revoke(foreignSession!)).status).toBe(404)
    expect((await exports.default.fetch(root, withCookie(foreign))).status).toBe(200)
  })

  it('records administrator login details privately and revokes other sessions in one operation', async () => {
    const origin = TEST_ORIGIN
    const root = `${origin}/api/account`
    const current = await login()
    const attempt = (password: string) => exports.default.fetch(new Request(`${origin}/api/login`, {
      ...jsonRequest({ username: 'admin', password }),
      headers: {
        'content-type': 'application/json', origin, 'CF-Connecting-IP': '192.0.2.10',
        'User-Agent': 'Mozilla/5.0 (Linux; Android 14; Pixel) Chrome/131.0 Mobile Safari/537.36',
      },
      cf: { country: 'JP', city: 'Tokyo' },
    }))
    expect((await attempt('incorrect password')).status).toBe(401)
    const response = await attempt(ADMIN_PASSWORD)
    expect(response.status).toBe(200)
    const other = response.headers.get('set-cookie')!.split(';', 1)[0]

    const history = await exports.default.fetch(`${root}/login-history`, withCookie(current))
    expect(history.headers.get('cache-control')).toContain('no-store')
    const { logins } = await history.json<{ logins: object[] }>()
    const client = { device: '手机', os: 'Android', browser: 'Chrome 131', ip: '192.0.2.10', country: 'JP', city: 'Tokyo' }
    expect(logins).toHaveLength(3)
    expect(logins).toEqual(expect.arrayContaining([
      expect.objectContaining({ ...client, result: 'invalid_credentials' }),
      expect.objectContaining({ ...client, result: 'success' }),
    ]))
    const sessions = await exports.default.fetch(`${root}/sessions`, withCookie(current))
    expect(await sessions.json()).toMatchObject({ sessions: [
      { current: true, id: null },
      { ...client, current: false, expiresAt: expect.any(String), lastActiveAt: expect.any(String) },
    ] })

    await createFixtureAccount('member', 'regular member password')
    const member = await login('member', 'regular member password')
    const revoke = (cookie: string) => exports.default.fetch(`${root}/sessions/revoke-others`, jsonRequest({}, withCookie(cookie)))
    expect((await revoke(member)).status).toBe(403)
    expect((await exports.default.fetch(`${root}/login-history`, withCookie(member))).status).toBe(403)
    const rotated = await revoke(current)
    expect(rotated.status).toBe(200)
    const refreshed = rotated.headers.get('set-cookie')!.split(';', 1)[0]
    expect((await exports.default.fetch(root, withCookie(other))).status).toBe(401)
    expect((await exports.default.fetch(root, withCookie(refreshed))).status).toBe(200)
  })

  it('clears the browser cookie on logout', async () => {
    const cookie = await login()
    const response = await exports.default.fetch(
      `${TEST_ORIGIN}/api/account/logout`,
      jsonRequest({}, withCookie(cookie)),
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('set-cookie')).toContain('Max-Age=0')
  })

  it('lets the administrator reset a normal user password and revoke old sessions', async () => {
    const adminCookie = await login()
    const deniedSelfReset = await exports.default.fetch(
      `${TEST_ORIGIN}/api/admin/users/usr_1/password`,
      jsonRequest({ newPassword: 'bypass current password' }, withCookie(adminCookie)),
    )
    expect(deniedSelfReset.status).toBe(409)

    await createFixtureAccount('alice', 'alice correct password')
    const oldCookie = await login('alice', 'alice correct password')
    const usersResponse = await exports.default.fetch(`${TEST_ORIGIN}/api/admin/users`, withCookie(adminCookie))
    const alice = (await usersResponse.json() as { users: Array<{ id: string; username: string }> }).users
      .find(({ username }) => username === 'alice')!

    const reset = await exports.default.fetch(
      `${TEST_ORIGIN}/api/admin/users/${alice.id}/password`,
      jsonRequest({ newPassword: 'alice replacement password' }, withCookie(adminCookie)),
    )
    expect(reset.status).toBe(200)
    expect((await exports.default.fetch(`${TEST_ORIGIN}/api/account`, withCookie(oldCookie))).status).toBe(401)
    await expect(login('alice', 'alice correct password')).rejects.toThrow('Login failed with 401')
    await expect(login('alice', 'alice replacement password')).resolves.toContain('subpanel_session=')
  })
})
