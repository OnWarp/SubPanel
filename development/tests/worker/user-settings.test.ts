import { env, exports } from 'cloudflare:workers'
import { beforeAll, beforeEach, expect, it } from 'vitest'
import navigationMigration from '../../../migrations/0048_user_mobile_navigation.sql?raw'
import shortcutsMigration from '../../../migrations/0049_home_shortcuts.sql?raw'
import notificationSql from '../../../migrations/0045_notification_tables.sql?raw'
import { defaultShareSettingsSummary, mailCredentialKeys, USER_SETTINGS_REVISION_KEY, userSettingDefinitions } from '../../../shared/user-settings-registry'
import { MAIL_SETTING_KEYS } from '../../../worker/db/settings-repository'
import { notificationSwitch } from '../../../worker/notifications/delivery'
import { DEFAULT_SHARE_SETTINGS } from '../../../worker/shares/schema'
import { applyMigrations, splitSqlStatements } from './d1'
import { createFixtureAccount, jsonRequest, login, setupAdmin, TEST_ORIGIN, withCookie } from './helpers'

const adminPath = '/api/admin/system/user-settings'
const mailEnabled = 'user_settings.user_mail_enabled'
const mailItems = 'user_settings.user_mail_items'
const defaultView = 'user_settings.nodes.default_view'
const request = (cookie = '', init?: RequestInit) => exports.default.fetch(TEST_ORIGIN + adminPath, withCookie(cookie, init))
const put = (cookie: string, expectedRevision: number, changes: Record<string, unknown>) =>
  request(cookie, jsonRequest({ expectedRevision, changes }, { method: 'PUT' }))
const writableKeys = userSettingDefinitions.filter(definition => definition.writable).map(definition => definition.key)

type Field = { value: unknown; source: string; detail?: Record<string, unknown> }
type Document = { schemaVersion: number; revision: number; fields: Record<string, Field> }

let admin: string
let user: string

