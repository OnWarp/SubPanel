import { resolveMailConfig, sendMail } from '../../accounts/email.js'
import type { MailMessage } from '../../accounts/email.js'
import { registerChannelProvider, type NotificationChannelProvider, type ResolvedTemplate, type SendInput } from './registry.js'
import { interpolate, renderRestrictedMarkdown } from './templates.js'
import './telegram-provider.js'

// Built-in channel providers (P1: inapp + email; P3: telegram). The email
// provider reuses the existing mail transport and SMTP/Resend configuration.
// Registering another provider makes it appear in the admin channel list, the
// policy matrix and template previews automatically.

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u

export const inappProvider: NotificationChannelProvider = registerChannelProvider({
  id: 'inapp',
  title: '站内通知',
  capabilities: { inbox: true, html: true },
  async validateConfig() {
    return []
  },
  async resolveRecipient() {
    // The inbox is keyed by user id; there is no external address.
    return 'inbox'
  },
  render(template: ResolvedTemplate, payload: Record<string, unknown>) {
    const text = interpolate(template.body, payload)
    return {
      title: template.subject ? interpolate(template.subject, payload) : text.split('\n')[0],
      text,
      html: renderRestrictedMarkdown(text),
    }
  },
  async send(_env, _config, input: SendInput) {
    // The inbox row already exists (created at emit time); delivering the
    // inapp channel only confirms the entry.
    void input
    return { ok: true }
  },
  async test() {
    return true
  },
})

export const emailProvider: NotificationChannelProvider = registerChannelProvider({
  id: 'email',
  title: '邮件',
  capabilities: { subject: true, text: true, html: true, test: true },
  async validateConfig(env) {
    const config = await resolveMailConfig()
    void env
    return config ? [] : ['邮件服务未配置（缺少 Resend/SMTP 凭据或发件人地址）']
  },
  async resolveRecipient(env, userId) {
    const binding = await env.DB.prepare(
      'SELECT address, enabled FROM notification_bindings WHERE user_id=? AND channel_id=?',
    ).bind(userId, 'email').first<{ address: string; enabled: number }>()
    if (binding && binding.enabled && EMAIL_PATTERN.test(binding.address)) return binding.address
    const user = await env.DB.prepare(
      'SELECT email FROM users WHERE id=? AND deleted_at IS NULL AND enabled=1',
    ).bind(userId).first<{ email: string | null }>()
    return user?.email && EMAIL_PATTERN.test(user.email) ? user.email : null
  },
  render(template: ResolvedTemplate, payload: Record<string, unknown>) {
    const text = interpolate(template.body, payload)
    const message: Omit<MailMessage, 'to'> = {
      subject: template.subject ? interpolate(template.subject, payload) : text.split('\n')[0],
      text,
      html: `<p>${renderRestrictedMarkdown(text)}</p>`,
    }
    return message
  },
  async send(_env, _config, input: SendInput) {
    if (!input.recipient.address || !EMAIL_PATTERN.test(input.recipient.address)) {
      return { ok: false, permanent: true, error: 'invalid recipient address' }
    }
    const content = emailProvider.render(input.template, input.payload, input.locale) as Omit<MailMessage, 'to'>
    const message: MailMessage = { to: input.recipient.address, ...content }
    const result = await sendMail(message, `nc-${input.deliveryId}`).catch(error => ({
      ok: false as const, provider: null, error: error instanceof Error ? error.message : String(error),
    }))
    if (result.ok) return { ok: true }
    return { ok: false, error: result.error ?? 'send failed' }
  },
  async test(_env, _config, address) {
    if (!EMAIL_PATTERN.test(address)) return false
    const result = await sendMail({
      to: address,
      subject: 'SubPanel 通知中心测试 / Notification center test',
      text: '收到这封邮件说明通知中心的邮件渠道配置工作正常。',
      html: '<p>收到这封邮件说明通知中心的邮件渠道配置工作正常。</p>',
    }, `nc-test-${address}`).catch(() => null)
    return Boolean(result?.ok)
  },
})
