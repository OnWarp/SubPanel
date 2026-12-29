import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { expect, test, type Locator, type Page } from '@playwright/test'

const directory = 'development/screenshots/sub-modal-p1'
const user = { id: 'member', username: 'member', role: 'user', enabled: true, email: 'member@example.test' }
const date = '2026-11-24T00:00:00Z'
const plan = { id: 'plan', name: '测试套餐' }
const userPlansPath = '/api/admin/users/member/plans'

async function checkDialog(page: Page, dialog: Locator, size: 'm' | 'l', width: number, screenshot?: string, mask: Locator[] = []) {
  await expect(dialog).toHaveAttribute('aria-modal', 'true')
  await expect(dialog).toHaveAttribute('data-size', size)
  const catalogLarge = size === 'l' && width >= 641 &&
    await dialog.and(page.locator('.phase3-catalog .content-dialog')).count() === 1
  const maxWidth = size === 'm' ? 520 : catalogLarge ? 840 : 720
  await expect(dialog).toHaveCSS('width', `${Math.min(width - 32, maxWidth)}px`)
  const bounds = (await dialog.boundingBox())!
  expect(bounds.x + bounds.width / 2).toBeCloseTo(width / 2, 0)
  if (width < 768) expect(bounds.y + bounds.height).toBeCloseTo(760 - 56, 0)
  else expect(bounds.y + bounds.height / 2).toBeCloseTo(760 / 2, 0)
  await expect(page.locator('dialog:modal')).toHaveCount(1)
  await expect(page.locator('html')).toHaveCSS('overflow-y', 'hidden')
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  if (width === 390) {
    const close = dialog.locator('.sp-dialog-heading').getByRole('button', { name: '关闭', exact: true })
    await expect(close).toHaveCSS('height', '44px')
  }
  if (screenshot) {
    await mkdir(directory, { recursive: true })
    await page.screenshot({ path: `${directory}/${screenshot}-${width}.png`, mask })
  }
}

async function choose(dialog: Locator, label: string, option: string) {
  await dialog.getByLabel(label, { exact: true }).click()
  await dialog.getByRole('option', { name: option, exact: true }).click()
}

async function rowAction(page: Page, rowName: string, action: string) {
  const row = page.getByRole('row').filter({ hasText: rowName })
  await row.getByRole('button', { name: '更多操作' }).click()
  await row.getByRole('button', { name: action, exact: true }).click()
}

