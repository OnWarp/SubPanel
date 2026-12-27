import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PasswordRecovery } from '../../../src/features/accounts/PasswordRecovery'

describe('password recovery entry', () => {
  it('shows administrator reset guidance in the recovery dialog when mail is unconfigured', () => {
    const html = renderToStaticMarkup(<PasswordRecovery mailConfigured={false} />)
    expect(html).toContain('忘记密码')
    expect(html).toMatch(/<dialog[^>]*>.*邮件未配置，请联系管理员重置密码/)
    expect(html).not.toContain('发送验证码')
  })

  it('offers the email verification form when mail is configured', () => {
    const html = renderToStaticMarkup(<PasswordRecovery mailConfigured />)
    expect(html).toContain('已绑定邮箱')
    expect(html).toContain('发送验证码')
    expect(html).not.toContain('邮件未配置')
  })
})
