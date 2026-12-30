import { expect, test } from '@playwright/test'

for (const width of [1280, 390]) test('供应池和槽位操作 ' + width, async ({ page }) => {
  test.setTimeout(60_000)
  await page.setViewportSize({ width, height: 900 })
  const template = { id: 't', accountId: 'a', planId: null, name: '东京线路', billingMode: 'plan', enabled: true,
    slotsPerPool: 4, slotTrafficBytes: 2 ** 30, slotDeviceLimit: 2, candidateRegions: ['日本', '韩国'], estimatedMonthlyCostCents: 500, protocolId: 'ss', speedOptionId: 'speed', ipOptionId: 'ip' }
  const pool = { id: 'p', templateId: 't', workspaceNumber: '7', status: 'active', billingMode: 'plan', slotsUsed: 1,
    slotCapacity: 4, fillRate: 0.25, allowanceBytes: 2 ** 33, usedBytes: 0, monthlyCostCents: 500, renewStatus: 'auto' }
  const slot = { id: 's', poolId: 'p', templateId: 't', userId: 'u', userLabel: '小林', region: '日本', status: 'active',
    trafficQuotaBytes: 2 ** 30, usedBytes: 0, deviceLimit: 2, costCents: 100 }
  const writes: unknown[] = []
  const data: Record<string, unknown> = {
    '/api/public/site': { siteName: 'SubPanel', defaultLocale: 'zh-CN', accentColor: '' },
    '/api/account/profile': { avatar: { url: null }, username: 'admin' },
    '/api/bootstrap': { initialized: true, user: { id: 'admin', username: 'admin', role: 'admin', enabled: true } },
    '/api/admin/provider-accounts': { accounts: [{ id: 'a', name: '测试账户', status: 'connected', balanceMicroUsd: null, autoProvisionEnabled: false }] },
    '/api/admin/plan-definitions/basic': { plan: { id: 'basic', name: '基础套餐', status: 'enabled', duration_seconds: 2592000, note: '', regions: ['日本'], trafficGb: 100, deviceLimit: 2, durationDays: 30, priceMinor: 900, estimatedCostMinor: 500, marginMinor: 400, nodeCount: 0 } },
    '/api/admin/users': { users: [{ id: 'u', username: '小林' }] },
    '/templates': { templates: [template] }, '/a/pools': { pools: [pool] }, '/pools/p': { pool, slots: [slot] },
    '/slots': { slots: [slot] }, '/usage': { pools: [{ poolId: 'p', usedBytes: 0, fillRate: 0.25, costCents: 321 }],
      slots: [{ slotId: 's', usedBytes: 0, costCents: 100 }] },
  }
  const account = '/api/admin/provider-accounts/a'
  data[account + '/catalog'] = { countries: [{ code: 'JP', name: '日本' }, { code: 'KR', name: '韩国' }],
    ipOptions: [{ id: 'ip', value: 3, enabled: true }] }
  data[account + '/catalog/countries/JP'] = { regions: [{ id: '日本', city: '东京', available: true }] }
  data[account + '/catalog/countries/KR'] = { regions: [{ id: '韩国', city: '首尔', available: true }] }
  data[account + '/catalog/protocols'] = { protocols: [{ id: 'ss', name: 'Shadowsocks' }] }
  data[account + '/catalog/speed-options'] = { regions: ['日本', '韩国'].map(id => ({
    id, speedOptions: [{ id: 'speed', value: 50, enabled: true }],
  })) }
  data[account + '/traffic-plans'] = { plans: [{ number: 'tier', name: '起步方案', monthlyPrice: 3210000 }], workspaces: [] }
  await page.route('**/api/**', route => {
    const req = route.request()
    const path = new URL(req.url()).pathname.replace(/^\/api\/admin\/providers\//, '/')
    if (req.method() === 'GET') return route.fulfill({ json: data[path] ?? {} })
    writes.push([req.method(), path, req.postDataJSON()])
    if (path === '/pools/p/close') return route.fulfill({ status: 409, json: { error: { message: '请先释放槽位' } } })
    if (path === '/pools/p/pause') pool.status = 'paused'
    if (path === '/pools/p/resume') pool.status = 'active'
    if (path === '/slots/s/pause') slot.status = 'paused'
    if (path === '/slots/s/resume') slot.status = 'active'
    return route.fulfill({ json: { slot, jobId: 'job' } })
  })
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  async function action(name: string, path: string, body: unknown = null) {
    if (path.startsWith('/pools/')) await click('供应池操作')
    if (path.startsWith('/slots/s/')) await click('槽位操作')
    await click(name)
    if (path.endsWith('/migrate')) {
      await page.getByRole('combobox', { name: '目标地区' }).click()
      await page.getByRole('option', { name: '韩国' }).click()
    }
    const confirm = page.getByRole('button', { name: '确认', exact: true })
    const dialog = page.locator('dialog:modal').filter({ has: confirm }).last()
    const title = await dialog.locator('.sp-dialog-heading').getByRole('heading').innerText()
    await confirm.click()
    await expect(confirm).toBeHidden()
    await expect(page.locator('.sp-toast-message').getByText(`${title}已提交`, { exact: true })).toBeVisible()
    expect(writes.at(-1)).toEqual(['POST', path, body])
  }
  await page.goto('/operations/providers')
  await click('连接设置')
  const toggle = page.getByRole('switch', { name: '自动开通' })
  await expect(toggle).not.toBeChecked()
  expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true)
  await toggle.click()
  await expect(page.getByText(/开启后会真实开通上游服务/)).toBeVisible()
  await click('取消')
  expect(writes).toHaveLength(0)
  await expect(toggle).not.toBeChecked()
  await expect(page.getByRole('button', { name: '供应模板' })).toHaveCount(0)
  await page.goto('/plans/basic')
  await click('编辑')
  async function select(label: string, option: string | RegExp) {
    await page.getByRole('combobox', { name: label, exact: true }).click()
    await page.getByRole('option', { name: option }).click()
  }
  await select('供应来源', /测试账户/)
  await select('切分槽数', /^3 槽$/)
  await select('每槽流量', /^2 GiB$/)
  await select('设备上限', /^4 台$/)
  await select('添加地区', '日本 · 东京')
  await select('添加地区', '韩国 · 首尔')
  await select('流量方案', '起步方案')
  await select('协议', 'Shadowsocks')
  await select('速率选项', /50 Mbps/)
  await select('并发 IP 选项', /3 个/)
  await expect(page.getByText(/预估成本 \$1.07 · 毛利 \$7.93/)).toBeVisible()
  await click('保存套餐')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(writes.at(-1)).toEqual(['POST', '/templates', expect.objectContaining({
    slotsPerPool: 3, slotTrafficBytes: 2 ** 31, candidateRegions: ['日本', '韩国'],
    protocolId: 'ss', speedOptionId: 'speed', ipOptionId: 'ip', poolBudgetCents: 321,
  })])
  await click('编辑')
  await select('供应来源', '东京线路')
  await select('设备上限', /^4 台$/)
  await click('保存套餐')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(writes.at(-1)).toEqual(['PUT', '/templates/t', expect.objectContaining({ name: '东京线路', slotDeviceLimit: 4, slotTrafficBytes: 2 ** 30 })])
  await page.goto('/operations/providers')
  await click('供应池管理')
  await click('管理供应来源')
  await click('东京线路 的操作')
  await action('创建供应池', '/a/pools', { templateId: 't' })
  await expect(page.getByText(/填充率 25%/)).toBeVisible()
  await action('暂停', '/pools/p/pause')
  await action('恢复', '/pools/p/resume')
  await click('供应池操作')
  await click('关闭')
  await click('确认')
  await expect(page.getByText('请先释放槽位')).toBeVisible()
  await click('取消')
  await click('查看详情')
  await expect(page.getByText('小林', { exact: true })).toBeVisible()
  await action('暂停', '/slots/s/pause')
  await action('恢复', '/slots/s/resume')
  await action('换地区', '/slots/s/migrate', { region: '韩国' })
  await action('轮替', '/slots/s/rotate')
  await action('释放', '/slots/s/release')
  await click('返回池列表')
  await click('供应池管理')
  await click('手动分配')
  expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true)
  await page.getByText('选择用户', { exact: true }).click()
  await page.getByRole('option', { name: '小林' }).click()
  await page.getByText('自动选择', { exact: true }).click()
  await page.getByRole('option', { name: '日本' }).click()
  await action('分配槽位', '/slots/allocate', { templateId: 't', userId: 'u', region: '日本' })
  await click('查看详情')
  await expect(page.getByText(/成本 \$3.21/)).toBeVisible()
  await expect(page.getByRole('heading', { name: '小林 · 日本 · 供应池 1' })).toBeVisible()
  expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true)
  await page.goto('/plans/basic')
  await click('编辑')
  await select('供应来源', '东京线路')
  await expect(page.getByText(/预估成本 \$1.25/)).toBeVisible()
  await click('保存套餐')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(writes.at(-1)).toEqual(['PUT', '/templates/t', { planId: 'basic' }])
})
