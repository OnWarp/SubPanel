import type { Source } from './schema.js'
import type { DataEnv } from '../db/module-switch.js'
import { decodeSettingJson, getSetting } from '../db/settings-repository.js'
import { emitNotification } from '../notifications/core/service.js'

// Source freshness alerts. The monitor only reads catalog state already stored
// by sync and cron. It never probes a remote subscription URL. Delivery goes
// through the notification center, whose consumer already backs off and caps
// attempts. A failed emit is remembered here so the same tick cannot tight-loop.

export const SOURCE_FRESHNESS_SETTING_KEY = 'source_freshness_alerts'
export const SOURCE_ALERT_EVENT = 'source.freshness'
/** Alert once consecutiveFailures reaches this. Cron stops auto-refresh at 8. */
export const FAILURE_ALERT_THRESHOLD = 3
export const STALE_FLOOR_MS = 30 * 60 * 1000
export const ALERT_COOLDOWN_MS = 6 * 60 * 60 * 1000
const SEND_BACKOFF_BASE_MS = 60_000
const SEND_FAILURE_CAP = 12

const PROBLEM_LABEL = {
  stale: '同步超期',
  consecutive_failures: '连续同步失败',
  node_drop: '节点数骤降',
} as const

export type SourceAlertProblem = keyof typeof PROBLEM_LABEL

export type SourceAlertNotice = {
  sourceId: string
  sourceName: string
  problem: SourceAlertProblem
  phase: 'alert' | 'recovered'
  detail: string
  occurredAt: string
}

export type SourceAlertNotifier = (notice: SourceAlertNotice) => Promise<void>

type Slot = {
  active: boolean
  lastAlertAt: string | null
  sendFailures: number
  nextSendAt: string | null
}

type AlertState = {
  schemaVersion: 1
  sources: Record<string, Partial<Record<SourceAlertProblem, Slot>>>
}

const EMPTY_SLOT = (): Slot => ({ active: false, lastAlertAt: null, sendFailures: 0, nextSendAt: null })

let notifierOverride: SourceAlertNotifier | null = null

export function setSourceAlertNotifier(next: SourceAlertNotifier | null): void {
  notifierOverride = next
}

export function staleThresholdMs(refreshIntervalMinutes: number): number {
  return Math.max(2 * refreshIntervalMinutes * 60_000, STALE_FLOOR_MS)
}

export function liveSourceNodeCount(
  nodes: readonly { sourceIds: readonly string[]; missingSince?: string }[],
  sourceId: string,
): number {
  let count = 0
  for (const node of nodes) {
    if (node.missingSince === undefined && node.sourceIds.includes(sourceId)) count += 1
  }
  return count
}

function isStale(source: Source, now: string): boolean {
  if (source.type !== 'remote' || !source.enabled || !source.refreshIntervalMinutes) return false
  const threshold = staleThresholdMs(source.refreshIntervalMinutes)
  const nowMs = Date.parse(now)
  const anchor = source.lastSuccessAt ?? source.createdAt
  return Number.isFinite(nowMs) && Number.isFinite(Date.parse(anchor)) && nowMs - Date.parse(anchor) > threshold
}

function emptyState(): AlertState {
  return { schemaVersion: 1, sources: {} }
}

function peek(state: AlertState, sourceId: string, problem: SourceAlertProblem): Slot {
  return state.sources[sourceId]?.[problem] ?? EMPTY_SLOT()
}

function putSlot(state: AlertState, sourceId: string, problem: SourceAlertProblem, slot: Slot): void {
  const bucket = state.sources[sourceId] ?? {}
  bucket[problem] = slot
  state.sources[sourceId] = bucket
}

async function readState(db: D1Database): Promise<AlertState> {
  const raw = await getSetting(db, SOURCE_FRESHNESS_SETTING_KEY)
  if (raw === null) return emptyState()
  try {
    const parsed = decodeSettingJson(raw) as Partial<AlertState>
    if (parsed?.schemaVersion !== 1 || !parsed.sources || typeof parsed.sources !== 'object') return emptyState()
    return { schemaVersion: 1, sources: parsed.sources }
  } catch {
    return emptyState()
  }
}

function notifierFor(env: DataEnv): SourceAlertNotifier {
  return notifierOverride ?? ((notice) => deliverSourceAlert(env, notice))
}

