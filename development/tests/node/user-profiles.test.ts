import { timingSafeEqual } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../../worker/platform/api-error'
import { app } from '../../../worker/app'
import { hashPassword } from '../../../worker/accounts/password'
import { getOrCreateCryptoMaterial } from '../../../worker/platform/crypto'

// Node lacks the Worker socket binding and the bundler's compiled WASM import.
vi.mock('cloudflare:sockets', () => ({ connect: () => { throw new Error('Unexpected socket in profile tests') } }))
vi.mock('@jsquash/webp/codec/dec/webp_dec.wasm?module', async () => {
  const { readFileSync } = await import('node:fs')
  return { default: new WebAssembly.Module(readFileSync('node_modules/@jsquash/webp/codec/dec/webp_dec.wasm')) }
})
vi.mock('../../../worker/accounts/mail-smtp', () => ({ sendViaSmtp: vi.fn() }))

const handleError = app.errorHandler
app.onError((error, c) => {
  if (!(error instanceof ApiError) && !error.message.includes('fixture audit failure')) throw error
  return handleError(error, c)
})

const origin = 'https://subpanel.test'
const password = 'fixture password 123456'
const now = '2020-01-01T00:00:00.000Z'
const target = '/api/admin/users/usr_2'
const permissions = `${target}/permissions`
const profile = '/api/account/profile'
let sqlite: DatabaseSync
let bindings: Env

function asD1(sqlite: DatabaseSync) {
  const prepare = (sql: string) => {
    const bind = (...values: SQLInputValue[]) => {
      const execute = () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } })
      return {
        bind, execute, run: async () => execute(),
        first: async (column?: string) => {
          const row = sqlite.prepare(sql).get(...values)
          return (column ? row?.[column] : row) ?? null
        },
        all: async () => ({ results: sqlite.prepare(sql).all(...values) }),
      }
    }
    return bind()
  }
  return {
    prepare,
    async batch(statements: ReturnType<typeof prepare>[]) {
      sqlite.exec('BEGIN')
      try {
        const results = statements.map(statement => statement.execute())
        sqlite.exec('COMMIT')
        return results
      } catch (error) {
        sqlite.exec('ROLLBACK')
        throw error
      }
    },
  } as unknown as D1Database
}

beforeEach(async () => {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', { configurable: true, value: timingSafeEqual })
  sqlite = new DatabaseSync(':memory:')
  for (const file of readdirSync('migrations').filter(file => file.endsWith('.sql')).sort()) {
    sqlite.exec(readFileSync(`migrations/${file}`, 'utf8'))
  }
  sqlite.prepare("INSERT INTO system_settings(key,value,updated_at) VALUES ('accounts_d1_ready','true',?)").run(now)
  const hash = await hashPassword(password, 1000)
  const add = sqlite.prepare(`INSERT INTO users(id,username,role,enabled,password_algorithm,password_iterations,
    password_salt,password_hash,session_version,created_at,updated_at,deleted_at)
    VALUES (?,?,?,1,?,?,?,?,0,?,?,?)`)
  for (const [id, name, role, deleted] of [
    ['usr_1', 'admin', 'admin', null], ['usr_2', 'member', 'user', null], ['usr_3', 'recycled', 'user', now],
  ]) {
    add.run(id, name, role, hash.algorithm, hash.iterations, hash.salt, hash.hash, now, now, deleted)
  }
  const values = new Map<string, string>()
  const DATA = {
    get: async (key: string) => values.get(key) ?? null,
    put: async (key: string, value: string) => { values.set(key, value) },
  } as KVNamespace
  await getOrCreateCryptoMaterial(DATA)
  bindings = { DATA, DB: asD1(sqlite) } as Env
})

afterEach(() => {
  Reflect.deleteProperty(crypto.subtle, 'timingSafeEqual')
  sqlite?.close()
})

const call = (path: string, cookie = '', body?: object, method = body ? 'PATCH' : 'GET') =>
  app.request(origin + path, {
    method, headers: { origin, cookie, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  }, bindings, { waitUntil() {}, passThroughOnException() {}, props: {} })

async function login(username: string) {
  const response = await call('/api/login', '', { username, password }, 'POST')
  expect(response.status).toBe(200)
  return response.headers.get('set-cookie')!.split(';')[0]
}

const change = (effect: string) => ({ 'profile.change_username': effect })
const patch = (admin: string, version: number, effect: string) =>
  call(permissions, admin, { version, changes: change(effect) })

it('checks admin authorization, profile field allowlisting, and all three permission states', async () => {
  const admin = await login('admin')
  const member = await login('member')
  const initial = await (await call(permissions, admin)).json() as { permissions: { permission_key: string }[]; version: number }
  // Migration 0079 removed share.create.
  expect(initial.permissions.map(item => item.permission_key).sort()).toEqual([
    'app.download', 'knowledge.read', 'profile.change_username',
    'subscription.access', 'subscription.redeem', 'subscription.reset_token',
  ])
  expect(initial.version).toBe(1)
  expect((await call(permissions, member)).status).toBe(403)
  expect((await patch(member, 1, 'allow')).status).toBe(403)
  expect((await call(profile, member, { username: 'new-name' })).status).toBe(403)
  expect((await call(profile, member, { display_name: 'forged', role: 'admin' })).status).toBe(400)
  expect(sqlite.prepare("SELECT display_name,role FROM users WHERE id='usr_2'").get()).toEqual({ display_name: null, role: 'user' })
  for (const [index, effect] of ['allow', 'deny', 'inherit'].entries()) {
    const response = await patch(admin, index + 1, effect)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      version: index + 2,
      permissions: expect.arrayContaining([expect.objectContaining({
        permission_key: 'profile.change_username', override: effect, default: 'deny',
        effective: effect === 'inherit' ? 'deny' : effect, source: effect === 'inherit' ? 'default' : 'override',
      })]),
    })
    expect((await call(profile, member, { username: 'new-name' })).status).toBe(effect === 'allow' ? 200 : 403)
  }
  expect((await call(profile, member, { display_name: '  Display Name  ' })).status).toBe(200)
  expect(await (await call(profile, member)).json()).toMatchObject({
    user: { id: 'usr_2', username: 'new-name', display_name: 'Display Name' }, canChangeUsername: false,
  })
})

