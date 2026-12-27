import { seedRegisterVerification } from './verification-fixture'
import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'

const adminPassword = 'correct horse battery staple'
const password = 'profile test member password'

async function setupAdmin(page: Page) {
  await page.goto('/')
  const bootstrap = await (await page.request.get('/api/bootstrap')).json()
  if (!bootstrap.initialized) {
    const setup = await api(page, '/api/setup', 'POST', {
      username: 'admin', password: adminPassword, setupSecret: process.env.BOOTSTRAP_SECRET,
    })
    expect(setup.ok()).toBe(true)
  }
  expect((await api(page, '/api/login', 'POST', { username: 'admin', password: adminPassword })).ok()).toBe(true)
}

function api(page: Page, path: string, method: string, data: object) {
  return page.request.fetch(path, { method, data, headers: { origin: new URL(page.url()).origin } })
}

test('edits member and admin profile fields and grants and revokes rename permission', async ({ page, browser, baseURL }, testInfo) => {
  test.setTimeout(60_000)
  await setupAdmin(page)
  expect((await api(page, '/api/admin/system/registration', 'PUT', { mode: 'invite' })).ok()).toBe(true)
  const invite = await api(page, '/api/admin/invitations', 'POST', { type: 'batch', count: 1 })
  expect(invite.status()).toBe(201)
  const { invitations: [{ code }] } = await invite.json()
  const username = `phase1-${randomUUID().slice(0, 8)}`
  const context = await browser.newContext({ baseURL })
  try {
    const member = await context.newPage()
    await member.goto('/login')
    const registered = await api(member, '/api/register', 'POST', {
      username, password, email: `${username}@example.com`, code: await seedRegisterVerification(`${username}@example.com`), inviteCode: code,
    })
    expect(registered.status()).toBe(201)
    const { user } = await registered.json()

    await member.goto('/me')
    const profile = member.getByRole('region', { name: '账户信息' })
    await profile.getByRole('button', { name: '编辑显示名称', exact: true }).click()
    await expect(profile.getByRole('button', { name: '改名' })).toHaveCount(0)
    await member.getByLabel('显示名称', { exact: true }).fill('阶段一测试用户')
    await member.getByRole('button', { name: '保存', exact: true }).click()
    await expect(profile.getByText('阶段一测试用户')).toBeVisible()

    await page.goto(`/users/${user.id}?tab=profile`)
    await page.getByRole('button', { name: '编辑资料' }).click()
    await page.getByLabel('管理员备注', { exact: true }).fill('阶段一备注')
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await expect(page.getByText('阶段一备注', { exact: true })).toBeVisible()
    const effect = page.getByLabel('权限覆盖')
    const save = page.getByRole('button', { name: '保存权限' })
    const chooseEffect = async (label: string) => {
      await effect.click()
      await page.getByRole('option', { name: label, exact: true }).click()
      await expect(effect).toContainText(label)
    }
    await expect(effect).toContainText('继承默认')
    await expect(page.getByText(/有效结果 拒绝.*默认策略/)).toBeVisible()
    await chooseEffect('允许')
    await save.click()
    await expect(page.getByText(/有效结果 允许.*用户覆盖/)).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('admin-rename-permission.png') })

    await member.reload()
    await profile.getByRole('button', { name: '改名' }).click()
    await member.getByLabel('用户名', { exact: true }).fill(`${username}-new`)
    await member.getByRole('button', { name: '保存', exact: true }).click()
    await expect(profile.getByText(`${username}-new`, { exact: true })).toBeVisible()
    await member.screenshot({ path: testInfo.outputPath('me-profile-renamed.png') })

    for (const [override, label] of [['deny', '拒绝'], ['inherit', '继承默认']] as const) {
      await chooseEffect(label)
      await save.click()
      await expect(page.getByText(override === 'deny' ? /有效结果 拒绝.*用户覆盖/ : /有效结果 拒绝.*默认策略/)).toBeVisible()
    }
    await member.reload()
    await expect(profile.getByRole('button', { name: '编辑显示名称', exact: true })).toBeVisible()
    await expect(profile.getByRole('button', { name: '改名' })).toHaveCount(0)
    expect((await api(member, '/api/account/profile', 'PATCH', { username })).status()).toBe(403)
  } finally {
    await context.close()
  }
})