beforeAll(async () => {
  await applyMigrations()
  await env.DB.batch([
    env.DB.prepare(navigationMigration),
    env.DB.prepare(shortcutsMigration),
    ...splitSqlStatements(notificationSql).map(sql => env.DB.prepare(sql)),
  ])
  await setupAdmin()
  await createFixtureAccount('reader', 'reader-test-password')
  admin = await login()
  user = await login('reader', 'reader-test-password')
})

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM system_settings WHERE key IN (${[USER_SETTINGS_REVISION_KEY, ...writableKeys].map(() => '?').join(', ')})`).bind(USER_SETTINGS_REVISION_KEY, ...writableKeys),
    env.DB.prepare("DELETE FROM audit_logs WHERE action = 'put.system.user-settings'"),
    env.DB.prepare('DELETE FROM user_navigation_settings'),
    env.DB.prepare('DELETE FROM home_shortcuts_settings'),
  ])
})

async function document(cookie = admin): Promise<Document> {
  const response = await request(cookie)
  expect(response.status).toBe(200)
  return response.json()
}

it('keeps new-key defaults equal to current behavior and reuses existing keys', async () => {
  expect(mailCredentialKeys).toEqual(Object.values(MAIL_SETTING_KEYS))
  expect(notificationSwitch).toBe('notifications_enabled')
  expect(defaultShareSettingsSummary).toEqual({
    enabled: DEFAULT_SHARE_SETTINGS.enabled,
    createAllowed: DEFAULT_SHARE_SETTINGS.createAllowed,
    maxSharesPerSubscription: DEFAULT_SHARE_SETTINGS.maxSharesPerSubscription,
    maxActiveSharesPerUser: DEFAULT_SHARE_SETTINGS.maxActiveSharesPerUser,
    maxValidityDays: DEFAULT_SHARE_SETTINGS.maxValidityDays,
  })
  const body = await document()
  expect(body).toMatchObject({ schemaVersion: 1, revision: 0 })
  // Default features have no switch and no registry field.
  for (const key of [
    'user_settings.subscriptions.page_enabled', 'user_settings.subscriptions.show_aggregate',
    'user_settings.subscriptions.show_per_plan', 'user_settings.nodes.page_enabled',
    'user_settings.nodes.allow_view_switch', 'user_settings.mine.show_subscription_summary',
    'user_settings.mine.show_redeem_entry', 'user_settings.mine.show_app_download_entry',
    'user_settings.mine.show_notification_prefs_entry', 'user_settings.redeem_allowed',
    'show_app_downloads',
  ]) expect(body.fields[key]).toBeUndefined()
  expect(body.fields[defaultView]).toEqual({ value: 'all', source: 'default' })
  expect(body.fields[mailEnabled]).toEqual({ value: false, source: 'default' })
  expect(body.fields[mailItems]).toEqual({ value: [], source: 'default' })
  expect(body.fields.user_mobile_navigation).toMatchObject({ value: ['home', 'subscriptions', 'nodes', 'me'], source: 'default' })
  expect(body.fields.home_shortcuts.source).toBe('default')
  expect(body.fields.notifications_enabled).toEqual({ value: false, source: 'default' })
  expect(body.fields.mail_resend_api_key).toEqual({ value: { present: false }, source: 'default' })
  expect(body.fields.primary_subscription_domain_id).toMatchObject({ source: 'stored', value: 'dom_sub_primary' })
  expect(body.fields.share_settings.value).toMatchObject({ enabled: true, createAllowed: true })
})

it('rejects anonymous and non-admin callers', async () => {
  expect((await request()).status).toBe(401)
  expect((await request(user)).status).toBe(403)
  expect((await put(user, 0, { [mailEnabled]: true })).status).toBe(403)
})

it('saves changed fields atomically, bumps the revision and writes one audit row', async () => {
  const saved = await put(admin, 0, { [mailEnabled]: true, 'user_settings.nodes.default_view': 'subscriptions', 'user_settings.user_mail_items': ['user_plan.redeemed', 'user_plan.expiring'] })
  expect(saved.status).toBe(200)
  const body = await saved.json() as Document
  expect(body.revision).toBe(1)
  expect(body.fields[mailEnabled]).toEqual({ value: true, source: 'stored' })
  expect(body.fields['user_settings.nodes.default_view']).toEqual({ value: 'subscriptions', source: 'stored' })
  expect(body.fields['user_settings.user_mail_items']).toEqual({ value: ['user_plan.expiring', 'user_plan.redeemed'], source: 'stored' })
  const revision = await env.DB.prepare('SELECT value FROM system_settings WHERE key = ?').bind(USER_SETTINGS_REVISION_KEY).first<{ value: string }>()
  expect(revision?.value).toBe('1')
  const { results } = await env.DB.prepare(
    "SELECT actor_user_id, action, target_type, target_id, detail FROM audit_logs WHERE action = 'put.system.user-settings'",
  ).all<{ actor_user_id: string; action: string; target_type: string; target_id: string; detail: string }>()
  expect(results).toHaveLength(1)
  expect(results[0]).toMatchObject({ actor_user_id: 'usr_1', target_type: 'system', target_id: 'user_settings' })
  expect(JSON.parse(results[0].detail)).toEqual({
    before: { revision: 0, fields: { [mailEnabled]: false, 'user_settings.nodes.default_view': 'all', 'user_settings.user_mail_items': [] } },
    after: { revision: 1, fields: { [mailEnabled]: true, 'user_settings.nodes.default_view': 'subscriptions', 'user_settings.user_mail_items': ['user_plan.expiring', 'user_plan.redeemed'] } },
    source: 'web',
    requestId: expect.any(String),
  })
})

it('does not bump the revision when nothing changed', async () => {
  expect((await put(admin, 0, {})).status).toBe(200)
  expect((await put(admin, 0, { [mailEnabled]: false })).status).toBe(200)
  expect((await document()).revision).toBe(0)
  const audits = await env.DB.prepare("SELECT COUNT(*) AS total FROM audit_logs WHERE action = 'put.system.user-settings'").first<{ total: number }>()
  expect(audits?.total).toBe(0)
})

it('returns 409 when the revision is stale and keeps the first write', async () => {
  expect((await put(admin, 0, { [mailEnabled]: true })).status).toBe(200)
  const stale = await put(admin, 0, { [defaultView]: 'subscriptions' })
  expect(stale.status).toBe(409)
  const body = await stale.json() as { error: { code: string; details: { currentRevision: number; current: Document } } }
  expect(body.error.code).toBe('USER_SETTINGS_CONFLICT')
  expect(body.error.details.currentRevision).toBe(1)
  expect(body.error.details.current.fields[mailEnabled]).toEqual({ value: true, source: 'stored' })
  expect((await document()).revision).toBe(1)
})

it('lets only one of two concurrent saves commit', async () => {
  const other = await login()
  const responses = await Promise.all([
    put(admin, 0, { [mailEnabled]: true }),
    put(other, 0, { [defaultView]: 'subscriptions' }),
  ])
  expect(responses.map(response => response.status).sort()).toEqual([200, 409])
  const current = await document()
  expect(current.revision).toBe(1)
  const changed = [current.fields[mailEnabled].value === true, current.fields[defaultView].value === 'subscriptions'].filter(Boolean)
  expect(changed).toHaveLength(1)
  const audits = await env.DB.prepare("SELECT COUNT(*) AS total FROM audit_logs WHERE action = 'put.system.user-settings'").first<{ total: number }>()
  expect(audits?.total).toBe(1)
})

it('rejects default-feature switch keys as unknown settings', async () => {
  for (const key of [
    'user_settings.subscriptions.page_enabled', 'user_settings.subscriptions.show_aggregate',
    'user_settings.mine.show_redeem_entry', 'show_app_downloads',
  ]) {
    const denied = await put(admin, 0, { [key]: false })
    expect(denied.status).toBe(400)
    const body = await denied.json() as { error: { details: { fieldErrors: Record<string, string[]> } } }
    expect(body.error.details.fieldErrors[key]?.[0]).toContain('未知设置')
  }
  expect((await document()).revision).toBe(0)
})

it('checks types, unknown keys and navigation or shortcut targets', async () => {
  for (const [changes, key, text] of [
    [{ 'user_settings.missing': true }, 'user_settings.missing', '未知设置'],
    [{ 'user_settings.nodes.default_view': 'grid' }, 'user_settings.nodes.default_view', '有效选项'],
    [{ 'user_settings.user_mail_items': ['password.reset'] }, 'user_settings.user_mail_items', '清单'],
    [{ user_mobile_navigation: ['nope', 'me'] }, 'user_mobile_navigation', '注册表'],
    [{ user_mobile_navigation: ['home', 'me'] }, 'user_mobile_navigation', '只读'],
    [{ home_shortcuts: [{ id: 'x', type: 'internal', enabled: true, target: 'not-a-page' }] }, 'home_shortcuts', '注册表'],
    [{ 'user_settings.user_mail_enabled': 'yes' }, 'user_settings.user_mail_enabled', '开关'],
  ] as const) {
    const response = await put(admin, 0, changes)
    expect(response.status).toBe(400)
    const body = await response.json() as { error: { details: { fieldErrors: Record<string, string[]> } } }
    expect(body.error.details.fieldErrors[key]?.[0]).toContain(text)
  }
  expect((await document()).revision).toBe(0)
})

it('reflects navigation and shortcuts saved through their own services', async () => {
  const publish = (apiPath: string, body: unknown) =>
    exports.default.fetch(TEST_ORIGIN + apiPath, withCookie(admin, jsonRequest(body, { method: 'PUT' })))
  expect((await publish('/api/admin/system/user-navigation', { expectedRevision: 0, items: ['tickets', 'subscriptions', 'me'] })).status).toBe(200)
  expect((await publish('/api/admin/system/home-shortcuts', {
    expectedRevision: 0,
    items: [{ id: 'nodes', type: 'internal', enabled: true, target: 'nodes' }],
  })).status).toBe(200)
  // One storage: the unified document reads the same rows the dedicated services wrote.
  const body = await document()
  expect(body.fields.user_mobile_navigation).toMatchObject({ value: ['tickets', 'subscriptions', 'me'], source: 'stored' })
  expect(body.fields.user_mobile_navigation.detail).toMatchObject({ revision: 1, schemaVersion: 1 })
  expect(body.fields.home_shortcuts).toMatchObject({ value: [{ id: 'nodes', type: 'internal', enabled: true, target: 'nodes' }], source: 'stored' })
  expect(body.fields.home_shortcuts.detail).toMatchObject({ revision: 1, schemaVersion: 1 })
})

it('uses navigation defaults when the table is missing', async () => {
  await env.DB.prepare('DROP TABLE user_navigation_settings').run()
  try {
    expect((await document()).fields.user_mobile_navigation).toMatchObject({
      value: ['home', 'subscriptions', 'nodes', 'me'],
      source: 'default',
    })
  } finally {
    await env.DB.prepare(navigationMigration).run()
  }
})
