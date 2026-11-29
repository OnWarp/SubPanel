import { beforeEach, expect, it, vi } from 'vitest'
import { createSubscription, disableExpiredSubscriptions, updateSubscription } from '../../../worker/delivery/service'
import { readDelivery, writeDelivery } from '../../../worker/delivery/repository'
import { createShare, readShareMeta } from '../../../worker/shares/service'
import type { DataEnv } from '../../../worker/db/module-switch'

vi.mock('../../../worker/db/module-switch', async importOriginal => ({ ...await importOriginal<object>(), isModuleReady: async () => false }))
vi.mock('../../../worker/accounts/repository', () => ({ readAccounts: async () => ({ users: [{ id: 'usr_1', enabled: true, deletedAt: null }, { id: 'usr_2', enabled: true, deletedAt: null }] }) }))
vi.mock('../../../worker/catalog/repository', () => ({ readCatalog: async () => ({ revision: 1, groups: [], nodes: [] }) }))
let env: DataEnv
beforeEach(() => {
  const values = new Map<string, string>()
  env = {
    DATA: {
      get: async (key: string) => values.get(key) ?? null,
      put: async (key: string, value: string) => { values.set(key, value) },
      delete: async (key: string) => { values.delete(key) },
      list: async ({ prefix = '' } = {}) => ({ keys: [...values.keys()].filter(key => key.startsWith(prefix)).map(name => ({ name })), list_complete: true }),
    } as unknown as KVNamespace,
    DB: {} as D1Database,
  }
})
it('retains and disables at exact expiry and restores after extension and enable', async () => {
  const now = Date.now()
  const created = await createSubscription(env, { userId: 'usr_1', name: 'Expiry', groupIds: [], expiresAt: now + 10000 })
  await disableExpiredSubscriptions(env, new Date(now + 10000).toISOString())
  const snapshot = await readDelivery(env)
  expect(snapshot.subscriptions).toHaveLength(1)
  expect(snapshot.subscriptions[0].enabled).toBe(false)
  await updateSubscription(env, created.subscription.id, { expiresAt: now + 86400000, enabled: true }, { actorRole: 'admin' })
  expect((await readDelivery(env)).subscriptions).toMatchObject([{
    id: created.subscription.id, enabled: true, expiresAt: now + 86400000,
  }])
})

it('uses existing share storage and guards for temporary links and preserves other shares', async () => {
  const now = new Date()
  const subscription = await createSubscription(env, { userId: 'usr_1', name: 'Sharing', groupIds: [] })
  const expiresAt = new Date(now.getTime() + 3600000).toISOString()
  const temporary = await createShare(env, 'usr_1', { subscriptionId: subscription.subscription.id, expiresAt }, now)
  const existing = await createShare(env, 'usr_1', { subscriptionId: subscription.subscription.id }, now)
  expect(temporary.share.expiresAt).toBe(expiresAt)
  await expect(readShareMeta(env, temporary.token, null, null, now)).resolves.toBeDefined()
  await expect(readShareMeta(env, temporary.token, null, null, new Date(expiresAt))).rejects.toMatchObject({ code: 'SHARE_NOT_FOUND' })
  await expect(readShareMeta(env, existing.token, null, null, new Date(expiresAt))).resolves.toBeDefined()
  const snapshot = await readDelivery(env)
  await writeDelivery(env, { ...snapshot, subscriptions: [{ ...subscription.subscription, userId: 'usr_2' }] })
  await expect(readShareMeta(env, existing.token, null, null, now)).rejects.toMatchObject({ code: 'SHARE_NOT_FOUND' })
})
