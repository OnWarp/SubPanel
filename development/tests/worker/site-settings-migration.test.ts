import migrationSql from '../../../migrations/0051_site_settings.sql?raw'
import { env, exports } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import { DomainService, invalidateGateCache, putDomainRestrictionEnabled } from '../../../worker/domains/domain-service'
import { SiteUrlService } from '../../../worker/site/urls'
import { applyMigrations, emptyDatabase, splitSqlStatements } from './d1'

const db = env.DB

async function applySiteMigration() {
  await db.batch(splitSqlStatements(migrationSql).map((sql) => db.prepare(sql)))
}

async function legacySnapshot() {
  const [domains, bindings, panel, subscription, legacyKey] = await Promise.all([
    db.prepare('SELECT hostname, verification_status, verified_at IS NOT NULL AS verified, enabled FROM domain_bindings b JOIN domains d ON d.id = b.domain_id ORDER BY b.id').all(),
    db.prepare('SELECT count(*) AS total FROM domain_bindings').first<{ total: number }>(),
    db.prepare('SELECT count(*) AS total FROM panel_domains').first<{ total: number }>(),
    db.prepare('SELECT count(*) AS total FROM subscription_domains').first<{ total: number }>(),
    db.prepare("SELECT value FROM system_settings WHERE key = 'primary_subscription_domain_id'").first<{ value: string }>(),
  ])
  return { domains: domains.results, bindings, panel, subscription, legacyKey }
}

async function migrationCounts() {
  const [settings, migrations] = await Promise.all([
    db.prepare('SELECT count(*) AS total FROM site_settings').first<{ total: number }>(),
    db.prepare('SELECT count(*) AS total FROM site_domain_migrations').first<{ total: number }>(),
  ])
  return { settings, migrations, ...(await legacySnapshot()) }
}

beforeEach(async () => {
  await emptyDatabase(db)
  await applyMigrations(db)
})

it('keeps a path prefix, records unproven domains as pending, and stays idempotent', async () => {
  const pending = await new DomainService(db).create('panel', { hostname: 'pending.example.com' })
  await db.prepare(`INSERT INTO system_settings (key, value, updated_at) VALUES ('share_settings', ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
    .bind(JSON.stringify({ publicBaseUrl: 'http://sub.warp.dpdns.org/prefix/sub' }), '2026-01-01T00:00:00.000Z').run()
  const before = await legacySnapshot()

  await applySiteMigration()
  const once = await migrationCounts()
  await applySiteMigration()
  const twice = await migrationCounts()

  expect(twice.settings).toEqual(once.settings)
  expect(twice.migrations).toEqual(once.migrations)
  expect(twice.domains).toEqual(before.domains)
  expect(twice.bindings).toEqual(before.bindings)
  expect(twice.panel).toEqual(before.panel)
  expect(twice.subscription).toEqual(before.subscription)
  expect(twice.legacyKey).toEqual(before.legacyKey)
  expect(once.settings).toEqual({ total: 1 })

  const settings = await db.prepare('SELECT protocol, base_path, primary_domain_id, subscription_domain_id, version, updated_by FROM site_settings').first()
  expect(settings).toMatchObject({
    protocol: 'http',
    base_path: '/prefix/sub',
    primary_domain_id: 'dom_panel_primary',
    subscription_domain_id: 'dom_sub_primary',
    version: 1,
    updated_by: null,
  })
  const ledger = await db.prepare(
    'SELECT hostname, purpose, status, base_path FROM site_domain_migrations ORDER BY id',
  ).all<{ hostname: string; purpose: string; status: string; base_path: string }>()
  expect(ledger.results).toEqual(expect.arrayContaining([
    { hostname: 'sub.warp.dpdns.org', purpose: 'panel', status: 'migrated', base_path: '' },
    { hostname: 'sub.warp.dpdns.org', purpose: 'subscription', status: 'migrated', base_path: '' },
    { hostname: 'pending.example.com', purpose: 'panel', status: 'pending', base_path: '' },
    { hostname: 'sub.warp.dpdns.org', purpose: 'subscription_base', status: 'migrated', base_path: '/prefix/sub' },
  ]))
  expect(ledger.results.filter((row) => row.hostname === 'pending.example.com')).toHaveLength(1)
  const urls = new SiteUrlService(db)
  expect(await urls.subscriptionUrl(`/s/${'a'.repeat(16)}`)).toBe(`http://sub.warp.dpdns.org/prefix/sub/s/${'a'.repeat(16)}`)
  expect(await urls.panelUrl('/login')).toBe('http://sub.warp.dpdns.org/prefix/sub/login')
  expect(await urls.publicAssetUrl('/logo.png')).toBe('http://sub.warp.dpdns.org/prefix/sub/logo.png')

  await putDomainRestrictionEnabled(db, true)
  invalidateGateCache(db)
  const panel = await exports.default.fetch('https://sub.warp.dpdns.org/login', { headers: { accept: 'text/html' } })
  expect(panel.status).toBe(200)
  const blocked = await exports.default.fetch('https://pending.example.com/login', { headers: { accept: 'text/html' } })
  expect(blocked.status).toBe(404)
  expect(await blocked.json()).toMatchObject({ error: { code: 'DOMAIN_NOT_ALLOWED' } })
  const stillPending = await db.prepare(
    'SELECT enabled, verification_status FROM domain_bindings b JOIN domains d ON d.id = b.domain_id WHERE b.id = ?',
  ).bind(pending.id).first()
  expect(stillPending).toEqual({ enabled: 0, verification_status: 'pending' })
})

it('does not adopt an unproven subscription base or open a new entry', async () => {
  await db.prepare(`INSERT INTO system_settings (key, value, updated_at) VALUES ('share_settings', ?, ?)`)
    .bind(JSON.stringify({ publicBaseUrl: 'https://not-connected.example/old/base' }), '2026-01-01T00:00:00.000Z').run()
  const bindingsBefore = await db.prepare('SELECT count(*) AS total FROM domain_bindings').first()
  await applySiteMigration()
  await applySiteMigration()

  expect(await db.prepare('SELECT protocol, base_path, subscription_domain_id FROM site_settings').first())
    .toMatchObject({ protocol: 'https', base_path: '', subscription_domain_id: 'dom_sub_primary' })
  expect(await db.prepare(
    "SELECT status, base_path, binding_id FROM site_domain_migrations WHERE purpose = 'subscription_base'",
  ).first()).toEqual({ status: 'pending', base_path: '/old/base', binding_id: null })
  expect(await db.prepare('SELECT count(*) AS total FROM domain_bindings').first()).toEqual(bindingsBefore)
  expect(await db.prepare("SELECT count(*) AS total FROM domains WHERE hostname = 'not-connected.example'").first())
    .toEqual({ total: 0 })
  expect(await new SiteUrlService(db).subscriptionUrl('/s/token')).toBe('https://sub.warp.dpdns.org/s/token')
})
