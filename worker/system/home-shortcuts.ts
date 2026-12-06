import type { Context } from 'hono'
import { z } from 'zod'
import {
  defaultHomeShortcuts, filterVisibleShortcuts, homeShortcutIconNames, validateHomeShortcutItems,
} from '../../shared/home-shortcuts.js'
import { hasEffectivePermission } from '../accounts/permissions.js'
import { auditStatement } from '../admin/audit.js'
import type { AppEnv } from '../app-env.js'
import { getShowAppDownloads } from '../db/settings-repository.js'
import { apiError } from '../platform/api-error.js'
import { readUserPageEnabled, readUserSettingsDocument } from './user-settings.js'
import { snapshotStatement } from './user-settings-snapshot-store.js'
import type { ActionContext } from '../admin/actions/registry.js'
import { activePlanGuard, planAudit } from '../plans/admin-runtime.js'

const key = 'home_shortcuts'
const schemaVersion = 1
const defaults = { schemaVersion, revision: 0, items: defaultHomeShortcuts }
const maxItems = 6

const itemSchema = z.object({
  id: z.string().min(1).max(64),
  type: z.enum(['internal', 'external']),
  enabled: z.boolean(),
  target: z.string(),
  label: z.string().max(32).optional(),
  icon: z.enum(homeShortcutIconNames).optional(),
}).strict()

export const homeShortcutsInput = z.object({
  expectedRevision: z.number().int().nonnegative(),
  items: z.array(itemSchema).max(maxItems),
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
      'SELECT schema_version, revision, items_json FROM home_shortcuts_settings WHERE key = ?',
    ).bind(key).first<{ schema_version: number; revision: number; items_json: string }>()
    return row ? { schemaVersion: row.schema_version, revision: row.revision, items: parseItems(row.items_json) } : defaults
  } catch (cause) {
    if (cause instanceof Error && /no such table: (?:main\.)?home_shortcuts_settings\b/u.test(cause.message)) return defaults
    throw cause
  }
}

async function adminView(db: D1Database, config: Awaited<ReturnType<typeof readConfiguration>>) {
  const [nodes, subscriptions] = await Promise.all([
    readUserPageEnabled(db, 'user_settings.nodes.page_enabled'),
    readUserPageEnabled(db, 'user_settings.subscriptions.page_enabled'),
  ])
  return {
    ...config,
    defaultItems: [...defaultHomeShortcuts],
    modules: { downloads: await getShowAppDownloads(db), knowledge: true, nodes, subscriptions },
  }
}

export async function readAdminHomeShortcuts(db: D1Database) {
  return adminView(db, await readConfiguration(db))
}

export async function getUserHomeShortcuts(c: Context<AppEnv>) {
  const config = await readConfiguration(c.env.DB)
  const items = config.items
  const { id, role } = c.get('principal')
  const [knowledge, showDownloads, downloadPermission, nodes, subscriptions] = await Promise.all([
    role === 'admin' || hasEffectivePermission(c.env.DB, id, 'knowledge.read'),
    getShowAppDownloads(c.env.DB),
    role === 'admin' || hasEffectivePermission(c.env.DB, id, 'app.download'),
    readUserPageEnabled(c.env.DB, 'user_settings.nodes.page_enabled'),
    readUserPageEnabled(c.env.DB, 'user_settings.subscriptions.page_enabled'),
  ])
  c.header('Cache-Control', 'private, no-store')
  const visible = config.schemaVersion === schemaVersion && validateHomeShortcutItems(items)
    ? filterVisibleShortcuts(items, { downloads: showDownloads && downloadPermission, knowledge, nodes, subscriptions })
    : []
  return c.json({ schemaVersion: config.schemaVersion, revision: config.revision, items: visible })
}

export async function writeAdminHomeShortcuts(context: ActionContext, { expectedRevision, items }: z.infer<typeof homeShortcutsInput>) {
  if (!validateHomeShortcutItems(items)) {
    throw apiError(400, 'VALIDATION_FAILED', '快捷入口配置无效')
  }
  const db = context.env.DB
  const before = await readConfiguration(db)
  const conflict = async () => {
    const current = await adminView(db, await readConfiguration(db))
    return apiError(409, 'SHORTCUTS_CONFLICT', '配置已更新或需要新版管理界面', { currentRevision: current.revision, current })
  }
  if (before.revision !== expectedRevision || before.schemaVersion !== schemaVersion) {
    throw await conflict()
  }

  const actor = context.principal.id
  const now = new Date().toISOString()
  const revision = expectedRevision + 1
  const json = JSON.stringify(items)
  const write = expectedRevision === 0
    ? db.prepare(`INSERT INTO home_shortcuts_settings (key, schema_version, items_json, revision, updated_at, updated_by)
         VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(key) DO NOTHING`).bind(key, schemaVersion, json, revision, now, actor)
    : db.prepare(`UPDATE home_shortcuts_settings SET items_json = ?, revision = ?, updated_at = ?, updated_by = ?
         WHERE key = ? AND revision = ? AND schema_version = ?`).bind(json, revision, now, actor, key, expectedRevision, schemaVersion)

  const guard = activePlanGuard(context)
  // plan §5: snapshot the unified document (with the new items) in the same batch.
  const documentBefore = await readUserSettingsDocument(db)
  const snapshotDocument = {
    ...documentBefore,
    fields: {
      ...documentBefore.fields,
      home_shortcuts: { value: items, source: 'stored' as const, detail: { revision, schemaVersion, stored: items } },
    },
  }
  const results = await db.batch([
    ...guard,
    write,
    auditStatement(db, actor, 'put.system.home-shortcuts', 'system', key, {
      before: { revision: before.revision }, after: { revision },
      ...planAudit(context),
    }, now, true),
    snapshotStatement(db, snapshotDocument, 'home-shortcuts', actor, now, {
      where: `SELECT 1 FROM home_shortcuts_settings WHERE key = ? AND revision = ?`,
      binds: [key, revision],
    }),
  ])
  if (results[guard.length].meta.changes !== 1) throw await conflict()
  return adminView(db, { schemaVersion, revision, items })
}