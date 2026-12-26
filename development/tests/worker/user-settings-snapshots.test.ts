import { env, exports } from 'cloudflare:workers'
import { beforeAll, beforeEach, expect, it } from 'vitest'
import navigationMigration from '../../../migrations/0048_user_mobile_navigation.sql?raw'
import shortcutsMigration from '../../../migrations/0049_home_shortcuts.sql?raw'
import { USER_SETTINGS_REVISION_KEY, userSettingDefinitions } from '../../../shared/user-settings-registry'
import { applyMigrations } from './d1'
import { createFixtureAccount, jsonRequest, login, setupAdmin, TEST_ORIGIN, withCookie } from './helpers'

const adminPath = '/api/admin/system/user-settings'
const snapshotsPath = `${adminPath}/snapshots`
const rollbackPath = `${adminPath}/rollback`
const notices = 'user_settings.mine.show_notification_prefs_entry'
const summary = 'user_settings.mine.show_subscription_summary'
const writableKeys = userSettingDefinitions.filter(definition => definition.writable).map(definition => definition.key)

const request = (path: string, cookie = '', init?: RequestInit) => exports.default.fetch(TEST_ORIGIN + path, withCookie(cookie, init))
const putSettings = (cookie: string, expectedRevision: number, changes: Record<string, unknown>) =>
  request(adminPath, cookie, jsonRequest({ expectedRevision, changes }, { method: 'PUT' }))
const getSnapshots = (cookie = admin) => request(snapshotsPath, cookie)
const getSnapshot = (cookie: string, id: number) => request(`${snapshotsPath}/${id}`, cookie)
const rollback = (cookie: string, expectedRevision: number, snapshotId: number) =>
  request(rollbackPath, cookie, jsonRequest({ expectedRevision, snapshotId }, { method: 'POST' }))

type Field = { value: unknown; source: string; detail?: Record<string, unknown> }
type Document = { schemaVersion: number; revision: number; fields: Record<string, Field> }
type SnapshotRow = { id: number; revision: number; source: string; document_json: string; created_at: string; created_by: string }

let admin: string
let user: string

