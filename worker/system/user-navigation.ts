import type { Context } from 'hono'
import { z } from 'zod'
import {
  defaultUserMobileNavigation, isValidUserMobileNavigation, readUserMobileNavigation,
} from '../../shared/user-mobile-navigation.js'
import { auditStatement } from '../admin/audit.js'
import type { AppEnv } from '../app-env.js'
import { getShowAppDownloads } from '../db/settings-repository.js'
import { apiError } from '../platform/api-error.js'
import { readJson } from '../platform/http.js'

const key = 'user_mobile_navigation'
const schemaVersion = 1
const defaults = { schemaVersion, revision: 0, items: defaultUserMobileNavigation }
const inputSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  items: z.custom<readonly string[]>(isValidUserMobileNavigation, '请选择 2–5 个不同的有效入口，并将“我的”放在末位'),
}).strict()

function parseItems(json: string): unknown {
  try {
    return JSON.parse(json)
  } catch {
    return null
  }
}

async function readConfiguration(db: D1Database) {
  try {
    const row = await db.prepare(
      'SELECT schema_version, revision, items_json FROM user_navigation_settings WHERE key = ?',
    ).bind(key).first<{ schema_version: number; revision: number; items_json: string }>()
    return row ? { schemaVersion: row.schema_version, revision: row.revision, items: parseItems(row.items_json) } : defaults
  } catch (cause) {
    if (cause instanceof Error && /no such table: (?:main\.)?user_navigation_settings\b/u.test(cause.message)) return defaults
    throw cause
  }
}

async function adminView(db: D1Database, config: Awaited<ReturnType<typeof readConfiguration>>) {
  // Knowledge access is per-user. Downloads also have a site-wide switch.
  const downloads = await getShowAppDownloads(db).catch(() => null)
  return { ...config, defaultItems: defaultUserMobileNavigation, modules: { knowledge: true, downloads } }
}

export async function getAdminUserNavigation(c: Context<AppEnv>) {
  return c.json(await adminView(c.env.DB, await readConfiguration(c.env.DB)))
}

export async function getUserNavigation(c: Context<AppEnv>) {
  const config = await readConfiguration(c.env.DB)
  const items = readUserMobileNavigation(config.items)
  return c.json({ ...config, items: isValidUserMobileNavigation(items) ? items : defaultUserMobileNavigation })
}

export async function putAdminUserNavigation(c: Context<AppEnv>) {
  const { expectedRevision, items } = await readJson(c, inputSchema, 400)
  const db = c.env.DB
  const before = await readConfiguration(db)
  const conflict = async () => {
    const current = await adminView(db, await readConfiguration(db))
    return apiError(409, 'NAVIGATION_CONFLICT', '配置已更新或需要新版管理界面', { currentRevision: current.revision, current })
  }
  if (before.revision !== expectedRevision || before.schemaVersion !== schemaVersion || !isValidUserMobileNavigation(before.items)) {
    throw await conflict()
  }

  const actor = c.get('principal').id
  const now = new Date().toISOString()
  const revision = expectedRevision + 1
  const json = JSON.stringify(items)
  const write = expectedRevision === 0
    ? db.prepare(`INSERT INTO user_navigation_settings (key, schema_version, items_json, revision, updated_at, updated_by)
         VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(key) DO NOTHING`).bind(key, schemaVersion, json, revision, now, actor)
    : db.prepare(`UPDATE user_navigation_settings SET items_json = ?, revision = ?, updated_at = ?, updated_by = ?
         WHERE key = ? AND revision = ? AND schema_version = ?`).bind(json, revision, now, actor, key, expectedRevision, schemaVersion)

  const [result] = await db.batch([
    write,
    auditStatement(db, actor, 'put.system.user-navigation', 'system', key, {
      before: { items: before.items, revision: before.revision }, after: { items, revision },
    }, now, true),
  ])
  if (result.meta.changes !== 1) throw await conflict()
  return c.json(await adminView(db, { schemaVersion, revision, items }))
}
