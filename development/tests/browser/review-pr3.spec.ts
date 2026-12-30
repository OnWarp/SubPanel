// Local test server only. Apply `wrangler d1 migrations apply subpanel-d1 --local`
// before running, then set the local D1 readiness flags as described in
// PR3-CODEX-REPORT.md. Keep existing fixture data.
// Inject test secrets via the process environment AND a temporary .dev.vars
// with the same values: the vite dev Worker only reads .dev.vars, so
// CLOUDFLARE_INCLUDE_PROCESS_ENV=true alone leaves login failing. Delete
// .dev.vars after the run. Raw keys need 43 base64url characters encoding
// 32 bytes. From the repo root start
// CLOUDFLARE_INCLUDE_PROCESS_ENV=true npm run dev -- --host 127.0.0.1 --port 4173 --strictPort
import { seedRegisterVerification } from './verification-fixture'
import { randomUUID } from 'node:crypto'
import { expect, test, type APIRequestContext } from '@playwright/test'
import { parse } from 'yaml'

const origin = new URL(process.env.PLAYWRIGHT_BASE_URL ?? 'http://127.0.0.1:4173').origin
const password = 'local test member password'

async function call<T = unknown>(request: APIRequestContext, path: string, method = 'GET', data?: unknown) {
  const response = await request.fetch(new URL(path, origin).href, { method, data, headers: { origin } })
  expect(response.ok(), `${method} ${path} -> ${response.status()}`).toBe(true)
  return response.status() === 204 ? undefined as T : await response.json() as T
}