beforeAll(async () => {
  await applyMigrations()
  await env.DB.batch([
    env.DB.prepare(navigationMigration),
    env.DB.prepare(shortcutsMigration),
  ])
  await setupAdmin()
  await createFixtureAccount('reader', 'reader-test-password')
  admin = await login()
  user = await login('reader', 'reader-test-password')
})

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM system_settings WHERE key IN (${[USER_SETTINGS_REVISION_KEY, ...writableKeys].map(() => '?').join(', ')})`).bind(USER_SETTINGS_REVISION_KEY, ...writableKeys),
    env.DB.prepare("DELETE FROM audit_logs WHERE action IN ('put.system.user-settings', 'put.system.user-settings.rollback')"),
    env.DB.prepare('DELETE FROM user_navigation_settings'),
    env.DB.prepare('DELETE FROM home_shortcuts_settings'),
    env.DB.prepare('DELETE FROM user_settings_snapshots'),
  ])
})

async function document(): Promise<Document> {
  const response = await request(adminPath, admin)
  expect(response.status).toBe(200)
  return response.json()
}

async function snapshotRows(): Promise<SnapshotRow[]> {
  const { results } = await env.DB.prepare(
    'SELECT id, revision, source, document_json, created_at, created_by FROM user_settings_snapshots ORDER BY id',
  ).all<SnapshotRow>()
  return results
}

it('appends a snapshot row with the after-document on every save', async () => {
  expect((await putSettings(admin, 0, { [notices]: false })).status).toBe(200)
  expect((await putSettings(admin, 1, { [summary]: false })).status).toBe(200)
  const rows = await snapshotRows()
  expect(rows.map(row => [row.revision, row.source, row.created_by])).toEqual([[1, 'user-settings', 'usr_1'], [2, 'user-settings', 'usr_1']])
  const stored = JSON.parse(rows[1].document_json) as Document
  expect(stored.revision).toBe(2)
  expect(stored.fields[notices]).toMatchObject({ value: false, source: 'stored' })
  expect(stored.fields[summary]).toMatchObject({ value: false, source: 'stored' })
  // A failed save (stale revision) must not leave a snapshot behind.
  expect((await putSettings(admin, 0, { [notices]: true })).status).toBe(409)
  expect((await snapshotRows())).toHaveLength(2)
})

it('snapshots navigation and shortcuts writes with their own sources', async () => {
  const publish = (apiPath: string, body: unknown) =>
    request(apiPath, admin, jsonRequest(body, { method: 'PUT' }))
  expect((await publish('/api/admin/system/user-navigation', { expectedRevision: 0, items: ['tickets', 'subscriptions', 'me'] })).status).toBe(200)
  expect((await publish('/api/admin/system/home-shortcuts', {
    expectedRevision: 0,
    items: [{ id: 'nodes', type: 'internal', enabled: true, target: 'nodes' }],
  })).status).toBe(200)
  const rows = await snapshotRows()
  expect(rows.map(row => row.source)).toEqual(['user-navigation', 'home-shortcuts'])
  expect(JSON.parse(rows[0].document_json).fields.user_mobile_navigation.value).toEqual(['tickets', 'subscriptions', 'me'])
  expect(JSON.parse(rows[1].document_json).fields.home_shortcuts.value).toEqual([{ id: 'nodes', type: 'internal', enabled: true, target: 'nodes' }])
})

it('lists snapshots newest first and diffs a snapshot against current', async () => {
  await putSettings(admin, 0, { [notices]: false })
  await putSettings(admin, 1, { [notices]: true, [summary]: false })
  const listResponse = await getSnapshots()
  expect(listResponse.status).toBe(200)
  const list = await listResponse.json() as { snapshots: SnapshotRow[] }
  expect(list.snapshots.map(row => row.revision)).toEqual([2, 1])

  const detailResponse = await getSnapshot(admin, list.snapshots[1].id)
  expect(detailResponse.status).toBe(200)
  const detail = await detailResponse.json() as {
    snapshot: SnapshotRow & { document: Document }
    current: Document
    diff: Array<{ key: string; label: string; snapshotValue: unknown; currentValue: unknown }>
  }
  expect(detail.snapshot.document.revision).toBe(1)
  expect(detail.current.revision).toBe(2)
  // 迁移后对比: the diff names exactly the fields that differ between the versions.
  expect(detail.diff).toEqual([
    { key: summary, label: '显示订阅摘要', section: 'mine', snapshotValue: true, currentValue: false },
    { key: notices, label: '显示通知偏好入口', section: 'mine', snapshotValue: false, currentValue: true },
  ])
})

it('rejects snapshot endpoints for anonymous and non-admin callers', async () => {
  expect((await getSnapshots('')).status).toBe(401)
  expect((await getSnapshots(user)).status).toBe(403)
  expect((await getSnapshot(user, 1)).status).toBe(403)
  expect((await rollback(user, 0, 1)).status).toBe(403)
  expect((await getSnapshot(admin, 999)).status).toBe(404)
})

it('rolls back to a snapshot as a new audited revision without rewinding the counter', async () => {
  await putSettings(admin, 0, { [notices]: false })                       // revision 1
  await putSettings(admin, 1, { [notices]: true, [summary]: false })      // revision 2
  const rows = await snapshotRows()
  const first = rows.find(row => row.revision === 1)!

  const response = await rollback(admin, 2, first.id)
  expect(response.status).toBe(200)
  const after = await response.json() as Document
  expect(after.revision).toBe(3)
  expect(after.fields[notices]).toMatchObject({ value: false, source: 'stored' })
  // The snapshot held the default (unstored) summary=true; the rollback restores
  // the same effective value, now stored explicitly.
  expect(after.fields[summary]).toMatchObject({ value: true, source: 'stored' })

  const { results } = await env.DB.prepare(
    "SELECT actor_user_id, action, detail FROM audit_logs WHERE action = 'put.system.user-settings.rollback'",
  ).all<{ actor_user_id: string; action: string; detail: string }>()
  expect(results).toHaveLength(1)
  const detail = JSON.parse(results[0].detail)
  expect(detail.before.revision).toBe(2)
  expect(detail.after.revision).toBe(3)
  expect(detail.rollback).toMatchObject({ snapshotId: first.id, snapshotRevision: 1, source: 'user-settings' })

  // The rollback itself is snapshotted; the two earlier snapshots stay intact.
  const all = await snapshotRows()
  expect(all.map(row => row.revision)).toEqual([1, 2, 3])

  // A stale expectedRevision conflicts and writes nothing.
  expect((await rollback(admin, 2, first.id)).status).toBe(409)
  expect((await document()).revision).toBe(3)
  expect((await snapshotRows())).toHaveLength(3)
})

it('rollback restores the navigation list captured in the snapshot', async () => {
  await putSettings(admin, 0, { [notices]: false }) // revision 1, default navigation
  const before = await snapshotRows()
  expect(before).toHaveLength(1)

  const navWrite = await request('/api/admin/system/user-navigation', admin, jsonRequest(
    { expectedRevision: 0, items: ['tickets', 'subscriptions', 'me'] }, { method: 'PUT' }))
  expect(navWrite.status).toBe(200)

  const response = await rollback(admin, 1, before[0].id)
  expect(response.status).toBe(200)
  const after = await response.json() as Document
  expect(after.revision).toBe(2)
  expect(after.fields.user_mobile_navigation).toMatchObject({
    value: ['home', 'subscriptions', 'nodes', 'me'],
    source: 'stored',
    detail: { revision: 2, schemaVersion: 1 },
  })
  const nav = await request('/api/user/navigation', admin)
  expect((await nav.json() as { items: string[] }).items).toEqual(['home', 'subscriptions', 'nodes', 'me'])
})

it('is a no-op when the current document already matches the snapshot', async () => {
  await putSettings(admin, 0, { [notices]: false })
  const rows = await snapshotRows()
  const response = await rollback(admin, 1, rows[0].id)
  expect(response.status).toBe(200)
  expect((await response.json() as Document).revision).toBe(1)
  expect(await snapshotRows()).toHaveLength(1)
  const audits = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM audit_logs WHERE action = 'put.system.user-settings.rollback'",
  ).first<{ total: number }>()
  expect(audits?.total).toBe(0)
})
