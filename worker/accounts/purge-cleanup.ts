import { deleteCompiledArtifacts, readDeliveryKv, writeDeliveryKv } from '../delivery/repository.js'
import {
  deleteShareCompiled,
  deleteShareKv,
  listAllSharesKv,
  removeIndexHashKv,
  subscriptionIndexKey,
  userIndexKey,
} from '../shares/repository.js'

// Delivery may still live in KV while accounts already run on D1; a purge
// has to sweep the KV snapshot too, or the user's subscriptions would stay
// listed there (public delivery still stops, because the owner lookup
// fails, but the records must actually go). The KV-explicit repository
// variants are used on purpose: the dispatching read/write pair follows
// the delivery module flag and would miss the frozen KV snapshot once the
// module runs on D1.
export async function scrubKvDelivery(
  kv: KVNamespace,
  userId: string,
  now: string,
): Promise<Array<{ id: string, tokenHash: string }>> {
  const delivery = await readDeliveryKv(kv).catch(() => null)
  if (!delivery) return []
  const removed = delivery.subscriptions.filter((subscription) => subscription.userId === userId)
  if (removed.length === 0) return []
  await writeDeliveryKv(kv, {
    ...delivery,
    subscriptions: delivery.subscriptions.filter((subscription) => subscription.userId !== userId),
  }, now)
  for (const subscription of removed) await deleteCompiledArtifacts(kv, subscription.tokenHash)
  return removed
}

// Shares live in KV unless the shares module itself runs on D1; a purge has
// to sweep both stores so no share record keeps pointing at a deleted user
// or at one of their subscriptions.
export async function scrubKvShares(
  kv: KVNamespace,
  userId: string,
  subscriptionIds: ReadonlySet<string>,
): Promise<void> {
  const shares = await listAllSharesKv(kv).catch(() => [])
  for (const share of shares) {
    if (share.ownerUserId === userId || (share.subscriptionId !== null && subscriptionIds.has(share.subscriptionId))) {
      // Same cleanup removeShare performs (record, both indexes, compiled
      // artifacts), spelled out with the KV-explicit variants so it also
      // reaches KV-era records after the shares module moved to D1.
      await deleteShareKv(kv, share.tokenHash).catch(() => undefined)
      await removeIndexHashKv(kv, userIndexKey(share.ownerUserId), share.tokenHash).catch(() => undefined)
      if (share.subscriptionId) await removeIndexHashKv(kv, subscriptionIndexKey(share.subscriptionId), share.tokenHash).catch(() => undefined)
      await deleteShareCompiled(kv, share.tokenHash).catch(() => undefined)
    }
  }
}

export async function completeMcpPurgeCleanup(kv: KVNamespace, userId: string, now: string) {
  const delivery = await readDeliveryKv(kv)
  const removed = delivery.subscriptions.filter(subscription => subscription.userId === userId)
  const subscriptionIds = new Set(removed.map(subscription => subscription.id))
  for (const share of await listAllSharesKv(kv)) {
    if (share.ownerUserId !== userId && (share.subscriptionId === null || !subscriptionIds.has(share.subscriptionId))) continue
    await removeIndexHashKv(kv, userIndexKey(share.ownerUserId), share.tokenHash)
    if (share.subscriptionId) await removeIndexHashKv(kv, subscriptionIndexKey(share.subscriptionId), share.tokenHash)
    await deleteShareCompiled(kv, share.tokenHash)
    await deleteShareKv(kv, share.tokenHash)
  }
  if (!removed.length) return
  for (const subscription of removed) await deleteCompiledArtifacts(kv, subscription.tokenHash)
  await writeDeliveryKv(kv, {
    ...delivery,
    subscriptions: delivery.subscriptions.filter(subscription => subscription.userId !== userId),
  }, now)
}
