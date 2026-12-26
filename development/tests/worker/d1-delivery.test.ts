import { readAccounts } from '../../../worker/accounts/repository'
import { userAnchorStatements } from '../../../worker/db/ensure-users'
import { createToken } from '../../../worker/delivery/service'
import { assignPlan } from '../../../worker/plans/service'
import { env, exports } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { writeCatalog } from '../../../worker/catalog/repository'
import type { CatalogSnapshot } from '../../../worker/catalog/schema'
import { clearAppsStorage } from '../../../worker/apps/d1-repository'
import { clearCatalogStorage } from '../../../worker/catalog/d1-repository'
import { renderEntitledSubscription } from '../../../worker/delivery/compiler'
import { clearDeliveryStorage } from '../../../worker/delivery/d1-repository'
import { readDelivery, writeDelivery } from '../../../worker/delivery/repository'
import type { DeliverySnapshot } from '../../../worker/delivery/schema'
import {
  APPS_D1_READY_KEY,
  CATALOG_D1_READY_KEY,
  DELIVERY_D1_READY_KEY,
  deleteSettings,
  markModuleReady,
} from '../../../worker/db/module-switch'
import { runModuleImport } from '../../../worker/migration/run'
import { CLIENT_IDS } from '../../../worker/renderers/index'
import { applyBackfillMigration, applyDeliveryMetadataFixture, applyMigrations, installP5Schema } from './d1'
import { createDeliveryFixturePlan, jsonRequest, login, resetData, setupAdmin, TEST_ORIGIN, withCookie } from './helpers'

const NOW = '2026-07-23T00:00:00.000Z'
const LATER = '2026-07-23T01:00:00.000Z'
const COMPILE_NOW = '2026-07-23T02:00:00.000Z'
const USER_ID = 'usr_1'
const ENCRYPTED = {
  version: 1 as const,
  algorithm: 'AES-GCM' as const,
  iv: 'A'.repeat(16),
  ciphertext: 'B'.repeat(32),
}
const HASH_SUB_1 = 'A'.repeat(43)
const HASH_SUB_2 = 'B'.repeat(43)

