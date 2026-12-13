import { registerChannelProvider, type NotificationChannelProvider, type ResolvedTemplate, type SendInput } from './registry.js'
import { interpolate } from './templates.js'
import { freshlyVerifiedOrigin } from '../../site/urls.js'
import type { AppDatabase } from '../../db/db.js'

// Telegram channel provider (P3, plan §8/§10): one site Bot serves all
// users. The Bot Token and the Webhook Secret live in Worker secrets; the
// channel config in D1 stores only the secret *reference names*, so the values
// never enter the database, logs, MCP output, API responses or the frontend.
// The channel seeds disabled and only delivers after an administrator enables
// it and configures both secrets.

export const TELEGRAM_BOT_TOKEN_REF = /^TELEGRAM_BOT_[A-Z0-9_]{1,64}$/u
export const TELEGRAM_WEBHOOK_SECRET_REF = /^TELEGRAM_WEBHOOK_[A-Z0-9_]{1,64}$/u
const BOT_TOKEN_VALUE = /^\d+:[A-Za-z0-9_-]+$/u
const BOT_USERNAME = /^[A-Za-z0-9_]{5,32}$/u
const CHAT_ID = /^-?\d{1,19}$/u
const MESSAGE_LIMIT = 4096
const REQUEST_TIMEOUT_MS = 8000

export interface TelegramChannelConfig {
  botTokenRef?: unknown
  webhookSecretRef?: unknown
  botUsername?: unknown
  maxAttempts?: unknown
}

function readSecret(env: Env, reference: unknown): string | null {
  if (typeof reference !== 'string' || !reference) return null
  const value = (env as unknown as Record<string, unknown>)[reference]
  return typeof value === 'string' && value ? value : null
}

/** Resolve the Bot Token from a Worker secret reference; null when absent or malformed. */
export function resolveTelegramBotToken(env: Env, config: TelegramChannelConfig): string | null {
  const ref = config.botTokenRef
  if (typeof ref !== 'string' || !TELEGRAM_BOT_TOKEN_REF.test(ref)) return null
  const value = readSecret(env, ref)
  return value && BOT_TOKEN_VALUE.test(value) ? value : null
}

/** Resolve the Webhook Secret from a Worker secret reference; null when absent. */
export function resolveTelegramWebhookSecret(env: Env, config: TelegramChannelConfig): string | null {
  const ref = config.webhookSecretRef
  if (typeof ref !== 'string' || !TELEGRAM_WEBHOOK_SECRET_REF.test(ref)) return null
  const value = readSecret(env, ref)
  return value && value.length >= 16 ? value : null
}

export function normalizeBotUsername(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim().replace(/^@/u, '')
  return BOT_USERNAME.test(trimmed) && trimmed.toLowerCase().endsWith('bot') ? trimmed : null
}

export function parseTelegramConfig(raw: unknown): TelegramChannelConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  return raw as TelegramChannelConfig
}

// Fixed inbound webhook path for this panel (security fix F03). The callback
// URL is always derived server-side from the verified, enabled panel domain;
// callers can no longer redirect it to an arbitrary address.
export const TELEGRAM_WEBHOOK_PATH = '/api/telegram/webhook'

// N09: the webhook destination must be a panel domain whose verification is
// both current (a failed re-check sets verification_status='failed' and
// disqualifies the domain, blocking re-registration) and fresh (verified_at
// inside DOMAIN_VERIFICATION_FRESHNESS_MS). A merely historical verified_at
// no longer qualifies.
export async function resolveTelegramWebhookUrl(db: AppDatabase, nowMs: number = Date.now()): Promise<string | null> {
  const origin = await freshlyVerifiedOrigin(db, 'panel', nowMs)
  if (!origin) return null
  let host: string
  try {
    host = new URL(origin).host
  } catch {
    return null
  }
  if (!host) return null
  return `https://${host}${TELEGRAM_WEBHOOK_PATH}`
}

interface BotApiResponse {
  ok?: boolean
  description?: string
  parameters?: { retry_after?: number }
  result?: unknown
}

type Transport = (url: string, init: RequestInit) => Promise<Response>

/** One Bot API call. The token appears only in the URL path; errors returned
 *  to callers carry Telegram's description, never the token. */