async function ensureSourceAlertReady(db: D1Database, now: string): Promise<void> {
  await db.prepare(`INSERT OR IGNORE INTO notification_templates
    (id, event_id, channel_id, locale, version, subject, body, variables, updated_at)
    VALUES (?, ?, '*', 'zh-CN', 1, ?, ?, ?, ?)`)
    .bind(
      'tpl_source_freshness_main_zh_v1',
      SOURCE_ALERT_EVENT,
      '来源告警 · {{sourceName}}',
      '来源「{{sourceName}}」（{{sourceId}}）{{problem}}\n{{detail}}',
      '["time","sourceId","sourceName","problem","detail"]',
      now,
    ).run()
  for (const channelId of ['email', 'telegram']) {
    await db.prepare(`INSERT OR IGNORE INTO notification_policies
      (event_id, channel_id, mode, priority, updated_at) VALUES (?, ?, 'required', 'required', ?)`)
      .bind(SOURCE_ALERT_EVENT, channelId, now).run()
  }
}

async function deliverSourceAlert(env: DataEnv, notice: SourceAlertNotice): Promise<void> {
  await ensureSourceAlertReady(env.DB, notice.occurredAt)
  const problem = notice.phase === 'recovered' ? '已恢复' : PROBLEM_LABEL[notice.problem]
  await emitNotification(env as unknown as Env, {
    eventKey: SOURCE_ALERT_EVENT,
    idempotencyKey: `${SOURCE_ALERT_EVENT}:${notice.sourceId}:${notice.problem}:${notice.phase}:${notice.occurredAt}`,
    occurredAt: Date.parse(notice.occurredAt),
    payload: {
      sourceId: notice.sourceId,
      sourceName: notice.sourceName,
      problem,
      detail: notice.detail,
    },
    recipients: [{ type: 'admins' }],
  })
}

function blocked(slot: Slot, now: string, cooldown: boolean): boolean {
  const nowMs = Date.parse(now)
  if (slot.nextSendAt && Date.parse(slot.nextSendAt) > nowMs) return true
  return cooldown && slot.active && slot.lastAlertAt !== null && nowMs - Date.parse(slot.lastAlertAt) < ALERT_COOLDOWN_MS
}

function rememberFailure(slot: Slot, now: string): Slot {
  const sendFailures = Math.min(slot.sendFailures + 1, SEND_FAILURE_CAP)
  const delay = Math.min(SEND_BACKOFF_BASE_MS * 2 ** (sendFailures - 1), ALERT_COOLDOWN_MS)
  return { ...slot, sendFailures, nextSendAt: new Date(Date.parse(now) + delay).toISOString() }
}

async function raise(
  state: AlertState,
  notify: SourceAlertNotifier,
  source: Source,
  problem: SourceAlertProblem,
  now: string,
  detail: string,
): Promise<void> {
  const slot = peek(state, source.id, problem)
  if (blocked(slot, now, true)) return
  const notice: SourceAlertNotice = {
    sourceId: source.id,
    sourceName: source.name,
    problem,
    phase: 'alert',
    detail,
    occurredAt: now,
  }
  try {
    await notify(notice)
    putSlot(state, source.id, problem, { active: true, lastAlertAt: now, sendFailures: 0, nextSendAt: null })
  } catch {
    console.warn(JSON.stringify({ event: 'source_freshness_send_failed', sourceId: source.id, problem }))
    putSlot(state, source.id, problem, rememberFailure(slot, now))
  }
}

async function recover(
  state: AlertState,
  notify: SourceAlertNotifier,
  source: Source,
  problem: SourceAlertProblem,
  now: string,
): Promise<void> {
  const slot = peek(state, source.id, problem)
  if (!slot.active || blocked(slot, now, false)) return
  const notice: SourceAlertNotice = {
    sourceId: source.id,
    sourceName: source.name,
    problem,
    phase: 'recovered',
    detail: `此前的${PROBLEM_LABEL[problem]}已解除，可以再次告警`,
    occurredAt: now,
  }
  try {
    await notify(notice)
    putSlot(state, source.id, problem, EMPTY_SLOT())
  } catch {
    console.warn(JSON.stringify({ event: 'source_freshness_send_failed', sourceId: source.id, problem: `${problem}_recovered` }))
    putSlot(state, source.id, problem, rememberFailure(slot, now))
  }
}

function silentClear(state: AlertState, sourceId: string, problem: SourceAlertProblem): void {
  const slot = peek(state, sourceId, problem)
  if (!slot.active && slot.lastAlertAt === null && slot.nextSendAt === null && slot.sendFailures === 0) return
  putSlot(state, sourceId, problem, EMPTY_SLOT())
}

