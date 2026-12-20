import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { BLUE_PNG, GREEN_PNG } from '../fixtures/site-images'

const password = 'correct horse battery staple'
const settingsUrl = '/api/admin/site/settings'
const publicUrl = '/api/public/site'
const shots = join(process.cwd(), 'development/screenshots/subpanel-site-settings')
const settingsTabs = (page: Page) => page.getByRole('navigation', { name: '站点设置', exact: true })
const activeVersion = (page: Page) => page.getByText(/^版本 \d+$/u)
const saveButton = (page: Page) => page.getByRole('button', { name: '保存设置', exact: true })
const logoField = (page: Page) => page.locator('#site-field-logoAssetId')
const darkLogoField = (page: Page) => page.locator('#site-field-logoDarkAssetId')
const faviconField = (page: Page) => page.locator('#site-field-faviconAssetId')
const image = (base64: string) => ({ name: 'brand.png', mimeType: 'image/png', buffer: Buffer.from(base64, 'base64') })

async function signIn(page: Page, baseURL: string) {
  const headers = { origin: new URL(baseURL).origin }
  if (!(await (await page.request.get('/api/bootstrap')).json()).initialized) {
    const setup = await page.request.post('/api/setup', {
      headers, data: { username: 'admin', password, setupSecret: process.env.BOOTSTRAP_SECRET },
    })
    expect(setup.status()).toBe(201)
  }
  expect((await page.request.post('/api/login', { headers, data: { username: 'admin', password } })).status()).toBe(200)
  await page.goto('/system/site')
  await expect(activeVersion(page)).toBeVisible()
  return headers
}

test.use({ viewport: { width: 1440, height: 1100 } })

test.beforeAll(() => { mkdirSync(shots, { recursive: true }) })
test.setTimeout(90_000)

test('saves the four tabs independently, locates errors and preserves drafts', async ({ page, baseURL }) => {
  const headers = await signIn(page, baseURL!)
  const { settings: before } = await (await page.request.get(settingsUrl)).json()
  const originalPublic = await (await page.request.get(publicUrl)).json()
  const name = page.getByLabel('站点名称', { exact: true })
  await name.fill(' ')
  await saveButton(page).click()
  await expect(name).toHaveAttribute('aria-invalid', 'true')
  await expect(name).toBeFocused()
  await expect(page.getByText('不能为空', { exact: true })).toBeVisible()
  await name.fill('P2 Test Panel')
  await page.getByLabel('简称', { exact: true }).fill('P2 Panel')
  await expect(settingsTabs(page).getByRole('link', { name: '基本信息 · 未保存' })).toBeVisible()
  await expect(page.getByRole('complementary', { name: '草稿预览' }).getByText('P2 Test Panel').first()).toBeVisible()
  await expect(page).toHaveTitle(originalPublic.siteName)
  expect(await (await page.request.get(publicUrl)).json()).toEqual(originalPublic)
  await page.screenshot({ path: join(shots, 'p2-01-basic-draft.png'), fullPage: true })

  await page.getByRole('navigation', { name: '系统设置导航' }).getByRole('link', { name: '注册设置' }).click()
  const leave = page.getByRole('dialog', { name: '离开站点设置？' })
  await expect(leave).toBeVisible()
  await leave.getByRole('button', { name: '取消' }).click()
  await expect(name).toHaveValue('P2 Test Panel')

  await settingsTabs(page).getByRole('link', { name: '高级设置' }).click()
  await page.getByLabel('默认语言', { exact: true }).click()
  await page.getByRole('option', { name: 'English' }).click()
  const indexing = page.getByLabel('允许搜索引擎索引公开页面')
  if (!(await indexing.isChecked())) await indexing.check()
  await saveButton(page).click()
  await expect(activeVersion(page)).toHaveText(`版本 ${before.version + 1}`)
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  expect((await (await page.request.get(publicUrl)).json()).siteName).toBe(originalPublic.siteName)
  expect((await page.request.get('/login', { headers: { accept: 'text/html' } })).headers()['x-robots-tag']).toBe('index')
  expect((await page.request.get('/home', { headers: { accept: 'text/html' } })).headers()['x-robots-tag']).toBe('noindex')
  expect(await (await page.request.get('/robots.txt')).text()).toContain('Allow: /login$')
  await page.screenshot({ path: join(shots, 'p2-02-advanced.png'), fullPage: true })

  await settingsTabs(page).getByRole('link', { name: '基本信息 · 未保存' }).click()
  await expect(name).toHaveValue('P2 Test Panel')
  await saveButton(page).click()
  await expect(activeVersion(page)).toHaveText(`版本 ${before.version + 2}`)
  await expect(page).toHaveTitle('P2 Test Panel')

  await settingsTabs(page).getByRole('link', { name: '域名管理' }).click()
  const roles = page.getByRole('navigation', { name: '域名用途' })
  await roles.getByRole('link', { name: '订阅域名' }).click()
  await expect(page).toHaveURL(/\/system\/site\?siteTab=domains&domainKind=subscription$/u)
  await page.getByRole('button', { name: '添加域名' }).click()
  const dialog = page.getByRole('dialog', { name: '添加域名' })
  await dialog.getByLabel('域名', { exact: true }).fill('p2-domain.example.test')
  await dialog.getByRole('button', { name: '添加', exact: true }).click()
  await expect(page.getByRole('radiogroup', { name: '订阅域名主链接' }).getByText('p2-domain.example.test')).toBeVisible()
  const domainDetail = page.getByRole('dialog', { name: 'p2-domain.example.test' })
  await domainDetail.getByRole('button', { name: '关闭' }).click()
  await page.screenshot({ path: join(shots, 'p2-03-domains.png'), fullPage: true })

  await settingsTabs(page).getByRole('link', { name: '品牌外观' }).click()
  const accent = page.getByLabel('品牌强调色')
  await accent.fill('#fff')
  await saveButton(page).click()
  await expect(accent).toHaveAttribute('aria-invalid', 'true')
  await accent.fill('#336699')
  const latest = (await (await page.request.get(settingsUrl)).json()).settings.version
  const external = await page.request.patch(settingsUrl, { headers, data: { version: latest, footerText: 'P2 footer' } })
  expect(external.status()).toBe(200)
  await saveButton(page).click()
  await expect(page.getByText('站点配置版本不匹配', { exact: true })).toBeVisible()
  await expect(accent).toHaveValue('#336699')
  await page.getByRole('button', { name: '载入最新版本并保留草稿' }).click()
  await expect(activeVersion(page)).toHaveText(`版本 ${latest + 1}`)
  await saveButton(page).click()
  await expect(activeVersion(page)).toHaveText(`版本 ${latest + 2}`)
  expect(await (await page.request.get(publicUrl)).json()).toMatchObject({ accentColor: '#336699', footerText: 'P2 footer' })
})