export async function callTelegramBotApi(
  token: string,
  method: string,
  body: Record<string, unknown>,
  transport: Transport = (url, init) => fetch(url, init),
): Promise<{ httpStatus: number; data: BotApiResponse | null }> {
  try {
    const response = await transport(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    let data: BotApiResponse | null = null
    try {
      data = await response.json() as BotApiResponse
    } catch {
      data = null
    }
    return { httpStatus: response.status, data }
  } catch {
    return { httpStatus: 0, data: null }
  }
}

/** Best-effort plain-text reply used by the binding webhook; never throws. */
export async function sendTelegramText(token: string, chatId: string, text: string): Promise<boolean> {
  const result = await callTelegramBotApi(token, 'sendMessage', {
    chat_id: chatId, text: text.slice(0, MESSAGE_LIMIT), disable_web_page_preview: true,
  })
  return result.httpStatus === 200 && result.data?.ok === true
}

function renderText(template: ResolvedTemplate, payload: Record<string, unknown>): string {
  const subject = template.subject ? interpolate(template.subject, payload) : ''
  const body = interpolate(template.body, payload)
  const text = subject ? `${subject}\n\n${body}` : body
  return text.slice(0, MESSAGE_LIMIT)
}

export const telegramProvider: NotificationChannelProvider = registerChannelProvider({
  id: 'telegram',
  title: 'Telegram',
  capabilities: { text: true, retryAfter: true, test: true },
  async validateConfig(env, configRaw) {
    // Format-only validation; no real Bot API call is made here.
    const config = parseTelegramConfig(configRaw)
    const problems: string[] = []
    if (typeof config.botTokenRef !== 'string' || !TELEGRAM_BOT_TOKEN_REF.test(config.botTokenRef)) {
      problems.push('Bot Token 的 Worker secret 引用无效（应为 TELEGRAM_BOT_* 名称）')
    } else if (!resolveTelegramBotToken(env, config)) {
      problems.push(`Worker secret ${config.botTokenRef} 缺失或不符合 <bot_id>:<token> 格式`)
    }
    if (typeof config.webhookSecretRef !== 'string' || !TELEGRAM_WEBHOOK_SECRET_REF.test(config.webhookSecretRef)) {
      problems.push('Webhook Secret 的 Worker secret 引用无效（应为 TELEGRAM_WEBHOOK_* 名称）')
    } else if (!resolveTelegramWebhookSecret(env, config)) {
      problems.push(`Worker secret ${config.webhookSecretRef} 缺失或长度不足 16 字符`)
    }
    if (config.botUsername !== undefined && config.botUsername !== '' && !normalizeBotUsername(config.botUsername)) {
      problems.push('Bot 用户名无效（5-32 位字母数字下划线，且以 bot 结尾）')
    }
    return problems
  },
  async resolveRecipient(env, userId) {
    const row = await env.DB.prepare('SELECT chat_id FROM notification_telegram_bindings WHERE user_id=?')
      .bind(userId).first<{ chat_id: string }>()
    return row?.chat_id ?? null
  },
  render(template: ResolvedTemplate, payload: Record<string, unknown>) {
    return { text: renderText(template, payload) }
  },
  async send(env, configRaw, input: SendInput) {
    const config = parseTelegramConfig(configRaw)
    const token = resolveTelegramBotToken(env, config)
    if (!token) return { ok: false, permanent: true, error: 'telegram bot token not configured' }
    const chatId = input.recipient.address ?? ''
    if (!CHAT_ID.test(chatId)) return { ok: false, permanent: true, error: 'invalid telegram chat id' }
    const rendered = telegramProvider.render(input.template, input.payload, input.locale) as { text: string }
    const result = await callTelegramBotApi(token, 'sendMessage', {
      chat_id: chatId, text: rendered.text, disable_web_page_preview: true,
    })
    if (result.httpStatus === 200 && result.data?.ok === true) return { ok: true }
    if (result.httpStatus === 429) {
      const retryAfterSec = Number(result.data?.parameters?.retry_after)
      return {
        ok: false,
        retryAfterMs: Number.isSafeInteger(retryAfterSec) && retryAfterSec > 0 ? retryAfterSec * 1000 : 60_000,
        error: result.data?.description ?? 'rate limited',
      }
    }
    // 400/403/404: blocked by the user, chat not found, bot deactivated —
    // retrying cannot fix these.
    if (result.httpStatus === 400 || result.httpStatus === 403 || result.httpStatus === 404) {
      return { ok: false, permanent: true, error: result.data?.description ?? `telegram error ${result.httpStatus}` }
    }
    return { ok: false, error: result.data?.description ?? 'telegram request failed' }
  },
  async test(env, configRaw, address) {
    const config = parseTelegramConfig(configRaw)
    const token = resolveTelegramBotToken(env, config)
    if (!token || !CHAT_ID.test(address)) return false
    return sendTelegramText(token, address, 'SubPanel 通知中心测试 / Notification center test: Telegram 渠道配置正常')
  },
})
