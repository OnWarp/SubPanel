import { deleteCompiledArtifacts, readDeliveryKv, writeDeliveryKv } from '../delivery/repository.js'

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

export async function completeMcpPurgeCleanup(kv: KVNamespace, userId: string, now: string) {
  const delivery = await readDeliveryKv(kv)
  const removed = delivery.subscriptions.filter(subscription => subscription.userId === userId)
  if (!removed.length) return
  for (const subscription of removed) await deleteCompiledArtifacts(kv, subscription.tokenHash)
  await writeDeliveryKv(kv, {
    ...delivery,
    subscriptions: delivery.subscriptions.filter(subscription => subscription.userId !== userId),
  }, now)
}
