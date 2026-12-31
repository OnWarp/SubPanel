import { expect, test, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { seedRegisterVerification } from './verification-fixture'

const adminPassword = 'correct horse battery staple'
const userPassword = 'member password 123'

async function ensureAdmin(page: import('@playwright/test').APIRequestContext, baseURL: string) {
  const headers = { origin: baseURL }
  const response = await page.post('/api/setup', {
    headers, data: { username: 'admin', password: adminPassword, setupSecret: process.env.BOOTSTRAP_SECRET },
  })
  expect([201, 409]).toContain(response.status())
  expect((await page.post('/api/login', { headers, data: { username: 'admin', password: adminPassword } })).status()).toBe(200)
}

const settingsButton = (page: Page) => page.getByRole('button', { name: '通知设置', exact: true })
const settingsPanel = (page: Page) => page.getByRole('dialog', { name: '通知设置', exact: true })

for (const width of [1440, 390]) {
  test(`notification list and settings deep links at ${width}px`, async ({ page, baseURL }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 })
    await ensureAdmin(page.request, baseURL!)
    const shots = process.env.NOTIFICATION_SETTINGS_SHOTS
    if (shots) await mkdir(shots, { recursive: true })
    const capture = async (name: string) => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
      if (shots) await page.screenshot({ path: join(shots, `${width}-${name}.png`), animations: 'disabled' })
    }

    await page.goto('/system/notifications')
    await expect(page).toHaveURL('/admin/notifications')
    await expect(settingsPanel(page)).toBeHidden()
    await page.goto('/notifications')
    await expect(page).toHaveURL('/admin/notifications')
    if (width < 768) await page.getByRole('button', { name: '打开导航' }).click()
    const shellNav = page.getByRole('navigation', { name: '主导航', exact: true })
    await expect(shellNav.getByRole('link', { name: '系统设置', exact: true })).toHaveAttribute('aria-current', 'location')
    if (width < 768) await page.keyboard.press('Escape')
    await expect(page.getByRole('heading', { name: '外部通知', exact: true })).toBeVisible()
    await expect(page.getByRole('table').filter({ hasText: '暂无投递记录' })).toBeVisible()
    await expect(page.getByRole('navigation', { name: '系统设置导航' }).locator('a[aria-current]')).toHaveText('外部通知')
    await expect(page.getByLabel('发放套餐 邮件 优先级')).toHaveCount(0)

    const header = page.locator('.workspace-topbar')
    const trigger = settingsButton(page)
    await expect(header.locator('.topbar-page-actions').getByRole('button', { name: '通知设置' })).toBeVisible()
    const button = (await trigger.boundingBox())!
    await expect(header.locator('.theme-control')).toHaveCount(0)
    const tabs = (await header.getByRole('navigation', { name: '系统设置导航' }).boundingBox())!
    const frame = (await header.boundingBox())!
    const rightInset = await header.evaluate(element => {
      const style = getComputedStyle(element)
      return parseFloat(style.paddingRight) + parseFloat(style.borderRightWidth)
    })
    expect(frame.x + frame.width - tabs.x - tabs.width).toBeCloseTo(rightInset, 0)
    if (width < 768) expect(button.y).toBeGreaterThanOrEqual(tabs.y + tabs.height)
    else expect(button.x + button.width).toBeLessThanOrEqual(tabs.x)
    await capture('list')

    const status = page.getByLabel('状态', { exact: true })
    await status.click()
    await page.getByRole('option', { name: '失败', exact: true }).click()
    const historyLength = await page.evaluate(() => history.length)
    await trigger.click()
    const panel = settingsPanel(page)
    await expect(panel).toHaveAttribute('data-placement', 'end')
    const segments = panel.getByRole('navigation', { name: '通知设置分区' })
    await expect(segments.getByRole('link')).toHaveText(['策略', '渠道', '模板'])
    for (const [path, label, ready] of [
      ['policies', '策略', panel.getByLabel('发放套餐 邮件 优先级')],
      ['channels', '渠道', panel.getByRole('switch', { name: '启用Telegram渠道' })],
      ['templates', '模板', panel.getByRole('heading', { name: '版本记录' })],
    ] as const) {
      const link = segments.getByRole('link', { name: label })
      await link.click()
      await expect(page).toHaveURL(`/admin/notifications/${path}`)
      await expect(link).toHaveAttribute('aria-current', 'page')
      await expect(ready).toBeVisible()
      const bounds = (await panel.boundingBox())!
      expect(bounds.x + bounds.width).toBeCloseTo(width, 0)
      if (width === 390) expect(bounds.width).toBeGreaterThanOrEqual(380)
      expect(await panel.locator('.sp-dialog-body').evaluate(body => body.scrollWidth)).toBeLessThanOrEqual(bounds.width)
      await capture(path)
    }

    await page.keyboard.press('Escape')
    await expect(panel).toBeHidden()
    await expect(page).toHaveURL('/admin/notifications')
    await expect(trigger).toBeFocused()
    await expect(status).toHaveText('失败')
    expect(await page.evaluate(() => history.length)).toBe(historyLength)

    await page.goto('/notifications/policies')
    await expect(panel.getByLabel('发放套餐 邮件 优先级')).toBeVisible()
    await page.reload()
    await expect(segments.getByRole('link', { name: '策略' })).toHaveAttribute('aria-current', 'page')
    await capture('legacy-policies')
    await panel.getByRole('button', { name: '关闭', exact: true }).click()
    await expect(page).toHaveURL('/admin/notifications')
    await expect(panel).toBeHidden()
    await capture('closed')
  })
}

