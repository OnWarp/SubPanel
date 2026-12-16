import { expect, test } from '@playwright/test'
import { seedRegisterVerification } from './verification-fixture'

// P2: the unified notification center admin page (five tabs) and the user
// notification preference page, both against the local Worker.

const adminPassword = 'correct horse battery staple'
const userPassword = 'member password 123'
const userEmail = 'member@example.com'

async function ensureAdmin(page: import('@playwright/test').APIRequestContext, baseURL: string) {
  const headers = { origin: baseURL }
  const response = await page.post('/api/setup', {
    headers, data: { username: 'admin', password: adminPassword, setupSecret: process.env.BOOTSTRAP_SECRET },
  })
  expect([201, 409]).toContain(response.status())
  expect((await page.post('/api/login', { headers, data: { username: 'admin', password: adminPassword } })).status()).toBe(200)
}

test('notification center exposes the five tabs, the policy matrix, template validation and the producer switch', async ({ page, baseURL }) => {
  await ensureAdmin(page.request, baseURL!)

  // The legacy /system/notifications URL keeps working as a redirect (plan
  // §14: necessary legacy routes stay, duplicate menus are gone).
  await page.goto('/system/notifications')
  await expect(page).toHaveURL(/\/notifications\/advanced$/)
  await expect(page.getByRole('heading', { name: '生产者切换与回滚' })).toBeVisible()

  await page.goto('/notifications')
  await expect(page).toHaveURL(/\/notifications\/policies$/)
  await expect(page.getByRole('heading', { name: '通知中心' })).toBeVisible()
  for (const label of ['通知策略', '通知渠道', '通知模板', '投递记录', '高级设置']) {
    await expect(page.getByRole('link', { name: label, exact: true })).toBeVisible()
  }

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
  const assignedInapp = page.getByLabel('发放套餐 站内 优先级')
  await expect(assignedInapp).toContainText('普通')
  await assignedInapp.click()
  for (const option of ['必达', '停用']) {
    await expect(page.getByRole('option', { name: option, exact: true })).toBeVisible()
  }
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
  await page.getByRole('link', { name: '通知渠道', exact: true }).click()
  const emailGroup = page.getByRole('region', { name: /邮件（email）/ })
  await expect(emailGroup.getByText('邮件服务未配置', { exact: false })).toBeVisible()
  await emailGroup.getByRole('checkbox').setChecked(true)
  await expect(emailGroup.getByRole('button', { name: '发送测试' })).toBeDisabled()

  // Templates: unknown variables are rejected, valid drafts save as a new version.
  await page.getByRole('link', { name: '通知模板', exact: true }).click()
  await page.getByLabel('事件', { exact: true }).click()
  await page.getByRole('option', { name: '发放套餐（user_plan.assigned）' }).click()
  const body = page.getByLabel(/正文（受限 Markdown/)
  await body.fill('管理员已向你发放套餐「{{planName}}」。验证码 {{oops}}')
  await page.getByRole('button', { name: '预览' }).click()
  await expect(page.getByText(/unknown variable/)).toBeVisible()
  await body.fill('管理员已向你发放套餐「{{planName}}」，请及时查看。')
  await page.getByRole('button', { name: '保存新版本' }).click()
  await expect(page.getByText('模板已保存为新版本', { exact: true })).toBeVisible()

  // Delivery records list renders with the unified filters.
  await page.getByRole('link', { name: '投递记录', exact: true }).click()
  await expect(page.getByRole('table').filter({ hasText: '暂无投递记录' })).toBeVisible()

  // Advanced: producer switch with shadow stats and the legacy Telegram section.
  await page.getByRole('link', { name: '高级设置', exact: true }).click()
  await expect(page.getByRole('heading', { name: '生产者切换与回滚' })).toBeVisible()
  await expect(page.getByText('暂无样本').first()).toBeVisible()
  await expect(page.getByRole('checkbox', { name: '启用正式通知' })).not.toBeChecked()
  // The email channel was enabled on the channels tab, so unified is allowed.
  await page.getByLabel('user_plan.assigned 模式').click()
  await page.getByRole('option', { name: '统一中心', exact: true }).click()
  await expect(page.getByText('已切换到统一中心投递')).toBeVisible()
  // Rollback is one selection away: back to shadow comparison (plan §15).
  await page.getByLabel('user_plan.assigned 模式').click()
  await page.getByRole('option', { name: '影子对比', exact: true }).click()
  await expect(page.getByText('已切换生产者模式')).toBeVisible()
})

