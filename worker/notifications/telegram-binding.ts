import { resolveTelegramBotToken, sendTelegramText, parseTelegramConfig } from './core/telegram-provider.js'

// Telegram binding (P3, plan §10): a user binds their Telegram identity to
// their site account through a short-lived, one-time, unguessable token sent
// to the site Bot as `/start <token>`. Only the SHA-256 hash of the token is
// stored; consumption is a single atomic UPDATE (replay-proof). One Telegram
// identity binds at most one site account and vice versa — conflicts are
// reported explicitly, never silently transferred. Unbinding cancels all
// pending Telegram deliveries of that user.

export const BIND_TOKEN_TTL_MS = 10 * 60_000

export interface TelegramChat {
  id: string
  username?: string
  firstName?: string
}

export async function hashBindToken(token: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}

function newBindToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}

/** Issue a fresh bind token for the user; previously issued unconsumed tokens
 *  of the same user are invalidated. Returns the raw token (shown once). */
export async function issueBindToken(
  db: D1Database,
  userId: string,
  now = Date.now(),
): Promise<{ token: string; expiresAt: number }> {
  await db.prepare('UPDATE notification_telegram_bind_tokens SET consumed_at=? WHERE user_id=? AND consumed_at IS NULL')
    .bind(now, userId).run()
  const token = newBindToken()
  await db.prepare(`INSERT INTO notification_telegram_bind_tokens (token_hash, user_id, expires_at, created_at)
    VALUES (?,?,?,?)`)
    .bind(await hashBindToken(token), userId, now + BIND_TOKEN_TTL_MS, now).run()
  return { token, expiresAt: now + BIND_TOKEN_TTL_MS }
}

export type ConsumeTokenResult =
  | { ok: true; userId: string }
  | { ok: false; reason: 'invalid' | 'expired' | 'used' }

/** Atomically consume a bind token. Exactly one caller wins the UPDATE. */
export async function consumeBindToken(db: D1Database, token: string, now = Date.now()): Promise<ConsumeTokenResult> {
  if (!/^[0-9a-f]{64}$/u.test(token)) return { ok: false, reason: 'invalid' }
  const tokenHash = await hashBindToken(token)
  const consumed = await db.prepare(`UPDATE notification_telegram_bind_tokens SET consumed_at=?
    WHERE token_hash=? AND consumed_at IS NULL AND expires_at>?`)
    .bind(now, tokenHash, now).run()
  if (!consumed.meta.changes) {
    const row = await db.prepare('SELECT expires_at, consumed_at FROM notification_telegram_bind_tokens WHERE token_hash=?')
      .bind(tokenHash).first<{ expires_at: number; consumed_at: number | null }>()
    if (!row) return { ok: false, reason: 'invalid' }
    return { ok: false, reason: row.consumed_at !== null ? 'used' : 'expired' }
  }
  const row = await db.prepare('SELECT user_id FROM notification_telegram_bind_tokens WHERE token_hash=?')
    .bind(tokenHash).first<{ user_id: string }>()
  return row ? { ok: true, userId: row.user_id } : { ok: false, reason: 'invalid' }
}

export type BindResult =
  | { ok: true }
  | { ok: false; reason: 'chat_bound_to_other' | 'user_bound_to_other' }

/** Bind a Telegram chat to a site account with the both-directions one-to-one
 *  invariant. A conflicting bind is refused explicitly. */
export async function bindTelegramChat(
  db: D1Database,
  userId: string,
  chat: TelegramChat,
  now = Date.now(),
): Promise<BindResult> {
  const iso = new Date(now).toISOString()
  const byChat = await db.prepare('SELECT user_id FROM notification_telegram_bindings WHERE chat_id=?')
    .bind(chat.id).first<{ user_id: string }>()
  if (byChat && byChat.user_id !== userId) return { ok: false, reason: 'chat_bound_to_other' }
  const byUser = await db.prepare('SELECT chat_id FROM notification_telegram_bindings WHERE user_id=?')
    .bind(userId).first<{ chat_id: string }>()
  if (byUser && byUser.chat_id !== chat.id) return { ok: false, reason: 'user_bound_to_other' }
  await db.prepare(`INSERT INTO notification_telegram_bindings (user_id, chat_id, username, first_name, bound_at, updated_at)
    VALUES (?,?,?,?,?,?)
    ON CONFLICT(user_id) DO UPDATE SET chat_id=excluded.chat_id, username=excluded.username,
      first_name=excluded.first_name, updated_at=excluded.updated_at`)
    .bind(userId, chat.id, chat.username ?? null, chat.firstName ?? null, iso, iso).run()
  return { ok: true }
}

export async function getTelegramBinding(db: D1Database, userId: string) {
  return db.prepare('SELECT chat_id, username, first_name, bound_at FROM notification_telegram_bindings WHERE user_id=?')
    .bind(userId).first<{ chat_id: string; username: string | null; first_name: string | null; bound_at: string }>()
}

/** Unbind: remove the binding, invalidate outstanding tokens and cancel all
 *  pending Telegram deliveries of the user. Returns the cancelled count. */
export async function unbindTelegram(db: D1Database, userId: string, now = Date.now()): Promise<number> {
  const removed = await db.prepare('DELETE FROM notification_telegram_bindings WHERE user_id=?').bind(userId).run()
  await db.prepare('UPDATE notification_telegram_bind_tokens SET consumed_at=? WHERE user_id=? AND consumed_at IS NULL')
    .bind(now, userId).run()
  const cancelled = await db.prepare(`UPDATE notification_deliveries SET status='cancelled', error='telegram_unbound', updated_at=?
    WHERE channel_id='telegram' AND status IN ('queued','retry_wait','processing')
      AND notification_id IN (SELECT id FROM notifications WHERE recipient_id=?)`)
    .bind(now, userId).run()
  return removed.meta.changes ? cancelled.meta.changes : 0
}

/** Build the `/start` deep link for a freshly issued token when the Bot
 *  username is configured; null otherwise (the raw token still works). */
export async function buildBindUrl(db: D1Database, env: Env, token: string): Promise<string | null> {
  const channel = await db.prepare(`SELECT config FROM notification_channels WHERE id='telegram'`)
    .first<{ config: string }>()
  let config: Record<string, unknown> = {}
  try { config = JSON.parse(channel?.config || '{}') } catch { config = {} }
  void env
  const username = typeof config.botUsername === 'string' ? config.botUsername.trim().replace(/^@/u, '') : ''
  if (!username) return null
  return `https://t.me/${username}?start=${token}`
}

/** Convenience for the webhook: reply to a chat when a Bot Token is
 *  configured; silently skip otherwise (binding still succeeds). */
export async function replyToChat(env: Env, db: D1Database, chatId: string, text: string): Promise<void> {
  const channel = await db.prepare(`SELECT config FROM notification_channels WHERE id='telegram'`)
    .first<{ config: string }>()
  let config = {}
  try { config = JSON.parse(channel?.config || '{}') } catch { /* no config */ }
  const token = resolveTelegramBotToken(env, parseTelegramConfig(config))
  if (!token) return
  await sendTelegramText(token, chatId, text)
}