function catalogFixture(): CatalogSnapshot {
  return {
    schemaVersion: 2,
    revision: 3,
    updatedAt: NOW,
    nextSourceId: 2,
    nextNodeId: 2,
    sources: [
      {
        id: 'src_1',
        name: 'Manual',
        type: 'manual',
        enabled: true,
        encryptedContent: ENCRYPTED,
        warnings: [],
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
    nodes: [
      {
        id: 'node_1',
        protocol: 'shadowsocks',
        displayName: 'Demo',
        server: 'ss.example.com',
        port: 8388,
        credentials: { method: 'aes-128-gcm', password: 'password' },
        extensions: {},
        fingerprint: 'fp-node-1',
        sourceIds: ['src_1'],
        rawVariants: [{ sourceId: 'src_1', format: 'uri-list', raw: 'ss://fixture', extensions: {} }],
        enabled: true,
        retained: false,
        order: 1,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
  }
}

function deliveryFixture(): DeliverySnapshot {
  return {
    schemaVersion: 1,
    revision: 4,
    updatedAt: NOW,
    nextSubscriptionId: 3,
    subscriptions: [
      {
        id: 'sub_2',
        userId: USER_ID,
        name: '停用',
        nodeIds: [],
        tokenHash: HASH_SUB_2,
        tokenPrefix: 'tokpre02',
        encryptedToken: ENCRYPTED,
        enabled: false,
        defaultClient: 'singbox',
        revision: 1,
        startsAt: null,
        expiresAt: null,
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        id: 'sub_1',
        userId: USER_ID,
        name: '主订阅',
        nodeIds: ['node_1'],
        tokenHash: HASH_SUB_1,
        tokenPrefix: 'tokpre01',
        encryptedToken: ENCRYPTED,
        enabled: true,
        defaultClient: 'mihomo',
        revision: 2,
        startsAt: 1_700_000_000_000,
        expiresAt: 1_800_000_000_000,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
  }
}

beforeEach(async () => {
  await resetData()
  await applyMigrations()
  await applyDeliveryMetadataFixture()
  await clearDeliveryStorage(env.DB)
  await clearCatalogStorage(env.DB)
  await clearAppsStorage(env.DB)
  await env.DB.prepare('DELETE FROM system_settings WHERE key IN (?, ?, ?, ?)').bind(
    CATALOG_D1_READY_KEY,
    APPS_D1_READY_KEY,
    DELIVERY_D1_READY_KEY,
    ).run()
})

it('preserves subscription and node order through a D1 snapshot update', async () => {
  await setupAdmin()
  await markModuleReady(env.DB, CATALOG_D1_READY_KEY, NOW)
  await writeCatalog(env, { ...catalogFixture(), revision: 0 }, NOW)
  await markModuleReady(env.DB, DELIVERY_D1_READY_KEY, NOW)
  const saved = await writeDelivery(env, { ...deliveryFixture(), revision: 0 }, NOW)
  expect(await readDelivery(env)).toEqual(saved)
  expect(saved.subscriptions.map(({ id }) => id)).toEqual(['sub_2', 'sub_1'])
  expect(saved.subscriptions.find(({ id }) => id === 'sub_1')?.nodeIds).toEqual(['node_1'])
  const updated = await writeDelivery(env, {
    ...saved,
    subscriptions: saved.subscriptions.map((item) => item.id === 'sub_1' ? { ...item, name: '改名' } : item),
  }, LATER)
  expect(updated.revision).toBe(saved.revision + 1)
  expect(await readDelivery(env)).toEqual(updated)
})

describe('subscription compile on D1 matches KV', () => {
  it('compiles every client to the same artifact after delivery and catalog move to D1', async () => {
    await setupAdmin()
    await writeCatalog(env, catalogFixture(), NOW)
    await runModuleImport(env, 'catalog', LATER)
    const fixture = deliveryFixture()
    const enabledFixture = fixture.subscriptions.find((item) => item.id === 'sub_1')!
    const plan = await createDeliveryFixturePlan(enabledFixture.nodeIds)
    await applyBackfillMigration(env.DB)
    await installP5Schema(env.DB)
    const { users } = await readAccounts(env)
    await env.DB.batch(userAnchorStatements(env.DB, users, [USER_ID]))
    const grant = await assignPlan(env, USER_ID, plan.id, {
      durationMode: 'permanent', startsAt: Date.parse(NOW),
    }, USER_ID, Date.parse(NOW))
    const credential = await createToken(env.DATA, grant.token!)
    const saved = await writeDelivery(env, {
      ...fixture,
      subscriptions: fixture.subscriptions.map(subscription => subscription.id === enabledFixture.id
        ? { ...subscription, ...credential }
        : subscription),
    }, NOW)
    await deleteSettings(env.DB, [CATALOG_D1_READY_KEY])
    const enabled = saved.subscriptions.find((item) => item.id === 'sub_1')
    expect(enabled?.enabled).toBe(true)
    const kvArtifacts = await Promise.all(CLIENT_IDS.map(client => renderEntitledSubscription(env, enabled!, client, COMPILE_NOW)))
    expect(kvArtifacts.map((artifact) => artifact.client)).toEqual([...CLIENT_IDS])
    expect(kvArtifacts.every((artifact) => artifact.outputNodes === 1 && artifact.body.length > 0)).toBe(true)

    await markModuleReady(env.DB, CATALOG_D1_READY_KEY, LATER)
    await markModuleReady(env.DB, DELIVERY_D1_READY_KEY, LATER)
    const { revision } = await readDelivery(env)
    await writeDelivery(env, { ...saved, revision }, LATER)
    const fromD1 = (await readDelivery(env)).subscriptions.find((item) => item.id === 'sub_1')
    expect(fromD1).toEqual(enabled)
    const d1Artifacts = await Promise.all(CLIENT_IDS.map(client => renderEntitledSubscription(env, fromD1!, client, COMPILE_NOW)))
    expect(d1Artifacts).toEqual(kvArtifacts)
  })
})

it('returns 404 to an administrator for each retired module import', async () => {
  await setupAdmin()
  const admin = await login()
  for (const module of ['catalog', 'apps', 'delivery']) {
    const response = await exports.default.fetch(
      `${TEST_ORIGIN}/api/admin/migration/run`,
      jsonRequest({ module }, withCookie(admin)),
    )
    expect(response.status).toBe(404)
    expect(await response.json()).toMatchObject({ error: { code: 'NOT_FOUND' } })
  }
})
