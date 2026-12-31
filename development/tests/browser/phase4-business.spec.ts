import { mkdirSync, writeFileSync } from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { parse as parseYaml } from 'yaml'
import { seedRegisterVerification } from './verification-fixture'

const adminPassword = 'correct horse battery staple'
const memberPassword = 'phase4 member password'
const recyclePassword = 'phase4 recycle password'
const memberName = 'phase4-member'
const recycleName = 'phase4-recycle'
const planName = 'Phase4 套餐'
const secondPlanName = 'Phase4 独立套餐'
const batchPlanName = 'Phase4 批量分配套餐'
const nodeLine = (host: string, name: string) =>
  `ss://YWVzLTEyOC1nY206cGFzc3dvcmQ@${host}:8388#${name}`
const outDir = '/data/tmp/sub-uiux2-phase4-grok'
const viewports = [1440, 1280, 1024, 768, 390] as const

type StepStatus = 'pass' | 'fail' | 'blocked' | 'known'
type StepResult = { id: string; name: string; status: StepStatus; detail: string }

function redact(value: string) {
  const locator = value.match(/^Locator: .+$/mu)?.[0] ?? value.match(/waiting for .+/u)?.[0] ?? ''
  const expected = value.match(/^Expected: .+$/mu)?.[0] ?? ''
  const at = value.match(/phase4-business\.spec\.ts:\d+:\d+/u)?.[0] ?? ''
  const summary = [value.split('\n')[0], locator, expected, at].filter(Boolean).join(' | ')
  return summary
    .replace(/\/s\/[A-Za-z0-9_-]+/gu, '/s/[redacted]')
    .replace(/\b[A-Za-z0-9]{4}(?:-[A-Za-z0-9]{4}){2}\b/gu, '[code]')
    .replace(/BOOTSTRAP_SECRET=\S+/gu, 'BOOTSTRAP_SECRET=[redacted]')
    .slice(0, 280)
}