async function setup(page: Page) {
  const sources: Array<Record<string, unknown>> = []
  const nodes: Array<Record<string, unknown>> = []
  const remote = { id: 'remote', name: '远程来源', type: 'remote', enabled: true, createdAt: date, updatedAt: date, warnings: [] }
  sources.push(remote)
  const imported = ['导入节点甲', '导入节点乙'].map((displayName, index) => ({
    id: `imported-${index}`, displayName, protocol: 'http', server: 'example.test', port: 80,
    sourceIds: ['source'], enabled: true, retained: false, tags: [], createdAt: date, updatedAt: date,
  }))
  let member = user
  let assigned = false
  let rotatedUrl: string | null = null
  let failNodePatch = true
  const codes = Array.from({ length: 18 }, (_, index) => `MOCK-CODE-${String(index).padStart(4, '0')}`)
  await page.route('**/api/**', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    const method = request.method()
    const body = () => request.postDataJSON() as Record<string, unknown>
    const json = (value: unknown, status = 200) => route.fulfill({ json: value, status })
    switch (path) {
      case '/api/bootstrap': return json({ initialized: true, user: { id: 'admin', username: 'admin', role: 'admin', enabled: true } })
      case '/api/admin/catalog': return json({ sources, nodes, groups: [] })
      case '/api/admin/catalog/preview': return json({ format: 'uri-list', nodes: imported, warnings: [] })
      case '/api/admin/catalog/sources':
        sources.push({ ...body(), id: 'source', createdAt: date, updatedAt: date, warnings: [] })
        nodes.push(...imported)
        return json({ source: sources.at(-1) }, 201)
      case '/api/admin/catalog/sources/source':
        Object.assign(sources[1], body())
        return json({ source: sources[1] })
      case '/api/admin/catalog/sources/remote/preview-diff':
        return json({ id: 'preview', format: 'uri-list', diff: { added: 2, updated: 0, missing: 0, duplicates: 0, skipped: 0, parseFailed: 0 } })
      case '/api/admin/catalog/sources/remote/confirm-sync':
      case '/api/admin/catalog/sources/remote/cancel-sync': return json({ success: true })
      case '/api/admin/catalog/nodes':
        nodes.push({ ...body(), id: 'node', sourceIds: [], createdAt: date, updatedAt: date })
        return json({ node: nodes.at(-1) }, 201)
      case '/api/admin/catalog/nodes/node/details':
        return json({ credentials: {}, extensions: {}, rawVariants: [] })
      case '/api/admin/catalog/nodes/node':
        if (failNodePatch) {
          failNodePatch = false
          return json({ error: { code: 'VALIDATION_ERROR', message: '模拟保存错误' } }, 422)
        }
        Object.assign(nodes.at(-1)!, body())
        return json({ node: nodes.at(-1) })
      case '/api/admin/users/options':
      case '/api/admin/users': return json({ users: [member], total: 1 })
      case '/api/admin/users/member':
        if (method === 'PATCH') member = { ...member, email: String(body().email) }
        return json({ user: member })
      case '/api/admin/plan-definitions': return json({ plans: [plan] })
      case '/api/admin/distribution/grant':
        if (method === 'POST') {
          expect(body()).toEqual({
            userId: member.id, planId: plan.id, durationMode: 'permanent', idempotencyKey: expect.any(String), remark: null,
          })
          assigned = true
          return json({ status: 'active' }, 201)
        }
        throw new Error('Expected POST')
      case userPlansPath:
        return json({
          total: assigned ? 1 : 0, page: 1, pageSize: 50,
          aggregate: { issued: rotatedUrl !== null, copyable: true, subscriptionUrl: null, nodeCount: 0 },
          instances: assigned ? [{
            id: 'instance', plan_id: plan.id, name: plan.name, source: 'admin', status: 'active',
            plan_enabled: true, starts_at: Date.parse(date), expires_at: null, nodeCount: 0,
          }] : [],
        })
      case '/api/admin/users/member/reset-aggregate-token':
        expect(method).toBe('POST')
        expect(body()).toEqual({})
        rotatedUrl = `${new URL(request.url()).origin}/s/${randomUUID()}`
        return json({ subscriptionUrl: rotatedUrl })
      case '/api/admin/redeem-codes':
        if (method === 'POST') {
          expect(body()).toEqual({
            planId: plan.id, purpose: 'create', quantity: expect.any(Number), maxUses: 1, durationMode: 'snapshot', remark: '测试批次',
          })
          return json({ codes: codes.slice(0, Number(body().quantity)).map((code, index) => ({ id: String(index), code })) }, 201)
        }
        return json({ codes: [] })
      default: return json({}, 404)
    }
  })
  return { codes, rotatedUrl: () => rotatedUrl }
}

