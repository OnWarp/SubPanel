import { subscriptionNotFound } from '../delivery/user-access.js'
import { EntitlementNotFound, EntitlementResolver, readPlanUser } from './entitlements.js'

export async function resolveForApi(db: D1Database, user: NonNullable<Awaited<ReturnType<typeof readPlanUser>>>,
  instanceId: string | null, now: number, includePlanSnapshots = false, includeProviderNodes = true) {
  try {
    return await new EntitlementResolver(db).resolve(user, instanceId, now, includePlanSnapshots, includeProviderNodes)
  } catch (error) {
    if (error instanceof EntitlementNotFound) throw subscriptionNotFound()
    throw error
  }
}