test('real local API covers authorization, redemption, delivery and shell checks', async ({ page }, testInfo) => {
  test.setTimeout(900_000)
  page.setDefaultTimeout(20_000)
  page.setDefaultNavigationTimeout(30_000)
  expect.configure({ timeout: 20_000 })
  await page.setViewportSize({ width: 1200, height: 680 })
  mkdirSync(`${outDir}/viewports`, { recursive: true })
  const results: StepResult[] = []
  const state: {
    memberCode: string
    recycleCode: string
    link: string
    rotated: string
    redemptionCode: string
    userId: string
    planId: string
    alphaNodeId: string
    betaNodeId: string
  } = { memberCode: '', recycleCode: '', link: '', rotated: '', redemptionCode: '', userId: '', planId: '', alphaNodeId: '', betaNodeId: '' }

  async function step(id: string, name: string, deps: string[], run: () => Promise<string | void>) {
    if (deps.some((dep) => results.find((item) => item.id === dep)?.status !== 'pass')) {
      results.push({ id, name, status: 'blocked', detail: '前置步骤未通过' })
      console.log(`${id} blocked`)
      return
    }
    try {
      const detail = (await run()) ?? ''
      if (detail.startsWith('known:')) {
        results.push({ id, name, status: 'known', detail: redact(detail.slice('known:'.length)) })
        console.log(`${id} known`)
        return
      }
      results.push({ id, name, status: 'pass', detail: redact(detail) })
      console.log(`${id} pass`)
    } catch (error) {
      const errorText = error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : '步骤失败'
      results.push({ id, name, status: 'fail', detail: redact(errorText) })
      console.log(`${id} fail`)
    }
  }

  try {
    await step('login', '管理员登录', [], async () => {
      await page.goto('/')
      const setup = page.getByRole('heading', { name: '初始化管理员' })
      const loginButton = page.getByRole('button', { name: '登录', exact: true })
      await expect(setup.or(loginButton)).toBeVisible()
      if (await setup.isVisible()) {
        if ((process.env.BOOTSTRAP_SECRET ?? '').length < 32) throw new Error('BOOTSTRAP_SECRET 未注入或长度不足')
        await page.getByLabel('管理员用户名').fill('Admin')
        await page.getByLabel('管理员密码').fill(adminPassword)
        await page.getByLabel('初始化密钥').fill(process.env.BOOTSTRAP_SECRET ?? '')
        await page.getByRole('button', { name: '创建', exact: true }).click()
        await expect(page).toHaveURL(/\/login$/)
      }
      await page.goto('/login')
      await page.getByLabel('用户名', { exact: true }).focus()
      await page.keyboard.press('Tab')
      await expect(page.locator('#login-password')).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(page.getByRole('button', { name: '显示密码' })).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(page.getByRole('button', { name: '登录', exact: true })).toBeFocused()
      await page.getByLabel('用户名', { exact: true }).fill('admin')
      await page.getByLabel('密码', { exact: true }).fill(adminPassword)
      await page.getByRole('button', { name: '登录', exact: true }).click()
      await expect(page).toHaveURL(/\/admin$/)
      await expect(page.getByRole('heading', { name: '运营概览' })).toBeVisible()
      return '登录后焦点顺序为用户名、密码、显示密码、登录'
    })

    await step('permissions-admin', '管理员可进入管理页', ['login'], async () => {
      await page.goto('/users')
      await expect(page.getByRole('heading', { name: '用户管理', exact: true })).toBeVisible()
      await page.goto('/delivery/templates')
      await expect(page).toHaveURL(/\/admin\/plans$/)
      await expect(page.getByRole('heading', { name: '套餐管理', exact: true })).toBeVisible()
      const registration = await page.evaluate(async () => {
        const response = await fetch('/api/admin/system/registration', {
          method: 'PUT',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ mode: 'invite' }),
        })
        return response.status
      })
      if (registration < 200 || registration >= 300) throw new Error(`注册模式保存失败 ${registration}`)
    })

    await step('distribution', '订阅分发设置可打开', ['login'], async () => {
      await page.goto('/system/distribution')
      await expect(page.getByRole('heading', { name: '订阅分发' })).toBeVisible()
      await expect(page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '系统设置', exact: true }))
        .toHaveAttribute('aria-current', 'location')
      await expect(page.getByRole('heading', { name: '订阅域名' })).toBeVisible()
    })

    await step('import', '节点导入并预览', ['login'], async () => {
      await page.goto('/catalog/sources')
      await page.getByRole('button', { name: '添加来源' }).click()
      const drawer = page.getByRole('dialog', { name: '添加来源' })
      await drawer.getByLabel('来源名称').fill('Phase4 来源')
      await drawer.getByLabel('来源类型').click()
      await drawer.getByRole('option', { name: '手动文本', exact: true }).click()
      await drawer.getByLabel('来源内容').fill(`${nodeLine('alpha.example.com', 'Alpha')}\n${nodeLine('beta.example.com', 'Beta')}`)
      await drawer.getByRole('button', { name: '预览' }).click()
      await expect(drawer.getByText('已解析 2 个节点')).toBeVisible()
      await drawer.getByRole('button', { name: '保存来源' }).click()
      await expect(drawer).toBeHidden()
      await expect(page.getByRole('row', { name: /Phase4 来源/ })).toBeVisible()
      await page.goto('/catalog/nodes')
      await expect(page.getByRole('row', { name: /Alpha/ })).toBeVisible()
      await expect(page.getByRole('row', { name: /Beta/ })).toBeVisible()
    })

    await step('plan-create', '创建包含 Alpha 节点的套餐', ['import'], async () => {
      const { nodes } = await readJson(page, '/api/admin/catalog') as { nodes: { id: string; displayName: string }[] }
      const nodeFor = (name: string) => {
        const node = nodes.find((item) => item.displayName === name)
        if (!node) throw new Error(`节点 ${name} 未导入`)
        return String(node.id)
      }
      state.alphaNodeId = nodeFor('Alpha')
      state.betaNodeId = nodeFor('Beta')
      await page.goto('/plans')
      await page.getByRole('button', { name: '新建' }).click()
      const dialog = page.getByRole('dialog', { name: '新建' })
      await dialog.getByLabel('套餐名称').fill(planName)
      await expect(dialog.getByLabel('默认时长')).toHaveCount(0)
      await dialog.getByRole('button', { name: '保存套餐' }).click()
      await expect(dialog).toBeHidden()
      const row = page.getByRole('row').filter({ hasText: planName })
      await expect(row).toBeVisible()
      const { plans } = await readJson(page, '/api/admin/plan-definitions?limit=50')
      state.planId = String(plans.find((plan: { name: string }) => plan.name === planName)?.id ?? '')
      expect(state.planId).not.toBe('')
      await page.goto(`/plans/${state.planId}?tab=nodes`)
      await page.getByRole('button', { name: '选节点', exact: true }).click()
      const picker = page.getByRole('dialog', { name: '选节点' })
      await picker.getByRole('checkbox', { name: '包含节点 Alpha' }).check()
      await picker.getByRole('button', { name: '保存节点', exact: true }).click()
      await expect(picker).toBeHidden()
      await expect(page.getByText('包含节点（1）')).toBeVisible()
    })

    await step('invite', '生成邀请码并注册用户', ['permissions-admin'], async () => {
      state.memberCode = await createInvite(page)
      state.recycleCode = await createInvite(page)
      await logout(page)
      await register(page, memberName, 'phase4-member@example.com', memberPassword, state.memberCode)
      await expect(page).toHaveURL(/\/home$/)
      await logout(page)
      await register(page, recycleName, 'phase4-recycle@example.com', recyclePassword, state.recycleCode)
      await expect(page).toHaveURL(/\/home$/)
      await logout(page)
      await login(page, 'admin', adminPassword)
      await expect(page).toHaveURL(/\/admin$/)
      const listed = await readJson(page, `/api/admin/users?q=${memberName}`)
      const user = (listed.users as { id: string; username: string }[]).find((item) => item.username === memberName)
      if (!user) throw new Error('注册用户未出现在管理列表')
      state.userId = user.id
    })

    await step('permissions-user', '普通用户看不到管理入口且管理接口拒绝', ['invite'], async () => {
      await logout(page)
      await login(page, memberName, memberPassword)
      await expect(page).toHaveURL(/\/home$/)
      await expect(page.getByRole('link', { name: '用户管理' })).toHaveCount(0)
      await expect(page.getByRole('link', { name: '订阅', exact: true })).toBeVisible()
      const denied = await page.evaluate(async () => {
        const response = await fetch('/api/admin/users', { credentials: 'same-origin' })
        return response.status
      })
      if (denied !== 401 && denied !== 403) throw new Error(`管理接口返回 ${denied}`)
      await page.goto('/users')
      await expect(page).not.toHaveURL(/\/admin\/users$/)
      await logout(page)
      await login(page, 'admin', adminPassword)
      return `管理接口返回 ${denied}`
    })

    await step('bind', '分配套餐并显示有效实例数', ['plan-create', 'invite', 'permissions-user'], async () => {
      await openSubscription(page, memberName)
      await expect(page.getByText('暂无套餐')).toBeVisible()
      expect(await subscriptionSummary(page, state.userId)).toMatchObject({
        status: 'none', effectiveBindingCount: 0, lastExpiredAt: null,
      })
      await assignPlan(page, planName)
      await expect(page.getByRole('row').filter({ hasText: planName }).getByText('有效', { exact: true })).toBeVisible()
      expect(await subscriptionSummary(page, state.userId)).toMatchObject({ status: 'active', effectiveBindingCount: 1 })
    })

    await step('preview', '订阅预览只含已选节点', ['bind'], async () => {
      const summary = await readJson(page, `/api/admin/users/${state.userId}/subscription/summary`)
      expect(summary.nodes).toEqual([{ name: 'Alpha', protocol: 'shadowsocks' }])
      const preview = await readJson(page, `/api/admin/users/${state.userId}/subscription/preview?client=mihomo`)
      expect(preview).toMatchObject({ status: 'active', nodeCount: 1, outputNodes: 1, diagnostics: [] })
    })

    await step('copy', '复制聚合订阅链接', ['bind'], async () => {
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(process.env.PLAYWRIGHT_BASE_URL ?? 'http://127.0.0.1:4173').origin })
      await page.getByRole('button', { name: '聚合订阅操作' }).click()
      await page.getByRole('button', { name: '复制链接', exact: true }).click()
      state.link = await readLinkDialog(page)
      expect(new URL(state.link).pathname).toMatch(/^\/s\/[A-Za-z0-9_-]{43}$/u)
      expect(await fetchSubscription(page, state.link)).toEqual({ status: 200, proxyCount: 1, hasAlpha: true, hasBeta: false })
    })

    await step('update', '修改套餐实例到期时间为永久', ['bind'], async () => {
      await runRowAction(page, planName, '改到期时间')
      const dialog = page.getByRole('dialog', { name: '改到期时间' })
      await expect(dialog.getByLabel('到期时间')).toBeVisible()
      await dialog.getByRole('checkbox', { name: '永久' }).check()
      await expect(dialog.getByLabel('到期时间')).toHaveCount(0)
      await dialog.getByRole('button', { name: '保存' }).click()
      await expect(dialog).toBeHidden()
      await expect(page.getByRole('row').filter({ hasText: planName }).getByText(/永久/)).toBeVisible()
      expect(await subscriptionSummary(page, state.userId)).toMatchObject({ permanent: true })
    })

    await step('pause-resume', '暂停并恢复套餐', ['update'], async () => {
      await runRowAction(page, planName, '暂停')
      await page.getByRole('dialog', { name: '暂停套餐' }).getByRole('button', { name: '暂停', exact: true }).click()
      await expect(page.getByRole('row', { name: new RegExp(planName) }).getByText('已暂停')).toBeVisible()
      const paused = await subscriptionSummary(page, state.userId)
      if (paused.effectiveBindingCount !== 0) throw new Error('暂停后有效授权数未归零')
      await runRowAction(page, planName, '恢复')
      await expect(page.getByRole('row', { name: new RegExp(planName) }).getByText('有效', { exact: true })).toBeVisible()
      const resumed = await subscriptionSummary(page, state.userId)
      if (resumed.effectiveBindingCount !== 1) throw new Error('恢复后有效授权数不是 1')
    })

    await step('plan-update', '套餐定义的节点更新作用于已有实例', ['pause-resume'], async () => {
      await page.goto(`/plans/${state.planId}?tab=nodes`)
      await expect(page.getByText('包含节点（1）')).toBeVisible()
      await page.getByRole('button', { name: '选节点', exact: true }).click()
      const picker = page.getByRole('dialog', { name: '选节点' })
      await expect(picker.getByRole('checkbox', { name: '包含节点 Alpha' })).toBeChecked()
      await picker.getByRole('checkbox', { name: '包含节点 Beta' }).check()
      await expect(picker.getByRole('status').filter({ hasText: '已包含 2 个' })).toBeVisible()
      await picker.getByRole('button', { name: '保存节点', exact: true }).click()
      await expect(picker).toBeHidden()
      await expect(page.getByText('包含节点（2）')).toBeVisible()
      await openSubscription(page, memberName)
      const summary = await readJson(page, `/api/admin/users/${state.userId}/subscription/summary`)
      expect(summary.nodes.map((node: { name: string }) => node.name).sort()).toEqual(['Alpha', 'Beta'])
      expect(await fetchSubscription(page, state.link)).toEqual({ status: 200, proxyCount: 2, hasAlpha: true, hasBeta: true })
    })

    await step('exclusive', '创建定义后须单独分配才生成第二个实例', ['plan-update'], async () => {
      const { plan: secondPlan } = await writeJson(page, '/api/admin/plan-definitions', {
        name: secondPlanName, durationSeconds: null,
      })
      await putJson(page, `/api/admin/plan-definitions/${secondPlan.id}/nodes`, { includedNodeIds: [state.alphaNodeId] })
      await expect(page.getByRole('row').filter({ hasText: secondPlanName })).toHaveCount(0)
      expect(await subscriptionSummary(page, state.userId)).toMatchObject({ effectiveBindingCount: 1 })
      await assignPlan(page, secondPlanName)
      await expect(page.getByRole('row').filter({ hasText: secondPlanName })).toBeVisible()
      await expect(page.getByRole('row').filter({ hasText: planName })).toBeVisible()
      expect(await subscriptionSummary(page, state.userId)).toMatchObject({ effectiveBindingCount: 2 })
    })

    await step('batch-auth', '向选中的两个用户批量分配套餐', ['exclusive'], async () => {
      const { plan: batchPlan } = await writeJson(page, '/api/admin/plan-definitions', {
        name: batchPlanName, durationSeconds: null,
      })
      await putJson(page, `/api/admin/plan-definitions/${batchPlan.id}/nodes`, { includedNodeIds: [state.alphaNodeId] })
      await page.goto('/users')
      for (const name of [memberName, recycleName]) {
        await page.getByRole('checkbox', { name: `选择用户 ${name}` }).check()
      }
      await page.getByRole('button', { name: '分配套餐', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: '分配套餐' })
      const targets = dialog.getByRole('list', { name: '分配结果' })
      await expect(targets.getByRole('listitem')).toHaveCount(2)
      await expect(targets).toContainText(memberName)
      await expect(targets).toContainText(recycleName)
      await choosePackage(dialog, batchPlanName)
      for (const name of [recycleName, memberName]) {
        await openSubscription(page, name)
        await expect(page.getByRole('row').filter({ hasText: batchPlanName }).getByText('有效', { exact: true })).toBeVisible()
      }
    })

    await step('reset', '重置聚合订阅链接后旧链接失效', ['copy', 'batch-auth'], async () => {
      await page.getByRole('button', { name: '聚合订阅操作' }).click()
      await page.getByRole('button', { name: '重置链接', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: '重置链接', exact: true })
      await dialog.getByRole('button', { name: '重置链接', exact: true }).click()
      await expect(dialog).toBeHidden()
      state.rotated = await readLinkDialog(page)
      expect(new URL(state.rotated).pathname).toMatch(/^\/s\/[A-Za-z0-9_-]{43}$/u)
      expect(state.rotated).not.toBe(state.link)
      expect((await fetchSubscription(page, state.link)).status).toBe(404)
      expect(await fetchSubscription(page, state.rotated)).toEqual({ status: 200, proxyCount: 2, hasAlpha: true, hasBeta: true })
    })

    await step('revoke-expire', '撤销套餐后写入已过期实例', ['reset'], async () => {
      for (const name of [batchPlanName, secondPlanName, planName]) {
        await runRowAction(page, name, '撤销')
        const dialog = page.getByRole('dialog', { name: '撤销套餐' })
        await dialog.getByRole('button', { name: '撤销', exact: true }).click()
        await expect(dialog).toBeHidden()
        await expect(page.getByRole('row').filter({ hasText: name }).getByText('已撤销', { exact: true })).toBeVisible()
      }
      expect(await subscriptionSummary(page, state.userId)).toMatchObject({
        status: 'none', effectiveBindingCount: 0, lastExpiredAt: null,
      })
      const now = Date.now()
      await writeJson(page, `/api/admin/users/${state.userId}/plans`, {
        planId: state.planId, durationMode: 'custom', startsAt: now - 10_000, expiresAt: now - 1000,
      })
      await openSubscription(page, memberName)
      await expect(page.getByRole('row').filter({ hasText: planName }).getByText('已过期', { exact: true })).toBeVisible()
      expect(await subscriptionSummary(page, state.userId)).toMatchObject({
        status: 'expired', effectiveBindingCount: 0, lastExpiredAt: new Date(now - 1000).toISOString(),
      })
    })

    await step('redemption', '按发码时固定的默认时长生成套餐兑换码', ['revoke-expire'], async () => {
      await page.goto('/delivery/redemptions')
      await page.getByRole('button', { name: '生成', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: '生成' })
      await dialog.getByLabel('兑换套餐').click()
      await dialog.getByRole('option', { name: planName, exact: true }).click()
      await dialog.getByLabel('兑换时长').click()
      await dialog.getByRole('option', { name: '按当前默认时长' }).click()
      await dialog.getByRole('button', { name: '生成', exact: true }).click()
      const issued = page.getByRole('dialog', { name: '兑换码已生成' })
      await expect(issued.getByText('仅此处显示，请先复制')).toBeVisible()
      await issued.getByRole('list', { name: '明文兑换码' }).getByRole('button', { name: '复制', exact: true }).click()
      state.redemptionCode = (await page.evaluate(() => navigator.clipboard.readText())).trim()
      if (!/^[A-Za-z0-9]{4}(?:-[A-Za-z0-9]{4}){2}$/u.test(state.redemptionCode)) throw new Error('兑换码格式不符合预期')
      await issued.getByRole('button', { name: '完成', exact: true }).click()
      await expect(issued).toBeHidden()
      await logout(page)
      await login(page, memberName, memberPassword)
      await page.goto('/me/plans')
      await page.getByRole('button', { name: '兑换套餐', exact: true }).first().click()
      const redeem = page.getByRole('dialog', { name: '兑换套餐' })
      await redeem.getByLabel('兑换码').fill(state.redemptionCode)
      await redeem.getByRole('button', { name: '预览兑换', exact: true }).click()
      const before = Date.now()
      await redeem.getByRole('button', { name: '确认兑换', exact: true }).click()
      await expect(redeem.getByText('兑换成功')).toBeVisible()
      await expect(redeem.getByText(planName, { exact: true })).toBeVisible()
      await redeem.getByRole('button', { name: '完成', exact: true }).click()
      await logout(page)
      await login(page, 'admin', adminPassword)
      const summary = await subscriptionSummary(page, state.userId)
      expect(summary).toMatchObject({ status: 'active', effectiveBindingCount: 1, permanent: false })
      const delta = Date.parse(summary.latestExpiresAt ?? '') - before
      expect(delta).toBeGreaterThanOrEqual(30 * 86_400_000)
      expect(delta).toBeLessThan(30 * 86_400_000 + 30_000)
    })

    await step('recycle', '批量移入回收站并恢复', ['invite', 'redemption'], async () => {
      await page.goto('/users')
      const row = page.getByRole('row', { name: new RegExp(recycleName) })
      await row.getByRole('checkbox', { name: `选择用户 ${recycleName}` }).check()
      await page.getByRole('button', { name: '删除用户' }).click()
      const confirm = page.getByRole('dialog', { name: '删除用户' })
      await expect(confirm).toContainText('回收站')
      await confirm.getByRole('button', { name: '删除用户' }).click()
      await expect(page.getByRole('row', { name: new RegExp(recycleName) })).toHaveCount(0)
      await page.goto('/users/recycle-bin')
      const trashed = page.getByRole('row', { name: new RegExp(recycleName) })
      await expect(trashed).toBeVisible()
      await trashed.getByLabel(`${recycleName} 的操作`).click()
      await trashed.getByRole('menuitem', { name: '恢复' }).click()
      await expect(page.getByRole('row', { name: new RegExp(recycleName) })).toHaveCount(0)
      await page.goto('/users')
      await expect(page.getByRole('row', { name: new RegExp(recycleName) })).toBeVisible()
    })

    await step('unknown-token', '未知订阅令牌整页导航', ['login'], async () => {
      const short = await page.goto('/s/unknowntoken0001')
      expect(short?.status()).toBe(404)
      expect(await short?.json()).toMatchObject({ error: { code: 'SUBSCRIPTION_NOT_FOUND' } })
      const longToken = 'A'.repeat(43)
      const long = await page.goto(`/s/${longToken}`)
      expect(long?.status()).toBe(404)
      expect(await long?.json()).toMatchObject({ error: { code: 'SUBSCRIPTION_NOT_FOUND' } })
      expect(await page.locator('body').innerText()).not.toContain(longToken)
    })

    await step('shell', '五档视口、外壳、键盘、焦点、对比度、溢出和触控', ['login', 'redemption'], async () => {
      await page.goto('/dashboard')
      await page.setViewportSize({ width: 1440, height: 900 })
      await expect(page.locator('aside.sidebar .brand-mark')).toBeVisible()
      await expect(page.locator('aside.sidebar').getByText('SubPanel', { exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: '收起侧栏' })).toHaveAttribute('aria-expanded', 'true')
      await expect(page.locator('.app-layout.sidebar-collapsed')).toHaveCount(0)
      // This Chromium does not expose summary as a button, so the test uses its title.
      await page.getByTitle('管理员账号菜单').click()
      await page.getByRole('group', { name: '布局' }).getByRole('button', { name: '顶部导航' }).click()
      await expect(page.locator('.admin-desktop-topbar .brand-mark')).toBeVisible()
      await expect(page.locator('aside.sidebar')).toHaveCount(0)
      await page.screenshot({ path: `${outDir}/viewports/shell-topbar-1440.png` })
      await page.getByTitle('管理员账号菜单').click()
      await page.getByRole('group', { name: '布局' }).getByRole('button', { name: '侧边栏' }).click()
      await expect(page.locator('aside.sidebar')).toBeVisible()

      await openSubscription(page, memberName)
      await page.getByRole('button', { name: '分配套餐', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: '分配套餐' })
      await expect(dialog).toBeVisible()
      const focusedInside = await dialog.evaluate((element) => element.contains(document.activeElement))
      if (!focusedInside) throw new Error('绑定弹窗打开后焦点不在弹窗内')
      await page.keyboard.press('Tab')
      const stillInside = await dialog.evaluate((element) => element.contains(document.activeElement))
      if (!stillInside) throw new Error('Tab 离开了绑定弹窗')
      // Tab 落到 ⓘ 按钮会聚焦打开气泡：第一次 Escape 只关气泡，第二次才关弹窗
      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()

      const notes: string[] = []
      for (const width of viewports) {
        const height = width === 390 ? 844 : 900
        await page.setViewportSize({ width, height })
        await page.goto('/dashboard')
        await expect(page.getByRole('heading', { name: '运营概览' })).toBeVisible()
        const trigger = page.getByRole('button', { name: '打开导航' })
        if (width < 768) await expect(trigger).toBeVisible()
        else await expect(trigger).toBeHidden()
        const metrics = await page.evaluate((currentWidth) => {
          const selector = currentWidth < 768 ? '.admin-menu-trigger' : 'a, button'
          const targets = Array.from(document.querySelectorAll(selector))
            .filter(element => element.getClientRects().length > 0)
            .map(element => {
              const box = element.getBoundingClientRect()
              return Math.min(box.width, box.height)
            })
          return {
            overflow: document.documentElement.scrollWidth - window.innerWidth,
            minTarget: targets.length ? Math.round(Math.min(...targets)) : 0,
          }
        }, width)
        if (metrics.overflow > 1) throw new Error(`${width}px 横向溢出 ${metrics.overflow}px`)
        if (width < 768) {
          if (metrics.minTarget < 44) throw new Error(`${width}px 触控目标只有 ${metrics.minTarget}px`)
        }
        const contrast = await contrastOf(page, '.workspace-topbar, .admin-desktop-topbar, h1')
        if (contrast < 4.5) throw new Error(`${width}px 标题对比度 ${contrast.toFixed(2)}`)
        await page.screenshot({ path: `${outDir}/viewports/dashboard-${width}.png` })
        notes.push(`${width}px 溢出 0，对比度 ${contrast.toFixed(2)}，触控 ${metrics.minTarget || '桌面'}px`)
      }
      await page.setViewportSize({ width: 1440, height: 900 })
      return notes.join('；')
    })
  } finally {
    writeFileSync(`${outDir}/business-results.json`, `${JSON.stringify(results, null, 2)}\n`)
    await testInfo.attach('business-results', { path: `${outDir}/business-results.json`, contentType: 'application/json' })
  }

  const failed = results.filter((item) => item.status === 'fail' || item.status === 'blocked')
  expect(failed.map((item) => `${item.id}: ${item.detail}`)).toEqual([])
})

