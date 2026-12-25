import { persistAccountsSnapshot } from '../../../worker/accounts/d1-repository'
import { createEntitlementTemplate } from '../../../worker/delivery/entitlement-templates'
import { mutateBinding, readBindingRevision } from '../../../worker/delivery/bindings'
import { savePlan } from '../../../worker/delivery/plans'
import { getOrCreateCryptoMaterial } from '../../../worker/platform/crypto'
import { setEmailVerificationDeliverer } from '../../../worker/accounts/email'
import { hashPassword } from '../../../worker/accounts/password'
import { readAccounts } from '../../../worker/accounts/repository'
import { writeAccountsSnapshot as writeAccounts } from '../../../worker/migration/accounts'
import { env, exports } from 'cloudflare:workers'
import { clearAppsStorage } from '../../../worker/apps/d1-repository'
import { clearCatalogStorage } from '../../../worker/catalog/d1-repository'
import { clearDeliveryStorage } from '../../../worker/delivery/d1-repository'
import {
  ACCOUNTS_D1_READY_KEY,
  APPS_D1_READY_KEY,
  CATALOG_D1_READY_KEY,
  DELIVERY_D1_READY_KEY,
  SHARES_D1_READY_KEY,
  markModuleReady,
} from '../../../worker/db/module-switch'
import { clearSharesStorage } from '../../../worker/shares/d1-repository'
import { clearTicketsStorage } from '../../../worker/tickets/repository'
import { clearKnowledgeBaseStorage } from '../../../worker/kb/repository'
import { applyContraction, applyDeliveryMetadataFixture, applyMigrations, emptyDatabase, installP5Schema, planFixtureReset, splitSqlStatements } from './d1'
import planSchema from '../../../migrations/0031_plan_schema.sql?raw'
import planSchemaDown from '../../../migrations/down/0031_plan_schema.down.sql?raw'
import planNodesSql from '../../../migrations/0077_plan_nodes.sql?raw'

export const TEST_ORIGIN = 'https://subpanel.test'
export const ADMIN_USERNAME = 'admin'
export const ADMIN_PASSWORD = 'correct horse battery staple'

export async function enableD1Modules(): Promise<void> {
  await applyMigrations()
  await applyDeliveryMetadataFixture()
  await clearSharesStorage(env.DB)
  await clearDeliveryStorage(env.DB)
  await clearCatalogStorage(env.DB)
  await clearAppsStorage(env.DB)
  await clearTicketsStorage(env.DB)
  await clearKnowledgeBaseStorage(env.DB)
  const now = '1970-01-01T00:00:00.000Z'
  await markModuleReady(env.DB, CATALOG_D1_READY_KEY, now)
  await markModuleReady(env.DB, APPS_D1_READY_KEY, now)
  await markModuleReady(env.DB, DELIVERY_D1_READY_KEY, now)
  await markModuleReady(env.DB, SHARES_D1_READY_KEY, now)
}

export async function resetData(): Promise<void> {
  let cursor: string | undefined
  do {
    const page = await env.DATA.list({ cursor })
    await Promise.all(page.keys.map(({ name }) => env.DATA.delete(name)))
    cursor = page.list_complete ? undefined : page.cursor
  } while (cursor)
}

export const jsonRequest = (body: unknown, init: RequestInit = {}): RequestInit => ({
  ...init,
  method: init.method ?? 'POST',
  headers: {
    origin: TEST_ORIGIN,
    'content-type': 'application/json',
    ...init.headers,
  },
  body: JSON.stringify(body),
})

export async function setupAdmin(): Promise<void> {
  await getOrCreateCryptoMaterial(env.DATA)
  const now = new Date().toISOString()
  const accounts = await readAccounts(env)
  await writeAccounts(env, { ...accounts, nextUserId: 2, users: [{
    id: 'usr_1', username: ADMIN_USERNAME, role: 'admin', enabled: true,
    password: await hashPassword(ADMIN_PASSWORD), sessionVersion: 0, deletedAt: null,
    createdAt: now, updatedAt: now,
  }] }, now)
}

export async function login(username = ADMIN_USERNAME, password = ADMIN_PASSWORD): Promise<string> {
  const response = await exports.default.fetch(
    `${TEST_ORIGIN}/api/login`,
    jsonRequest({ username, password }),
  )
  if (response.status !== 200) throw new Error(`Login failed with ${response.status}`)
  const cookie = response.headers.get('set-cookie')?.split(';', 1)[0]
  if (!cookie) throw new Error('Login did not return a session cookie')
  return cookie
}

export const withCookie = (cookie: string, init: RequestInit = {}): RequestInit => ({
  ...init,
  headers: { cookie, ...init.headers },
})

// Email verification code capture for registration flows (N05: an invite code
// alone no longer registers — the email OTP is always required).
export const sentVerificationCodes: Array<{ to: string; code: string }> = []

export function installCodeCapture(): void {
  setEmailVerificationDeliverer(async (message) => {
    sentVerificationCodes.push({ to: message.to, code: message.code })
  })
}

export function uninstallCodeCapture(): void {
  setEmailVerificationDeliverer(null)
  sentVerificationCodes.length = 0
}

export function codeForEmail(email: string): string {
  const sent = sentVerificationCodes.filter((entry) => entry.to === email)
  if (sent.length === 0) throw new Error(`No code was sent to ${email}`)
  return sent[sent.length - 1].code
}

