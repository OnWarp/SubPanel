import { seedRegisterVerification } from './verification-fixture'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'

// 改前/改后基准截图：STAGE2_SHOT_SUFFIX=before|after（默认 after）。
// 覆盖本阶段受影响页面：统一设置页、旧用户导航页、旧快捷入口页、用户端首页。
const suffix = process.env.STAGE2_SHOT_SUFFIX || 'after'
const password = 'correct horse battery staple'
const userPassword = 'mobile-nav-user-pass-123'
const shots = join(process.cwd(), 'development', 'screenshots', 'user-settings')

async function signIn(page: Page, username: string, secret = password) {
  await page.goto('/login')
  await page.getByLabel('用户名', { exact: true }).fill(username)
  await page.getByLabel('密码', { exact: true }).fill(secret)
  await page.getByRole('button', { name: '登录', exact: true }).click()
}

async function ensureAdmin(page: Page, baseURL: string) {
  const headers = { origin: new URL(baseURL).origin }
  if (!(await (await page.request.get('/api/bootstrap')).json()).initialized) {
    expect((await page.request.post('/api/setup', {
      headers, data: { username: 'admin', password, setupSecret: process.env.BOOTSTRAP_SECRET },
    })).status()).toBe(201)
  }
}

async function registerInviteUser(page: Page, baseURL: string) {
  const headers = { origin: new URL(baseURL).origin }
  expect((await page.request.put('/api/admin/system/registration', {
    headers, data: { mode: 'invite' },
  })).ok()).toBe(true)
  const invitations = await page.request.post('/api/admin/invitations', {
    headers, data: { type: 'batch', count: 1 },
  })
  expect(invitations.ok()).toBe(true)
  const inviteCode = (await invitations.json()).invitations[0].code as string
  const username = `stage2-user-${randomUUID().slice(0, 8)}`
  expect((await page.request.post('/api/register', {
    headers, data: { username, password: userPassword, email: `${username}@example.com`, code: await seedRegisterVerification(`${username}@example.com`), inviteCode },
  })).status()).toBe(201)
  return { username, inviteCode }
}

test('captures the affected admin pages before and after the stage 2 wiring', async ({ page, baseURL }) => {
  test.setTimeout(120_000)
  mkdirSync(shots, { recursive: true })
  await ensureAdmin(page, baseURL!)
  await signIn(page, 'admin')
  await expect(page).toHaveURL(/\/dashboard$/)

  for (const [name, path] of [
    ['user-settings', '/system/user-settings'],
    ['user-navigation', '/system/user-navigation'],
    ['home-shortcuts', '/system/home-shortcuts'],
  ] as const) {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(path)
    await page.waitForLoadState('networkidle')
    await page.screenshot({ path: join(shots, `${name}-${suffix}-1440.png`), fullPage: true })

    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(path)
    await page.waitForLoadState('networkidle')
    await page.screenshot({ path: join(shots, `${name}-${suffix}-390.png`), fullPage: true })
  }
})

test('captures the user home page with dock and shortcuts', async ({ page, browser, baseURL }) => {
  test.setTimeout(120_000)
  await ensureAdmin(page, baseURL!)
  await signIn(page, 'admin')
  await expect(page).toHaveURL(/\/dashboard$/)
  const { username } = await registerInviteUser(page, baseURL!)
  const userPage = await browser.newPage({ baseURL })
  try {
    await userPage.setViewportSize({ width: 390, height: 844 })
    await signIn(userPage, username, userPassword)
    await expect(userPage).toHaveURL(/\/home$/)
    await userPage.waitForLoadState('networkidle')
    await userPage.screenshot({ path: join(shots, `user-home-${suffix}-390.png`), fullPage: true })

    await userPage.setViewportSize({ width: 1440, height: 900 })
    await userPage.waitForLoadState('networkidle')
    await userPage.screenshot({ path: join(shots, `user-home-${suffix}-1440.png`), fullPage: true })
  } finally {
    await userPage.close()
  }
})