it('rolls back active and soft-deleted name collisions and records both self and admin renames', async () => {
  const admin = await login('admin')
  const member = await login('member')
  expect((await patch(admin, 1, 'allow')).status).toBe(200)
  for (const username of [' ADMIN ', 'Recycled']) {
    expect((await call(profile, member, { username, display_name: 'discarded' })).status).toBe(409)
  }
  expect((await call(target, admin, { username: 'recycled' })).status).toBe(409)
  expect(sqlite.prepare('SELECT * FROM username_history').all()).toHaveLength(0)
  sqlite.prepare(`INSERT INTO subscription_tokens(id,scope,user_id,token_digest,created_at)
    VALUES ('fixture-token','aggregate','usr_2',?,?)`).run('a'.repeat(43), now)
  const readToken = () => sqlite.prepare('SELECT * FROM subscription_tokens').get()
  const token = readToken()
  expect((await call(profile, member, { username: '  Next-Name  ' })).status).toBe(200)
  expect((await patch(admin, 2, 'deny')).status).toBe(200)
  expect((await call(target, admin, { username: 'admin-renamed', admin_note: 'private' })).status).toBe(200)
  expect((await call('/api/admin/users/usr_1', admin, { username: 'wrong', role: 'user' })).status).toBe(409)
  expect(sqlite.prepare('SELECT user_id,old_username,new_username,changed_by FROM username_history ORDER BY id').all()).toEqual([
    { user_id: 'usr_2', old_username: 'member', new_username: 'next-name', changed_by: 'usr_2' },
    { user_id: 'usr_2', old_username: 'next-name', new_username: 'admin-renamed', changed_by: 'usr_1' },
  ])
  expect(sqlite.prepare("SELECT profile_version,session_version FROM users WHERE id='usr_2'").get())
    .toEqual({ profile_version: 3, session_version: 0 })
  const self = await (await call(profile, member)).json()
  expect(self).toMatchObject({ user: { id: 'usr_2', username: 'admin-renamed', display_name: null } })
  expect(self).not.toHaveProperty('user.admin_note')
  expect(readToken()).toEqual(token)
  await login('admin-renamed')
})

it('records login time only for successful legacy-field login', async () => {
  const read = () => sqlite.prepare("SELECT last_login_at FROM users WHERE id='usr_2'").get()?.last_login_at
  const fail = () => call('/api/login', '', { username: 'member', password: 'invalid password' }, 'POST')
  expect(read()).toBeNull()
  expect((await fail()).status).toBe(401)
  expect(read()).toBeNull()
  const cookie = await login('member')
  const first = read()
  expect(first).toEqual(expect.stringMatching(/^\d{4}-.*Z$/))
  expect((await fail()).status).toBe(401)
  expect(read()).toBe(first)
  expect(await (await call(profile, cookie)).json()).toMatchObject({ user: { last_login_at: first } })
})

it('validates effects, updates a whole group once, and rolls back on audit failure', async () => {
  const admin = await login('admin')
  expect((await patch(admin, 1, 'invalid')).status).toBe(400)
  expect((await call(permissions, admin, { version: 1, changes: { unknown: 'allow' } })).status).toBe(400)
  const group = (version: number, effect: string) => call(permissions, admin, {
    version, changes: { ...change(effect), 'knowledge.read': effect },
  })
  const raced = await Promise.all([group(1, 'allow'), group(1, 'deny')])
  expect(raced.map(response => response.status).sort()).toEqual([200, 409])
  const winner = raced[0].ok ? 'allow' : 'deny'
  expect(sqlite.prepare('SELECT effect FROM user_permission_overrides').all()).toEqual([{ effect: winner }, { effect: winner }])
  const audits = sqlite.prepare("SELECT actor_user_id,target_id,detail FROM audit_logs WHERE action='patch.users.permissions'").all() as Array<{
    actor_user_id: string, target_id: string, detail: string
  }>
  expect(audits).toHaveLength(1)
  expect(audits[0]).toMatchObject({ actor_user_id: 'usr_1', target_id: 'usr_2' })
  expect(JSON.parse(audits[0].detail)).toEqual({
    version: 2,
    changes: { ...change(winner), 'knowledge.read': winner },
    source: 'web',
    requestId: expect.any(String),
  })
  sqlite.exec("CREATE TRIGGER fail_audit BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(ABORT, 'fixture audit failure'); END;")
  expect((await group(2, 'inherit')).status).toBe(500)
  expect(sqlite.prepare('SELECT version FROM user_permission_versions').get()).toEqual({ version: 2 })
  expect(sqlite.prepare('SELECT effect FROM user_permission_overrides').all()).toHaveLength(2)
})
