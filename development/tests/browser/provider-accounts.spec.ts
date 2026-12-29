import { expect, test } from '@playwright/test'

test('manages Mitce accounts from operations on desktop and mobile', async ({ page }) => {
  const password = 'correct horse battery staple'
  const bootstrap = await (await page.request.get('/api/bootstrap')).json()
  if (!bootstrap.initialized) {
    const setup = await page.request.post('/api/setup', {
      headers: { origin: new URL((await page.request.get('/')).url()).origin },
      data: { username: 'admin', password, setupSecret: process.env.BOOTSTRAP_SECRET },
    })
    expect(setup.ok()).toBe(true)
  }
  await page.goto('/operations/providers')
  await expect(page).toHaveURL(/\/login$/)
  await page.getByLabel('用户名', { exact: true }).fill('admin')
  await page.getByLabel('密码', { exact: true }).fill(password)
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page).toHaveURL(/\/dashboard$/)
  await page.goto('/operations/distribution')
  const upstream = page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '上游', exact: true })
  await upstream.click()
  await expect(page.getByRole('heading', { name: '上游', exact: true })).toBeVisible()
  await expect(page).toHaveURL(/operations\/providers$/)
  await expect(upstream).toHaveAttribute('aria-current', 'page')

  const add = page.locator('section').filter({ has: page.getByRole('heading', { name: '添加 Mitce 账户' }) })
  if (await page.getByRole('button', { name: '添加账户' }).isVisible()) await page.getByRole('button', { name: '添加账户' }).click()
  await add.getByLabel('账户名称').fill('供应测试')
  const key = `akp_${'e'.repeat(64)}`
  await add.getByLabel('Mitce 金钥').fill(key)
  const saved = page.waitForResponse(response => response.url().endsWith('/api/admin/provider-accounts') && response.status() === 201)
  await add.getByRole('button', { name: '保存账户' }).click()
  const { account } = await (await saved).json()
  expect(account.autoProvisionEnabled).toBe(false)
  const card = page.locator('section').filter({ has: page.getByRole('heading', { name: '供应测试', exact: true }) })
  await expect(card.getByText('已配置 ••••eeee')).toBeVisible()
  await card.getByRole('button', { name: '账户操作' }).click()
  await card.getByRole('button', { name: '编辑账户' }).click()
  await expect(card.getByLabel('Mitce 金钥')).toHaveValue('')
  await expect(add).toHaveCount(0)
  await page.getByRole('button', { name: '添加账户' }).click()
  await expect(add.getByLabel('Mitce 金钥')).toHaveValue('')
  await page.getByRole('button', { name: '取消添加' }).click()

  await card.getByText('目录方案', { exact: true }).click()
  await expect(card.getByText('请先测试连接')).toBeVisible()
  await expect(card.getByRole('button', { name: '查看目录' })).toHaveCount(0)
  const api = `**/api/admin/provider-accounts/${account.id}`
  let failTest = true
  await page.route('**/api/admin/provider-accounts', route => {
    if (failTest && route.request().method() === 'GET') return route.fulfill({
      json: { accounts: [{ ...account, status: 'failed', lastTestMessage: 'Mitce 金钥没有所需权限' }] },
    })
    return route.fallback()
  })
  await page.route(`${api}/test`, route => failTest ? route.fulfill({
    status: 422, json: { error: { code: 'MITCE_FORBIDDEN', message: 'Mitce 金钥没有所需权限' } },
  }) : route.fulfill({
    json: { account: { ...account, status: 'connected', balanceMicroUsd: 1250000, workspaceCount: 2, lastTestMessage: '连接成功' } },
  }))
  await card.getByRole('button', { name: '测试连接' }).click()
  await expect(card.getByRole('alert')).toHaveText('Mitce 金钥没有所需权限')
  await expect(card.getByText('请检查连接失败原因后重试')).toBeVisible()
  await expect(card.getByRole('button', { name: '查看目录' })).toHaveCount(0)
  failTest = false
  await card.getByRole('button', { name: '测试连接' }).click()
  await expect(card.getByText('连接成功')).toBeVisible()
  await expect(card.getByText(/\$1\.25/)).toBeVisible()
  await expect(card.getByText('2', { exact: true })).toBeVisible()

  await page.setViewportSize({ width: 390, height: 844 })
  await page.route(`${api}/catalog`, route => route.fulfill({ json: { countries: [{ code: 'JP', name: '日本' }], ipOptions: [{ id: 'ip', value: 3, enabled: true, traffic_surcharge: 1000 }] } }))
  await page.route(`${api}/payg-rate`, route => route.fulfill({ json: { lowestRatePerGb: 12000 } }))
  await page.route(`${api}/catalog/countries/JP`, route => route.fulfill({
    json: { regions: [{ id: 'hidden-region-id', city: '东京', baseRate: 15000, available: true }] },
  }))
  const workspaces = [{ number: 'w', name: '东京工作区', billing_mode: 'plan', subscription_active: true, deleted: false }]
  const plans = [{ number: 'tier', name: '起步方案', monthlyPrice: 2500000, allowanceBytes: 2 ** 30, networkLimit: 0, maxSpeedMbps: 50 }]
  let empty = false
  await page.route(`${api}/workspaces`, route => route.fulfill({ json: { workspaces: empty ? [] : workspaces } }))
  await page.route(`${api}/traffic-plans`, route => route.fulfill({
    json: { plans: empty ? [] : plans, workspaces: empty ? [] : [{ number: 'w', subscriptionStatus: 'active', termEnd: 1800000000000 }] },
  }))
  await page.route(`${api}/catalog/protocols?*`, route => route.fulfill({ json: { protocols: [{ id: 'ss', name: 'Shadowsocks' }] } }))
  await page.route(`${api}/catalog/speed-options?*`, route => route.fulfill({
    json: { regions: [{ id: 'hidden-region-id', speedOptions: [{ id: 'speed', value: 50, enabled: true, traffic_surcharge: 2000 }] }] },
  }))
  await card.getByRole('button', { name: '查看目录' }).click()
  await expect(card.locator('dt').filter({ hasText: /^东京$/ })).toBeVisible()
  await expect(card.getByText(/\$0\.015\/GB/)).toBeVisible()
  await expect(card.getByText('hidden-region-id')).toHaveCount(0)
  expect(await page.locator('body').evaluate(body => body.scrollWidth <= window.innerWidth)).toBe(true)

  await expect(card.getByRole('table', { name: '工作区详情' }).getByRole('row').nth(1)).toContainText('东京工作区')
  await expect(card.getByRole('table', { name: '工作区详情' })).toContainText('2027')
  const tiers = card.getByRole('table', { name: '流量方案' })
  await expect(tiers.getByRole('cell', { name: '0', exact: true })).toBeVisible()
  await expect(tiers).toContainText('$2.50/月')
  await expect(tiers).toContainText('1.00 GiB')
  await expect(tiers.getByRole('cell', { name: '—', exact: true })).toBeVisible()
  await expect(card.getByText(/速率 · 50 Mbps.*0.002/)).toBeVisible()
  await expect(card.getByText(/并发 IP · 3 个.*0.001/)).toBeVisible()
  empty = true
  await card.getByRole('button', { name: '刷新目录' }).click()
  await expect(card.getByText('暂无流量方案')).toBeVisible()
  await expect(card.getByText('暂无工作区')).toBeVisible()

  const templates: Record<string, unknown>[] = []
  await page.route('**/api/admin/providers/templates', async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { templates } })
    const body = route.request().postDataJSON()
    expect(body).toMatchObject({
      trafficPlanNumber: 'tier', candidateRegions: ['hidden-region-id'], protocolId: 'ss', speedOptionId: 'speed', ipOptionId: 'ip',
    })
    if (!templates.length && rejectSave) return route.fulfill({
      status: 400, json: { error: { code: 'INVALID_PROVIDER_SELECTION', message: '请选择目录中可用的速率' } },
    })
    templates.push({ ...body, id: 'template', estimatedMonthlyCostCents: 500 })
    return route.fulfill({ status: 201, json: { template: templates[0] } })
  })
  await page.route('**/api/admin/providers/templates/template', route => {
    templates.length = 0
    return route.fulfill({ json: { ok: true } })
  })
  let rejectSave = true
  await page.route('**/api/admin/provider-accounts', route => route.fulfill({
    json: { accounts: [{ ...account, status: 'connected' }] },
  }))
  await page.goto('/plans')
  await page.getByRole('button', { name: '新建套餐' }).click()
  await page.getByLabel('套餐名称').fill('本地测试套餐')
  await page.getByRole('combobox', { name: '供应来源' }).click()
  await page.getByRole('option', { name: /供应测试/ }).click()
  await expect(page.getByRole('combobox', { name: '流量方案' })).toHaveText('暂无可选项')
  const save = page.getByRole('button', { name: '保存套餐' })
  await save.click()
  await expect(page.getByText('请检查地区、供应选项与报价')).toBeVisible()
  const select = async (label: string, name: string | RegExp) => {
    await page.getByRole('combobox', { name: label, exact: true }).click()
    await page.getByRole('option', { name }).click()
  }
  empty = false
  await select('供应来源', '静态节点')
  await select('供应来源', /供应测试/)
  await select('切分槽数', /^2 槽$/)
  await select('每槽流量', /^1 GiB$/)
  await select('设备上限', /^2 台$/)
  await select('添加地区', '日本 · 东京')
  await select('流量方案', /起步方案/)
  await select('协议', 'Shadowsocks')
  await select('速率选项', /50 Mbps/)
  await select('并发 IP 选项', /3 个/)
  await expect(page.getByText(/预估成本 \$1.25/)).toBeVisible()
  await save.click()
  await expect(page.getByText(/请选择目录中可用的速率/)).toBeVisible()
  rejectSave = false
  await save.click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('link', { name: '本地测试套餐' }).first()).toBeVisible()
  await page.goto('/operations/providers')
  await page.getByRole('button', { name: '供应池管理' }).click()
  await page.getByRole('button', { name: '管理供应来源' }).click()
  await page.getByRole('button', { name: '本地测试套餐 的操作' }).click()
  await page.getByRole('button', { name: '删除来源' }).click()
  await page.getByRole('button', { name: '确认操作' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.getByRole('button', { name: '供应池管理' }).click()
  await page.getByRole('button', { name: '管理供应来源' }).click()
  await expect(page.getByText('暂无供应来源')).toBeVisible()
  await card.getByRole('button', { name: '账户操作' }).click()
  await card.getByRole('button', { name: '删除账户' }).click()
  await page.getByRole('dialog', { name: '删除供应账户' }).getByRole('button', { name: '确认删除' }).click()
  await expect(card).toHaveCount(0)
})

