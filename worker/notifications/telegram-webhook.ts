import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env.js'
import { parseTelegramConfig, resolveTelegramWebhookSecret } from './core/telegram-provider.js'
import { bindTelegramChat, consumeBindToken, replyToChat } from './telegram-binding.js'

// Telegram webhook (P3, plan §10). Public endpoint mounted at
// /api/telegram/webhook (exempt from the Origin guard — Telegram sends no
// Origin header). Every request must carry the configured secret in
// X-Telegram-Bot-Api-Secret-Token; the secret is read from the Worker secret
// at request time, so rotating it invalidates the old one immediately.
// Updates are deduped by update_id; only private `/start <token>` messages are
// processed — everything else is acknowledged and dropped without touching
// business tables.

const updateSchema = z.object({
  update_id: z.number().int(),
  message: z.object({
    chat: z.object({ id: z.number().int(), type: z.string() }),
    from: z.object({ username: z.string().optional(), first_name: z.string().optional() }).partial().optional(),
    text: z.string().optional(),
  }).partial().optional(),
}).passthrough()

function secretMatches(provided: string | undefined, expected: string): boolean {
  if (!provided || provided.length !== expected.length) return false
  let diff = 0
  for (let index = 0; index < expected.length; index += 1) diff |= provided.charCodeAt(index) ^ expected.charCodeAt(index)
  return diff === 0
}

export function createTelegramWebhookRoutes() {
  const routes = new Hono<AppEnv>()
  routes.post('/webhook', async c => {
    const db = c.env.DB
    const channel = await db.prepare(`SELECT config FROM notification_channels WHERE id='telegram'`)
      .first<{ config: string }>()
    let config = {}
    try { config = JSON.parse(channel?.config || '{}') } catch { config = {} }
    const secret = resolveTelegramWebhookSecret(c.env, parseTelegramConfig(config))
    // Do not leak whether the endpoint exists when unconfigured.
    if (!channel || !secret) return c.json({ ok: false }, 404)
    if (!secretMatches(c.req.header('X-Telegram-Bot-Api-Secret-Token'), secret)) {
      return c.json({ ok: false }, 401)
    }

    const parsed = updateSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ ok: true, ignored: true })
    const update = parsed.data

    // Dedupe by update_id; Telegram retries until it gets a 200.
    const now = Date.now()
    const dedupe = await db.prepare('INSERT INTO notification_telegram_webhook_updates (update_id, received_at) VALUES (?,?) ON CONFLICT DO NOTHING')
      .bind(update.update_id, now).run()
    if (!dedupe.meta.changes) return c.json({ ok: true, duplicate: true })

    const message = update.message
    if (!message?.chat || message.chat.type !== 'private' || typeof message.text !== 'string') {
      return c.json({ ok: true, ignored: true })
    }
    const match = /^\/start(?:@\S+)?(?:\s+(\S+))?\s*$/u.exec(message.text.trim())
    if (!match) return c.json({ ok: true, ignored: true })
    const token = match[1]
    if (!token) return c.json({ ok: true, ignored: true })

    const chatId = String(message.chat.id)
    const consumed = await consumeBindToken(db, token, now)
    if (!consumed.ok) {
      await replyToChat(c.env, db, chatId, '绑定链接无效、已过期或已被使用。请在站内「通知偏好」中重新生成绑定链接。')
      return c.json({ ok: true, bound: false, reason: consumed.reason })
    }
    const bound = await bindTelegramChat(db, consumed.userId, {
      id: chatId,
      username: message.from?.username,
      firstName: message.from?.first_name,
    }, now)
    if (!bound.ok) {
      await replyToChat(c.env, db, chatId, bound.reason === 'chat_bound_to_other'
        ? '该 Telegram 账号已绑定其他站点账户，无法再次绑定。如有疑问请联系管理员。'
        : '该站点账户已绑定其他 Telegram 账号，请先在站内解绑后再试。')
      return c.json({ ok: true, bound: false, reason: bound.reason })
    }
    await replyToChat(c.env, db, chatId, '绑定成功：此后站点通知将发送到这里。可随时在「账户设置 → 通知偏好」中解绑。')
    return c.json({ ok: true, bound: true })
  })
  return routes
}