async function contrastOf(page: Page, selector: string) {
  return page.evaluate((target) => {
    const element = document.querySelector(target) as HTMLElement | null
    if (!element) return 0
    const style = getComputedStyle(element)
    const parse = (value: string) => {
      const match = value.match(/rgba?\(([^)]+)\)/)
      if (!match) return null
      const parts = match[1].split(',').map((item) => Number.parseFloat(item.trim()))
      if (parts.length < 3 || (parts.length >= 4 && parts[3] === 0)) return null
      return parts.slice(0, 3)
    }
    const channel = (value: number) => {
      const scaled = value / 255
      return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4
    }
    const luminance = (rgb: number[]) => 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2])
    const foreground = parse(style.color)
    let node: HTMLElement | null = element
    let background: number[] | null = null
    while (node && !background) {
      const candidate = parse(getComputedStyle(node).backgroundColor)
      if (candidate) background = candidate
      node = node.parentElement
    }
    if (!foreground || !background) return 0
    const [bright, dark] = [luminance(foreground), luminance(background)].sort((left, right) => right - left)
    return (bright + 0.05) / (dark + 0.05)
  }, selector)
}

async function login(page: Page, username: string, password: string) {
  await page.goto('/login')
  await page.getByLabel('用户名', { exact: true }).fill(username)
  await page.getByLabel('密码', { exact: true }).fill(password)
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page).toHaveURL(/\/(admin|home)$/)
}

