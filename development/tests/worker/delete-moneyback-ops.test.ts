import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { app } from '../../../worker/app.js'
import { DELETE_MONEYBACK_OPS_PATH } from '../../../worker/operations/delete-moneyback-ops.js'
import { enableD1Modules, resetData, setupAdmin, TEST_ORIGIN } from './helpers.js'

const secret = 'fixture-ops-secret-that-is-over-32-characters'
const consumedKey = 'ops_delete_moneyback_20261226_consumed'
const seededAt = '2026-12-21T07:32:03.000Z'

async function seedProductionShape() {
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO apps (id, name, description, enabled, sort_order, created_at, updated_at)
      VALUES ('app_1', 'FlClash Windows', '最新正式版 v0.9.7，Windows 10 及以上', 1, 0, ?, ?),
             ('app_2', 'MoneyBack', '在 iPhone 或 iPad 上直接安装', 0, 1, ?, ?)`).bind(seededAt, seededAt, seededAt, seededAt),
    env.DB.prepare(`INSERT INTO app_platforms (id, app_id, platform, download_url, documentation_url, sort_order, created_at, updated_at)
      VALUES ('plt_1', 'app_2', 'ios', 'itms-services://?action=download-manifest&url=https%3A%2F%2Fexample.com%2Fmoneyback.plist', NULL, 0, ?, ?),
             ('plt_2', 'app_1', 'windows', 'https://example.com/FlClash-windows-setup.exe', NULL, 0, ?, ?)`).bind(seededAt, seededAt, seededAt, seededAt),
    ...([
      ['apps_schema_version', '1'],
      ['apps_revision', '7'],
      ['apps_updated_at', JSON.stringify(seededAt)],
      ['next_app_id', '3'],
      ['next_platform_id', '3'],
      ['apps_entity_order', JSON.stringify({ apps: ['app_1', 'app_2'], platforms: ['plt_1', 'plt_2'] })],
    ] as const).map(([key, value]) => env.DB.prepare(
      'INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)',
    ).bind(key, value, seededAt)),
  ])
}

beforeEach(async () => {
  await resetData()
  await enableD1Modules()
  await setupAdmin()
  await env.DB.prepare('DELETE FROM system_settings WHERE key = ?').bind(consumedKey).run()
  await seedProductionShape()
})

async function ops(supplied?: string, configured: string | null = secret) {
  const response = await app.request(TEST_ORIGIN + DELETE_MONEYBACK_OPS_PATH, {
    method: 'POST',
    headers: {
      origin: TEST_ORIGIN,
      'content-type': 'application/json',
      ...(supplied && { 'x-ops-secret': supplied }),
    },
    body: JSON.stringify({ action: 'delete-moneyback' }),
  }, { ...env, OPS_ONE_TIME_KEY: configured ?? undefined })
  const text = await response.text()
  return { status: response.status, json: <T>() => JSON.parse(text) as T }
}

async function appRows() {
  const apps = await env.DB.prepare('SELECT id, name, enabled FROM apps ORDER BY id').all()
  const platforms = await env.DB.prepare('SELECT id, app_id, platform FROM app_platforms ORDER BY id').all()
  return { apps: apps.results, platforms: platforms.results }
}

describe('delete MoneyBack ops (one-time)', () => {
  it('hides the endpoint from missing, mismatched or short secrets', async () => {
    for (const [incoming, configured] of [[undefined, secret], [secret + 'wrong', secret],
      ['short', 'short'], [secret, null], [undefined, null]] as const) {
      expect((await ops(incoming, configured)).status).toBe(404)
    }
    expect((await appRows()).apps).toHaveLength(2)
  })

  it('deletes MoneyBack once, keeps FlClash Windows enabled and refuses replay', async () => {
    const first = await ops(secret)
    expect(first.status).toBe(200)
    const report = first.json<any>()
    expect(report.consumed).toBe(true)
    expect(report.verified).toBe(true)
    expect(report.after.apps).toEqual([{ id: 'app_1', name: 'FlClash Windows', enabled: true }])
    expect(report.after.platforms).toEqual([{ id: 'plt_2', appId: 'app_1', platform: 'windows' }])
    expect(report.after.revision).toBe(8)

    const rows = await appRows()
    expect(rows.apps).toEqual([{ id: 'app_1', name: 'FlClash Windows', enabled: 1 }])
    expect(rows.platforms).toEqual([{ id: 'plt_2', app_id: 'app_1', platform: 'windows' }])
    const order = await env.DB.prepare(
      "SELECT value FROM system_settings WHERE key = 'apps_entity_order'",
    ).first<{ value: string }>()
    expect(JSON.parse(order!.value)).toEqual({ apps: ['app_1'], platforms: ['plt_2'] })

    const replay = await ops(secret)
    expect(replay.status).toBe(409)
    expect(replay.json<any>().error.code).toBe('OPS_ALREADY_CONSUMED')
    expect((await appRows()).apps).toHaveLength(1)
  })

  it('refuses when the production shape does not match and stays retryable', async () => {
    await env.DB.prepare("UPDATE apps SET name = 'Other' WHERE id = 'app_2'").run()
    const refused = await ops(secret)
    expect(refused.status).toBe(409)
    expect(refused.json<any>().error.code).toBe('OPS_PRECONDITION_FAILED')
    expect((await appRows()).apps).toHaveLength(2)
    const marker = await env.DB.prepare(
      'SELECT value FROM system_settings WHERE key = ?',
    ).bind(consumedKey).first()
    expect(marker).toBeNull()

    await env.DB.prepare("UPDATE apps SET name = 'MoneyBack' WHERE id = 'app_2'").run()
    expect((await ops(secret)).status).toBe(200)
    expect((await appRows()).apps).toHaveLength(1)
  })
})
