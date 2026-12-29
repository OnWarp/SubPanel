import probeSql from '../../../migrations/0084_provider_template_traffic_plans.sql?raw'
import { exports } from 'cloudflare:workers'
import { expect, vi } from 'vitest'
import accountSql from '../../../migrations/0081_provider_accounts.sql?raw'
import poolsSql from '../../../migrations/0082_provider_pools.sql?raw'
import deliverySql from '../../../migrations/0083_provider_delivery.sql?raw'
import type { ProviderLifecycleTransport } from '../../../worker/providers/lifecycle'
import { splitSqlStatements } from './d1'
import { jsonRequest, TEST_ORIGIN, withCookie } from './helpers'

export function installProviderDeliverySchema(db: D1Database) {
  return db.batch([accountSql, poolsSql, deliverySql, probeSql].flatMap(splitSqlStatements).map(sql => db.prepare(sql)))
}

export async function importStaticProviderFixture(admin: string) {
  const call = (path: string, init: RequestInit) => exports.default.fetch(TEST_ORIGIN + path, init)
  const imported = await call('/api/admin/catalog/sources', withCookie(admin, jsonRequest({
    type: 'manual', name: 'Static fixture',
    content: Array.from({ length: 57 }, (_, index) => `ss://${btoa('aes-128-gcm:fixture-static')}@static${index}.example.test:8388#Static-${String(index+1).padStart(2,'0')}`).join('\n'),
  })))
  expect(imported.status).toBe(201)
  const catalog = await call('/api/admin/catalog', withCookie(admin))
  expect(catalog.status).toBe(200)
  const { nodes } = await catalog.json<{ nodes: { id: string; displayName: string }[] }>()
  return nodes.sort((first, second) => first.displayName.localeCompare(second.displayName))
}

const stamp = '2026-12-01T00:00:00.000Z'
export const providerNode = (name: string, password = 'fixture-only') => ({
  id: 'export-1', displayName: name, protocol: 'shadowsocks' as const, server: 'provider.example.test', port: 8388,
  credentials: { method: 'aes-128-gcm', password }, fingerprint: name, sourceIds: [], rawVariants: [],
  extensions: {}, enabled: true, retained: false, order: 0, createdAt: stamp, updatedAt: stamp,
})

export function mockProviderLifecycle() {
  return {
    pause: vi.fn<ProviderLifecycleTransport['pause']>().mockResolvedValue(undefined),
    resume: vi.fn<ProviderLifecycleTransport['resume']>().mockResolvedValue(undefined),
    release: vi.fn<ProviderLifecycleTransport['release']>().mockResolvedValue(undefined),
    migrate: vi.fn<ProviderLifecycleTransport['migrate']>().mockResolvedValue({ networkNumber: 'replacement', nodes: [providerNode('Migrated')] }),
    rotate: vi.fn<ProviderLifecycleTransport['rotate']>().mockResolvedValue([providerNode('Rotated', 'new-test-credential')]),
    nodes: vi.fn<ProviderLifecycleTransport['nodes']>().mockResolvedValue([providerNode('Supplier 01')]),
    usage: vi.fn<ProviderLifecycleTransport['usage']>().mockResolvedValue({ usedBytes: 250, actualCostCents: 17 }),
  } satisfies ProviderLifecycleTransport
}
