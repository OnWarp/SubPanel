import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

const password = 'correct horse battery staple'
const shots = join(process.cwd(), 'development', 'screenshots', 'subpanel-site-settings')
const panelHost = 'p1-panel.example.test'
const subHost = 'p1-sub.example.test'
const pendingHost = 'p1-pending.example.test'

function originHeaders(baseURL: string) {
  return { origin: new URL(baseURL).origin }
}

function tokenDigest() {
  const wrangler = join(process.cwd(), 'node_modules', 'wrangler', 'bin', 'wrangler.js')
  const raw = execFileSync(process.execPath, [
    wrangler, 'd1', 'execute', 'subpanel-d1', '--local', '--json', '--command',
    "SELECT 'subscription_tokens' AS source, count(*) AS total FROM subscription_tokens UNION ALL SELECT 'p5_membership_tokens', count(*) FROM p5_membership_tokens",
  ], { cwd: process.cwd(), encoding: 'utf8' })
  // Compare only the stable rows: wrangler's meta.duration varies per run,
  // so comparing the raw stdout flakes on timing (0ms vs 1ms).
  const parsed = JSON.parse(raw) as Array<{ results?: unknown; success?: boolean }>
  return JSON.stringify(parsed.map((entry) => ({ results: entry.results ?? [], success: entry.success ?? true })))
}

async function signIn(page: Page, baseURL: string) {
  const headers = originHeaders(baseURL)
  if (!(await (await page.request.get('/api/bootstrap')).json()).initialized) {
    expect((await page.request.post('/api/setup', {
      headers, data: { username: 'admin', password, setupSecret: process.env.BOOTSTRAP_SECRET },
    })).status()).toBe(201)
  }
  await page.goto('/login')
  await page.getByLabel('用户名', { exact: true }).fill('admin')
  await page.getByLabel('密码', { exact: true }).fill(password)
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page).toHaveURL(/\/dashboard$/)
}

async function prove(request: APIRequestContext, baseURL: string, kind: 'panel' | 'subscription', id: string, hostname: string) {
  const headers = originHeaders(baseURL)
  const challenge = await request.post(`/api/admin/system/domains/${kind}/${id}/challenge`, { headers })
  expect(challenge.status()).toBe(200)
  const issued = (await challenge.json()).challenge as { nonce: string }
  const port = new URL(baseURL).port
  const proofResponse = await request.get(`http://127.0.0.1:${port}/.well-known/subpanel-verify?challenge=${issued.nonce}`, { headers: { host: `${hostname}:${port}` } })
  expect(proofResponse.status()).toBe(200)
  const proof = await proofResponse.json()
  const verified = await request.post(`/api/admin/system/domains/${kind}/${id}/verify`, { headers, data: { proof } })
  expect(verified.status()).toBe(200)
  const enabled = await request.patch(`/api/admin/system/domains/${kind}/${id}`, { headers, data: { enabled: true } })
  expect(enabled.status()).toBe(200)
  const primary = await request.post(`/api/admin/system/domains/${kind}/${id}/primary`, { headers })
  expect(primary.status()).toBe(200)
}

