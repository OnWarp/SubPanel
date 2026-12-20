import type { AppDatabase } from '../db/db.js'
import { queryFirst } from '../db/db.js'
import type { ClientAppFields, ClientAppRecord } from './schema.js'

type ClientAppRow = {
  id: string
  name: string
  platform: string
  url: string
  description: string
  icon_url: string | null
  sort_order: number
  enabled: number
  created_at: string
  updated_at: string
}

const SELECT = `SELECT id, name, platform, url, description, icon_url, sort_order, enabled, created_at, updated_at
  FROM client_apps`

const ORDER = 'ORDER BY sort_order ASC, name ASC, id ASC'

const toRecord = (row: ClientAppRow): ClientAppRecord => ({
  id: row.id,
  name: row.name,
  platform: row.platform as ClientAppRecord['platform'],
  url: row.url,
  description: row.description,
  iconUrl: row.icon_url,
  sortOrder: row.sort_order,
  enabled: row.enabled === 1,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

export async function listClientApps(db: AppDatabase, options: { enabledOnly?: boolean } = {}): Promise<ClientAppRecord[]> {
  const where = options.enabledOnly ? ' WHERE enabled = 1' : ''
  const listed = await db.prepare(`${SELECT}${where} ${ORDER}`).all<ClientAppRow>()
  return listed.results.map(toRecord)
}

export async function getClientApp(db: AppDatabase, id: string): Promise<ClientAppRecord | null> {
  const row = await queryFirst<ClientAppRow>(db.prepare(`${SELECT} WHERE id = ?`).bind(id))
  return row ? toRecord(row) : null
}

async function nextNumber(db: AppDatabase): Promise<number> {
  const row = await queryFirst<{ highest: number | null }>(
    db.prepare(`SELECT MAX(CAST(substr(id, 5) AS INTEGER)) AS highest FROM client_apps`),
  )
  return (row?.highest ?? 0) + 1
}

export async function nextClientAppSortOrder(db: AppDatabase): Promise<number> {
  const row = await queryFirst<{ highest: number | null }>(
    db.prepare('SELECT MAX(sort_order) AS highest FROM client_apps'),
  )
  return (row?.highest ?? -1) + 1
}

export async function insertClientApp(
  db: AppDatabase,
  fields: ClientAppFields,
  now: string,
): Promise<string> {
  const id = `cli_${await nextNumber(db)}`
  await db.prepare(`INSERT INTO client_apps
      (id, name, platform, url, description, icon_url, sort_order, enabled, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(id, fields.name, fields.platform, fields.url, fields.description, fields.iconUrl,
      fields.sortOrder, fields.enabled ? 1 : 0, now, now)
    .run()
  return id
}

export async function updateClientAppRow(
  db: AppDatabase,
  id: string,
  fields: ClientAppFields,
  now: string,
): Promise<boolean> {
  const result = await db.prepare(`UPDATE client_apps SET name = ?, platform = ?, url = ?, description = ?,
      icon_url = ?, sort_order = ?, enabled = ?, updated_at = ?
    WHERE id = ?`)
    .bind(fields.name, fields.platform, fields.url, fields.description, fields.iconUrl,
      fields.sortOrder, fields.enabled ? 1 : 0, now, id)
    .run()
  return (result.meta.changes ?? 0) === 1
}

export async function setClientAppEnabledRow(db: AppDatabase, id: string, enabled: boolean, now: string): Promise<boolean> {
  const result = await db.prepare('UPDATE client_apps SET enabled = ?, updated_at = ? WHERE id = ?')
    .bind(enabled ? 1 : 0, now, id)
    .run()
  return (result.meta.changes ?? 0) === 1
}

export async function deleteClientAppRow(db: AppDatabase, id: string): Promise<boolean> {
  const result = await db.prepare('DELETE FROM client_apps WHERE id = ?').bind(id).run()
  return (result.meta.changes ?? 0) === 1
}

export async function reorderClientAppRows(db: AppDatabase, ids: readonly string[], now: string): Promise<void> {
  if (ids.length === 0) return
  await db.batch(ids.map((id, index) => db
    .prepare('UPDATE client_apps SET sort_order = ?, updated_at = ? WHERE id = ?')
    .bind(index, now, id)))
}

export async function clearClientAppStorage(db: AppDatabase): Promise<void> {
  // Migration 0074 is recent enough that older fixture schemas lack the table.
  const listed = await db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'client_apps'",
  ).all<{ name: string }>()
  if (listed.results.length === 0) return
  await db.prepare('DELETE FROM client_apps').run()
}