async function editState(
  env: DataEnv,
  edit: (state: AlertState, notify: SourceAlertNotifier) => Promise<void>,
): Promise<void> {
  const db = env.DB
  const before = await readState(db)
  const state = structuredClone(before)
  await edit(state, notifierFor(env))

  // Patch only changed slots against the live JSON. Never retry notification
  // side effects or erase a concurrent sync while pruning removed sources.
  const writes: D1PreparedStatement[] = []
  const now = new Date().toISOString()
  for (const id of new Set([...Object.keys(before.sources), ...Object.keys(state.sources)])) {
    const path = `$.sources.${JSON.stringify(id)}`
    const previous = before.sources[id]
    const current = state.sources[id]
    if (!current) {
      writes.push(db.prepare(`UPDATE system_settings SET value=json_remove(value,?), updated_at=?
        WHERE key=? AND json_extract(value,?) = ?`)
        .bind(path, now, SOURCE_FRESHNESS_SETTING_KEY, path, JSON.stringify(previous)))
      continue
    }
    for (const problem of Object.keys(current) as SourceAlertProblem[]) {
      const old = JSON.stringify(previous?.[problem])
      const next = JSON.stringify(current[problem])
      if (next === old) continue
      const slot = `${path}.${problem}`
      writes.push(db.prepare(`UPDATE system_settings SET value=json_set(value,?,json(?)), updated_at=?
        WHERE key=? AND json_extract(value,?) IS ?`)
        .bind(slot, next, now, SOURCE_FRESHNESS_SETTING_KEY, slot, old ?? null))
    }
  }
  if (writes.length) await db.batch([
    db.prepare('INSERT OR IGNORE INTO system_settings(key,value,updated_at) VALUES (?,?,?)')
      .bind(SOURCE_FRESHNESS_SETTING_KEY, JSON.stringify(emptyState()), now),
    ...writes,
  ])
}

function staleDetail(source: Source): string {
  const minutes = Math.round(staleThresholdMs(source.refreshIntervalMinutes ?? 0) / 60_000)
  if (source.lastSuccessAt) return `上次成功同步 ${source.lastSuccessAt}，已超过 ${minutes} 分钟未成功，请手动同步`
  return `创建于 ${source.createdAt}，从未成功同步，已超过 ${minutes} 分钟，请手动同步`
}

/** Cron tick: enabled remote sources that are overdue or have never succeeded. */
export async function evaluateSourceStaleness(env: DataEnv, sources: readonly Source[], now: string): Promise<void> {
  await editState(env, async (state, notify) => {
    const seen = new Set(sources.map((source) => source.id))
    for (const sourceId of Object.keys(state.sources)) {
      if (!seen.has(sourceId)) delete state.sources[sourceId]
    }
    for (const source of sources) {
      if (source.type !== 'remote' || !source.enabled) {
        silentClear(state, source.id, 'stale')
        continue
      }
      if (isStale(source, now)) await raise(state, notify, source, 'stale', now, staleDetail(source))
      else await recover(state, notify, source, 'stale', now)
    }
  })
}

/** Sync commit: consecutive failures and live-node drops, plus recovery. */
export async function observeSourceSync(
  env: DataEnv,
  input: {
    source: Source
    outcome: 'success' | 'failure'
    now: string
    previousLiveNodes?: number
    nextLiveNodes?: number
  },
): Promise<void> {
  await editState(env, async (state, notify) => {
    const { source, now } = input
    if (input.outcome === 'failure') {
      const failures = source.sync?.consecutiveFailures ?? 0
      if (failures >= FAILURE_ALERT_THRESHOLD) {
        await raise(
          state, notify, source, 'consecutive_failures', now,
          `连续失败 ${failures} 次，请手动重试`,
        )
      }
      return
    }
    await recover(state, notify, source, 'consecutive_failures', now)
    if (!isStale(source, now)) await recover(state, notify, source, 'stale', now)
    const previous = input.previousLiveNodes ?? 0
    const next = input.nextLiveNodes ?? 0
    const dropped = previous > 0 && (next === 0 || next * 2 <= previous)
    if (dropped) {
      await raise(state, notify, source, 'node_drop', now, `同步后节点数从 ${previous} 降到 ${next}`)
    } else {
      await recover(state, notify, source, 'node_drop', now)
    }
  })
}