async function logout(page: Page) {
  const summary = page.locator('.admin-account summary:visible, .user-center summary:visible').first()
  await summary.click()
  await page.getByRole('button', { name: '退出登录' }).click()
  await expect(page).toHaveURL(/\/login$/)
}

async function createInvite(page: Page) {
  await page.goto('/invites')
  await page.getByRole('button', { name: '创建邀请码' }).click()
  const editor = page.getByRole('dialog', { name: '创建邀请码' })
  await editor.getByRole('button', { name: '生成邀请码' }).click()
  const created = page.getByRole('dialog', { name: '邀请码已生成' })
  const code = (await created.locator('.sys-invite-code').first().innerText()).trim()
  if (code.length < 8) throw new Error('邀请码没有生成')
  await created.getByRole('button', { name: '完成' }).click()
  await expect(created).toBeHidden()
  return code
}

async function register(page: Page, username: string, email: string, password: string, inviteCode: string) {
  const code = await seedRegisterVerification(email)
  await page.goto('/register')
  await page.getByLabel('用户名', { exact: true }).fill(username)
  await page.getByLabel('邮箱', { exact: true }).fill(email)
  await page.getByLabel('验证码', { exact: true }).fill(code)
  await page.getByLabel('邀请码', { exact: true }).fill(inviteCode)
  await page.getByLabel('密码', { exact: true }).fill(password)
  await page.getByLabel('确认密码', { exact: true }).fill(password)
  await page.getByRole('button', { name: '注册' }).click()
}

