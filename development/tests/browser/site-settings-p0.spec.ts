import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'

const password = 'correct horse battery staple'
const shots = join(process.cwd(), 'development', 'screenshots', 'subpanel-site-settings')

async function signIn(page: Page, baseURL: string) {
  const headers = { origin: new URL(baseURL).origin }
  if (!(await (await page.request.get('/api/bootstrap')).json()).initialized) {
    expect((await page.request.post('/api/setup', {
      headers, data: { username: 'admin', password, setupSecret: process.env.BOOTSTRAP_SECRET },
    })).status()).toBe(201)
  }
  await page.goto('/login')
  await page.screenshot({ path: join(shots, '01-old-panel-login.png'), fullPage: true })
  await page.getByLabel('用户名', { exact: true }).fill('admin')
  await page.getByLabel('密码', { exact: true }).fill(password)
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page).toHaveURL(/\/dashboard$/)
  await page.screenshot({ path: join(shots, '02-old-panel-dashboard.png'), fullPage: true })
}

test.describe.serial('P0 site settings compatibility', () => {
  test.beforeAll(() => {
    mkdirSync(shots, { recursive: true })
  })

  test('old panel address still loads after migration', async ({ page, baseURL }) => {
    await signIn(page, baseURL!)
    await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible()
  })

  test('new settings win and the old subscription route stays mounted', async ({ page, baseURL }) => {
    await signIn(page, baseURL!)
    const headers = { origin: new URL(baseURL!).origin }
    const current = await page.request.get('/api/admin/site/settings')
    expect(current.status()).toBe(200)
    const body = await current.json()
    expect(body.settings.source).toBe('site_settings')
    expect(body.settings.primaryDomainId).toBeTruthy()
    expect(body.settings.subscriptionDomainId).toBeTruthy()
    const version = body.settings.version as number
    const renamed = await page.request.patch('/api/admin/site/settings', {
      headers: { ...headers, 'if-match': `"${version}"` },
      data: { siteName: 'Panel P0', version },
    })
    expect(renamed.status()).toBe(200)
    expect((await renamed.json()).settings.siteName).toBe('Panel P0')
    const reread = await page.request.get('/api/admin/site/settings')
    expect((await reread.json()).settings.siteName).toBe('Panel P0')

    const legacyToken = 'p0legacytoken01'
    const subscription = await page.request.get(`/s/${legacyToken}`, { headers: { accept: 'application/json' } })
    expect(subscription.status()).toBe(404)
    expect(subscription.headers()['content-type'] ?? '').toContain('application/json')
    expect(await subscription.json()).toMatchObject({ error: { code: 'SUBSCRIPTION_NOT_FOUND' } })
    expect(subscription.headers().location).toBeUndefined()
    await page.screenshot({ path: join(shots, '03-settings-preferred.png'), fullPage: true })
  })

  test('a missing site_settings row falls back to the legacy primary', async ({ page, baseURL }) => {
    await signIn(page, baseURL!)
    const wrangler = join(process.cwd(), 'node_modules', 'wrangler', 'bin', 'wrangler.js')
    execFileSync(process.execPath, [
      wrangler, 'd1', 'execute', 'subpanel-d1', '--local', '--command',
      "DELETE FROM site_settings WHERE id = 'default'",
    ], { cwd: process.cwd(), stdio: 'pipe' })
    const fallback = await page.request.get('/api/admin/site/settings')
    expect(fallback.status()).toBe(200)
    const body = await fallback.json()
    expect(body.settings.source).toBe('legacy')
    expect(body.settings.siteName).toBe('SubPanel')
    expect(body.settings.subscriptionDomainId).toBeTruthy()
    await page.goto('/dashboard')
    await expect(page).toHaveURL(/\/dashboard$/)
    await page.screenshot({ path: join(shots, '04-legacy-fallback.png'), fullPage: true })
    const subscription = await page.request.get('/s/p0legacytoken01', { headers: { accept: 'application/json' } })
    expect(subscription.status()).toBe(404)
    expect(await subscription.json()).toMatchObject({ error: { code: 'SUBSCRIPTION_NOT_FOUND' } })
  })
})