test('opens subscription sources from both navigation layouts and confirms manual sync', async ({ page }) => {
  const password = 'correct horse battery staple'
  const origin = new URL((await page.request.get('/')).url()).origin
  if (!(await (await page.request.get('/api/bootstrap')).json()).initialized) {
    const setup = await page.request.post('/api/setup', {
      headers: { origin },
      data: { username: 'admin', password, setupSecret: process.env.BOOTSTRAP_SECRET },
    })
    expect(setup.ok()).toBe(true)
  }
  await page.goto('/login')
  await page.getByLabel('用户名', { exact: true }).fill('admin')
  await page.getByLabel('密码', { exact: true }).fill(password)
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page).toHaveURL(/\/dashboard$/)

  let synced = false
  let removed = false
  const source = { id: 'test-remote', type: 'remote', name: 'Test subscription', enabled: true, warnings: [] }
  await page.route('**/api/admin/catalog', route => route.fulfill({ json: {
    schemaVersion: 2, revision: synced ? 2 : 1, sources: removed ? [] : [source],
    nodes: synced && !removed ? [{ id: 'test-node', displayName: 'Test node', sourceIds: [source.id] }] : [],
    groups: [],
  } }))
  const endpoint = '**/api/admin/catalog/sources/test-remote'
  await page.route(`${endpoint}/preview-diff`, route => route.fulfill({ json: {
    id: 'test-preview', format: 'mihomo',
    diff: { added: 1, updated: 0, missing: 0, duplicates: 0, skipped: 0, parseFailed: 0 },
  } }))
  await page.route(`${endpoint}/confirm-sync`, async route => {
    expect(route.request().postDataJSON()).toEqual({ previewId: 'test-preview' })
    synced = true
    await route.fulfill({ json: { success: true } })
  })
  await page.route(`${endpoint}/inbound`, async route => {
    expect(route.request().postDataJSON()).toMatchObject({
      filter: { enabled: true, keywords: expect.arrayContaining(['notice']) },
      rename: { prefix: 'Remote · ' },
    })
    await route.fulfill({ json: { success: true } })
  })
  await page.route(endpoint, async route => {
    if (route.request().method() === 'DELETE') removed = true
    await route.fulfill({ json: { success: true } })
  })

  const sources = page.getByRole('region', { name: '订阅来源' })
  const row = sources.getByRole('row', { name: /Test subscription/ })
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '上游' }).click()
  await expect(sources).toBeVisible()
  await expect(page.getByRole('region', { name: 'Mitce', exact: true })).toBeVisible()

  await page.setViewportSize({ width: 390, height: 844 })
  const dock = page.getByRole('navigation', { name: '管理快捷入口' })
  await dock.getByRole('link', { name: '设置' }).click()
  await page.locator('.admin-settings-more > summary').click()
  const settings = page.getByRole('navigation', { name: '更多设置' })
  await expect(settings.getByRole('link', { name: '节点目录' })).toBeVisible()
  await expect(settings.getByRole('link', { name: '来源管理' })).toHaveCount(0)
  await dock.getByRole('link', { name: '上游' }).click()
  await expect(sources).toBeVisible()

  await page.goto('/catalog/sources?q=Test&status=enabled')
  await expect(page).toHaveURL(/\/operations\/providers\?q=Test&status=enabled#subscription-sources$/)
  await expect(sources.getByRole('heading')).toBeInViewport()
  await expect(page.getByRole('searchbox', { name: '搜索来源' })).toHaveValue('Test')
  await expect(row).toContainText('正常')
  await row.getByRole('button', { name: '更多操作' }).click()
  await row.getByRole('button', { name: '刷新' }).click()
  const preview = page.getByRole('dialog', { name: '同步差异预览' })
  await expect(preview.getByRole('region', { name: '同步差异' })).toContainText(/新增\s*1/)
  expect(synced).toBe(false)
  await preview.getByRole('button', { name: '确认同步' }).click()
  await expect(row.getByRole('cell', { name: /^(节点\s*)?1$/ })).toBeVisible()

  await row.getByRole('button', { name: '更多操作' }).click()
  await row.getByRole('button', { name: '编辑' }).click()
  const editor = page.getByRole('dialog', { name: '编辑来源' })
  await editor.getByLabel('新增过滤关键词').fill('notice')
  await editor.getByLabel('新增过滤关键词').press('Enter')
  await editor.getByLabel('入站重命名加前缀').fill('Remote · ')
  const inbound = page.waitForResponse(response => response.url().endsWith('/test-remote/inbound') && response.ok())
  await editor.getByRole('button', { name: '保存修改' }).click()
  await inbound

  await row.getByRole('button', { name: '更多操作' }).click()
  await row.getByRole('button', { name: '删除', exact: true }).click()
  await page.getByRole('dialog', { name: '删除来源' }).getByRole('button', { name: '删除', exact: true }).click()
  await expect(sources.getByText('暂无来源')).toBeVisible()
})