async function openSubscription(page: Page, username: string) {
  await page.goto('/users')
  const row = page.getByRole('row', { name: new RegExp(username) })
  await row.getByLabel(`${username} 的操作`).click()
  await row.getByRole('menuitem', { name: '套餐', exact: true }).click()
  await expect(page).toHaveURL(/\/admin\/users$/)
  await expect(page.getByRole('region', { name: '用户详情' })).toBeVisible()
  await expect(page.getByRole('button', { name: '分配套餐' })).toBeVisible()
}

async function choosePackage(dialog: Locator, name: string) {
  await dialog.getByLabel('选择套餐').click()
  await dialog.getByRole('option', { name, exact: true }).click()
  await dialog.getByRole('button', { name: '分配套餐', exact: true }).click()
  await expect(dialog).toBeHidden()
}

async function assignPlan(page: Page, name: string) {
  await page.getByRole('button', { name: '分配套餐' }).click()
  await choosePackage(page.getByRole('dialog', { name: '分配套餐' }), name)
}

async function runRowAction(page: Page, rowName: string, action: string) {
  const row = page.getByRole('row').filter({ has: page.getByRole('link', { name: rowName, exact: true }) })
  await row.getByRole('button', { name: `${rowName} 的操作` }).click()
  await row.getByRole('button', { name: action, exact: true }).click()
}

