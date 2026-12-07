import { expect, test } from '@playwright/test'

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

  await page.goto('/notifications')
  await expect(page).toHaveURL(/\/notifications\/policies$/)
  await expect(page.getByRole('heading', { name: '通知中心' })).toBeVisible()
  for (const label of ['通知策略', '通知渠道', '通知模板', '投递记录', '高级设置']) {
    await expect(page.getByRole('link', { name: label, exact: true })).toBeVisible()
  }

  // Policy matrix: business rows are editable, transactional rows are fixed.
  await expect(page.getByRole('heading', { name: '通知策略矩阵' })).toBeVisible()
  await expect(page.getByText('必达（不可关）').first()).toBeVisible()
  const assignedInapp = page.getByLabel('发放套餐 站内 策略')
  await expect(assignedInapp).toContainText('用户可关闭')
  await assignedInapp.click()
  await expect(page.getByRole('option', { name: '禁用', exact: true })).toBeVisible()
  await page.getByRole('option', { name: '禁用', exact: true }).click()
  await expect(page.getByText('通知策略已更新')).toBeVisible()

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
  const registered = await page.request.post('/api/register', {
    headers,
    data: { username: 'member', password: userPassword, email: userEmail, inviteCode: invite.invite.code },
  })
  expect(registered.ok()).toBe(true)
  // Registration signs the member in; land on the preference page directly.
  await page.goto('/me/notifications')

  await expect(page.getByRole('heading', { name: '通知偏好' })).toBeVisible()
  await expect(page.getByRole('heading', { name: '渠道绑定状态' })).toBeVisible()
  await expect(page.getByText('站内收件箱始终可用')).toBeVisible()
  await expect(page.getByText(`已绑定 ${userEmail}`)).toBeVisible()

  // The matrix lists only administrator-allowed combos and saves changes.
  const expiringInapp = page.getByRole('switch', { name: '套餐即将到期 · 站内' })
  await expect(expiringInapp).toBeVisible()
  await expect(expiringInapp).toBeChecked()
  await expiringInapp.uncheck()
  await expect(page.getByText('通知偏好已保存')).toBeVisible()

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