test('user notification preferences show bindings, the allowed matrix, language and the inbox', async ({ page, baseURL }) => {
  await ensureAdmin(page.request, baseURL!)
  const headers = { origin: baseURL! }
  const adminApi = async (path: string, data: unknown, method = 'POST') =>
    page.request.fetch(`/api/admin${path}`, {
      headers: { ...headers, 'content-type': 'application/json' },
      method, data: data === undefined ? undefined : JSON.stringify(data),
    })
  await adminApi('/system/registration', { mode: 'invite' }, 'PUT')
  const invite = await (await adminApi('/invites', {})).json() as { invite: { code: string } }
  const code = await seedRegisterVerification(userEmail)
  const registered = await page.request.post('/api/register', {
    headers,
    data: { username: 'member', password: userPassword, email: userEmail, inviteCode: invite.invite.code, code },
  })
  expect(registered.ok()).toBe(true)
  // Registration signs the member in; land on the preference page directly.
  await page.goto('/me/notifications')

  await expect(page.getByRole('heading', { name: '通知偏好' })).toBeVisible()
  await expect(page.getByRole('heading', { name: '渠道绑定状态' })).toBeVisible()
  await expect(page.getByText('站内收件箱始终可用')).toBeVisible()
  await expect(page.getByText(`已绑定 ${userEmail}`)).toBeVisible()

  // The matrix lists only administrator-allowed combos; optional items start
  // off (default) and the user can switch them on.
  const expiringInapp = page.getByRole('switch', { name: '套餐即将到期 · 站内' })
  await expect(expiringInapp).toBeVisible()
  await expect(expiringInapp).not.toBeChecked()
  await expiringInapp.check()
  await expect(page.getByText('通知偏好已保存')).toBeVisible()
  await expect(expiringInapp).toBeChecked()

  // Language preference round-trips.
  await page.getByLabel('通知语言').click()
  await page.getByRole('option', { name: 'en-US', exact: true }).click()
  await expect(page.getByText('语言偏好已保存')).toBeVisible()

  // The inbox starts empty and stays available.
  await expect(page.getByRole('heading', { name: '站内通知' })).toBeVisible()
  await expect(page.getByText('暂无站内通知')).toBeVisible()
  await expect(page.getByText(/共 0 条/)).toBeVisible()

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
  const tgGroup = page.getByRole('region', { name: /Telegram（telegram）/ })
  await expect(tgGroup.getByLabel('Bot Token 的 secret 引用名')).toHaveValue('TELEGRAM_BOT_TOKEN')
  await expect(tgGroup.getByLabel('Webhook Secret 的 secret 引用名')).toHaveValue('TELEGRAM_WEBHOOK_SECRET')
  await expect(tgGroup.getByRole('button', { name: '注册 Webhook（setWebhook）' })).toBeVisible()

  // Register a member and open the preference page.
  await adminApi('/system/registration', { mode: 'invite' }, 'PUT')
  const invite = await (await adminApi('/invites', {})).json() as { invite: { code: string } }
  const code = await seedRegisterVerification('tgmember@example.com')
  const registered = await page.request.post('/api/register', {
    headers,
    data: { username: 'tgmember', password: userPassword, email: 'tgmember@example.com', inviteCode: invite.invite.code, code },
  })
  expect(registered.ok()).toBe(true)
  await page.goto('/me/notifications')
  await expect(page.getByText('Telegram：未绑定')).toBeVisible()

  // Generate the bind link (short-lived, one-time, deep link with the token).
  await page.getByRole('button', { name: '生成绑定链接' }).click()
  const link = page.getByRole('link', { name: /t\.me\/site_bot\?start=/ })
  await expect(link).toBeVisible()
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
  await expect(page.getByText('已解绑')).toBeVisible()
  await expect(page.getByText('Telegram：未绑定')).toBeVisible()
})
