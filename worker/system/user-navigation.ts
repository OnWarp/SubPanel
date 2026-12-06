import type { Context } from 'hono'
import { z } from 'zod'
import {
  defaultUserMobileNavigation, isValidUserMobileNavigation, readUserMobileNavigation, userMobileDestinationIds,
} from '../../shared/user-mobile-navigation.js'
import { auditStatement } from '../admin/audit.js'
import type { AppEnv } from '../app-env.js'
import { getShowAppDownloads } from '../db/settings-repository.js'
import { apiError } from '../platform/api-error.js'
import { readUserPageEnabled, readUserSettingsDocument } from './user-settings.js'
import { snapshotStatement } from './user-settings-snapshot-store.js'
import type { ActionContext } from '../admin/actions/registry.js'
import { activePlanGuard, planAudit } from '../plans/admin-runtime.js'

const key = 'user_mobile_navigation'
const schemaVersion = 1
const defaults = { schemaVersion, revision: 0, items: defaultUserMobileNavigation }
const inputError = '请选择 2–5 个不同的有效入口，并将“我的”放在末位'
export const userNavigationInput = z.object({
  expectedRevision: z.number().int().nonnegative(),
  items: z.array(z.enum(userMobileDestinationIds)).refine(isValidUserMobileNavigation, inputError),
}).strict()

export const userNavigationWebInput = userNavigationInput.extend({
  items: z.custom<readonly string[]>(isValidUserMobileNavigation, inputError),
})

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
  const [nodes, subscriptions] = await Promise.all([
    readUserPageEnabled(db, 'user_settings.nodes.page_enabled'),
    readUserPageEnabled(db, 'user_settings.subscriptions.page_enabled'),
  ])
  return { ...config, defaultItems: [...defaultUserMobileNavigation], modules: { knowledge: true, downloads, nodes, subscriptions } }
}

export async function readAdminUserNavigation(db: D1Database) {
  return adminView(db, await readConfiguration(db))
}

export async function getUserNavigation(c: Context<AppEnv>) {
  const config = await readConfiguration(c.env.DB)
  const items = readUserMobileNavigation(config.items)
  return c.json({ ...config, items: isValidUserMobileNavigation(items) ? items : defaultUserMobileNavigation })
}

export async function writeAdminUserNavigation(context: ActionContext, { expectedRevision, items }: z.infer<typeof userNavigationInput>) {
  const db = context.env.DB
  const before = await readConfiguration(db)
  const conflict = async () => {
    const current = await adminView(db, await readConfiguration(db))
    return apiError(409, 'NAVIGATION_CONFLICT', '配置已更新或需要新版管理界面', { currentRevision: current.revision, current })
  }
  if (before.revision !== expectedRevision || before.schemaVersion !== schemaVersion) {
    throw await conflict()
  }

  const actor = context.principal.id
  const now = new Date().toISOString()
  const revision = expectedRevision + 1
  const json = JSON.stringify(items)
  const write = expectedRevision === 0
    ? db.prepare(`INSERT INTO user_navigation_settings (key, schema_version, items_json, revision, updated_at, updated_by)
         VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(key) DO NOTHING`).bind(key, schemaVersion, json, revision, now, actor)
    : db.prepare(`UPDATE user_navigation_settings SET items_json = ?, revision = ?, updated_at = ?, updated_by = ?
         WHERE key = ? AND revision = ? AND schema_version = ?`).bind(json, revision, now, actor, key, expectedRevision, schemaVersion)

  const guard = activePlanGuard(context)
  // plan §5: snapshot the unified document (with the new items) in the same batch.
  const documentBefore = await readUserSettingsDocument(db)
  const snapshotDocument = {
    ...documentBefore,
    fields: {
      ...documentBefore.fields,
      user_mobile_navigation: { value: items, source: 'stored' as const, detail: { revision, schemaVersion, stored: items } },
    },
  }
  const results = await db.batch([
    ...guard,
    write,
    auditStatement(db, actor, 'put.system.user-navigation', 'system', key, {
      before: { items: before.items, revision: before.revision }, after: { items, revision },
      ...planAudit(context),
    }, now, true),
    snapshotStatement(db, snapshotDocument, 'user-navigation', actor, now, {
      where: `SELECT 1 FROM user_navigation_settings WHERE key = ? AND revision = ?`,
      binds: [key, revision],
    }),
  ])
  if (results[guard.length].meta.changes !== 1) throw await conflict()
  return adminView(db, { schemaVersion, revision, items })
}
