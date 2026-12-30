import { expect, test } from '@playwright/test'

test('manages Mitce accounts from operations on desktop and mobile', async ({ page }) => {
  test.setTimeout(120_000)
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

  const add = page.getByRole('dialog', { name: '添加 Mitce 账户' })
  await page.getByRole('button', { name: '添加', exact: true }).click()
  await add.getByLabel('账户名称').fill('供应测试')
  const key = `akp_${'e'.repeat(64)}`
  await add.getByLabel('Mitce 金钥').fill(key)
  const saved = page.waitForResponse(response => response.url().endsWith('/api/admin/provider-accounts') && response.status() === 201)
  await add.getByRole('button', { name: '保存', exact: true }).click()
  const { account } = await (await saved).json()
  expect(account.autoProvisionEnabled).toBe(false)
  const card = page.locator('section').filter({ has: page.getByRole('heading', { name: '供应测试', exact: true }) })
  const settings = page.getByRole('dialog', { name: '连接设置' })
  const openSettings = () => card.getByRole('button', { name: '连接设置' }).click()
  await expect(card.getByText(/未连接/)).toBeVisible()
  await expect(page.getByText('已配置 ••••eeee')).toHaveCount(0)
  await openSettings()
  await expect(settings.getByText('已配置 ••••eeee')).toBeVisible()
  await expect(settings).not.toContainText(key)
  await settings.getByRole('button', { name: '重新配置' }).click()
  const edit = page.getByRole('dialog', { name: '编辑 Mitce 账户' })
  await expect(edit.getByLabel('Mitce 金钥')).toHaveValue('')
  await expect(add).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(edit).toBeHidden()
  await page.keyboard.press('Escape')
  await expect(settings).toBeHidden()
  await page.getByRole('button', { name: '添加', exact: true }).click()
  await expect(add.getByLabel('Mitce 金钥')).toHaveValue('')
  await page.keyboard.press('Escape')
  await expect(add).toBeHidden()

  const catalog = card
  await openSettings()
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
  await settings.getByRole('button', { name: '测试连接' }).click()
  await expect(page.locator('.sp-toast-message').getByText('Mitce 金钥没有所需权限', { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(card.getByText(/连接失败/)).toBeVisible()
  failTest = false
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
    json: { plans: empty ? [] : plans, workspaces: empty ? [] : [{ number: 'w', planName: '当前套餐', usedBytes: 2 ** 29, allowanceBytes: 2 ** 30, subscriptionStatus: 'active', termEnd: 1800000000000 }] },
  }))
  await page.route(`${api}/catalog/protocols?*`, route => route.fulfill({ json: { protocols: [{ id: 'ss', name: 'Shadowsocks' }] } }))
  await page.route(`${api}/catalog/speed-options?*`, route => route.fulfill({
    json: { regions: [{ id: 'hidden-region-id', speedOptions: [{ id: 'speed', value: 50, enabled: true, traffic_surcharge: 2000 }] }] },
  }))
  await openSettings()
  await settings.getByRole('button', { name: '测试连接' }).click()
  await expect(settings.locator('.supply-test-result')).toHaveText('连接成功')
  await page.keyboard.press('Escape')
  await expect(settings).toBeHidden()
  await expect(card.getByText(/\$1\.25/)).toBeVisible()
  await expect(card.getByText('2', { exact: true })).toBeVisible()
  await expect(card.getByText('当前套餐')).toBeVisible()
  await expect(card.getByText('512.00 MiB / 1.00 GiB')).toBeVisible()
  await expect(catalog.locator('dt').filter({ hasText: /^东京$/ })).toBeVisible()
  await expect(catalog.getByText(/\$0\.015\/GB/)).toBeVisible()
  await expect(catalog.getByText('hidden-region-id')).toHaveCount(0)
  await expect.poll(() => page.locator('body').evaluate(body => body.scrollWidth <= window.innerWidth)).toBe(true)

  await expect(catalog.getByRole('table', { name: '工作区详情' }).getByRole('row').nth(1)).toContainText('东京工作区')
  await expect(catalog.getByRole('table', { name: '工作区详情' })).toContainText('2027')
  const tiers = catalog.getByRole('table', { name: '流量方案' })
  await expect(tiers.locator('td').filter({ hasText: /^0$/ })).toBeVisible()
  await expect(tiers).toContainText('$2.50/月')
  await expect(tiers).toContainText('1.00 GiB')
  await expect(tiers.locator('td').filter({ hasText: /^—$/ })).toBeVisible()
  await expect(catalog.getByText(/速率 · 50 Mbps.*0.002/)).toBeVisible()
  await expect(catalog.getByText(/并发 IP · 3 个.*0.001/)).toBeVisible()
  if (process.env.MITCE_SHOTS) await expect(page.locator('.sp-toast-message')).toHaveCount(0, { timeout: 12_000 })
  for (const width of [1920, 1280, 768, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1080 })
    await page.evaluate(async () => {
      await document.fonts.ready
      document.querySelector('.workspace-content')?.scrollTo({ top: 0, behavior: 'instant' })
    })
    for (const state of ['plans', 'settings']) {
      if (state === 'settings') await openSettings()
      await expect.poll(() => page.evaluate(() => [document.documentElement, ...document.querySelectorAll('.workspace-content, .mitce-catalog, .mitce-catalog .supply-table, dialog[open]')]
        .every(el => el.scrollWidth <= el.clientWidth + 1))).toBe(true)
      if (process.env.MITCE_SHOTS) {
        await page.waitForTimeout(500)
        await page.screenshot({ path: `shots-mitce-page/${state}-${width}.png` })
      }
    }
    await page.keyboard.press('Escape')
    await expect(settings).toBeHidden()
  }
  empty = true
  await catalog.getByRole('button', { name: '刷新目录' }).click()
  await expect(catalog.getByText('暂无流量方案')).toBeVisible()
  await expect(catalog.getByText('暂无工作区')).toBeVisible()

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
  await page.getByRole('button', { name: '新建' }).click()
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
  await expect(page.locator('.sp-toast-message').getByText('请选择目录中可用的速率')).toBeVisible()
  rejectSave = false
  await save.click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('.sp-toast-message').getByText('套餐与供应配置已保存', { exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: '本地测试套餐' }).first()).toBeVisible()
  await page.goto('/operations/providers')
  await page.getByRole('button', { name: '供应池管理' }).click()
  await page.getByRole('button', { name: '管理供应来源' }).click()
  await page.getByRole('button', { name: '本地测试套餐 的操作' }).click()
  await page.getByRole('button', { name: '删除来源' }).click()
  await page.getByRole('button', { name: '确认', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.getByRole('button', { name: '供应池管理' }).click()
  await page.getByRole('button', { name: '管理供应来源' }).click()
  await expect(page.getByText('暂无供应来源')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: '管理供应来源' })).toBeHidden()
  await openSettings()
  await settings.getByRole('button', { name: '删除账户' }).click()
  await page.getByRole('dialog', { name: '删除供应账户' }).getByRole('button', { name: '删除账户', exact: true }).click()
  await expect(card).toHaveCount(0)
})

