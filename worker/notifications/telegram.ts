export interface NotificationChannel {
  validateConnection(credential: string): Promise<string | null>
  validateTarget(credential: string, address: string): Promise<boolean>
  send(credential: string, address: string, text: string): Promise<boolean>
}

export const secretReference = /^TELEGRAM_BOT_[A-Z0-9_]{1,64}$/u

export function resolveTelegramCredential(env: Env, reference: string) {
  if (!secretReference.test(reference)) return null
  const value = (env as unknown as Record<string, unknown>)[reference]
  return typeof value === 'string' && /^\d+:[\w-]+$/u.test(value) ? value : null
}

export async function credentialHash(credential: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(credential))
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}

export function telegramChannel(transport: typeof fetch = (input, init) => fetch(input, init)): NotificationChannel {
  async function call(credential: string, method: string, body: object) {
    try {
      const response = await transport(`https://api.telegram.org/bot${credential}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      })
      if (!response.ok) return null
      const data = await response.json<{ ok?: boolean; result?: { id?: number; is_bot?: boolean } }>()
      return data.ok === true ? data.result ?? null : null
    } catch {
      return null
    }
  }

  return {
    async validateConnection(credential) {
      const bot = await call(credential, 'getMe', {})
      return bot?.is_bot && Number.isSafeInteger(bot.id) ? String(bot.id) : null
    },
    async validateTarget(credential, address) {
      const chat = await call(credential, 'getChat', { chat_id: address })
      return Number.isSafeInteger(chat?.id) && String(chat?.id) === address
    },
    async send(credential, address, text) {
      return (await call(credential, 'sendMessage', {
        chat_id: address, text, link_preview_options: { is_disabled: true },
      })) !== null
    },
  }
}
