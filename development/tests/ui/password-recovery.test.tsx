import { ToastProvider } from "../../../src/ui/Toast"
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '../../../src/ui/Toast'
import { PasswordRecovery } from '../../../src/features/accounts/PasswordRecovery'

vi.mock('../../../src/theme/ThemeProvider', () => ({
  useTheme: () => ({ mode: 'light' }),
}))

describe('password recovery entry', () => {
  it('shows administrator reset guidance in the recovery dialog when mail is unconfigured', () => {
    const html = renderToStaticMarkup(<ToastProvider><PasswordRecovery mailConfigured={false} /></ToastProvider>)
    expect(html).toContain('忘记密码')
    expect(html).toMatch(/<dialog[^>]*>.*邮件服务未配置，请联系管理员/)
    expect(html).not.toContain('发送验证码')
  })

  it('offers the email verification form when mail is configured', () => {
    const html = renderToStaticMarkup(<ToastProvider><PasswordRecovery mailConfigured /></ToastProvider>)
    expect(html).toContain('已绑定邮箱')
    expect(html).toContain('aria-describedby="recovery-email-error"')
    expect(html).toContain('id="recovery-email-error"')
    expect(html).toContain('发送验证码')
    expect(html).not.toContain('邮件服务未配置')
  })
})