test('notification settings edits policies, channels and template versions', async ({ page, baseURL }) => {
  await ensureAdmin(page.request, baseURL!)
  await page.goto('/notifications/deliveries')
  await settingsButton(page).click()
  const panel = settingsPanel(page)

  // Policy matrix: three priorities per cell. Transactional events are fixed
  // must-deliver and never appear; no English event keys or kind column.
  await expect(page.getByRole('heading', { name: '通知策略矩阵' })).toBeVisible()
  await expect(page.getByText('必达（不可关）')).toHaveCount(0)
  await expect(page.getByText('事务性')).toHaveCount(0)
  await expect(page.getByText('邮箱验证码')).toHaveCount(0)
  await expect(page.getByText('密码重置')).toHaveCount(0)
  await expect(page.getByText('account.verification')).toHaveCount(0)
  await expect(page.getByText('account.password_reset')).toHaveCount(0)
  await expect(page.getByRole('columnheader', { name: '类型', exact: true })).toHaveCount(0)
  await expect(page.getByText('user_plan.assigned')).toHaveCount(0)
  await expect(page.getByRole('columnheader', { name: '站内', exact: true })).toHaveCount(0)
  await expect(page.getByLabel('发放套餐 站内 优先级')).toHaveCount(0)
  const assignedEmail = page.getByLabel('发放套餐 邮件 优先级')
  await expect(assignedEmail).toContainText('普通')
  await assignedEmail.click()
  await page.getByRole('option', { name: '停用', exact: true }).click()
  await expect(page.getByText('通知策略已更新')).toBeVisible()

  // The Telegram column uses the same three-priority selector.
  const assignedTelegram = page.getByLabel('发放套餐 Telegram 优先级')
  await expect(assignedTelegram).toContainText('普通')
  await assignedTelegram.click()
  for (const option of ['必达', '普通', '停用']) {
    await expect(page.getByRole('option', { name: option, exact: true })).toBeVisible()
  }
  await page.keyboard.press('Escape')

  // Channels: the email channel starts disabled with a config problem; the
  // test button waits for both an enabled channel and an address.
  await panel.getByRole('link', { name: '渠道', exact: true }).click()
  await expect(page.getByRole('region', { name: /站内/ })).toHaveCount(0)
  const emailGroup = page.getByRole('region', { name: '邮件', exact: true })
  await expect(emailGroup.getByText('邮件服务未配置', { exact: false })).toBeVisible()
  await emailGroup.getByRole('switch').click()
  await expect(emailGroup.getByRole('switch')).toBeChecked()
  await expect(emailGroup.getByRole('link', { name: '配置发信和测试邮件' })).toHaveAttribute('href', '/admin/settings/mail')

  // Templates: unknown variables are rejected, valid drafts save as a new version.
  await panel.getByRole('link', { name: '模板', exact: true }).click()
  await page.getByLabel('事件', { exact: true }).click()
  await page.getByRole('option', { name: '发放套餐', exact: true }).click()
  const body = page.getByLabel(/正文（受限 Markdown/)
  await expect(body).toHaveValue(/已发放套餐/)
  await body.fill('管理员已向你发放套餐「{{planName}}」。验证码 {{oops}}')
  await page.getByRole('button', { name: '预览' }).click()
  await expect(page.getByText(/unknown variable/)).toBeVisible()
  await body.fill('管理员已向你发放套餐「{{planName}}」，请及时查看。')
  await page.getByRole('button', { name: '保存' }).click()
  await expect(page.locator('.sp-toast-message').getByText('模板已保存', { exact: true })).toBeVisible()
  await expect(page.getByText('模板已保存', { exact: true })).toHaveCount(1)

  await expect(panel.getByRole('heading', { name: '版本记录' })).toBeVisible()
  await panel.getByRole('button', { name: '恢复初始版本' }).click()
  await expect(panel.getByText('模板已恢复为初始版本', { exact: true })).toBeVisible()
})

