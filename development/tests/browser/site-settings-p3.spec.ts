import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type APIRequestContext } from '@playwright/test'

const password = 'correct horse battery staple'
const settingsUrl = '/api/admin/site/settings'
const publicUrl = '/api/public/site'
const shots = join(process.cwd(), 'development/screenshots/subpanel-site-settings')
const message = 'P3 验收维护，请稍后再试。'

test.setTimeout(180_000)
test.use({ viewport: { width: 1440, height: 1000 } })

test('confirms maintenance, revalidates public config and preserves subscription and administrator access', async ({ page, browser, baseURL }) => {
  const headers = { origin: new URL(baseURL!).origin }
  const login = { username: 'admin', password }
  const post = (request: APIRequestContext, url: string, data: object) => request.post(url, { headers, data })
  if (!(await (await page.request.get('/api/bootstrap')).json()).initialized) {
    expect((await post(page.request, '/api/setup', { ...login, setupSecret: process.env.BOOTSTRAP_SECRET })).status()).toBe(201)
  }
  const admin = await post(page.request, '/api/login', login)
  expect(admin.status()).toBe(200)
  const { user } = await admin.json()
  async function create(url: string, data: object) {
    const response = await post(page.request, url, data)
    expect(response.status(), url).toBe(201)
    return response.json()
  }

  await create('/api/admin/catalog/sources', {
    type: 'manual', name: 'P3 maintenance fixture',
    content: `ss://${btoa('aes-128-gcm:fixture')}@p3.example.test:8388#P3`,
  })
  const { nodes } = await (await page.request.get('/api/admin/catalog')).json()
  const { plan } = await create('/api/admin/plan-definitions', {
    name: 'P3 maintenance fixture', durationSeconds: null,
  })
  expect((await page.request.put(`/api/admin/plan-definitions/${plan.id}/nodes`, { headers, data: { includedNodeIds: [nodes[0].id] } })).status()).toBe(200)
  await create(`/api/admin/users/${user.id}/plans`, {
    planId: plan.id, durationMode: 'permanent', startsAt: Date.now() - 60_000, idempotencyKey: crypto.randomUUID(),
  })
  const summary = await page.request.get('/api/user/subscription')
  expect(summary.status()).toBe(200)
  const { subscriptionUrl } = await summary.json()
  const download = new URL(subscriptionUrl).pathname
  const guest = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } })
  try {
    const initialDownload = await guest.request.get(download)
    expect(initialDownload.status()).toBe(200)
    const before = await guest.request.get(publicUrl)
    const tag = before.headers().etag
    expect((await guest.request.get(publicUrl, { headers: { 'if-none-match': tag } })).status()).toBe(304)
    const saved = await page.request.get(settingsUrl)
    expect(saved.headers()['cache-control']).toBe('no-store')
    const { settings } = await saved.json()

    expect((await page.goto('/system/site?siteTab=advanced'))?.status()).toBe(200)
    const enabled = page.getByLabel('维护模式', { exact: true })
    await enabled.check()
    await page.getByLabel('维护提示').fill(message)
    const save = page.getByRole('button', { name: '保存设置', exact: true })
    await save.click()
    const confirm = page.getByRole('dialog', { name: '开启维护模式？' })
    await expect(confirm).toBeVisible()
    mkdirSync(shots, { recursive: true })
    await page.screenshot({ path: join(shots, 'p3-01-maintenance-confirmation.png') })
    await confirm.getByRole('button', { name: '开启维护模式' }).click()
    await expect.poll(async () => (await (await page.request.get(settingsUrl)).json()).settings.version).toBe(settings.version + 1)

    const after = await guest.request.get(publicUrl, { headers: { 'if-none-match': tag } })
    expect(after.status()).toBe(200)
    expect(after.headers()['cdn-cache-control']).toBe('no-cache')
    expect(after.headers().etag).not.toBe(tag)
    expect(await after.json()).toMatchObject({ maintenanceEnabled: true, maintenanceMessage: message })
    const blockedApi = await guest.request.get('/api/account/subscription-platforms')
    expect(blockedApi.status()).toBe(503)
    expect(blockedApi.headers()['retry-after']).toBe('60')
    expect((await guest.request.get('/api/health')).status()).toBe(200)
    const stillDownloadable = await guest.request.get(download)
    expect(stillDownloadable.status()).toBe(200)
    expect(await stillDownloadable.text()).toBe(await initialDownload.text())

    const visitor = await guest.newPage()
    const blocked = await visitor.goto('/home')
    expect(blocked?.status()).toBe(503)
    expect(blocked?.headers()['retry-after']).toBe('60')
    await expect(visitor.getByText(message)).toBeVisible()
    await visitor.screenshot({ path: join(shots, 'p3-02-maintenance-mobile.png') })
    expect((await visitor.goto('/login'))?.status()).toBe(200)
    expect((await post(guest.request, '/api/login', login)).status()).toBe(200)
    expect((await visitor.goto('/system/site'))?.status()).toBe(200)
    await expect(visitor.getByRole('switch', { name: '维护模式', exact: true })).toBeChecked({ timeout: 15_000 })

    await enabled.evaluate(el => el.closest('label')?.click())
    await expect(enabled).not.toBeChecked()
    await save.click()
    await expect.poll(async () => (await (await page.request.get(settingsUrl)).json()).settings.version).toBe(settings.version + 2)
    await guest.clearCookies()
    expect((await visitor.goto('/home'))?.status()).toBe(200)
    expect(await (await guest.request.get(publicUrl)).json()).toMatchObject({ maintenanceEnabled: false })
  } finally {
    const { settings } = await (await page.request.get(settingsUrl)).json()
    if (settings.maintenanceEnabled) {
      await page.request.patch(settingsUrl, { headers, data: { version: settings.version, maintenanceEnabled: false } })
    }
    await guest.close()
  }
})

test('keeps brand variables editable in the notification mail template', async ({ page, baseURL }) => {
  const headers = { origin: new URL(baseURL!).origin }
  const credentials = { username: 'admin', password }
  if (!(await (await page.request.get('/api/bootstrap')).json()).initialized) {
    expect((await page.request.post('/api/setup', {
      headers, data: { ...credentials, setupSecret: process.env.BOOTSTRAP_SECRET },
    })).status()).toBe(201)
  }
  expect((await page.request.post('/api/login', { headers, data: credentials })).status()).toBe(200)
  await page.goto('/system/mail')
  await page.getByRole('button', { name: '编辑 verification' }).click()
  const dialog = page.getByRole('dialog', { name: '编辑邮件模板 · verification' })
  const title = dialog.getByLabel('标题', { exact: true })
  const body = dialog.getByLabel('正文', { exact: true })
  await expect(title).toHaveValue(/\{\{site_name\}\}/u)
  await body.fill('{{site_name}}\n{{logo_url}}\n{{code}}')
  mkdirSync(shots, { recursive: true })
  await page.screenshot({ path: join(shots, 'p3-03-mail-brand-variables.png') })
  await dialog.getByRole('button', { name: '保存模板' }).click()
  await expect(dialog).toBeHidden()
  const { templates } = await (await page.request.get('/api/admin/mail-templates')).json()
  expect(templates.find((template: { key: string }) => template.key === 'verification')?.body)
    .toBe('{{site_name}}\n{{logo_url}}\n{{code}}')
  expect((await page.request.delete('/api/admin/mail-templates/verification', { headers })).status()).toBe(204)
})
