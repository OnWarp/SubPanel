import { batch, type AppDatabase } from '../db/db.js'
import {
  APPS_SETTING_KEYS,
  countRows,
  deleteSettings,
  readSettingMap,
  upsertSettingStatement,
} from '../db/module-switch.js'
import { convertApps, type AppPlatformRow, type AppRow } from '../migration/apps.js'
import { appsSnapshotSchema, emptyAppsSnapshot, type AppsSnapshot } from './schema.js'

export type AppsCounts = {
  apps: number
  platforms: number
}

type AppSql = {
  id: string
  name: string
  description: string
  enabled: number
  sort_order: number
  created_at: string
  updated_at: string
}

type PlatformSql = {
  id: string
  app_id: string
  platform: 'android' | 'ios' | 'windows' | 'macos' | 'linux'
  download_url: string
  documentation_url: string | null
  sort_order: number
  created_at: string
  updated_at: string
}

const APPS_META_KEYS = [
  APPS_SETTING_KEYS.schemaVersion,
  APPS_SETTING_KEYS.revision,
  APPS_SETTING_KEYS.updatedAt,
  APPS_SETTING_KEYS.nextAppId,
  APPS_SETTING_KEYS.nextPlatformId,
  APPS_SETTING_KEYS.entityOrder,
] as const

function corrupt(): never {
  throw new Error('Apps snapshot is corrupt')
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) corrupt()
  return value
}

function orderExactly<T extends { id: string }>(rows: T[], order: string[]): T[] {
  const byId = new Map(rows.map((row) => [row.id, row]))
  if (order.length !== rows.length || order.some((id) => !byId.has(id))) corrupt()
  return order.map((id) => byId.get(id)!)
}

export async function clearAppsStorage(db: AppDatabase): Promise<void> {
  await batch(db, [
    db.prepare('DELETE FROM app_platforms'),
    db.prepare('DELETE FROM apps'),
  ])
  await deleteSettings(db, APPS_META_KEYS)
}

export async function appsCounts(db: AppDatabase): Promise<AppsCounts> {
  const [apps, platforms] = await Promise.all([
    countRows(db, 'apps'),
    countRows(db, 'app_platforms'),
  ])
  return { apps, platforms }
}

export async function readAppsFromD1(db: AppDatabase): Promise<AppsSnapshot> {
  try {
    const [apps, platforms, settings] = await Promise.all([
      db.prepare('SELECT * FROM apps').all<AppSql>(),
      db.prepare('SELECT * FROM app_platforms').all<PlatformSql>(),
      readSettingMap(db, APPS_META_KEYS),
    ])
    const appRows = apps.results
    const platformRows = platforms.results
    const revision = settings.get(APPS_SETTING_KEYS.revision)
    if (revision === undefined && appRows.length === 0 && platformRows.length === 0) return emptyAppsSnapshot()

    const updatedAt = settings.get(APPS_SETTING_KEYS.updatedAt)
    const nextAppId = settings.get(APPS_SETTING_KEYS.nextAppId)
    const nextPlatformId = settings.get(APPS_SETTING_KEYS.nextPlatformId)
    const storedOrder = settings.get(APPS_SETTING_KEYS.entityOrder)
    if (
      typeof revision !== 'number' ||
      typeof updatedAt !== 'string' ||
      typeof nextAppId !== 'number' ||
      typeof nextPlatformId !== 'number' ||
      storedOrder === null ||
      typeof storedOrder !== 'object' ||
      Array.isArray(storedOrder)
    ) corrupt()

    const order = storedOrder as { apps?: unknown, platforms?: unknown }
    const snapshot = {
      schemaVersion: 1 as const,
      revision,
      updatedAt,
      nextAppId,
      nextPlatformId,
      apps: orderExactly(appRows, asStringArray(order.apps)).map((row) => ({
        id: row.id,
        name: row.name,
        description: row.description,
        enabled: row.enabled === 1,
        sortOrder: row.sort_order,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      })),
      platforms: orderExactly(platformRows, asStringArray(order.platforms)).map((row) => {
        const platform: Record<string, unknown> = {
          id: row.id,
          appId: row.app_id,
          platform: row.platform,
          downloadUrl: row.download_url,
          sortOrder: row.sort_order,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        }
        if (row.documentation_url) platform.documentationUrl = row.documentation_url
        return platform
      }),
    }
    return appsSnapshotSchema.parse(snapshot)
  } catch (error) {
    if (error instanceof Error && error.message === 'Apps snapshot is corrupt') throw error
    throw new Error('Apps snapshot is corrupt')
  }
}

function appInsert(db: AppDatabase, row: AppRow): D1PreparedStatement {
  return db.prepare(
    `INSERT INTO apps (
      id, name, description, enabled, sort_order, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    row.id,
    row.name,
    row.description,
    row.enabled,
    row.sort_order,
    row.created_at,
    row.updated_at,
  )
}

function platformInsert(db: AppDatabase, row: AppPlatformRow): D1PreparedStatement {
  return db.prepare(
    `INSERT INTO app_platforms (
      id, app_id, platform, download_url, documentation_url, sort_order, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    row.id,
    row.app_id,
    row.platform,
    row.download_url,
    row.documentation_url,
    row.sort_order,
    row.created_at,
    row.updated_at,
  )
}

export async function persistAppsSnapshot(db: AppDatabase, snapshot: AppsSnapshot,
  before: D1PreparedStatement[] = [], expectedRevision?: number,
): Promise<void> {
  const converted = convertApps(snapshot)
  const guard = expectedRevision === undefined ? [] : [db.prepare(`INSERT INTO system_settings(key,value,updated_at)
    SELECT 'apps_write_conflict',NULL,'' WHERE COALESCE(
      (SELECT CAST(value AS INTEGER) FROM system_settings WHERE key=?), 0) <> ?`)
    .bind(APPS_SETTING_KEYS.revision, expectedRevision)]
  const statements: D1PreparedStatement[] = [
    ...guard, ...before,
    db.prepare('DELETE FROM app_platforms'),
    db.prepare('DELETE FROM apps'),
    ...converted.rows.apps.map((row) => appInsert(db, row)),
    ...converted.rows.app_platforms.map((row) => platformInsert(db, row)),
    upsertSettingStatement(db, APPS_SETTING_KEYS.schemaVersion, snapshot.schemaVersion, snapshot.updatedAt),
    upsertSettingStatement(db, APPS_SETTING_KEYS.revision, snapshot.revision, snapshot.updatedAt),
    upsertSettingStatement(db, APPS_SETTING_KEYS.updatedAt, snapshot.updatedAt, snapshot.updatedAt),
    upsertSettingStatement(db, APPS_SETTING_KEYS.nextAppId, snapshot.nextAppId, snapshot.updatedAt),
    upsertSettingStatement(db, APPS_SETTING_KEYS.nextPlatformId, snapshot.nextPlatformId, snapshot.updatedAt),
    upsertSettingStatement(db, APPS_SETTING_KEYS.entityOrder, {
      apps: snapshot.apps.map((app) => app.id),
      platforms: snapshot.platforms.map((platform) => platform.id),
    }, snapshot.updatedAt),
  ]
  await batch(db, statements)
}
