import { seedRegisterVerification } from './verification-fixture'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'

// Capture the current admin settings and user pages at desktop and mobile widths.
const suffix = process.env.STAGE3_SHOT_SUFFIX || 'after'
const password = 'correct horse battery staple'
const userPassword = 'stage3 shots user password'
const shots = join(process.cwd(), 'development', 'screenshots', 'user-settings')
const nodeLine = `ss://${btoa('aes-128-gcm:password')}@shots.example.com:8388#ShotsNode`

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

async function post(page: Page, path: string, data: Record<string, unknown>, method: 'POST' | 'PUT' = 'POST') {
  const response = await page.evaluate(async ({ method, path, data }) => {
    const res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    })
    return { status: res.status, body: await res.text() }
  }, { method, path, data })
  expect(response.status, `${path} ${response.body}`).toBeLessThan(300)
  return JSON.parse(response.body)
}

async function registerPlanUser(page: Page, browser: import('@playwright/test').Browser, baseURL: string) {
  const headers = { origin: new URL(baseURL).origin }
  expect((await page.request.put('/api/admin/system/registration', { headers, data: { mode: 'invite' } })).ok()).toBe(true)
  const invitations = await page.request.post('/api/admin/invitations', { headers, data: { type: 'batch', count: 1 } })
  const inviteCode = (await invitations.json()).invitations[0].code as string
  const username = `stage3-shots-${randomUUID().slice(0, 8)}`
  // Register in a throwaway context so the admin session in the main page survives.
  const regPage = await browser.newPage({ baseURL })
  let user: { id: string }
  try {
    const registered = await regPage.request.post('/api/register', {
      headers, data: { username, password: userPassword, email: `${username}@example.com`, code: await seedRegisterVerification(`${username}@example.com`), inviteCode },
    })
    expect(registered.status()).toBe(201)
    user = (await registered.json<{ user: { id: string } }>()).user
  } finally {
    await regPage.close()
  }
  await post(page, '/api/admin/catalog/sources', { type: 'manual', name: 'Shots source', content: nodeLine })
  const catalog = await page.evaluate(async () => (await fetch('/api/admin/catalog', { credentials: 'same-origin' })).json())
  const nodeId = catalog.nodes[0].id as string
  const { plan } = await post(page, '/api/admin/plan-definitions', {
    name: 'Shots plan', durationSeconds: null,
  })
  await post(page, `/api/admin/plan-definitions/${plan.id}/nodes`, { includedNodeIds: [nodeId] }, 'PUT')
  await post(page, `/api/admin/users/${user.id}/plans`, { planId: plan.id, durationMode: 'permanent' })
  return username
}

test('captures the admin unified page nodes section', async ({ page, baseURL }) => {
  test.setTimeout(120_000)
  mkdirSync(shots, { recursive: true })
  await ensureAdmin(page, baseURL!)
  await signIn(page, 'admin')
  await expect(page).toHaveURL(/\/dashboard$/)
  for (const [name, hash] of [
    ['stage3-admin-nodes', '#user-settings-nodes'],
  ] as const) {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`/system/user-settings${hash}`)
    await page.waitForLoadState('networkidle')
    await expect(page.locator('#user-settings-mine').getByRole('heading', { name: '个人中心', exact: true })).toBeVisible()
    await expect(page.locator('[data-setting-key="user_settings.nodes.page_enabled"]')).toHaveCount(0)
    await expect(page.locator('[data-setting-key="user_settings.nodes.default_view"]')).toBeVisible()
    await page.locator(hash).scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(shots, `${name}-${suffix}-1440.png`), fullPage: true })

    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`/system/user-settings${hash}`)
    await page.waitForLoadState('networkidle')
    await expect(page.locator('#user-settings-mine').getByRole('heading', { name: '个人中心', exact: true })).toBeVisible()
    await page.screenshot({ path: join(shots, `${name}-${suffix}-390.png`), fullPage: true })
  }
})

test('captures the user subscription and nodes pages', async ({ page, browser, baseURL }) => {
  test.setTimeout(180_000)
  mkdirSync(shots, { recursive: true })
  await ensureAdmin(page, baseURL!)
  await signIn(page, 'admin')
  await expect(page).toHaveURL(/\/dashboard$/)
  const username = await registerPlanUser(page, browser, baseURL!)

  const userPage = await browser.newPage({ baseURL })
  try {
    await signIn(userPage, username, userPassword)
    await expect(userPage).toHaveURL(/\/home$/)
    for (const [name, path] of [
      ['stage3-user-subscriptions', '/subscriptions'],
      ['stage3-user-nodes', '/nodes'],
    ] as const) {
      await userPage.setViewportSize({ width: 1440, height: 900 })
      await userPage.goto(path)
      await userPage.waitForLoadState('networkidle')
      await expect(userPage.getByRole('heading', { name: name.endsWith('subscriptions') ? '我的订阅' : '我的节点' })).toBeVisible()
      await userPage.screenshot({ path: join(shots, `${name}-${suffix}-1440.png`), fullPage: true })

      await userPage.setViewportSize({ width: 390, height: 844 })
      await userPage.goto(path)
      await userPage.waitForLoadState('networkidle')
      await userPage.screenshot({ path: join(shots, `${name}-${suffix}-390.png`), fullPage: true })
    }

  } finally {
    await userPage.close()
  }
})