test('switches upstream panels in both layouts and applies refresh directly', async ({ page }) => {
  test.setTimeout(120_000)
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

  await page.route('**/api/admin/provider-accounts', route => route.fulfill({ json: { accounts: [] } }))

  let synced = false
  let removed = false
  const source = { id: 'test-remote', type: 'remote', name: 'Test subscription', enabled: true, warnings: [] }
  await page.route('**/api/admin/catalog', route => route.fulfill({ json: {
    schemaVersion: 2, revision: synced ? 2 : 1, sources: removed ? [] : [source],
    nodes: synced && !removed ? [{ id: 'test-node', displayName: 'Test node', sourceIds: [source.id] }] : [],
    groups: [],
  } }))
  const endpoint = '**/api/admin/catalog/sources/test-remote'
  await page.route(`${endpoint}/refresh`, async route => {
    expect(route.request().method()).toBe('POST')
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

  const sources = page.getByRole('region', { name: '远程订阅', exact: true })
  const row = sources.getByRole('row', { name: /Test subscription/ })
  const mitce = page.getByRole('region', { name: 'Mitce', exact: true })
  const tabs = page.getByRole('group', { name: '上游标签页' })
  const search = sources.getByRole('searchbox', { name: '搜索来源' })
  const filter = sources.getByRole('combobox', { name: '来源状态' })
  const checkbox = row.getByRole('checkbox')
  const order = sources.getByRole('combobox', { name: '排序' })
  const accountEditor = page.getByRole('dialog', { name: '添加 Mitce 账户' })
  const accountName = accountEditor.getByLabel('账户名称')
  for (const [layout, width] of [['desktop', 1440], ['mobile', 390]] as const) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/operations/providers?view=mitce&tab=account&focus=example')
    await expect(mitce).toBeVisible()
    await expect(sources).toBeHidden()
    await expect(page.getByRole('searchbox', { name: '搜索来源' })).toBeHidden()
    await mitce.getByRole('button', { name: '添加', exact: true }).click()
    await accountName.fill('未保存账户')
    // Switch the route while the modal has made the tab controls inert.
    await tabs.getByRole('button', { name: '远程订阅', includeHidden: true }).dispatchEvent('click')
    await expect(accountEditor).toBeHidden()
    await expect(sources).toBeVisible()
    await expect(mitce).toBeHidden()
    await search.fill('Test')
    await filter.click()
    await page.getByRole('option', { name: '正常', exact: true }).click()
    await order.click()
    await page.getByRole('option', { name: '名称降序' }).click()
    await checkbox.check()

    await tabs.getByRole('button', { name: 'Mitce' }).click()
    await expect(mitce).toBeVisible()
    await expect(accountName).toHaveValue('未保存账户')
    await page.keyboard.press('Escape')
    await expect(accountEditor).toBeHidden()
    await expect(sources).toBeHidden()
    await expect(page).toHaveURL(/view=mitce&tab=account&focus=example&q=Test&status=enabled$/)
    await tabs.getByRole('button', { name: '远程订阅' }).click()
    await expect(search).toHaveValue('Test')
    await expect(filter).toHaveText('正常')
    await expect(checkbox).toBeChecked()
    await expect(order).toHaveText('名称降序')
    await checkbox.uncheck()
    if (process.env.UPSTREAM_SHOTS) {
      await page.screenshot({ path: `${process.env.UPSTREAM_SHOTS}/${layout}.png` })
    }
  }

  await page.goto('/operations/providers?view=sources')
  await expect(sources).toBeVisible()
  await page.goto('/operations/providers?status=enabled#subscription-sources')
  await expect(sources).toBeVisible()
  await tabs.getByRole('button', { name: 'Mitce' }).click()
  await expect(page).toHaveURL(/status=enabled&view=mitce$/)
  await expect(mitce).toBeVisible()

  await page.goto('/catalog/sources?q=Test&status=enabled')
  await expect(page).toHaveURL(/\/operations\/providers\?q=Test&status=enabled&view=sources$/)
  await expect(search).toHaveValue('Test')
  await expect(row).toContainText('正常')
  await row.getByRole('button', { name: '更多操作' }).click()
  await row.getByRole('button', { name: '刷新' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('.sp-toast-message').getByText('刷新完成 · 1 成功', { exact: true })).toBeVisible()
  await expect(row.getByRole('button', { name: '预览 Test subscription 的节点' })).toHaveText('1 个节点')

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