export async function registerWithEmailCode(body: Record<string, unknown>): Promise<Response> {
  const email = String(body.email)
  const sent = await exports.default.fetch(`${TEST_ORIGIN}/api/register/send-code`, jsonRequest({ email }))
  if (sent.status !== 200) return sent
  return exports.default.fetch(`${TEST_ORIGIN}/api/register`, jsonRequest({ ...body, code: codeForEmail(email) }))
}

// Delivery fixtures attach a plan to each subscription that can serve nodes.
export async function createDeliveryFixturePlan(nodeIds: string[]) {
  await env.DB.batch(splitSqlStatements(planSchema).map(statement => env.DB.prepare(statement)))
  const planColumns = await env.DB.prepare('PRAGMA table_info(plan_definitions)').all<{ name: string }>()
  if (!planColumns.results.some(column => column.name === 'outbound_rename')) {
    await env.DB.batch(splitSqlStatements(planNodesSql).map(statement => env.DB.prepare(statement)))
  }
  return savePlan(env.DB, { name: 'Delivery fixture', nodeIds, durationDays: 3650 })
}

// Non-registration suites need an account fixture in either KV or D1 mode.
// Registration behavior itself is covered through HTTP in d1-registration.
export async function createFixtureAccount(username: string, password: string): Promise<Response> {
  const accounts = await readAccounts(env)
  const now = new Date().toISOString()
  const user = { id: `usr_${accounts.nextUserId}`, username, role: 'user' as const,
    enabled: true, password: await hashPassword(password), sessionVersion: 0,
    deletedAt: null, createdAt: now, updatedAt: now }
  await writeAccounts(env, { ...accounts, users: [...accounts.users, user], nextUserId: accounts.nextUserId + 1 }, now)
  return Response.json({ user }, { status: 201 })
}

// Run active subscription API tests against the same schema as the PR6 release.
export async function setupContractedAdmin(): Promise<void> {
  await resetData()
  await emptyDatabase()
  await applyContraction()
  await setupAdmin()
}

export async function setupContractedPlansAdmin() {
  const run = (sql: string) => env.DB.batch(splitSqlStatements(sql).map(statement => env.DB.prepare(statement)))
  await run(planFixtureReset(planSchemaDown))
  await setupContractedAdmin()
  await run(planSchema)
  await run(planNodesSql)
  await installP5Schema(env.DB)
}

export async function bindFixtureTemplate(
  userId: string,
  options: { name: string; nodeIds?: string[]; startsAt?: number; expiresAt?: number; paused?: boolean },
) {
  const template = await createEntitlementTemplate(env.DB, {
    name: options.name, description: '', allowRedemption: false,
    config: {
      nodeIds: options.nodeIds ?? [],
      duration: { unit: 'day', value: 30 }, quotaBytes: null,
      resetPolicy: 'none', limits: { speedLimitMbps: 0 },
    },
  }, 'usr_1', 'enabled')
  const expectedRevision = await readBindingRevision(env.DB, userId)
  const { revision } = await mutateBinding(env, userId, template.id, {
    mode: 'assign', requestId: crypto.randomUUID(), expectedRevision,
    startsAt: options.startsAt ?? Date.now(),
    expiry: options.expiresAt === undefined ? { type: 'permanent' } : { type: 'absolute', expiresAt: options.expiresAt },
  }, 'usr_1')
  if (options.paused) {
    await mutateBinding(env, userId, template.id, {
      mode: 'pause', requestId: crypto.randomUUID(), expectedRevision: revision,
    }, 'usr_1')
  }
  return template
}

export async function setFixtureFeaturePermission(userId: string, key: string, effect: 'allow' | 'deny') {
  // Some route fixtures use KV accounts. Mirror the account rows for the D1
  // override foreign key without changing the authentication backend.
  const accounts = await readAccounts(env)
  await persistAccountsSnapshot(env.DB, accounts)
  await env.DB.prepare(`INSERT INTO user_permission_overrides(user_id, permission_key, effect, updated_at)
    VALUES (?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(user_id, permission_key) DO UPDATE SET effect=excluded.effect`).bind(userId, key, effect).run()
}

export async function readFixturePermissionDenials(userId: string) {
  const rows = await env.DB.prepare(`SELECT detail FROM audit_logs
    WHERE actor_user_id=? AND action='permission.denied' ORDER BY rowid`).bind(userId).all<{ detail: string }>()
  return rows.results.map(({ detail }) => JSON.parse(detail))
}

// Stage C: plans contain nodes directly. Fixtures add included members
// straight to plan_node_members instead of going through a group.
export async function addPlanMembers(planId: string, nodeIds: string[]): Promise<void> {
  if (!nodeIds.length) return
  const now = new Date().toISOString()
  await env.DB.batch(nodeIds.map((nodeId, position) => env.DB.prepare(
    `INSERT INTO plan_node_members (plan_id, node_id, relation, position, origin, created_at, updated_at)
     VALUES (?, ?, 'included', ?, 'manual', ?, ?)
     ON CONFLICT(plan_id, node_id) DO UPDATE SET relation = 'included', position = excluded.position`,
  ).bind(planId, nodeId, position, now, now)))
}
