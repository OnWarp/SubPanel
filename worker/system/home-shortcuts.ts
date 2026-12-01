import type { Context } from 'hono'
import { z } from 'zod'
import {
  defaultHomeShortcuts, filterVisibleShortcuts, homeShortcutIconNames, type HomeShortcutItem, validateHomeShortcutItems,
} from '../../shared/home-shortcuts.js'
import type { HomeShortcutDestinationId, HomeShortcutIconName } from '../../shared/home-shortcuts.js'
import { auditStatement } from '../admin/audit.js'
import type { AppEnv } from '../app-env.js'
import { getShowAppDownloads } from '../db/settings-repository.js'
import { apiError } from '../platform/api-error.js'
import { readJson } from '../platform/http.js'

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

const inputSchema = z.object({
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

async function getCapabilities(db: D1Database) {
  const downloads = await getShowAppDownloads(db).catch(() => null)
  // Knowledge access is per-user; admin view always shows it as available
  return { downloads, knowledge: true }
}

function toAdminItem(item: HomeShortcutItem, destinationMap: Record<HomeShortcutDestinationId, { label: string; icon: HomeShortcutIconName }>) {
  if (item.type === 'internal') {
    const dest = destinationMap[item.target as HomeShortcutDestinationId]
    return {
      ...item,
      label: item.label ?? dest.label,
      icon: dest.icon,
      destinationLabel: dest.label,
    }
  }
  return {
    ...item,
    icon: item.icon ?? 'external-link',
    destinationLabel: null,
  }
}

async function adminView(db: D1Database, config: Awaited<ReturnType<typeof readConfiguration>>) {
  const capabilities = await getCapabilities(db)
  const destinationMap: Record<HomeShortcutDestinationId, { label: string; icon: HomeShortcutIconName }> = {
    subscriptions: { label: '订阅', icon: 'rss' },
    nodes: { label: '节点', icon: 'network' },
    notices: { label: '公告', icon: 'bell' },
    tickets: { label: '工单', icon: 'life-buoy' },
    knowledge: { label: '知识库', icon: 'book-open' },
    downloads: { label: '下载', icon: 'download' },
  }
  const defaultItems = defaultHomeShortcuts.map(item => toAdminItem(item, destinationMap))
  const items = (config.items as HomeShortcutItem[] ?? []).map(item => toAdminItem(item, destinationMap))
  return { ...config, defaultItems, items, modules: capabilities }
}

export async function getAdminHomeShortcuts(c: Context<AppEnv>) {
  return c.json(await adminView(c.env.DB, await readConfiguration(c.env.DB)))
}

export async function getUserHomeShortcuts(c: Context<AppEnv>) {
  const config = await readConfiguration(c.env.DB)
  const items = (config.items as HomeShortcutItem[] ?? [])
  const userId = c.get('principal').id
  // Knowledge access is per-user. Check if user has knowledge.read permission.
  const knowledge = await c.env.DB.prepare(
    `SELECT 1 FROM user_permissions WHERE user_id = ? AND permission_key = 'knowledge.read' AND effect = 'allow'`
  ).bind(userId).first()
  const downloads = await getShowAppDownloads(c.env.DB).catch(() => true)
  const capabilities = { downloads, knowledge: !!knowledge }
  const visible = filterVisibleShortcuts(items, capabilities)
  return c.json({ ...config, items: visible })
}

export async function putAdminHomeShortcuts(c: Context<AppEnv>) {
  const { expectedRevision, items } = await readJson(c, inputSchema, 400)

  if (!validateHomeShortcutItems(items)) {
    throw apiError(400, 'VALIDATION_FAILED', '快捷入口配置无效')
  }

  const db = c.env.DB
  const before = await readConfiguration(db)
  const conflict = async () => {
    const current = await adminView(db, await readConfiguration(db))
    return apiError(409, 'SHORTCUTS_CONFLICT', '配置已更新或需要新版管理界面', { currentRevision: current.revision, current })
  }
  if (before.revision !== expectedRevision || before.schemaVersion !== schemaVersion) {
    throw await conflict()
  }

  const actor = c.get('principal').id
  const now = new Date().toISOString()
  const revision = expectedRevision + 1
  const json = JSON.stringify(items)
  const write = expectedRevision === 0
    ? db.prepare(`INSERT INTO home_shortcuts_settings (key, schema_version, items_json, revision, updated_at, updated_by)
         VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(key) DO NOTHING`).bind(key, schemaVersion, json, revision, now, actor)
    : db.prepare(`UPDATE home_shortcuts_settings SET items_json = ?, revision = ?, updated_at = ?, updated_by = ?
         WHERE key = ? AND revision = ? AND schema_version = ?`).bind(json, revision, now, actor, key, expectedRevision, schemaVersion)

  const [result] = await db.batch([
    write,
    auditStatement(db, actor, 'put.system.home-shortcuts', 'system', key, {
      before: { items: before.items, revision: before.revision }, after: { items, revision },
    }, now, true),
  ])
  if (result.meta.changes !== 1) throw await conflict()
  return c.json(await adminView(db, { schemaVersion, revision, items }))
}