test('publishes versioned images across the admin, auth and user views with dark and failure fallbacks', async ({ page, browser, baseURL }) => {
  const headers = await signIn(page, baseURL!)
  await settingsTabs(page).getByRole('link', { name: '品牌外观' }).click()
  const firstConfig = await page.request.get(publicUrl)
  const before = await firstConfig.json()
  const tag = firstConfig.headers().etag
  expect(Object.keys(before).sort()).toEqual([
    'accentColor', 'contactEmail', 'defaultLocale', 'faviconUrl', 'footerText', 'indexingEnabled', 'logoDarkUrl',
    'logoUrl', 'maintenanceEnabled', 'maintenanceMessage', 'siteDescription', 'siteName', 'siteShortName', 'supportUrl',
  ])
  expect((await page.request.get(publicUrl, { headers: { 'if-none-match': tag } })).status()).toBe(304)
  await logoField(page).setInputFiles(image(BLUE_PNG))
  await faviconField(page).setInputFiles(image(GREEN_PNG))
  const preview = page.getByRole('complementary', { name: '草稿预览' })
  await expect(preview.locator('img').first()).toHaveAttribute('src', /^blob:/u)
  expect(await (await page.request.get(publicUrl)).json()).toEqual(before)
  await page.screenshot({ path: join(shots, 'p2-04-brand-draft.png'), fullPage: true })
  await page.setViewportSize({ width: 390, height: 1000 })
  const formBounds = await page.locator('.site-settings-grid form').boundingBox()
  const previewBounds = await preview.boundingBox()
  expect(previewBounds!.y).toBeGreaterThanOrEqual(formBounds!.y + formBounds!.height)
  await page.screenshot({ path: join(shots, 'p2-07-mobile-settings.png'), fullPage: true })
  await page.setViewportSize({ width: 1440, height: 1100 })
  await saveButton(page).click()
  await expect(saveButton(page)).toBeDisabled()
  await expect(page.locator('.sidebar-brand img')).toHaveAttribute('src', /^\/api\/public\/site\/assets\//u)
  const published = await page.request.get(publicUrl, { headers: { 'if-none-match': tag } })
  expect(published.status()).toBe(200)
  const initial = await published.json()
  expect(initial.logoUrl).toBeTruthy()
  expect(initial.faviconUrl).toBeTruthy()
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', initial.faviconUrl)
  expect((await page.request.get(initial.logoUrl)).headers()['content-type']).toBe('image/png')

  const guest = await browser.newContext({ baseURL, colorScheme: 'dark', viewport: { width: 390, height: 844 } })
  await guest.addInitScript(() => {
    localStorage.setItem('subpanel:layout:guest:theme', 'dark')
    localStorage.setItem('subpanel.theme', 'dark')
  })
  const guestPage = await guest.newPage()
  await guestPage.goto('/login')
  await expect(guestPage.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(guestPage.locator('.auth-topbar img')).toHaveAttribute('src', initial.logoUrl)
  await expect(guestPage.locator('link[rel="icon"]')).toHaveAttribute('href', initial.faviconUrl)
  await expect(guestPage).toHaveTitle(initial.siteName)
  await guestPage.screenshot({ path: join(shots, 'p2-05-dark-mobile-login.png'), fullPage: true })

  await logoField(page).setInputFiles(image(GREEN_PNG))
  await darkLogoField(page).setInputFiles(image(BLUE_PNG))
  await faviconField(page).setInputFiles(image(BLUE_PNG))
  await saveButton(page).click()
  await expect(page.locator('.sidebar-brand img')).toHaveAttribute('src', initial.faviconUrl)
  const replaced = await (await page.request.get(publicUrl)).json()
  expect(replaced.logoUrl).not.toBe(initial.logoUrl)
  expect(replaced.faviconUrl).not.toBe(initial.faviconUrl)
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', replaced.faviconUrl)

  await guestPage.unrouteAll()
  await guestPage.route(`**${replaced.logoDarkUrl}`, route => route.abort())
  await guestPage.route(`**${replaced.logoUrl}`, route => route.abort())
  await guestPage.reload()
  await expect(guestPage).toHaveTitle(replaced.siteName)
  await expect(guestPage.locator('.auth-topbar img')).toHaveAttribute('src', '/logo.png')
  // Favicon and the dark Logo deliberately share bytes in this replacement.
  await expect(guestPage.locator('link[rel="icon"]')).toHaveAttribute('href', '/logo.png')
  await guestPage.unrouteAll()
  await guestPage.route(`**${replaced.logoDarkUrl}`, route => route.abort())
  await guestPage.reload()
  await expect(guestPage.locator('.auth-topbar img')).toHaveAttribute('src', replaced.logoUrl)
  await guestPage.unrouteAll()
  await guestPage.route(`**${publicUrl}`, route => route.abort())
  await guestPage.reload()
  await expect(guestPage).toHaveTitle('SubPanel')
  await expect(guestPage.locator('.auth-topbar img')).toHaveAttribute('src', '/logo.png')
  await guestPage.unrouteAll()

  expect((await page.request.put('/api/admin/system/registration', { headers, data: { mode: 'invite' } })).status()).toBe(200)
  const inviteResponse = await page.request.post('/api/admin/invitations', { headers, data: { type: 'batch', count: 1 } })
  expect(inviteResponse.status()).toBe(201)
  const { invitations: [invite] } = await inviteResponse.json()
  await guestPage.goto(`/register?inviteCode=${invite.code}`)
  await expect(guestPage.locator('.auth-topbar img')).toHaveAttribute('src', replaced.logoDarkUrl)
  await expect(guestPage.locator('link[rel="icon"]')).toHaveAttribute('href', replaced.faviconUrl)
  const registered = await guestPage.request.post('/api/register', {
    headers, data: { username: 'p2-member', password, email: 'p2-member@example.test', inviteCode: invite.code },
  })
  expect(registered.status()).toBe(201)
  await guestPage.goto('/home')
  await expect(guestPage.locator('.site-mobile-brand img')).toHaveAttribute('src', replaced.logoDarkUrl)
  await expect(guestPage).toHaveTitle(replaced.siteName)
  await expect(guestPage.locator('link[rel="icon"]')).toHaveAttribute('href', replaced.faviconUrl)
  await guestPage.screenshot({ path: join(shots, 'p2-06-user-mobile.png'), fullPage: true })
  await guest.close()
})