test('user notification preferences show bindings, the allowed matrix, language and no retired inbox', async ({ page, baseURL }) => {
  await ensureAdmin(page.request, baseURL!)
  const username = `member-${randomUUID().slice(0, 8)}`
  const userEmail = `${username}@example.com`
  const headers = { origin: baseURL! }
  const adminApi = async (path: string, data: unknown, method = 'POST') =>
    page.request.fetch(`/api/admin${path}`, {
      headers: { ...headers, 'content-type': 'application/json' },
      method, data: data === undefined ? undefined : JSON.stringify(data),
    })
  await adminApi('/system/registration', { mode: 'invite' }, 'PUT')
  const issued = await adminApi('/invitations', { type: 'batch', count: 1 })
  expect(issued.status(), await issued.text()).toBe(201)
  const { invitations: [invite] } = await issued.json() as { invitations: [{ code: string }] }
  const code = await seedRegisterVerification(userEmail)
  const registered = await page.request.post('/api/register', {
    headers,
    data: { username, password: userPassword, email: userEmail, inviteCode: invite.code, code },
  })
  expect(registered.ok()).toBe(true)
  // Registration signs the member in; land on the preference page directly.
  await page.goto('/me/notifications')

  await expect(page.getByRole('heading', { name: '通知偏好' })).toBeVisible()
  await expect(page.getByRole('heading', { name: '通知渠道', exact: true })).toBeVisible()
  await expect(page.getByText(`邮件：已绑定 ${userEmail}`, { exact: true })).toBeVisible()

  // The matrix lists only administrator-allowed combos; optional items start
  // off (default) and the user can switch them on.
  await expect(page.getByRole('switch', { name: /· 站内/ })).toHaveCount(0)
  const expiringEmail = page.getByRole('switch', { name: '套餐即将到期 · 邮件' })
  await expect(expiringEmail).toBeVisible()
  await expect(expiringEmail).not.toBeChecked()
  await expiringEmail.click()
  await expect(page.getByText('偏好已保存')).toBeVisible()
  await expect(expiringEmail).toBeChecked()

  // Language preference round-trips.
  const language = page.getByRole('combobox', { name: '通知语言', exact: true })
  await language.click()
  await page.getByRole('option', { name: 'en-US', exact: true }).click()
  await expect(page.getByText('语言已更新')).toBeVisible()
  await expect(language).toHaveText('en-US')

  // Legacy inbox URLs return an explicit retirement status.
  await expect(page.getByRole('heading', { name: '站内通知' })).toHaveCount(0)
  expect((await page.request.get('/api/me/notifications/inbox')).status()).toBe(410)
  if (process.env.SIDEBAR_SHOTS) {
    await page.setViewportSize({ width: 1280, height: 900 })
    await expect(page.getByRole('navigation', { name: '面包屑' })).toHaveCount(0)
    await page.screenshot({ path: `${process.env.SIDEBAR_SHOTS}/after-user-notifications-1280.png` })
  }

  // The local browser reminder keeps working alongside the server preferences.
  const reminder = page.getByRole('switch', { name: '到期提醒' })
  await expect(reminder).not.toBeChecked()
  await reminder.check()
  await expect(reminder).toBeChecked()
})

