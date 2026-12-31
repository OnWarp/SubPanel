import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSource, refreshSource } from '../../../worker/catalog/import-service.js'
import { readCatalog, writeCatalog } from '../../../worker/catalog/repository.js'
import type { Source } from '../../../worker/catalog/schema.js'
import { ACCOUNTS_D1_READY_KEY, markModuleReady } from '../../../worker/db/module-switch.js'
import { decodeSettingJson, getSetting } from '../../../worker/db/settings-repository.js'
import { clearAccountsStorage, setUserEmail } from '../../../worker/accounts/d1-repository.js'
import { runCron } from '../../../worker/operations/cron.js'
import {
  ALERT_COOLDOWN_MS,
  FAILURE_ALERT_THRESHOLD,
  SOURCE_FRESHNESS_SETTING_KEY,
  evaluateSourceStaleness,
  observeSourceSync,
  setSourceAlertNotifier,
  type SourceAlertNotice,
} from '../../../worker/catalog/source-freshness.js'
import { enableD1Modules, resetData, setupAdmin } from './helpers.js'

const T0 = '2026-12-16T00:00:00.000Z'

function remote(overrides: Partial<Source> = {}): Source {
  return {
    id: 'src_22',
    name: 'qianlink',
    type: 'remote',
    enabled: true,
    keepOnFailure: true,
    refreshIntervalMinutes: 60,
    warnings: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: T0,
    lastSuccessAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  } as Source
}

function plus(iso: string, ms: number): string {
  return new Date(Date.parse(iso) + ms).toISOString()
}

