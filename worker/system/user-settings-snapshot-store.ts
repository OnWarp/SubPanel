import type { UserSettingsDocument } from '../../shared/user-settings-registry.js'

/**
 * Append-only snapshot store for the unified user-side settings document
 * (plan §5 回滚快照). This module only builds statements and reads rows; the
 * write paths in user-settings.ts / user-navigation.ts / home-shortcuts.ts add
 * the insert to their existing atomic batch.
 */
export const USER_SETTINGS_SNAPSHOTS_TABLE = 'user_settings_snapshots'

export const snapshotSources = ['user-settings', 'user-navigation', 'home-shortcuts'] as const
export type SnapshotSource = typeof snapshotSources[number]

export type UserSettingsSnapshotRow = {
  id: number
  revision: number
  source: SnapshotSource
  document_json: string
  created_at: string
  created_by: string
}

export function missingSnapshotTable(cause: unknown): boolean {
  const message = cause instanceof Error ? cause.message : String(cause)
  return new RegExp(`no such table: (?:main\\.)?${USER_SETTINGS_SNAPSHOTS_TABLE}\\b`, 'u').test(message)
}

/**
 * Append one snapshot row. Call inside the same db.batch as the write it records.
 * `guard` is an optional EXISTS subquery (with binds) that must hold for the row
 * to be inserted — pass the just-written revision row so a lost optimistic-lock
 * race cannot leave a snapshot behind for a save that did not commit.
 */
export function snapshotStatement(
  db: D1Database,
  document: UserSettingsDocument,
  source: SnapshotSource,
  actor: string,
  now: string,
  guard?: { where: string; binds: unknown[] },
) {
  const columns = '(revision, source, document_json, created_at, created_by)'
  const head = [document.revision, source, JSON.stringify(document), now, actor]
  if (!guard) {
    return db.prepare(`INSERT INTO ${USER_SETTINGS_SNAPSHOTS_TABLE} ${columns} VALUES (?, ?, ?, ?, ?)`).bind(...head)
  }
  return db.prepare(
    `INSERT INTO ${USER_SETTINGS_SNAPSHOTS_TABLE} ${columns} SELECT ?, ?, ?, ?, ? WHERE EXISTS (${guard.where})`,
  ).bind(...head, ...guard.binds)
}

export async function listSnapshots(db: D1Database, limit = 50): Promise<UserSettingsSnapshotRow[]> {
  try {
    const listed = await db.prepare(`
      SELECT id, revision, source, document_json, created_at, created_by
      FROM ${USER_SETTINGS_SNAPSHOTS_TABLE}
      ORDER BY id DESC
      LIMIT ?
    `).bind(limit).all<UserSettingsSnapshotRow>()
    return listed.results
  } catch (cause) {
    if (missingSnapshotTable(cause)) return []
    throw cause
  }
}

export async function readSnapshot(db: D1Database, id: number): Promise<UserSettingsSnapshotRow | null> {
  try {
    return await db.prepare(`
      SELECT id, revision, source, document_json, created_at, created_by
      FROM ${USER_SETTINGS_SNAPSHOTS_TABLE}
      WHERE id = ?
    `).bind(id).first<UserSettingsSnapshotRow>()
  } catch (cause) {
    if (missingSnapshotTable(cause)) return null
    throw cause
  }
}

/** Parse a stored document; anything but a schemaVersion-1 document counts as missing. */
export function parseSnapshotDocument(row: UserSettingsSnapshotRow): UserSettingsDocument | null {
  try {
    const parsed = JSON.parse(row.document_json) as Partial<UserSettingsDocument>
    if (parsed && parsed.schemaVersion === 1 && typeof parsed.revision === 'number' && parsed.fields && typeof parsed.fields === 'object') {
      return parsed as UserSettingsDocument
    }
  } catch {
    // Corrupt snapshot payload: treat as missing rather than blocking reads.
  }
  return null
}