async function readLinkDialog(page: Page) {
  const dialog = page.getByRole('dialog', { name: '订阅链接', exact: true })
  await dialog.getByRole('button', { name: '复制链接', exact: true }).click()
  const url = await page.evaluate(() => navigator.clipboard.readText())
  await expect(dialog.getByText(url, { exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: '完成' }).click()
  await expect(dialog).toBeHidden()
  return url
}

async function writeJson(page: Page, path: string, data: unknown) {
  const response = await page.request.post(path, {
    headers: { origin: new URL(page.url()).origin },
    data,
  })
  expect(response.ok(), `POST ${path} -> ${response.status()}`).toBe(true)
  return response.json()
}

async function putJson(page: Page, path: string, data: unknown) {
  const response = await page.request.put(path, {
    headers: { origin: new URL(page.url()).origin },
    data,
  })
  expect(response.ok(), `PUT ${path} -> ${response.status()}`).toBe(true)
  return response.json()
}

async function readJson(page: Page, path: string) {
  const result = await page.evaluate(async (target) => {
    const response = await fetch(target, { credentials: 'same-origin' })
    if (!response.ok) return { ok: false as const, status: response.status }
    return { ok: true as const, status: response.status, body: await response.json() }
  }, path)
  if (!result.ok) throw new Error(`${path} 返回 ${result.status}`)
  return result.body
}

async function subscriptionSummary(page: Page, userId: string) {
  const body = await readJson(page, `/api/admin/users/${encodeURIComponent(userId)}/subscription/summary`) as {
    status?: string
    effectiveBindingCount?: number
    permanent?: boolean
    lastExpiredAt?: string | null
    latestExpiresAt?: string | null
  }
  return {
    status: body.status ?? '',
    effectiveBindingCount: body.effectiveBindingCount ?? -1,
    permanent: Boolean(body.permanent),
    lastExpiredAt: body.lastExpiredAt ?? null,
    latestExpiresAt: body.latestExpiresAt ?? null,
  }
}

async function fetchSubscription(page: Page, link: string) {
  let pathname = ''
  try { pathname = new URL(link).pathname } catch { throw new Error('订阅链接无法解析') }
  const response = await page.request.get(pathname, { headers: { 'user-agent': 'clash/1.18.0' } })
  const text = response.ok() ? await response.text() : ''
  const parsed = text ? parseYaml(text) as { proxies?: Array<{ name?: string }> } : {}
  const proxies = Array.isArray(parsed.proxies) ? parsed.proxies : []
  const names = proxies.map((item) => String(item?.name ?? ''))
  return {
    status: response.status(),
    proxyCount: proxies.length,
    hasAlpha: names.some((name) => name.includes('Alpha')),
    hasBeta: names.some((name) => name.includes('Beta')),
  }
}
