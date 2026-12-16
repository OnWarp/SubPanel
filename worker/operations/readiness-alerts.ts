import { parseTelegramConfig, resolveTelegramBotToken } from '../notifications/core/telegram-provider.js'
import { telegramChannel } from '../notifications/telegram.js'
import { CRON_PERIOD_MS } from './cron-task-status.js'
import type { readReadiness } from './readiness.js'

type Signal = 'cron' | 'sources' | 'queue'
type AlertSender = (signal: Signal, unhealthy: boolean) => Promise<boolean>
const MAX_ATTEMPTS = 3
const COOLDOWN_MS = 60 * 60_000
const SEND_LEASE_MS = 60_000

export async function checkReadinessAlert(
  db: D1Database, signal: Signal, unhealthy: boolean, now: number, send: AlertSender, sustainMs = 0,
): Promise<void> {
  const value = Number(unhealthy)
  // Previous observations must never replace a newer snapshot.
  await db.prepare(`INSERT INTO readiness_alert_state(signal,unhealthy,observed_at,changed_at)
    VALUES(?,?,?,?) ON CONFLICT(signal) DO UPDATE SET
    unhealthy=excluded.unhealthy, observed_at=excluded.observed_at,
    changed_at=CASE WHEN readiness_alert_state.unhealthy<>excluded.unhealthy THEN excluded.changed_at ELSE readiness_alert_state.changed_at END,
    attempts=CASE WHEN readiness_alert_state.unhealthy<>excluded.unhealthy THEN 0 ELSE readiness_alert_state.attempts END,
    next_attempt_at=CASE WHEN excluded.unhealthy=0 AND readiness_alert_state.unhealthy=1 THEN 0 ELSE readiness_alert_state.next_attempt_at END
    WHERE excluded.observed_at > readiness_alert_state.observed_at`).bind(signal, value, now, now).run()
  const claim = await db.prepare(`UPDATE readiness_alert_state
    SET attempts=attempts+1, lease_until=?, next_attempt_at=? + (? * (1 << attempts))
    WHERE signal=? AND observed_at=? AND unhealthy=? AND unhealthy<>notified_unhealthy
      AND changed_at<=? AND next_attempt_at<=? AND lease_until<=? AND attempts<?
    RETURNING lease_until`).bind(now + SEND_LEASE_MS, now, CRON_PERIOD_MS, signal, now, value,
    now - (unhealthy ? sustainMs : 0), now, now, MAX_ATTEMPTS).first<number>('lease_until')
  if (claim === null) return

  const sent = await send(signal, unhealthy).catch(() => false)
  // Preserve the last delivered level if the observed level changed in flight.
  // The next observation then emits the corresponding recovery if needed.
  await db.prepare(`UPDATE readiness_alert_state SET lease_until=0,
    notified_unhealthy=CASE WHEN ? THEN ? ELSE notified_unhealthy END,
    next_attempt_at=CASE WHEN ? AND unhealthy=? THEN ? ELSE next_attempt_at END
    WHERE signal=? AND lease_until=?`)
    .bind(Number(sent), value, Number(sent), value, now + COOLDOWN_MS, signal, claim).run()
}

export async function alertOnReadiness(env: Env, snapshot: Awaited<ReturnType<typeof readReadiness>>, now: number) {
  const channel = await env.DB.prepare("SELECT config FROM notification_channels WHERE id='telegram' AND enabled=1")
    .first<string>('config')
  if (!channel) return
  const token = resolveTelegramBotToken(env, parseTelegramConfig(JSON.parse(channel)))
  if (!token) return
  const chat = await env.DB.prepare(`SELECT b.chat_id FROM notification_telegram_bindings b
    JOIN users u ON u.id=b.user_id
    WHERE u.role='admin' AND u.enabled=1 AND u.deleted_at IS NULL
    ORDER BY u.id LIMIT 1`).first<string>('chat_id')
  if (!chat || !/^-?\d{1,19}$/u.test(chat)) return

  const telegram = telegramChannel()
  const send: AlertSender = (signal, unhealthy) => telegram.send(token, chat,
    `SubPanel readiness: ${signal} ${unhealthy ? 'degraded' : 'recovered'}`)
  const signals = [
    ['cron', snapshot.cron.status, 'stale', 0],
    ['sources', snapshot.sources.status, 'stale', 0],
    ['queue', snapshot.queue.status, 'backlogged', 2 * CRON_PERIOD_MS],
  ] as const
  await Promise.all(signals.map(([signal, status, failure, sustain]) => status === 'unknown'
    ? undefined : checkReadinessAlert(env.DB, signal, status === failure, now, send, sustain)))
}
