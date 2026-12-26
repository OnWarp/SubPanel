import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'

// Stage 3 before/after screenshots: STAGE3_SHOT_SUFFIX=before|after (default after).
// Pages affected by the subscription + nodes wiring: the unified admin page's
// 订阅/节点 sections, the user subscription page, the user nodes page, and (after
// only) the closed-nodes-page gate.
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
      headers, data: { username, password: userPassword, email: `${username}@example.com`, inviteCode },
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

async function changeSettings(page: Page, baseURL: string, changes: Record<string, unknown>) {
  const headers = { origin: new URL(baseURL).origin }
  const current = await (await page.request.get('/api/admin/system/user-settings')).json() as { revision: number }
  const response = await page.request.put('/api/admin/system/user-settings', {
    headers, data: { expectedRevision: current.revision, changes },
  })
  expect(response.status()).toBe(200)
}

test('captures the admin unified page subscription and nodes sections', async ({ page, baseURL }) => {
  test.setTimeout(120_000)
  mkdirSync(shots, { recursive: true })
  await ensureAdmin(page, baseURL!)
  await signIn(page, 'admin')
  await expect(page).toHaveURL(/\/dashboard$/)
  for (const [name, hash] of [
    ['stage3-admin-subscriptions', '#user-settings-subscriptions'],
    ['stage3-admin-nodes', '#user-settings-nodes'],
  ] as const) {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`/system/user-settings${hash}`)
    await page.waitForLoadState('networkidle')
    await expect(page.locator('#user-settings-mine').getByRole('heading', { name: '个人中心', exact: true })).toBeVisible()
    await page.locator(hash).scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(shots, `${name}-${suffix}-1440.png`), fullPage: true })

    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`/system/user-settings${hash}`)
    await page.waitForLoadState('networkidle')
    await expect(page.locator('#user-settings-mine').getByRole('heading', { name: '个人中心', exact: true })).toBeVisible()
    await page.screenshot({ path: join(shots, `${name}-${suffix}-390.png`), fullPage: true })
  }
})

test('captures the user subscription and nodes pages, plus the closed-nodes gate', async ({ page, browser, baseURL }) => {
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

    if (suffix === 'after') {
      await changeSettings(page, baseURL!, { 'user_settings.nodes.page_enabled': false })
      for (const width of [1440, 390] as const) {
        await userPage.setViewportSize({ width, height: width === 390 ? 844 : 900 })
        await userPage.goto('/nodes')
        await expect(userPage.getByText('该页面已被管理员关闭')).toBeVisible()
        await userPage.screenshot({ path: join(shots, `stage3-user-nodes-gate-after-${width}.png`), fullPage: true })
      }
    }
  } finally {
    await userPage.close()
  }
})
