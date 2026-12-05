import { z } from 'zod'

export const smtpUrlReference = z.string().regex(/^MCP_MAIL_SMTP_URL_[A-Z0-9_]{1,48}$/u)
export const resendKeyReference = z.string().regex(/^MCP_MAIL_RESEND_KEY_[A-Z0-9_]{1,48}$/u)
export const mailReferenceKeys = { smtp: 'mail_smtp_url_ref', resend: 'mail_resend_api_key_ref' } as const

export function resolveMailSecretReference(env: Env, provider: keyof typeof mailReferenceKeys, raw: unknown) {
  const pattern = provider === 'smtp' ? smtpUrlReference : resendKeyReference
  const parsed = pattern.safeParse(raw)
  if (!parsed.success) return undefined
  const value = (env as unknown as Record<string, unknown>)[parsed.data]
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}