test('telegram channel: admin config form, bind-link flow through the webhook and unbind', async ({ page, baseURL }) => {
  await ensureAdmin(page.request, baseURL!)
  const headers = { origin: baseURL! }
  const adminApi = async (path: string, data: unknown, method = 'POST') =>
    page.request.fetch(`/api/admin${path}`, {
      headers: { ...headers, 'content-type': 'application/json' },
      method, data: data === undefined ? undefined : JSON.stringify(data),
    })

  // Admin configures the telegram channel: secret reference names only.
  const saved = await adminApi('/notifications/channels/telegram', {
    enabled: true,
    config: { botTokenRef: 'TELEGRAM_BOT_TOKEN', webhookSecretRef: 'TELEGRAM_WEBHOOK_SECRET', botUsername: 'site_bot' },
  }, 'PATCH')
  expect(saved.status(), await saved.text()).toBe(200)

  // The channels tab shows the Telegram form and the webhook register button.
  await page.goto('/notifications/channels')
  const tgGroup = settingsPanel(page).getByRole('region', { name: 'Telegram', exact: true })
  await expect(tgGroup.getByLabel('Bot 用户名（可选）')).toHaveValue('site_bot')
  await expect(tgGroup.getByRole('button', { name: '注册', exact: true })).toBeVisible()

  // Register a member and open the preference page.
  await adminApi('/system/registration', { mode: 'invite' }, 'PUT')
  const issued = await adminApi('/invitations', { type: 'batch', count: 1 })
  expect(issued.status(), await issued.text()).toBe(201)
  const { invitations: [invite] } = await issued.json() as { invitations: [{ code: string }] }
  const code = await seedRegisterVerification('tgmember@example.com')
  const registered = await page.request.post('/api/register', {
    headers,
    data: { username: 'tgmember', password: userPassword, email: 'tgmember@example.com', inviteCode: invite.code, code },
  })
  expect(registered.ok()).toBe(true)
  await page.goto('/me/notifications')
  await expect(page.getByText('Telegram：未绑定')).toBeVisible()

  // Generate the bind link (short-lived, one-time, deep link with the token).
  await page.getByRole('button', { name: '生成绑定凭证', exact: true }).click()
  const link = page.getByRole('link', { name: '打开 Telegram', exact: true })
  await expect(link).toBeVisible()
  await expect(link).toHaveAttribute('href', /^https:\/\/t\.me\/site_bot\?start=/)
  const token = new URL(await link.getAttribute('href')!).searchParams.get('start')!
  expect(token).toMatch(/^[0-9a-f]{64}$/u)

  // The webhook rejects a wrong secret and dedupes by update_id.
  const webhook = (body: unknown, secret: string | null) => page.request.post('/api/telegram/webhook', {
    headers: secret ? { 'X-Telegram-Bot-Api-Secret-Token': secret } : {},
    data: body,
  })
  const update = (id: number, chatId: number, text: string) => ({
    update_id: id,
    message: { chat: { id: chatId, type: 'private' }, from: { username: 'tguser', first_name: 'TG' }, text },
  })
  expect((await webhook(update(1, 424242, `/start ${token}`), 'wrong-secret')).status()).toBe(401)

  // /start with the token binds the Telegram identity to the member account.
  const bound = await webhook(update(2, 424242, `/start ${token}`), process.env.TELEGRAM_WEBHOOK_SECRET!)
  expect(bound.status()).toBe(200)
  expect(await bound.json()).toMatchObject({ ok: true, bound: true })
  // Replaying the same update is deduped; the token is single-use.
  expect((await (await webhook(update(2, 424242, `/start ${token}`), process.env.TELEGRAM_WEBHOOK_SECRET!)).json()).duplicate).toBe(true)
  expect((await (await webhook(update(3, 424243, `/start ${token}`), process.env.TELEGRAM_WEBHOOK_SECRET!)).json()).reason).toBe('used')

  // The preference page now shows the binding; unbind removes it.
  await page.reload()
  await expect(page.getByText('Telegram：已绑定 @tguser')).toBeVisible()
  await page.getByRole('button', { name: '解绑' }).click()
  await expect(page.locator('.sp-toast')).toContainText('已解绑')
  await expect(page.getByText('Telegram：未绑定')).toBeVisible()
})
