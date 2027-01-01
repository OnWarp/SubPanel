import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, test } from '@playwright/test'
import { hashVerificationCode } from './verification-fixture'

const execute = promisify(execFile)
const password = 'correct horse battery staple'
const nextPassword = 'another correct horse password'
const initialEmail = 'roye.operations@example.test'
const newEmail = 'roye.admin@example.test'

async function localD1(sql: string) {
  await execute(process.execPath, [
    'node_modules/wrangler/bin/wrangler.js', 'd1', 'execute', 'subpanel-d1', '--local', '--command', sql,
  ])
}

test('administrator profile and account security across four viewport sizes', async ({ page, playwright, baseURL }) => {
  test.setTimeout(120_000)
  const origin = new URL(baseURL!).origin
  const post = (path: string, data: object) => page.request.post(path, { data, headers: { origin } })
  if (!(await (await page.request.get('/api/bootstrap')).json()).initialized) {
    expect((await post('/api/setup', {
      username: 'admin', password, setupSecret: process.env.BOOTSTRAP_SECRET,
    })).status()).toBe(201)
  }
  await localD1(`UPDATE users SET email='${initialEmail}', email_normalized='${initialEmail}',
    email_verified_at='2026-12-30T09:00:00.000Z', created_at='2026-08-15T10:30:00.000Z' WHERE id='usr_1'`)

  const tablet = await playwright.request.newContext({
    baseURL, extraHTTPHeaders: {
      origin, 'CF-Connecting-IP': '198.51.100.14',
      'User-Agent': 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) Version/18.0 Mobile Safari/604.1',
    },
  })
  const mobile = await playwright.request.newContext({
    baseURL, extraHTTPHeaders: {
      origin, 'CF-Connecting-IP': '203.0.113.19',
      'User-Agent': 'Mozilla/5.0 (Linux; Android 14) Chrome/131.0 Mobile Safari/537.36',
    },
  })
  try {
    expect((await mobile.post('/api/login', { data: { username: 'admin', password: 'incorrect password' } })).status()).toBe(401)
    for (const client of [tablet, mobile]) {
      expect((await client.post('/api/login', { data: { username: 'admin', password } })).ok()).toBe(true)
    }
    // Fixture for a device created before 0087. Keep its real signed session.
    await localD1("UPDATE admin_sessions SET city=NULL, country=NULL, device=NULL, browser=NULL, os=NULL, ip=NULL, last_active_at=NULL WHERE device='平板'")
    await page.goto('/login')
    await page.getByLabel('用户名', { exact: true }).fill('admin')
    await page.getByLabel('密码', { exact: true }).fill(password)
    await page.getByRole('button', { name: '登录', exact: true }).click()
    await expect(page).toHaveURL(/\/admin$/)
    await page.goto('/account')
    const profile = page.getByRole('region', { name: '个人资料' })
    await expect(profile.getByText(initialEmail)).toBeVisible()
    await profile.getByRole('button', { name: '编辑显示名称' }).click()
    const nameDialog = page.getByRole('dialog', { name: '编辑显示名称' })
    await nameDialog.getByLabel('显示名称', { exact: true }).fill('Roye')
    await nameDialog.getByRole('button', { name: '保存' }).click()
    await expect(page.getByText('个人资料已更新')).toBeVisible()
    await expect(profile.getByText('Roye', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: '关闭通知' }).click()

    const sessions = page.getByRole('region', { name: '登录会话' })
    await expect(sessions.getByText('当前会话')).toBeVisible()
    await expect(sessions.getByText('Chrome 131', { exact: true })).toBeVisible()
    await expect(sessions.getByText('未记录').first()).toBeVisible()
    await expect(page.getByRole('region', { name: '最近登录' }).getByText('密码验证失败')).toBeVisible()

    const shotDir = process.env.SUBPANEL_PROFILE_SHOTS
    for (const [width, height] of [[390, 844], [768, 1024], [1280, 900], [1920, 1080]]) {
      await page.setViewportSize({ width, height })
      await page.evaluate(async () => {
        await document.fonts.ready
        document.querySelector('.workspace-content')?.scrollTo(0, 0)
        window.scrollTo(0, 0)
      })
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
      const shot = (name: string) => shotDir ? join(shotDir, `${width}-${name}.png`) : undefined
      if (shotDir) {
        // Expand the internal scroll pane for export at its existing width.
        const style = `
          html, body, #root { height: auto !important; overflow: visible !important; }
          .app-layout, .app-layout > .workspace { height: auto !important; overflow: visible !important; }
          .app-layout .workspace-content { overflow: visible !important; }
          .app-layout > .sidebar { max-height: calc(100svh - 2 * var(--space-shell)); }
        `
        await page.screenshot({ path: shot('profile'), fullPage: true, animations: 'disabled', style })
        await sessions.screenshot({ path: shot('sessions'), animations: 'disabled', style })
      }
      for (const [button, filename] of [['修改密码', 'password'], ['更换邮箱', 'email']]) {
        await page.getByRole('button', { name: button, exact: true }).click()
        const dialog = page.getByRole('dialog', { name: button })
        await expect(dialog).toBeVisible()
        await expect(page.locator('dialog:modal')).toHaveCount(1)
        if (shotDir) await page.screenshot({ path: shot(filename), animations: 'disabled' })
        await dialog.getByRole('button', { name: '取消', exact: true }).click()
      }
    }

    await sessions.getByRole('listitem').filter({ hasText: 'Chrome 131' }).getByRole('button', { name: '撤销会话' }).click()
    await page.getByRole('dialog', { name: '撤销会话' }).getByRole('button', { name: '撤销会话', exact: true }).click()
    await expect(page.getByText('会话已撤销', { exact: true })).toBeVisible()
    expect((await mobile.get('/api/account')).status()).toBe(401)
    await sessions.getByRole('button', { name: '撤销其他会话' }).click()
    await page.getByRole('dialog', { name: '撤销其他会话' }).getByRole('button', { name: '撤销其他会话' }).click()
    await expect(page.getByText('其他会话已撤销')).toBeVisible()
    await expect(sessions.getByRole('listitem')).toHaveCount(1)
    expect((await tablet.get('/api/account')).status()).toBe(401)

    const changePassword = async (current: string) => {
      const dialog = page.getByRole('dialog', { name: '修改密码' })
      await dialog.getByLabel('当前密码').fill(current)
      await dialog.getByLabel('新密码', { exact: true }).fill(nextPassword)
      await dialog.getByLabel('确认新密码').fill(nextPassword)
      await dialog.getByRole('button', { name: '更新密码' }).click()
    }
    expect((await tablet.post('/api/login', { data: { username: 'admin', password } })).ok()).toBe(true)
    await page.getByRole('button', { name: '修改密码' }).click()
    await changePassword('incorrect password')
    await expect(page.getByText('当前密码错误').first()).toBeVisible()
    await changePassword(password)
    await expect(page.getByText('密码已更新，其他设备已退出')).toBeVisible()
    expect((await tablet.get('/api/account')).status()).toBe(401)

    // Assert the real password check, then replace only the delivery step
    // with a fixture. Both code submissions still reach the real Worker.
    const code = '864209'
    await page.route('**/api/account/email/change', async route => {
      const data = route.request().postDataJSON()
      if (data.currentPassword !== nextPassword) return route.continue()
      expect(data.email).toBe(newEmail)
      const hash = await hashVerificationCode(process.env.SESSION_KEY!, 'change_email', newEmail, code)
      const expiresAt = new Date(Date.now() + 600_000).toISOString()
      await localD1(`INSERT INTO email_verifications (user_id,email,email_normalized,purpose,token_hash,expires_at,created_at)
        VALUES ('usr_1','${newEmail}','${newEmail}','change_email','${hash}','${expiresAt}','${new Date().toISOString()}')`)
      await route.fulfill({ json: { expiresAt, email: newEmail } })
    })
    await page.getByRole('button', { name: '更换邮箱' }).click()
    const email = page.getByRole('dialog', { name: '更换邮箱' })
    await email.getByLabel('新邮箱', { exact: true }).fill(newEmail)
    await email.getByLabel('当前密码').fill('incorrect password')
    await email.getByRole('button', { name: '获取验证码' }).click()
    await expect(email.locator('#account-email-current-password-error')).toHaveText('当前密码错误')
    await email.getByLabel('当前密码').fill(nextPassword)
    await email.getByRole('button', { name: '获取验证码' }).click()
    await email.getByLabel('邮箱验证码').fill('000000')
    await email.getByRole('button', { name: '确认更换' }).click()
    await expect(email.locator('#account-email-code-error')).toHaveText('验证码错误')
    await email.getByLabel('邮箱验证码').fill(code)
    await email.getByRole('button', { name: '确认更换' }).click()
    await expect(page.getByText('邮箱已更换')).toBeVisible()
    await expect(profile.getByText(newEmail)).toBeVisible()
  } finally {
    await tablet.dispose()
    await mobile.dispose()
  }
})
