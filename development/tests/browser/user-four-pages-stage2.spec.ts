import { seedRegisterVerification } from './verification-fixture'
import { expect, test, type APIRequestContext } from '@playwright/test'
import { parse } from 'yaml'

test.use({ trace: 'off', screenshot: 'off' })

let requestHeaders: Record<string, string> = {}
async function send(request: APIRequestContext, path: string, data: unknown, method = 'POST') {
  const result = await request.fetch(path, { method, data, headers: requestHeaders })
  expect(result.ok(), `${method} ${path} returned ${result.status()}`).toBe(true)
  return result.json()
}

test('copies each subscription scope and browses the same owned nodes before and after expiry', async ({ page, browser, context, baseURL }) => {
  test.setTimeout(60_000)
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const admin = await browser.newContext()
  try {
    requestHeaders = { origin: new URL(baseURL!).origin }
    const username = 'stage2-browser-user'
    const password = 'synthetic stage two password'
    const bootstrap = await admin.request.get('/api/bootstrap')
    expect(bootstrap.ok()).toBe(true)
    if (!(await bootstrap.json()).initialized) {
      await send(admin.request, '/api/setup', { username: 'admin', password: 'correct horse battery staple', setupSecret: process.env.BOOTSTRAP_SECRET })
    }
    await send(admin.request, '/api/login', { username: 'admin', password: 'correct horse battery staple' })
    await send(admin.request, '/api/admin/system/registration', { mode: 'invite' }, 'PUT')
    const { invitations: [invite] } = await send(admin.request, '/api/admin/invitations', { type: 'batch', count: 1 })
    const { user } = await send(context.request, '/api/register', {
      username, password, email: 'stage2-browser-user@example.test', code: await seedRegisterVerification('stage2-browser-user@example.test'), inviteCode: invite.code,
    })
    const auth = btoa('aes-128-gcm:fixture')
    const nodeIds: string[] = []
    for (const [index, name] of ['N1', 'N2', 'N3'].entries()) {
      await send(admin.request, '/api/admin/catalog/sources', {
        type: 'manual', name, content: `ss://${auth}@stage2-${index}.example.test:8388#${name}`,
      })
      const { nodes } = await send(admin.request, '/api/admin/catalog', undefined, 'GET')
      nodeIds.push(nodes.find((node: { displayName: string }) => node.displayName === name).id as string)
    }
    const assign = async (name: string, memberNodeIds: string[]) => {
      const { plan } = await send(admin.request, '/api/admin/plan-definitions', { name, durationSeconds: null })
      await send(admin.request, `/api/admin/plan-definitions/${plan.id}/nodes`, { includedNodeIds: memberNodeIds }, 'PUT')
      const { instance } = await send(admin.request, `/api/admin/users/${user.id}/plans`, {
        planId: plan.id, durationMode: 'permanent', startsAt: Date.now() - 60_000, idempotencyKey: crypto.randomUUID(),
      })
      return instance as { id: string; version: number }
    }
    const a = await assign('Stage 2 A', nodeIds.slice(0, 2))
    await assign('Stage 2 B', nodeIds.slice(1))
    await send(context.request, '/api/login', { username, password })

    // Keep the credential in the browser clipboard. Only return node names to assertions.
    const clipboardNodes = async () => {
      const result = await page.evaluate(async () => {
        try {
          const url = new URL(await navigator.clipboard.readText())
          const response = await fetch(`${url.pathname}/mihomo`, { cache: 'no-store' })
          return response.ok ? await response.text() : null
        } catch {
          return null
        }
      })
      if (result === null) return []
      return ((parse(result) as { proxies?: { name: string }[] }).proxies ?? []).map(node => node.name).sort()
    }
    const aggregate = page.getByRole('region', { name: '聚合订阅' })
    const row = (name: string) => page.locator('.upd-sub-package').filter({ hasText: name })
    const copyAggregate = () => aggregate.getByRole('button', { name: '复制聚合链接' }).click()
    const copyPackage = (name: string) => row(name).getByRole('button', { name: '复制单独链接' }).click()
    await page.goto('/subscriptions')
    await expect(aggregate).toContainText('2 份有效订阅 · 3 个去重节点')
    await copyAggregate()
    await expect.poll(clipboardNodes).toEqual(['N1', 'N2', 'N3'])
    await copyPackage('Stage 2 A')
    await expect.poll(clipboardNodes).toEqual(['N1', 'N2'])
    await copyPackage('Stage 2 B')
    await expect.poll(clipboardNodes).toEqual(['N2', 'N3'])

    await page.goto('/nodes')
    await expect(page.locator('tbody tr')).toHaveCount(3)
    await expect(page.getByText('另 1 份')).toBeVisible()
    await page.getByLabel('节点视图').click()
    await page.getByRole('option', { name: '按订阅', exact: true }).click()
    // 节点页按订阅分组展示 套餐名称.用户名。
    const groupA = page.getByRole('button', { name: 'Stage 2 A.stage2-browser-user · 2 个节点' })
    const groupB = page.getByRole('button', { name: 'Stage 2 B.stage2-browser-user · 2 个节点' })
    await expect(groupA).toHaveAttribute('aria-expanded', 'false')
    await expect(groupB).toHaveAttribute('aria-expanded', 'false')
    for (const [group, names] of [[groupA, ['N1', 'N2']], [groupB, ['N2', 'N3']]] as const) {
      await group.click()
      await expect(page.locator('tbody tr')).toHaveCount(2)
      for (const name of names) await expect(page.getByText(name, { exact: true })).toBeVisible()
    }
    await page.getByLabel('搜索节点').fill('missing')
    await expect(page.getByText('此订阅暂无匹配的节点', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: '清除筛选' }).click()
    await expect(groupB).toHaveAttribute('aria-expanded', 'true')
    await page.goto(`/subscriptions?subscription=${a.id}`)
    await row('Stage 2 A').getByRole('link', { name: '查看节点' }).click()
    await expect(page).toHaveURL(new RegExp(`instance=${a.id}$`))
    await expect(groupA).toHaveAttribute('aria-expanded', 'true')

    await send(admin.request, `/api/admin/user-plans/${a.id}`, { version: a.version, expiresAt: Date.now() - 1000 }, 'PATCH')
    await page.goto('/subscriptions')
    await expect(aggregate).toContainText('1 份有效订阅 · 2 个去重节点')
    await expect(row('Stage 2 A')).toBeHidden()
    await copyAggregate()
    await expect(page.locator('.sp-toast').getByText('链接已复制').last()).toBeVisible()
    await expect.poll(clipboardNodes).toEqual(['N2', 'N3'])
    await copyPackage('Stage 2 B')
    await expect(page.locator('.sp-toast').getByText('链接已复制').last()).toBeVisible()
    await expect.poll(clipboardNodes).toEqual(['N2', 'N3'])
  } finally {
    await admin.close()
  }
})