for (const width of [1440, 1024, 390]) {
  test.describe(`P1 · ${width}px`, () => {
    test.describe.configure({ timeout: 60_000 })
    test.use({ viewport: { width, height: 760 }, hasTouch: width === 390, reducedMotion: 'reduce', permissions: ['clipboard-read', 'clipboard-write'] })

    test('source previews, file batch import, node create and edit', async ({ page }) => {
      await setup(page)
      await page.goto('/catalog/sources')
      const trigger = page.getByRole('button', { name: '添加来源' })
      await trigger.click()
      const source = page.getByRole('dialog', { name: '添加来源' })
      await expect(source.getByLabel('来源名称')).toBeFocused()
      await page.mouse.click(3, 3)
      await expect(trigger).toBeFocused()
      await trigger.click()
      await source.getByLabel('来源名称').fill('批量来源')
      await choose(source, '来源类型', '文件导入')
      await source.locator('input[type=file]').setInputFiles({
        name: 'nodes.txt', mimeType: 'text/plain',
        buffer: Buffer.from('http://one.example.test:80\nhttp://two.example.test:80'),
      })
      await source.getByRole('button', { name: '预览', exact: true }).click()
      await expect(source.getByText('已解析 2 个节点')).toBeVisible()
      await page.mouse.click(3, 3)
      await expect(source.getByRole('button', { name: '继续编辑' })).toHaveCount(0)
      await source.getByRole('button', { name: '取消' }).click()
      await expect(source.getByRole('button', { name: '继续编辑' })).toBeFocused()
      await source.getByRole('button', { name: '继续编辑' }).click()
      await checkDialog(page, source, 'l', width, 'source-import')
      await source.getByRole('button', { name: '保存来源' }).click()
      await expect(source).toBeHidden()
      await expect(trigger).toBeFocused()
      await rowAction(page, '批量来源', '编辑')
      const editSource = page.getByRole('dialog', { name: '编辑来源' })
      await editSource.getByLabel('来源名称').fill('已编辑来源')
      await editSource.getByRole('button', { name: '保存修改' }).click()
      await expect(page.getByRole('row').filter({ hasText: '已编辑来源' })).toBeVisible()

      await rowAction(page, '远程来源', '刷新')
      const sync = page.getByRole('dialog', { name: '同步差异预览' })
      await expect(sync.getByRole('button', { name: '确认同步' })).toBeEnabled()
      await checkDialog(page, sync, 'l', width, 'source-sync')
      await sync.getByRole('button', { name: '确认同步' }).click()
      await expect(sync).toBeHidden()

      await page.goto('/catalog/nodes')
      await expect(page.getByText('导入节点甲')).toBeVisible()
      await expect(page.getByText('导入节点乙')).toBeVisible()
      await page.getByRole('button', { name: '添加节点' }).click()
      const node = page.getByRole('dialog', { name: '添加节点' })
      await node.getByLabel('节点名称').fill('手动节点')
      await choose(node, '协议', 'http')
      await node.getByLabel('服务器').fill('node.example.test')
      await node.getByLabel('端口').fill('80')
      await checkDialog(page, node, 'l', width, 'node-create')
      await node.getByRole('button', { name: '保存节点' }).click()
      await rowAction(page, '手动节点', '编辑')
      const editNode = page.getByRole('dialog', { name: '编辑节点' })
      await editNode.getByLabel('节点名称').fill('已编辑节点')
      await editNode.getByRole('button', { name: '保存修改' }).click()
      await expect(editNode.getByText('模拟保存错误')).toBeVisible()
      await expect(editNode.getByLabel('节点名称')).toHaveValue('已编辑节点')
      await editNode.getByRole('button', { name: '保存修改' }).click()
      await expect(editNode).toBeHidden()
      await expect(page.getByText('已编辑节点')).toBeVisible()
    })

    test('user plans assigns a permanent package and resets the aggregate link', async ({ page }) => {
      const { rotatedUrl } = await setup(page)
      await page.goto('/users')
      await expect(page).toHaveURL(/\/users$/u)
      const menu = page.getByLabel('member 的操作')
      await menu.click()
      await page.getByRole('menuitem', { name: '修改邮箱' }).click()
      const userEdit = page.getByRole('dialog', { name: '编辑用户' })
      await userEdit.getByLabel('邮箱').fill('updated@example.test')
      await checkDialog(page, userEdit, 'm', width)
      await userEdit.getByRole('button', { name: '保存' }).click()
      await expect(userEdit).toBeHidden()
      await expect(menu).toBeFocused()
      await menu.click()
      await page.getByRole('menuitem', { name: '套餐', exact: true }).click()
      await expect(page).toHaveURL(/\/users$/u)
      await expect(page.getByRole('region', { name: '用户详情' })).toBeVisible()
      await expect(page.getByText('暂无套餐')).toBeVisible()
      const assign = page.getByRole('button', { name: '分配套餐', exact: true })
      await assign.click()
      const editor = page.getByRole('dialog', { name: '分配套餐' })
      await checkDialog(page, editor, 'l', width)
      await choose(editor, '选择套餐', plan.name)
      await choose(editor, '分配时长', '永久')
      await page.keyboard.press('Escape')
      await editor.getByRole('button', { name: '继续编辑' }).click()
      await expect(editor.getByLabel('分配时长')).toHaveText('永久')
      await editor.getByRole('button', { name: '分配套餐', exact: true }).click()
      await expect(editor).toBeHidden()
      const row = page.getByRole('row').filter({ hasText: plan.name })
      await expect(row.getByText('有效', { exact: true })).toBeVisible()
      await expect(row.getByText(/永久/)).toBeVisible()

      const menuTrigger = page.getByRole('button', { name: '聚合订阅操作' })
      await menuTrigger.click()
      const reset = page.getByRole('button', { name: '重置链接', exact: true })
      await reset.click()
      const confirmation = page.getByRole('dialog', { name: '重置链接' })
      await expect(confirmation).toHaveAttribute('data-size', 's')
      await expect(confirmation.getByText('该账号的聚合订阅旧链接立即失效')).toBeVisible()
      await confirmation.getByRole('button', { name: '取消' }).click()
      await expect(menuTrigger).toBeFocused()
      await menuTrigger.click()
      expect(rotatedUrl()).toBeNull()
      await reset.click()
      await confirmation.getByRole('button', { name: '重置链接', exact: true }).click()
      await expect(confirmation).toBeHidden()
      const result = page.getByRole('dialog', { name: '订阅链接' })
      await expect(result.getByText('链接只在这里完整显示')).toBeVisible()
      expect(rotatedUrl()).not.toBeNull()
      await result.getByRole('button', { name: '复制链接', exact: true }).click()
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(rotatedUrl())
      await result.getByRole('button', { name: '完成' }).click()
      await expect(result).toBeHidden()
    })

    test('single and batch redemption results preserve one-time presentation', async ({ page }) => {
      const { codes } = await setup(page)
      await page.goto('/delivery/redemptions')
      const trigger = page.getByRole('button', { name: '生成兑换码', exact: true })
      for (const quantity of [1, codes.length]) {
        await trigger.click()
        const editor = page.getByRole('dialog', { name: '生成兑换码' })
        await expect(editor).toBeVisible()
        await expect(page.getByText(codes[0], { exact: true })).toHaveCount(0)
        await choose(editor, '兑换套餐', plan.name)
        await choose(editor, '生成数量', String(quantity))
        await editor.getByLabel('兑换码备注').fill('测试批次')
        await checkDialog(page, editor, 'l', width, quantity > 1 ? 'redemption-create' : undefined)
        const original = await editor.elementHandle()
        await editor.getByRole('button', { name: '生成兑换码', exact: true }).click()
        const result = page.getByRole('dialog', { name: '兑换码已生成' })
        await expect(result.getByText('明文只显示这一次，关闭后无法再查看')).toBeVisible()
        const list = result.getByRole('list', { name: '明文兑换码' })
        await expect(list.getByRole('listitem')).toHaveCount(quantity)
        expect(await result.evaluate((element, previous) => previous === element, original)).toBe(true)
        await checkDialog(page, result, 'l', width, quantity === 1 ? 'redemption-single' : 'redemption-batch')
        await list.getByRole('listitem').filter({ hasText: codes[0] }).getByRole('button', { name: '复制', exact: true }).click()
        await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(codes[0])
        if (quantity > 1) {
          await result.getByRole('button', { name: '复制全部' }).click()
          await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(codes.join('\n'))
        }
        for (let attempt = 0; attempt < 2; attempt++) {
          const download = page.waitForEvent('download')
          await result.getByRole('button', { name: '导出', exact: true }).click()
          const stream = await (await download).createReadStream()
          const chunks = []
          for await (const chunk of stream) chunks.push(chunk)
          expect(Buffer.concat(chunks).toString()).toBe(`${codes.slice(0, quantity).join('\n')}\n`)
        }
        await result.getByRole('button', { name: '完成', exact: true }).click()
        await expect(result).toBeHidden()
        await expect(page.getByText(codes[0], { exact: true })).toBeHidden()
        await expect(trigger).toBeFocused()
      }
    })
  })
}