for (const width of [390, 1440]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`workspace shell at ${width}px in ${colorScheme} mode`, async ({ page, browser, baseURL }, testInfo) => {
      test.setTimeout(60_000)
      await page.setViewportSize({ width, height: 900 })
      await page.emulateMedia({ colorScheme })
      // Phase 6: the default theme is light; seed an explicit dark preference
      // so this test keeps asserting the dark rendering (admin layout JSON is
      // seeded from subpanel.theme on first login).
      if (colorScheme === 'dark') {
        await page.addInitScript(() => {
          localStorage.setItem('subpanel.theme', 'dark')
          localStorage.setItem('subpanel:layout:guest:theme', 'dark')
        })
      }
      await setupAdmin(page)
      const checkLayout = async (tab: Page, path: string) => {
        await tab.goto(path)
        await expect(tab.locator('html')).toHaveAttribute('data-theme', colorScheme)
        if (path === '/users' && width < 768) await expect(tab.locator('.app-layout')).not.toHaveAttribute('data-mobile-bar')
        else await expect(tab.locator('.app-layout')).toHaveAttribute('data-mobile-bar', 'floating')
        const workspace = tab.locator('.app-layout > .workspace')
        // 桌面是内嵌面板（表面色、发丝边、16px 圆角、软阴影），
        // 移动端全出血（表面色、无边框无圆角无阴影）。
        await expect(workspace).toHaveCSS('background-color', colorScheme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(28, 28, 28)')
        await expect(workspace).toHaveCSS('border-top-width', width < 768 ? '0px' : '1px')
        await expect(workspace).toHaveCSS('border-radius', width < 768 ? '0px' : '16px')
        if (width < 768) await expect(workspace).toHaveCSS('box-shadow', 'none')
        else await expect(workspace).not.toHaveCSS('box-shadow', 'none')
        if (path !== '/users') {
          expect(await workspace.evaluate(element => {
            const shell = element.parentElement!
            const frame = shell.getBoundingClientRect()
            const panel = element.getBoundingClientRect()
            const sidebar = shell.querySelector('.sidebar')!
            const sidebarBox = sidebar.getBoundingClientRect()
            const gap = parseFloat(getComputedStyle(shell).columnGap)
            return {
              left: panel.left - (sidebarBox.width ? sidebarBox.right + gap : frame.left),
              top: panel.top - frame.top,
              right: frame.right - panel.right,
              bottom: frame.bottom - panel.bottom,
            }
          })).toEqual(width < 768 ? { left: 0, top: 0, right: 0, bottom: 0 } : { left: 0, top: 12, right: 12, bottom: 12 })
        }
        if (path === '/me') {
          await expect(tab.locator('.upd-mine-overview')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
          await expect(tab.getByRole('navigation', { name: '常用功能' })).not.toHaveCSS('border-top-width', '0px')
        }
        await tab.screenshot({ path: testInfo.outputPath(`${path.slice(1).replaceAll('/', '-')}-${width}-${colorScheme}.png`) })
      }
      await checkLayout(page, '/users')
      expect((await api(page, '/api/admin/system/registration', 'PUT', { mode: 'invite' })).ok()).toBe(true)
      const { invitations: [{ code }] } = await (await api(page, '/api/admin/invitations', 'POST', { type: 'batch', count: 1 })).json()
      const username = `layout-${randomUUID().slice(0, 8)}`
      const context = await browser.newContext({ baseURL, colorScheme, viewport: { width, height: 900 } })
      try {
        const member = await context.newPage()
        if (colorScheme === 'dark') {
          await member.addInitScript(() => {
            localStorage.setItem('subpanel.theme', 'dark')
            localStorage.setItem('subpanel:layout:guest:theme', 'dark')
          })
        }
        await member.goto('/login')
        expect((await api(member, '/api/register', 'POST', {
          username, password, email: `${username}@example.com`, code: await seedRegisterVerification(`${username}@example.com`), inviteCode: code,
        })).ok()).toBe(true)
        for (const path of ['/me', '/subscriptions', '/me/plans']) await checkLayout(member, path)
        await member.evaluate(() => localStorage.setItem('subpanel:mobile-bar', 'inset'))
        await member.reload()
        await expect(member.locator('.app-layout')).toHaveAttribute('data-mobile-bar', 'inset')
        await expect(member.locator('.workspace')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
      } finally {
        await context.close()
      }
    })
  }
}