test('assigns A, redeems permanent B and keeps the same import link after A expires', async ({ playwright, page }) => {
  test.setTimeout(90_000)
  const admin = await playwright.request.newContext()
  const old = await playwright.request.newContext()
  const tag = randomUUID().slice(0, 8)
  const adminPassword = process.env.SUBPANEL_PR3_ADMIN_PASSWORD ?? 'correct horse battery staple'
  const username = `pr3-${tag}`
  try {
    if (process.env.BOOTSTRAP_SECRET) {
      const state = await call<{ initialized: boolean }>(admin, '/api/bootstrap')
      if (!state.initialized) await call(admin, '/api/setup', 'POST', {
        setupSecret: process.env.BOOTSTRAP_SECRET, username: 'admin', password: adminPassword,
      })
    }
    await call(admin, '/api/login', 'POST', { username: 'admin', password: adminPassword })
    const makeUser = async (request: APIRequestContext, name: string) => {
      const { invitations: [invite] } = await call<{ invitations: Array<{ code: string }> }>(admin, '/api/admin/invitations', 'POST', { type: 'batch', count: 1 })
      if (request === page.request) {
        await page.goto('/register?inviteCode=' + encodeURIComponent(invite.code))
        await expect(page.getByLabel('邀请码', { exact: true })).toHaveValue(invite.code)
        const verification = page.getByLabel('验证码', { exact: true })
        await expect(verification).toBeVisible()
        await expect(verification).toHaveAttribute('required', '')
      }
      return call<{ user: { id: string } }>(request, '/api/register', 'POST', {
        username: name, password, email: `${name}@example.com`, inviteCode: invite.code, code: await seedRegisterVerification(`${name}@example.com`),
      })
    }
    await call(admin, '/api/admin/system/registration', 'PUT', { mode: 'invite' })
    const oldUsername = process.env.SUBPANEL_PR3_OLD_USERNAME
    if (oldUsername) {
      await call(old, '/api/login', 'POST', { username: oldUsername, password: process.env.SUBPANEL_PR3_OLD_PASSWORD })
    } else {
      await makeUser(old, `${username}-old`)
    }
    const { user } = await makeUser(page.request, username)
    expect((await page.request.get('/api/admin/activity-events?category=management')).status()).toBe(403)
    const summary = (client: APIRequestContext) => call<{
      subscriptionUrl: string | null; nodeCount: number; permanent: boolean
      packages: Array<{ instanceId: string; expiresAt: number | null }>
    }>(client, '/api/user/subscription')
    const oldBefore = await summary(old)
    const names = ['Only-A', 'Shared', 'Only-B'].map(name => `${name}-${tag}`)
    const nodeIds: string[] = []
    for (const [index, name] of names.entries()) {
      await call(admin, '/api/admin/catalog/sources', 'POST', {
        type: 'manual', name, content: `ss://${Buffer.from('aes-128-gcm:fixture').toString('base64')}@${tag}-${index}.example.com:8388#${name}`,
      })
      const { nodes } = await call<{ nodes: Array<{ id: string; displayName: string }> }>(admin, '/api/admin/catalog')
      nodeIds.push(nodes.find(node => node.displayName === name)!.id)
    }
    const makePlan = async (name: string, memberNodeIds: string[], durationSeconds: number | null) => {
      const created = await call<{ plan: { id: string } }>(admin, '/api/admin/plan-definitions', 'POST', { name, durationSeconds })
      await call(admin, `/api/admin/plan-definitions/${created.plan.id}/nodes`, 'PUT', { includedNodeIds: memberNodeIds })
      return created
    }
    const a = await makePlan(`A-${tag}`, nodeIds.slice(0, 2), 86400)
    const b = await makePlan(`B-${tag}`, nodeIds.slice(1), null)
    const editorPage = await page.context().browser()!.newPage()
    try {
      await call(editorPage.request, '/api/login', 'POST', { username: 'admin', password: adminPassword })
      await editorPage.goto(origin + '/plans/' + b.plan.id)
      await editorPage.getByRole('button', { name: '编辑', exact: true }).click()
      const editor = editorPage.getByRole('dialog', { name: '编辑套餐' })
      await expect(editor.getByLabel('默认时长')).toHaveCount(0)
      await expect(editorPage.getByText('永久', { exact: true })).toBeVisible()
      await editor.getByRole('button', { name: '取消' }).click()
      await editorPage.getByRole('link', { name: '节点', exact: true }).click()
      await editorPage.getByRole('button', { name: '选节点' }).click()
      const picker = editorPage.getByRole('dialog', { name: '选节点' })
      const member = (index: number) => picker.getByLabel('包含节点 ' + names[index], { exact: true })
      await expect(member(0)).not.toBeChecked()
      await expect(member(1)).toBeChecked()
      await expect(member(2)).toBeChecked()
      await member(0).check()
      await member(2).uncheck()
      await expect(member(1)).toBeChecked()
      await expect(picker.getByText('已改 2 个')).toBeVisible()
    } finally {
      await editorPage.close()
    }
    const { instance } = await call<{ instance: { id: string; version: number } }>(admin, `/api/admin/users/${user.id}/plans`, 'POST', {
      planId: a.plan.id, durationMode: 'inherit', startsAt: Date.now() - 60_000,
    })
    const { codes } = await call<{ codes: { code: string }[] }>(admin, '/api/admin/redeem-codes', 'POST', { planId: b.plan.id })

    const appsPath = '**/api/apps'
    await page.route(appsPath, route => route.fulfill({ json: {
      downloadsEnabled: true, apps: [{ id: 'fixture', name: 'Android fixture', description: '', sortOrder: 0,
        platforms: [{ id: 'android', platform: 'android', downloadUrl: 'https://example.com/app.apk', documentationUrl: null, sortOrder: 0 }] }],
    } }))
    await page.goto('/apps')
    await expect(page.getByRole('button', { name: 'Android' })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('button', { name: 'Windows' })).toHaveCount(0)
    await expect(page.getByRole('link', { name: '使用说明' })).toHaveCount(0)
    await expect(page.getByRole('link', { name: '下载', exact: true })).toHaveAttribute('href', '/api/apps/fixture?download=android')
    await page.unroute(appsPath)
    await page.route(appsPath, route => route.fulfill({ json: { downloadsEnabled: false, apps: [] } }))
    await page.goto('/apps')
    await expect(page.getByText('下载暂未开放', { exact: true })).toBeVisible()
    await page.goto('/home')
    await expect(page.getByRole('link', { name: '下载客户端' })).toHaveCount(0)
    await page.unroute(appsPath)

    await page.goto('/me/plans')
    await page.getByRole('banner').getByRole('button', { name: '兑换套餐', exact: true }).click()
    const redeem = page.getByRole('dialog', { name: '兑换套餐' })
    await redeem.getByLabel('兑换码').fill(codes[0].code)
    await redeem.getByRole('button', { name: '预览兑换' }).click()
    const redeemPath = '**/api/me/plans/redeem'
    await page.route(redeemPath, async route => {
      // Commit the first attempt on the worker and discard its response.
      const first = await route.fetch()
      expect(first.status()).toBe(201)
      await route.abort()
    }, { times: 1 })
    await redeem.getByRole('button', { name: '确认兑换' }).click()
    await expect(redeem.getByText('网络异常，请在此重试同一笔兑换')).toBeVisible()
    const retry = page.waitForResponse(response => response.url().endsWith('/api/me/plans/redeem'))
    await redeem.getByRole('button', { name: '确认兑换' }).click()
    expect((await retry).status()).toBe(200)
    await expect(redeem.getByText('兑换后立即生效')).toBeVisible()
    await expect(redeem.getByText('长期有效')).toBeVisible()
    await redeem.getByRole('button', { name: '查看套餐', exact: true }).click()
    await expect(page).toHaveURL(/\/me\/plans\/[^/]+$/)

    await page.goto('/subscriptions')
    const aggregated = await summary(page.request)
    expect(aggregated.subscriptionUrl).toBeTruthy()
    expect(aggregated.nodeCount).toBe(3)
    expect(aggregated.packages).toHaveLength(2)
    expect(aggregated.packages.find(item => item.instanceId === instance.id)?.expiresAt).toBeGreaterThan(Date.now())
    const permanent = aggregated.packages.find(item => item.instanceId !== instance.id)!
    expect(permanent.expiresAt).toBeNull()
    const packageLink = (instanceId: string) => call<{ subscriptionUrl: string }>(page.request, '/api/me/subscriptions/copy', 'POST', { instanceId })
    expect((await packageLink(instance.id)).subscriptionUrl).not.toEqual((await packageLink(permanent.instanceId)).subscriptionUrl)
    await page.getByRole('region', { name: '聚合订阅' }).getByRole('button', { name: '导入客户端' }).click()
    const importDialog = page.getByRole('dialog', { name: '导入客户端' })
    const clashImport = importDialog.locator('a[href^="clash://"]').first()
    await expect(clashImport).toBeVisible()
    const imported = new URL((await clashImport.getAttribute('href'))!).searchParams.get('url')!
    expect(imported).toContain(aggregated.subscriptionUrl! + '/')
    // The fixture hostname has no public DNS. Fetch the exact client path from
    // the local worker, then parse what the client would receive.
    const subscriptionPath = new URL(imported).pathname
    const readNodes = async () => {
      const response = await page.request.get(subscriptionPath)
      expect(response.status()).toBe(200)
      return (parse(await response.text()) as { proxies: { name: string }[] }).proxies.map(node => node.name).sort()
    }
    expect(await readNodes()).toEqual([...names].sort())

    await call(admin, `/api/admin/user-plans/${instance.id}`, 'PATCH', {
      version: instance.version, expiresAt: Date.now() - 1000,
    })
    expect(await summary(page.request)).toMatchObject({ subscriptionUrl: aggregated.subscriptionUrl, nodeCount: 2, permanent: true })
    expect(await readNodes()).toEqual(names.slice(1).sort())
    expect(await summary(old)).toEqual(oldBefore)
    await page.reload()
    await expect(page.getByText('长期有效').first()).toBeVisible()

    await call(admin, `/api/admin/users/${user.id}`, 'DELETE')
    expect((await page.request.get('/api/me/overview')).status()).toBe(401)
    expect((await page.request.get(subscriptionPath)).status()).toBe(404)
    await call(admin, `/api/admin/users/${user.id}/restore`, 'POST', {})
    expect(await readNodes()).toEqual(names.slice(1).sort())
    expect((await page.request.get('/api/me/overview')).status()).toBe(401)
  } finally {
    await Promise.all([admin.dispose(), old.dispose()])
  }
})
