import { apiError } from '../platform/api-error.js'
import type { AppDatabase } from '../db/db.js'
import {
  deleteClientAppRow,
  getClientApp,
  insertClientApp,
  listClientApps,
  nextClientAppSortOrder,
  reorderClientAppRows,
  setClientAppEnabledRow,
  updateClientAppRow,
} from './repository.js'
import {
  cleanOptionalIcon,
  cleanOptionalText,
  type ClientAppFields,
  type ClientAppRecord,
  type ClientAppWrite,
} from './schema.js'

export class ClientAppsError extends Error {
  readonly code: 'CLIENT_APP_NOT_FOUND' | 'CLIENT_APP_ORDER_MISMATCH'

  constructor(code: ClientAppsError['code']) {
    super(code)
    this.name = 'ClientAppsError'
    this.code = code
  }
}

function requireApp(app: ClientAppRecord | null): ClientAppRecord {
  if (!app) throw new ClientAppsError('CLIENT_APP_NOT_FOUND')
  return app
}

/** Normalizes the optional text fields; a blank icon clears it. */
function toFields(input: ClientAppWrite, sortOrder: number): ClientAppFields {
  return {
    name: input.name,
    platform: input.platform,
    url: input.url,
    description: cleanOptionalText(input.description),
    iconUrl: cleanOptionalIcon(input.iconUrl),
    sortOrder,
    enabled: input.enabled ?? true,
  }
}

/**
 * Reads the install links. `enabledOnly` is what the user side sees: disabled
 * links are filtered in SQL so they never reach the response at all.
 */
export async function readClientApps(db: AppDatabase, options: { enabledOnly?: boolean } = {}): Promise<ClientAppRecord[]> {
  return listClientApps(db, options)
}

/** Reordering must name every stored link exactly once, so the order stays complete. */
async function requireCompleteOrder(db: AppDatabase, ids: readonly string[]): Promise<void> {
  const existing = await listClientApps(db)
  const known = new Set(existing.map(app => app.id))
  if (known.size !== ids.length || ids.some(id => !known.has(id))) {
    throw new ClientAppsError('CLIENT_APP_ORDER_MISMATCH')
  }
}

export async function createClientApp(
  db: AppDatabase,
  input: ClientAppWrite,
  now = new Date().toISOString(),
): Promise<ClientAppRecord> {
  const fields = toFields(input, input.sortOrder ?? await nextClientAppSortOrder(db))
  const id = await insertClientApp(db, fields, now)
  return requireApp(await getClientApp(db, id))
}

export async function updateClientApp(
  db: AppDatabase,
  id: string,
  input: ClientAppWrite,
  now = new Date().toISOString(),
): Promise<ClientAppRecord> {
  const current = requireApp(await getClientApp(db, id))
  const changed = await updateClientAppRow(db, id, toFields(input, input.sortOrder ?? current.sortOrder), now)
  if (!changed) throw new ClientAppsError('CLIENT_APP_NOT_FOUND')
  return requireApp(await getClientApp(db, id))
}

export async function setClientAppEnabled(
  db: AppDatabase,
  id: string,
  enabled: boolean,
  now = new Date().toISOString(),
): Promise<ClientAppRecord> {
  requireApp(await getClientApp(db, id))
  const changed = await setClientAppEnabledRow(db, id, enabled, now)
  if (!changed) throw new ClientAppsError('CLIENT_APP_NOT_FOUND')
  return requireApp(await getClientApp(db, id))
}

/**
 * Deletes a link. `statements` lets the caller add the approval consumption and
 * the audit row to the same atomic batch, so a failed guard deletes nothing.
 */
export async function deleteClientApp(
  db: AppDatabase,
  id: string,
  statements: () => D1PreparedStatement[] = () => [],
): Promise<void> {
  requireApp(await getClientApp(db, id))
  const prefix = statements()
  if (prefix.length === 0) {
    const deleted = await deleteClientAppRow(db, id)
    if (!deleted) throw new ClientAppsError('CLIENT_APP_NOT_FOUND')
    return
  }
  const results = await db.batch<{ changes: number }>([
    ...prefix,
    db.prepare('DELETE FROM client_apps WHERE id = ?').bind(id),
  ])
  if ((results[results.length - 1]?.meta?.changes ?? 0) !== 1) throw new ClientAppsError('CLIENT_APP_NOT_FOUND')
}

export async function reorderClientApps(
  db: AppDatabase,
  ids: readonly string[],
  now = new Date().toISOString(),
): Promise<ClientAppRecord[]> {
  await requireCompleteOrder(db, ids)
  await reorderClientAppRows(db, ids, now)
  return listClientApps(db)
}

/** Maps a service error onto the API envelope used by both routes and actions. */
export function raiseClientAppsError(error: unknown): never {
  if (error instanceof ClientAppsError) {
    if (error.code === 'CLIENT_APP_NOT_FOUND') throw apiError(404, error.code, '客户端不存在')
    throw apiError(409, error.code, '客户端顺序已变化，请重新读取')
  }
  throw error
}