describe('source freshness alerts', () => {
  const notices: SourceAlertNotice[] = []

  beforeEach(async () => {
    notices.length = 0
    await resetData()
    await enableD1Modules()
    // Alert slots live in system_settings, which resetData (KV only) does not clear.
    await env.DB.prepare('DELETE FROM system_settings WHERE key = ?').bind(SOURCE_FRESHNESS_SETTING_KEY).run()
    setSourceAlertNotifier(async (notice) => { notices.push(notice) })
  })

  it('D1 regression preserves a second sync committed during notification', async () => {
    const drop = (id: string) => observeSourceSync(env, {
      source: remote({ id }), outcome: 'success', previousLiveNodes: 3, nextLiveNodes: 0, now: T0,
    })
    setSourceAlertNotifier(async () => {
      setSourceAlertNotifier(async () => {})
      await drop('src_2')
    })
    await drop('src_1')
    const state = JSON.parse((await getSetting(env.DB, SOURCE_FRESHNESS_SETTING_KEY))!)
    expect(Object.keys(state.sources).sort()).toEqual(['src_1', 'src_2'])
  })

  afterEach(() => {
    setSourceAlertNotifier(null)
  })

  it('alerts when an enabled remote source is past the stale threshold and not inside the cooldown', async () => {
    const freshEnough = remote({ lastSuccessAt: plus(T0, -30 * 60_000) })
    await evaluateSourceStaleness(env, [freshEnough], T0)
    expect(notices).toHaveLength(0)

    const onThreshold = remote({ lastSuccessAt: plus(T0, -2 * 60 * 60_000) })
    await evaluateSourceStaleness(env, [onThreshold], T0)
    expect(notices).toHaveLength(0)

    const stale = remote({ lastSuccessAt: plus(T0, -2 * 60 * 60_000 - 1) })
    await evaluateSourceStaleness(env, [stale], T0)
    expect(notices).toEqual([expect.objectContaining({ sourceId: 'src_22', problem: 'stale', phase: 'alert' })])

    await evaluateSourceStaleness(env, [stale], plus(T0, ALERT_COOLDOWN_MS - 1))
    expect(notices).toHaveLength(1)

    await evaluateSourceStaleness(env, [stale], plus(T0, ALERT_COOLDOWN_MS + 1))
    expect(notices).toHaveLength(2)
    expect(notices[1].phase).toBe('alert')
  })

  it('uses the 30 minute floor for a 15 minute refresh interval', async () => {
    const source = remote({ refreshIntervalMinutes: 15, lastSuccessAt: plus(T0, -20 * 60_000) })
    await evaluateSourceStaleness(env, [source], T0)
    expect(notices).toHaveLength(0)
    source.lastSuccessAt = plus(T0, -30 * 60_000 - 1)
    await evaluateSourceStaleness(env, [source], T0)
    expect(notices).toHaveLength(1)
  })

  it('alerts a remote source that has never succeeded once creation is past the threshold', async () => {
    const young = remote({ lastSuccessAt: undefined, createdAt: plus(T0, -2 * 60 * 60_000) })
    await evaluateSourceStaleness(env, [young], T0)
    expect(notices).toHaveLength(0)
    const never = remote({ lastSuccessAt: undefined, createdAt: plus(T0, -2 * 60 * 60_000 - 1) })
    await evaluateSourceStaleness(env, [never], T0)
    expect(notices.map((notice) => notice.detail).join(' ')).toContain('从未成功同步')
  })

  it('does not alert a disabled source and can alert again after it is re-enabled', async () => {
    const stale = remote({ lastSuccessAt: plus(T0, -5 * 60 * 60_000) })
    await evaluateSourceStaleness(env, [stale], T0)
    expect(notices).toHaveLength(1)
    await evaluateSourceStaleness(env, [{ ...stale, enabled: false }], plus(T0, 60_000))
    expect(notices).toHaveLength(1)
    await evaluateSourceStaleness(env, [stale], plus(T0, 120_000))
    expect(notices).toHaveLength(2)
  })

  it('sends recovery when the source is fresh again and then allows a new alert inside the old cooldown', async () => {
    const stale = remote({ lastSuccessAt: plus(T0, -5 * 60 * 60_000) })
    await evaluateSourceStaleness(env, [stale], T0)
    const recoveredAt = plus(T0, 60_000)
    await evaluateSourceStaleness(env, [remote({ lastSuccessAt: recoveredAt })], recoveredAt)
    expect(notices.map((notice) => notice.phase)).toEqual(['alert', 'recovered'])
    const again = plus(T0, 120_000)
    await evaluateSourceStaleness(env, [remote({ lastSuccessAt: plus(again, -5 * 60 * 60_000) })], again)
    expect(notices.filter((notice) => notice.phase === 'alert')).toHaveLength(2)
  })

  it('alerts consecutive failures at the threshold, stays quiet during cooldown, and alerts again after recovery', async () => {
    const failing = (count: number) => remote({ sync: { consecutiveFailures: count } })
    await observeSourceSync(env, { source: failing(FAILURE_ALERT_THRESHOLD - 1), outcome: 'failure', now: T0 })
    expect(notices).toHaveLength(0)
    await observeSourceSync(env, { source: failing(FAILURE_ALERT_THRESHOLD), outcome: 'failure', now: T0 })
    expect(notices).toEqual([expect.objectContaining({ problem: 'consecutive_failures', phase: 'alert' })])
    expect(notices[0].detail).toBe(`连续失败 ${FAILURE_ALERT_THRESHOLD} 次，请手动重试`)
    await observeSourceSync(env, { source: failing(FAILURE_ALERT_THRESHOLD + 1), outcome: 'failure', now: plus(T0, 60_000) })
    expect(notices).toHaveLength(1)
    await observeSourceSync(env, {
      source: failing(0), outcome: 'success', now: plus(T0, 120_000), previousLiveNodes: 4, nextLiveNodes: 4,
    })
    expect(notices.map((notice) => notice.phase)).toEqual(['alert', 'recovered'])
    await observeSourceSync(env, { source: failing(FAILURE_ALERT_THRESHOLD), outcome: 'failure', now: plus(T0, 180_000) })
    expect(notices.filter((notice) => notice.phase === 'alert')).toHaveLength(2)
  })

  it('alerts a live-node drop of at least half or down to zero, then again after the count stabilises', async () => {
    await observeSourceSync(env, {
      source: remote(), outcome: 'success', now: T0, previousLiveNodes: 10, nextLiveNodes: 6,
    })
    expect(notices).toHaveLength(0)
    await observeSourceSync(env, {
      source: remote(), outcome: 'success', now: T0, previousLiveNodes: 10, nextLiveNodes: 5,
    })
    expect(notices).toEqual([expect.objectContaining({ problem: 'node_drop', phase: 'alert', detail: '同步后节点数从 10 降到 5' })])
    await observeSourceSync(env, {
      source: remote(), outcome: 'success', now: plus(T0, 60_000), previousLiveNodes: 5, nextLiveNodes: 5,
    })
    expect(notices.map((notice) => notice.phase)).toEqual(['alert', 'recovered'])
    await observeSourceSync(env, {
      source: remote(), outcome: 'success', now: plus(T0, 120_000), previousLiveNodes: 5, nextLiveNodes: 0,
    })
    expect(notices.filter((notice) => notice.phase === 'alert')).toHaveLength(2)
    await observeSourceSync(env, {
      source: remote(), outcome: 'success', now: plus(T0, 180_000), previousLiveNodes: 0, nextLiveNodes: 3,
    })
    expect(notices.filter((notice) => notice.phase === 'alert')).toHaveLength(2)
  })

  it('backs off a failed send and does not retry inside the same evaluation', async () => {
    let attempts = 0
    setSourceAlertNotifier(async () => {
      attempts += 1
      throw new Error('telegram down')
    })
    const stale = remote({ lastSuccessAt: plus(T0, -5 * 60 * 60_000) })
    await evaluateSourceStaleness(env, [stale], T0)
    await evaluateSourceStaleness(env, [stale], plus(T0, 1_000))
    expect(attempts).toBe(1)
    await evaluateSourceStaleness(env, [stale], plus(T0, 60_000))
    expect(attempts).toBe(2)
    const stored = decodeSettingJson(await getSetting(env.DB, SOURCE_FRESHNESS_SETTING_KEY) ?? 'null') as {
      sources: Record<string, { stale?: { sendFailures: number } }>
    }
    expect(stored.sources.src_22.stale?.sendFailures).toBe(2)
  })

  it('hooks cron staleness without fetching a source that is not due', async () => {
    const line = `ss://${btoa('aes-128-gcm:password')}@stale.example.com:8388#Stale`
    await createSource(env, {
      type: 'remote', name: 'Stale feed', url: 'https://stale.example/source', headers: {},
      refreshIntervalMinutes: 60, deferSync: true,
    }, { now: T0 })
    const catalog = await readCatalog(env)
    await writeCatalog(env, {
      ...catalog,
      sources: catalog.sources.map((source) => ({
        ...source,
        lastAttemptAt: T0,
        lastSuccessAt: '2026-01-01T00:00:00.000Z',
      })),
    }, T0)
    const fetcher = vi.fn(async () => new Response(line))
    const status = await runCron(env, { now: plus(T0, 10 * 60_000), fetcher })
    expect(status.status).toBe('idle')
    expect(fetcher).not.toHaveBeenCalled()
    expect(notices).toEqual([expect.objectContaining({ problem: 'stale', phase: 'alert' })])
  })

  it('hooks refresh failure and a live-node drop through the sync path', async () => {
    const line = (host: string, name: string) => `ss://${btoa('aes-128-gcm:password')}@${host}:8388#${name}`
    const many = ['a', 'b', 'c', 'd'].map((id) => line(`${id}.example.com`, id.toUpperCase())).join('\n')
    const created = await createSource(env, {
      type: 'remote', name: 'Drop feed', url: 'https://drop.example/source', headers: {}, refreshIntervalMinutes: 15,
    }, { now: T0, fetcher: async () => new Response(many) })
    expect(created.success).toBe(true)
    const sourceId = created.source.id
    const failing = vi.fn(async () => { throw new Error('remote down') })
    for (let attempt = 0; attempt < FAILURE_ALERT_THRESHOLD; attempt += 1) {
      const result = await refreshSource(env, sourceId, { now: plus(T0, (attempt + 1) * 60_000), fetcher: failing })
      expect(result.success).toBe(false)
    }
    expect(notices.filter((notice) => notice.problem === 'consecutive_failures' && notice.phase === 'alert')).toHaveLength(1)

    const shrunk = await refreshSource(env, sourceId, {
      now: plus(T0, 10 * 60_000),
      fetcher: async () => new Response(line('a.example.com', 'A')),
    })
    expect(shrunk.success).toBe(true)
    expect(notices.some((notice) => notice.problem === 'consecutive_failures' && notice.phase === 'recovered')).toBe(true)
    expect(notices.some((notice) => notice.problem === 'node_drop' && notice.phase === 'alert')).toBe(true)
  })

  it('delivers a stale alert through the notification center and does not emit again during cooldown', async () => {
    await clearAccountsStorage(env.DB)
    await markModuleReady(env.DB, ACCOUNTS_D1_READY_KEY, '1970-01-01T00:00:00.000Z')
    await setupAdmin()
    await setUserEmail(env.DB, 'usr_1', { email: 'admin@example.test', emailNormalized: 'admin@example.test', emailVerifiedAt: T0 }, T0)
    await env.DB.prepare("UPDATE notification_channels SET enabled=1 WHERE id='email'").run()
    setSourceAlertNotifier(null)
    const stale = remote({ lastSuccessAt: plus(T0, -5 * 60 * 60_000) })
    await evaluateSourceStaleness(env, [stale], T0)
    const first = await env.DB.prepare(`SELECT event_key, payload FROM notification_events`).all<{ event_key: string; payload: string }>()
    expect(first.results).toHaveLength(1)
    expect(first.results[0].event_key).toBe('source.freshness')
    expect(first.results[0].payload).toContain('同步超期')
    expect(first.results[0].payload).not.toContain('https://')
    const queued = await env.DB.prepare(`SELECT channel_id, status FROM notification_deliveries`).all<{ channel_id: string; status: string }>()
    expect(queued.results).toEqual([{ channel_id: 'email', status: 'queued' }])
    await evaluateSourceStaleness(env, [stale], plus(T0, 60_000))
    const count = await env.DB.prepare('SELECT count(*) AS n FROM notification_events').first<number>('n')
    expect(count).toBe(1)
  })
})
