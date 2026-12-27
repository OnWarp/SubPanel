import { seedRegisterVerification } from './verification-fixture'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { parse } from 'yaml'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })

const password = 'stage1 local fixture password'
const adminPassword = 'correct horse battery staple'
const fixtureHost = 'stage1-subscriptions.test'
const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'"

test('aligns five local account fixtures with the actual subscription output', async ({ browser, page, baseURL }) => {
  test.setTimeout(120_000)
  const origin = new URL(baseURL!).origin
  expect(new URL(origin).hostname).toBe('127.0.0.1')
  // Catalog writes must land in D1 so plan members resolve against the same nodes.
  // Same seven flags as development/test-e2e.mjs.
  execFileSync(process.execPath, ['./node_modules/wrangler/bin/wrangler.js', 'd1', 'execute', 'subpanel-d1',
    '--local', '--command',
    `INSERT INTO system_settings (key,value,updated_at) VALUES ('accounts_d1_ready','true','1970-01-01T00:00:00.000Z'),('catalog_d1_ready','true','1970-01-01T00:00:00.000Z'),('apps_d1_ready','true','1970-01-01T00:00:00.000Z'),('delivery_d1_ready','true','1970-01-01T00:00:00.000Z'),('unified_subscription_ready','true','1970-01-01T00:00:00.000Z'),('unified_subscription_public_ready','true','1970-01-01T00:00:00.000Z') ON CONFLICT (key) DO NOTHING`],
    { stdio: ['ignore', 'ignore', 'ignore'] })
  const write = (request: APIRequestContext, path: string, data: object, method = 'POST') =>
    request.fetch(path, { method, data, headers: { origin } })
  const admin = (path: string, data: object, method?: string) => write(page.request, path, data, method)
  const json = async (response: Awaited<ReturnType<typeof write>>, status: number) => {
    expect(response.status()).toBe(status)
    return response.json()
  }
  if (!(await (await page.request.get('/api/bootstrap')).json()).initialized) {
    await json(await admin('/api/setup', { username: 'admin', password: adminPassword,
      setupSecret: process.env.BOOTSTRAP_SECRET }), 201)
  }
  await json(await admin('/api/login', { username: 'admin', password: adminPassword }), 200)
  expect((await admin('/api/admin/system/registration', { mode: 'invite' }, 'PUT')).ok()).toBe(true)

  const suffix = randomUUID().slice(0, 8)
  const account = async (role: string) => {
    const { invitations: [invite] } = await json(await admin('/api/admin/invitations', { type: 'batch', count: 1 }), 201)
    const context = await browser.newContext({ baseURL })
    const tab = await context.newPage()
    const username = `s1-${role}-${suffix}`
    const { user } = await json(await write(tab.request, '/api/register', {
      username, password, email: `${username}@example.test`, code: await seedRegisterVerification(`${username}@example.test`), inviteCode: invite.code,
    }), 201)
    await tab.goto('/api/health')
    return { tab, id: user.id as string }
  }
  const legacy = await account('legacy')
  const multi = await account('multi')
  const member = await account('member')
  const pending = await account('pending')
  const empty = await account('empty')
  const nodeIds: string[] = []
  for (const name of ['N1', 'N2', 'N3']) {
    await json(await admin('/api/admin/catalog/sources', {
      name: `${name}-${suffix}`, type: 'manual',
      content: `ss://${btoa('aes-128-gcm:fixture')}@${name.toLowerCase()}-${suffix}.example.test:8388#${name}`,
    }), 201)
    const { nodes } = await json(await admin('/api/admin/catalog', {}, 'GET'), 200)
    nodeIds.push(nodes.find((node: { displayName: string }) => node.displayName === name).id)
  }
  const plan = async (name: string, memberNodeIds: string[]) => {
    const planId = (await json(await admin('/api/admin/plan-definitions', {
      name: `${name}-${suffix}`, durationSeconds: 30 * 86400,
    }), 201)).plan.id as string
    await json(await admin(`/api/admin/plan-definitions/${planId}/nodes`, { includedNodeIds: memberNodeIds }, 'PUT'), 200)
    return planId
  }
  const planA = await plan('A', nodeIds.slice(0, 2))
  const planB = await plan('B', nodeIds.slice(1))
  const oldPlan = await plan('Legacy', nodeIds.slice(0, 1))
  const pendingPlan = await plan('Pending', nodeIds.slice(2))
  const startsAt = Date.now() - 60_000
  const grant = async (id: string, planId: string) => (await json(await admin(`/api/admin/users/${id}/plans`, {
    planId, durationMode: 'custom', startsAt, expiresAt: Date.now() + 86_400_000,
  }), 201)).instance.id as string
  const a = await grant(multi.id, planA)
  const b = await grant(multi.id, planB)
  const old = await grant(legacy.id, oldPlan)

  const oldRaw = randomUUID().replaceAll('-', '').slice(0, 16) // /sub/ only accepts 16-char alnum legacy aliases (tokenPattern)
  const digest = createHash('sha256').update(oldRaw).digest('base64url')
  const snapshot = randomUUID()
  const config = JSON.stringify({ name: 'Fixture A', nodeIds: nodeIds.slice(0, 2), duration: null,
    quotaKind: 'unknown', quotaBytes: null, templateId: null, templateVersionId: null })
  const stamp = quote(new Date().toISOString())
  // These fixture-only rows reproduce historical routing and an immutable shared snapshot.
  execFileSync(process.execPath, ['./node_modules/wrangler/bin/wrangler.js', 'd1', 'execute', 'subpanel-d1',
    '--local', '--command', [
      `INSERT INTO domains(id,hostname,verification_status,verified_at,created_at,updated_at) VALUES ('stage1-fixture',${quote(fixtureHost)},'verified',${stamp},${stamp},${stamp}) ON CONFLICT(id) DO NOTHING`,
      // domain_bindings has a UNIQUE(purpose) row (setup seeds one for the default domain),
      // so a plain INSERT of a second 'subscription' binding fails. Repoint the existing row
      // at the fixture domain; insert only when no subscription binding exists yet.
      `UPDATE domain_bindings SET domain_id='stage1-fixture', enabled=1, is_primary=1, updated_at=${stamp} WHERE purpose='subscription'`,
      `INSERT INTO domain_bindings(id,domain_id,purpose,enabled,is_primary,created_at,updated_at) SELECT 'stage1-fixture','stage1-fixture','subscription',1,1,${stamp},${stamp} WHERE NOT EXISTS (SELECT 1 FROM domain_bindings WHERE purpose='subscription')`,
      `INSERT INTO legacy_subscription_routes VALUES (${quote(digest)},'package',${quote(old)},NULL)`,
      `INSERT INTO p5_plan_snapshots(id,plan_id,definition_version,config_json,created_at,sharing_allowed) VALUES (${quote(snapshot)},${quote(planA)},1,${quote(config)},${Date.now()},1)`,
      `UPDATE user_plans SET p5_snapshot_id=${quote(snapshot)} WHERE id=${quote(a)}`,
    ].join(';')], { stdio: ['ignore', 'ignore', 'ignore'] })

  const { membershipId } = await json(await write(multi.tab.request, `/api/me/plans/${a}/members`,
    { memberUserId: member.id, idempotencyKey: randomUUID() }), 201)
  const memberPath = `/api/me/shared-plans/${membershipId}`
  await json(await write(member.tab.request, `${memberPath}/accept`, { idempotencyKey: randomUUID() }), 200)
  const { codes } = await json(await admin('/api/admin/redeem-codes', {
    planId: pendingPlan, activationWindowSeconds: 3600, quantity: 1, maxUses: 1, perUserLimit: 1, durationMode: 'snapshot',
  }), 201)
  const { instance: pendingInstance } = await json(await write(pending.tab.request, '/api/me/redeem', {
    code: codes[0].code, idempotencyKey: randomUUID(),
  }), 201)

  const copy = async (request: APIRequestContext, instanceId: string | null) =>
    write(request, '/api/me/subscriptions/copy', { instanceId })
  const copyPath = async (response: Awaited<ReturnType<typeof copy>>, prefix = '/s/') => {
    expect(response.headers()['cache-control']).toContain('no-store')
    const { subscriptionUrl } = await json(response, 200)
    const url = new URL(subscriptionUrl)
    expect(url.origin).toBe(`https://${fixtureHost}`)
    expect(url.pathname.startsWith(prefix)).toBe(true)
    expect(url.pathname.length).toBe(prefix.length + 43)
    return url.pathname
  }
  const download = async (path: string, status = 200) => {
    // Use the real browser network stack without retaining URLs in traces or errors.
    const result = await page.evaluate(async (path) => {
      const response = await fetch(path, { credentials: 'omit', cache: 'no-store' })
      return { status: response.status, body: await response.text() }
    }, `${path}/clash`)
    expect(result.status).toBe(status)
    return status === 200 ? (parse(result.body).proxies as { name: string }[]).map(node => node.name).sort() : []
  }
  const summary = async (tab: Page, active: number, names: string[]) => {
    const read = async (path: string) => {
      const result = await tab.evaluate(async (path) => {
        const response = await fetch(path, { cache: 'no-store' })
        return { status: response.status, body: await response.json() }
      }, path)
      expect(result.status).toBe(200)
      return result.body
    }
    expect(await read('/api/me/overview')).toMatchObject({ plans: { active }, nodeCount: names.length })
    const list = await read('/api/me/subscriptions')
    expect(list).toMatchObject({ plans: { active }, aggregate: { nodeCount: names.length } })
    const { nodes } = await read('/api/user/subscription/nodes')
    expect(nodes.map((node: { name: string }) => node.name).sort()).toEqual(names)
    return list
  }
  const homeSummary = async (tab: Page, active: number, nodes: number) => {
    await tab.goto('/home')
    const summary = tab.getByRole('region', { name: '服务摘要' })
    await expect(summary.getByRole('button', { name: new RegExp(`有效订阅.*${active}`) })).toBeVisible()
    await expect(summary.getByRole('button', { name: new RegExp(`可用节点.*${nodes}`) })).toBeVisible()
    return summary
  }
  await multi.tab.addInitScript(key => localStorage.setItem(key, '1'), `subpanel:expiry-reminder:${multi.id}`)
  await pending.tab.addInitScript(key => localStorage.removeItem(key), `subpanel:expiry-reminder:${pending.id}`)
  const multiSummary = await homeSummary(multi.tab, 2, 3)
  const expiry = multi.tab.getByRole('region', { name: '需要处理的事' }).getByRole('link', { name: `A-${suffix}` })
  await expiry.click()
  await expect(multi.tab).toHaveURL(url => url.pathname === `/me/plans/${a}`)
  await multi.tab.goBack()
  await multiSummary.getByRole('button', { name: /有效订阅/ }).click()
  await expect(multi.tab).toHaveURL(/\/subscriptions$/)
  await multi.tab.goBack()
  await multiSummary.getByRole('button', { name: /可用节点/ }).click()
  await expect(multi.tab).toHaveURL(/\/nodes$/)
  await homeSummary(legacy.tab, 1, 1)
  await homeSummary(member.tab, 0, 0)
  await homeSummary(pending.tab, 0, 0)
  await pending.tab.getByRole('region', { name: '需要处理的事' }).locator(`a[href="/me/plans/${pendingInstance.id}"]`).click()
  await expect(pending.tab).toHaveURL(url => url.pathname === `/me/plans/${pendingInstance.id}`)
  await homeSummary(empty.tab, 0, 0)
  await page.goto('/api/health')
  const list = await summary(multi.tab, 2, ['N1', 'N2', 'N3'])
  expect(list.aggregate).toMatchObject({ issued: false, subscriptionUrl: `https://${fixtureHost}/s/••••••••` })
  expect(list.packages).toEqual(expect.arrayContaining([a, b].map(instanceId =>
    expect.objectContaining({ instanceId, nodeCount: 2, status: 'active' }))))
  const aggregatePath = await copyPath(await copy(multi.tab.request, null))
  const aPath = await copyPath(await copy(multi.tab.request, a))
  const bPath = await copyPath(await copy(multi.tab.request, b))
  expect(new Set([aggregatePath, aPath, bPath]).size).toBe(3)
  expect(await download(aggregatePath)).toEqual(['N1', 'N2', 'N3'])
  expect(await download(aPath)).toEqual(['N1', 'N2'])
  expect(await download(bPath)).toEqual(['N2', 'N3'])

  const legacyPath = `/sub/${oldRaw}`
  expect(await download(legacyPath)).toEqual(['N1'])
  await summary(legacy.tab, 1, ['N1'])
  expect(await download(legacyPath)).toEqual(['N1'])
  await summary(member.tab, 0, [])
  const sharedPath = await copyPath(await write(member.tab.request, `${memberPath}/subscription-link`, {}), '/sub/')
  expect(await download(sharedPath)).toEqual(['N1', 'N2'])
  const shared = await json(await member.tab.request.get(`${memberPath}/nodes`), 200)
  expect(shared.nodes.map((node: { displayName: string }) => node.displayName).sort()).toEqual(['N1', 'N2'])
  expect((await write(empty.tab.request, `${memberPath}/subscription-link`, {})).status()).toBe(404)
  expect((await copy(member.tab.request, membershipId)).status()).toBe(404)
  expect((await copy(member.tab.request, a)).status()).toBe(404)

  const gated = await summary(pending.tab, 0, [])
  expect(gated.aggregate).toMatchObject({ subscriptionUrl: null, copyable: false })
  expect(gated.packages).toMatchObject([{ instanceId: pendingInstance.id, status: 'pending', nodeCount: 0 }])
  expect((await copy(pending.tab.request, pendingInstance.id)).status()).toBe(409)
  expect((await copy(pending.tab.request, null)).status()).toBe(409)
  const noPlans = await summary(empty.tab, 0, [])
  expect(noPlans.packages).toEqual([])
  expect(noPlans.aggregate.issued).toBe(false)

  await json(await admin(`/api/admin/user-plans/${a}`, { version: 1, expiresAt: Date.now() - 1 }, 'PATCH'), 200)
  await homeSummary(multi.tab, 1, 2)
  await summary(multi.tab, 1, ['N2', 'N3'])
  expect(await download(aPath)).toEqual([])
  expect(await download(bPath)).toEqual(['N2', 'N3'])
  expect(await download(aggregatePath)).toEqual(['N2', 'N3'])
  await download(sharedPath, 404)
})