test.describe.serial('P1 domain management', () => {
  test.beforeAll(() => {
    mkdirSync(shots, { recursive: true })
  })

  test.setTimeout(90_000)

  test('adds a domain, verifies it, enables it, and assigns both roles', async ({ page, baseURL }) => {
    const tokens = tokenDigest()
    await signIn(page, baseURL!)
    await page.goto('/system/site?siteTab=domains')
    await expect(page.getByRole('button', { name: '添加域名' })).toBeVisible()
    await page.screenshot({ path: join(shots, 'p1-01-domain-list.png'), fullPage: true })

    await page.getByRole('button', { name: '添加域名' }).click()
    const panelDialog = page.getByRole('dialog', { name: '添加域名' })
    await panelDialog.getByLabel('域名').fill(panelHost)
    await panelDialog.getByRole('button', { name: '添加', exact: true }).click()
    await expect(page.getByRole('radiogroup', { name: '面板域名主链接' }).getByText(panelHost)).toBeVisible()
    await page.getByRole('dialog', { name: panelHost }).getByRole('button', { name: '关闭', exact: true }).click()
    await page.screenshot({ path: join(shots, 'p1-02-domain-added.png'), fullPage: true })

    const listed = await (await page.request.get('/api/admin/system/domains')).json()
    const panel = listed.panel.find((item: { hostname: string; id: string }) => item.hostname === panelHost)
    expect(panel?.id).toBeTruthy()
    await prove(page.request, baseURL!, 'panel', panel.id, panelHost)

    await page.goto('/operations/distribution')
    await page.locator('.sys-domain-panel[aria-label="订阅域名"]')
      .getByRole('button', { name: '添加', exact: true }).click()
    const subDialog = page.getByRole('dialog', { name: '添加域名' })
    await subDialog.getByLabel('域名').fill(subHost)
    await subDialog.getByRole('button', { name: '添加', exact: true }).click()
    await expect(page.getByRole('radiogroup', { name: '订阅域名主链接' }).getByText(subHost)).toBeVisible()
    await page.getByRole('dialog', { name: subHost }).getByRole('button', { name: '关闭', exact: true }).click()
    const after = await (await page.request.get('/api/admin/system/domains')).json()
    const subscription = after.subscription.find((item: { hostname: string; id: string }) => item.hostname === subHost)
    expect(subscription?.id).toBeTruthy()
    await prove(page.request, baseURL!, 'subscription', subscription.id, subHost)

    await page.reload()
    await expect(page.getByRole('radiogroup', { name: '订阅域名主链接' }).getByText(subHost)).toBeVisible()
    await page.screenshot({ path: join(shots, 'p1-03-roles-assigned.png'), fullPage: true })

    const settings = await (await page.request.get('/api/admin/site/settings')).json()
    expect(settings.settings.primaryDomainId).toBe(panel.id)
    expect(settings.settings.subscriptionDomainId).toBe(subscription.id)
    const roles = await (await page.request.get('/api/admin/system/domains')).json()
    expect(roles.panel.find((item: { id: string; hostname: string }) => item.id === panel.id).hostname).toBe(panelHost)
    expect(roles.subscription.find((item: { id: string; hostname: string }) => item.id === subscription.id).hostname).toBe(subHost)
    expect(roles.subscription.find((item: { hostname: string; enabled: boolean }) => item.hostname === 'sub.warp.dpdns.org').enabled).toBe(true)
    expect(tokenDigest()).toBe(tokens)
  })

  test('rejects an illegal hostname and refuses to enable an unverified domain', async ({ page, baseURL }) => {
    await signIn(page, baseURL!)
    await page.goto('/system/site?siteTab=domains')
    await page.getByRole('button', { name: '添加域名' }).click()
    const illegal = page.getByRole('dialog', { name: '添加域名' })
    await illegal.getByLabel('域名').fill('https://bad.example/path')
    await illegal.getByRole('button', { name: '添加', exact: true }).click()
    await expect(illegal.getByText('域名格式无效')).toBeVisible()
    await page.screenshot({ path: join(shots, 'p1-04-illegal-hostname.png'), fullPage: true })
    await illegal.getByRole('button', { name: '取消' }).click()
    await illegal.getByRole('button', { name: '放弃更改' }).click()
    await expect(illegal).toBeHidden()

    await page.getByRole('button', { name: '添加域名' }).click()
    const pending = page.getByRole('dialog', { name: '添加域名' })
    await pending.getByLabel('域名').fill(pendingHost)
    await pending.getByRole('button', { name: '添加', exact: true }).click()
    await expect(page.getByRole('radiogroup', { name: '面板域名主链接' }).getByText(pendingHost)).toBeVisible()
    await page.getByRole('dialog', { name: pendingHost }).getByRole('button', { name: '关闭', exact: true }).click()
    const pendingSwitch = page.getByRole('switch', { name: `${pendingHost} 启用，请先验证` })
    await expect(pendingSwitch).toBeDisabled()
    await page.screenshot({ path: join(shots, 'p1-05-unverified-disabled.png'), fullPage: true })

    const listed = await (await page.request.get('/api/admin/system/domains')).json()
    const created = listed.panel.find((item: { hostname: string; id: string }) => item.hostname === pendingHost)
    const rejected = await page.request.patch(`/api/admin/system/domains/panel/${created.id}`, {
      headers: originHeaders(baseURL!),
      data: { enabled: true },
    })
    expect(rejected.status()).toBe(409)
    expect(await rejected.json()).toMatchObject({ error: { code: 'NOT_VERIFIED' } })
  })

  test('refuses to delete the current primary domain', async ({ page, baseURL }) => {
    await signIn(page, baseURL!)
    await page.goto('/system/site?siteTab=domains')
    const settings = await (await page.request.get('/api/admin/site/settings')).json()
    const listed = await (await page.request.get('/api/admin/system/domains')).json()
    const primary = listed.panel.find((item: { id: string; hostname: string; isPrimary: boolean }) => item.id === settings.settings.primaryDomainId)
    expect(primary.isPrimary).toBe(true)
    await page.getByRole('button', { name: `${primary.hostname} 更多操作` }).click()
    const remove = page.getByRole('button', { name: `删除 ${primary.hostname}，主链接不能删除，请先切换主链接` })
    await expect(remove).toBeDisabled()
    await page.screenshot({ path: join(shots, 'p1-06-delete-primary-blocked.png'), fullPage: true })
    await page.keyboard.press('Escape')

    const headers = originHeaders(baseURL!)
    const deleted = await page.request.delete(`/api/admin/system/domains/panel/${primary.id}`, { headers })
    expect(deleted.status()).toBe(409)
    const subscriptionDeleted = await page.request.delete(
      `/api/admin/system/domains/subscription/${settings.settings.subscriptionDomainId}`,
      { headers },
    )
    expect(subscriptionDeleted.status()).toBe(409)
  })

  test('serves the previous subscription host after the default domain changes', async ({ page, baseURL }) => {
    await signIn(page, baseURL!)
    const tokens = tokenDigest()
    await page.goto('/system/distribution?domainKind=subscription')
    await page.getByRole('button', { name: '订阅域名用途说明' }).click()
    await expect(page.getByText('备用域名不会出现在任何链接里')).toBeVisible()
    await expect(page.getByText('停用旧域名前，客户端可能需要更新订阅地址')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('radiogroup', { name: '订阅域名主链接' }).getByText(subHost)).toBeVisible()
    await page.screenshot({ path: join(shots, 'p1-07-subscription-switch.png'), fullPage: true })

    const listed = await (await page.request.get('/api/admin/system/domains')).json()
    const current = listed.subscription.find((item: { isPrimary: boolean; hostname: string; id: string }) => item.isPrimary)
    const previous = listed.subscription.find((item: { hostname: string; enabled: boolean }) => item.hostname === 'sub.warp.dpdns.org')
    expect(current.hostname).toBe(subHost)
    expect(previous.enabled).toBe(true)
    const settings = await (await page.request.get('/api/admin/site/settings')).json()
    expect(settings.settings.subscriptionDomainId).toBe(current.id)

    const headers = originHeaders(baseURL!)
    expect((await page.request.put('/api/admin/system/domain-restriction', { headers, data: { enabled: true } })).status()).toBe(200)
    const port = new URL(baseURL!).port
    const accept = { accept: 'application/json' }
    const oldLink = await page.request.get(`http://127.0.0.1:${port}/s/p1-kept-token`, { maxRedirects: 0, headers: { ...accept, host: `sub.warp.dpdns.org:${port}` } })
    const newLink = await page.request.get(`http://127.0.0.1:${port}/s/p1-kept-token`, { maxRedirects: 0, headers: { ...accept, host: `${subHost}:${port}` } })
    const unknown = await page.request.get(`http://127.0.0.1:${port}/s/p1-kept-token`, { maxRedirects: 0, headers: { ...accept, host: `p1-unknown.example.test:${port}` } })
    expect(oldLink.headers().location).toBeUndefined()
    expect(newLink.headers().location).toBeUndefined()
    expect(await oldLink.json()).not.toMatchObject({ error: { code: 'DOMAIN_NOT_ALLOWED' } })
    expect(await newLink.json()).not.toMatchObject({ error: { code: 'DOMAIN_NOT_ALLOWED' } })
    expect(await unknown.json()).toMatchObject({ error: { code: 'DOMAIN_NOT_ALLOWED' } })
    expect(tokenDigest()).toBe(tokens)
    await page.screenshot({ path: join(shots, 'p1-08-old-link-still-served.png'), fullPage: true })
  })
})
