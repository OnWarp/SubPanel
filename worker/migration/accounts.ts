import { accountsUseD1 } from '../accounts/repository.js'
import { persistAccountsSnapshot } from '../accounts/d1-repository.js'
import { accountsSnapshotSchema, type AccountsSnapshot } from '../accounts/schema.js'
import type { DataEnv } from '../db/module-switch.js'

// Isolated migration/fixture tool: the ONLY writer of whole account
// snapshots (security fix F01). User-reachable routes mutate single user rows
// through worker/accounts/user-mutations.ts; nothing outside this module (and
// the test fixtures that stand in for it) may persist a full snapshot.

export async function writeAccountsSnapshot(
  env: DataEnv,
  snapshot: AccountsSnapshot,
  now = new Date().toISOString(),
): Promise<AccountsSnapshot> {
  const result = accountsSnapshotSchema.safeParse({
    ...snapshot,
    revision: snapshot.revision + 1,
    updatedAt: now,
  })
  if (!result.success) throw new Error('Accounts snapshot validation failed')

  // One backend only: the import flag selects D1, and its absence keeps KV.
  if (await accountsUseD1(env)) await persistAccountsSnapshot(env.DB, result.data)
  else await env.DATA.put('state:accounts', JSON.stringify(result.data))
  return result.data
}
