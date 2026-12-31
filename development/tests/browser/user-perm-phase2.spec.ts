import { seedRegisterVerification } from './verification-fixture'
import { randomUUID } from 'node:crypto'
import { expect, test, type APIRequestContext } from '@playwright/test'

const adminPassword = 'correct horse battery staple'
const password = 'phase two member password'
const downloadUrl = 'https://example.com/phase-two.exe'

function write(request: APIRequestContext, origin: string, path: string, method: string, data: object) {
  return request.fetch(path, { method, data, headers: { origin } })
}

test('checks feature access before showing member entry points, articles or download links', async ({ page, browser, baseURL }) => {
  test.setTimeout(60_000)
  const origin = new URL(baseURL!).origin
  const admin = (path: string, method: string, data: object) => write(page.request, origin, path, method, data)
  const bootstrap = await page.request.get('/api/bootstrap')
  expect(bootstrap.ok()).toBe(true)
  if (!(await bootstrap.json()).initialized) {
    expect((await admin('/api/setup', 'POST', {
      username: 'admin', password: adminPassword, setupSecret: process.env.BOOTSTRAP_SECRET,
    })).status()).toBe(201)
  }
  expect((await admin('/api/login', 'POST', { username: 'admin', password: adminPassword })).ok()).toBe(true)
  expect((await admin('/api/admin/system/registration', 'PUT', { mode: 'invite' })).ok()).toBe(true)
  const invite = await admin('/api/admin/invitations', 'POST', { type: 'batch', count: 1 })
  expect(invite.status()).toBe(201)
  const { invitations: [{ code }] } = await invite.json()
  const category = await admin('/api/admin/kb/categories', 'POST', { name: '阶段 2 分类' })
  expect(category.status()).toBe(201)
  const article = await admin('/api/admin/kb/articles', 'POST', {
    categoryId: (await category.json()).category.id, title: '阶段 2 验证文章', content: '阶段 2 验证正文', published: true,
  })
  expect(article.status()).toBe(201)
  const articlePath = `/kb/${(await article.json()).article.id}`
  expect((await admin('/api/admin/apps', 'POST', {
    name: '阶段 2 验证客户端', description: '', enabled: true, sortOrder: 0, platforms: [{ platform: 'windows', downloadUrl }],
  })).status()).toBe(201)

  const context = await browser.newContext({ baseURL })
  try {
    const member = await context.newPage()
    const username = `phase2-${randomUUID().slice(0, 8)}`
    const registered = await write(member.request, origin, '/api/register', 'POST', {
      username, password, email: `${username}@example.com`, code: await seedRegisterVerification(`${username}@example.com`), inviteCode: code,
    })
    expect(registered.status()).toBe(201)
    const { user } = await registered.json()
    const shortcuts = member.getByRole('navigation', { name: '快捷入口' })
    const downloadShortcut = shortcuts.locator('a[href="/downloads"]')
    await member.goto('/home')
    await downloadShortcut.click()
    // 下载走同源代理链接，不再直出存储的下载地址。
    await expect(member.locator('a[href^="/api/apps/"][href*="?download="]')).toBeVisible()
    await expect(member.locator(`a[href="${downloadUrl}"]`)).toHaveCount(0)
    await member.goto('/me')
    const directory = member.getByRole('navigation', { name: '常用功能' })
    await expect(directory.getByRole('link', { name: '下载', exact: true })).toBeVisible()
    await directory.getByRole('link', { name: '知识库', exact: true }).click()
    await member.getByRole('link', { name: /阶段 2 验证文章/ }).click()
    await expect(member.getByText('阶段 2 验证正文')).toBeVisible()

    expect((await admin(`/api/admin/users/${user.id}/permissions`, 'PATCH', {
      version: 1, changes: { 'knowledge.read': 'deny', 'app.download': 'deny' },
    })).ok()).toBe(true)

    await member.getByRole('link', { name: '返回知识库' }).click()
    await expect(member.getByRole('alert')).toContainText('无权执行此操作')
    await expect(member.getByText('阶段 2 验证文章')).toHaveCount(0)
    await member.goto(articlePath)
    await expect(member.getByRole('alert')).toContainText('无权执行此操作')
    await expect(member.getByText('阶段 2 验证正文')).toHaveCount(0)
    await member.goto('/me')
    await expect(directory.getByRole('link', { name: '公告', exact: true })).toBeVisible()
    await expect(directory.getByRole('link', { name: '知识库', exact: true })).toHaveCount(0)
    await expect(directory.getByRole('link', { name: '下载', exact: true })).toHaveCount(0)
    await member.goto('/home')
    await expect(shortcuts.getByRole('link', { name: '节点', exact: true })).toBeVisible()
    await expect(downloadShortcut).toHaveCount(0)
    await member.goto('/apps')
    await expect(member.getByText('下载暂未开放', { exact: true })).toBeVisible()
    await expect(member.locator(`a[href="${downloadUrl}"]`)).toHaveCount(0)
    await expect(member.locator('a[href^="/api/apps/"][href*="?download="]')).toHaveCount(0)
  } finally {
    await context.close()
  }
})
