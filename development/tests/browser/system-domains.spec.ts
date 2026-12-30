import { expect, test, type Locator, type Page, type Route } from '@playwright/test'

type Kind = 'panel' | 'subscription'
type Verification = 'pending' | 'verified' | 'failed'

type Row = {
  id: string
  hostname: string
  note: string
  enabled: boolean
  verificationStatus: Verification
  health?: unknown
  verifiedAt: string | null
  updatedAt: string
  createdAt: string
  lastCheckAt: string | null
  lastCheckError: string | null
}

type Platform = { platform: string; displayName: string; enabled: boolean; sortOrder: number; renderer: string }

type Fixture = {
  panel: Row[]
  subscription: Row[]
  primaryPanelDomainId: string | null
  primarySubscriptionDomainId: string | null
  restrictionEnabled: boolean
  platforms: Platform[]
  platformStatus: number
  platformMessage: string
  listStatus: number
  listMessage: string
  holdList: Promise<void> | null
  abortList: boolean
  createMode: 'domain' | 'empty' | 'invalid'
  patchStatus: number
  patchMessage: string
  holdPatch: Promise<void> | null
  deleteStatus: number
  deleteMessage: string
  primaryStatus: number
  primaryMessage: string
  holdPrimary: Promise<void> | null
  holdChallenge: Promise<void> | null
  verifyStatus: number
  verifyMessage: string
  verifyReason: string
  verifyShape: 'domain' | 'empty'
  probeMode: 'proof' | 'fail' | 'status' | 'oversize'
  lastProbe: { url: string; cookie: string; authorization: string } | null
}

type Call = { method: string; path: string; url: string; body: unknown }

function deferred() {
  let release: () => void = () => undefined
  const promise = new Promise<void>((resolve) => { release = resolve })
  return { promise, release }
}

function row(partial: Pick<Row, 'id' | 'hostname' | 'createdAt'> & Partial<Row>): Row {
  return {
    note: '',
    enabled: false,
    verificationStatus: 'pending',
    verifiedAt: null,
    updatedAt: partial.createdAt,
    lastCheckAt: null,
    lastCheckError: null,
    ...partial,
  }
}

function fixture(overrides: Partial<Fixture> = {}): Fixture {
  return {
    panel: [
      row({ id: 'panel-backup', hostname: 'backup.example.com', note: '备用', enabled: true, verificationStatus: 'verified', verifiedAt: '2026-01-01T00:00:00Z', createdAt: '2026-01-01T00:00:00Z' }),
      row({ id: 'panel-old', hostname: 'old.example.com', enabled: true, verificationStatus: 'verified', verifiedAt: '2026-01-02T00:00:00Z', createdAt: '2026-01-02T00:00:00Z' }),
      row({ id: 'panel-pending', hostname: 'pending.example.com', createdAt: '2026-01-03T00:00:00Z' }),
      row({ id: 'panel-failed', hostname: 'failed.example.com', enabled: true, verificationStatus: 'failed', createdAt: '2026-01-04T00:00:00Z', lastCheckError: '证书不匹配', health: { https: 'failed', service: null } }),
      row({ id: 'panel-primary', hostname: 'primary.example.com', note: '原备注', enabled: true, verificationStatus: 'verified', verifiedAt: '2026-06-01T00:00:00Z', createdAt: '2026-06-01T00:00:00Z' }),
    ],
    subscription: [
      row({ id: 'sub-main', hostname: 'sub.example.com', enabled: true, verificationStatus: 'verified', verifiedAt: '2026-01-01T00:00:00Z', createdAt: '2026-01-01T00:00:00Z' }),
    ],
    primaryPanelDomainId: 'panel-primary',
    primarySubscriptionDomainId: 'sub-main',
    restrictionEnabled: false,
    platforms: [
      { platform: 'auto', displayName: '自动识别', enabled: true, sortOrder: 0, renderer: 'auto' },
      { platform: 'mihomo', displayName: 'Mihomo', enabled: true, sortOrder: 10, renderer: 'mihomo' },
      { platform: 'stash', displayName: 'Stash', enabled: false, sortOrder: 20, renderer: 'mihomo' },
    ],
    platformStatus: 200,
    platformMessage: '平台键格式无效',
    listStatus: 200,
    listMessage: '没有域名管理权限',
    holdList: null,
    abortList: false,
    createMode: 'domain',
    patchStatus: 200,
    patchMessage: '域名当前不可停用',
    holdPatch: null,
    deleteStatus: 204,
    deleteMessage: '主链接不能删除',
    primaryStatus: 200,
    primaryMessage: '该域名不能设为主链接',
    holdPrimary: null,
    holdChallenge: null,
    verifyStatus: 200,
    verifyMessage: '验证未通过',
    verifyReason: 'PROOF_INVALID',
    verifyShape: 'domain',
    probeMode: 'proof',
    lastProbe: null,
    ...overrides,
  }
}

function listPayload(state: Fixture) {
  return {
    panel: state.panel,
    subscription: state.subscription,
    primaryPanelDomainId: state.primaryPanelDomainId,
    primarySubscriptionDomainId: state.primarySubscriptionDomainId,
    restrictionEnabled: state.restrictionEnabled,
  }
}

function readBody(route: Route): unknown {
  return route.request().postData() ? route.request().postDataJSON() : null
}

async function fail(route: Route, status: number, message: string, code: string) {
  await route.fulfill({ status, json: { error: { code, message } } })
}

const probePath = '/.well-known/subpanel-verify'

async function install(page: Page, state: Fixture) {
  const calls: Call[] = []
  const record = (route: Route) => {
    const call = { method: route.request().method(), path: new URL(route.request().url()).pathname, url: route.request().url(), body: readBody(route) }
    calls.push(call)
    return call
  }

  await page.route('**/api/bootstrap', (route) => route.fulfill({
    json: { initialized: true, user: { id: 'admin', username: 'admin', role: 'admin', enabled: true } },
  }))
  let revision = 7
  await page.route('**/api/admin/system/subscription-platforms', async (route) => {
    const call = record(route)
    if (route.request().method() === 'PUT') {
      if (state.platformStatus !== 200) {
        await fail(route, state.platformStatus, state.platformMessage, 'PLATFORM_INVALID')
        return
      }
      revision++
      state.platforms = (call.body as { platforms: Platform[] }).platforms
    }
    await route.fulfill({ json: { platforms: state.platforms, revision } })
  })
  await page.route('**/api/admin/system/domain-restriction', async (route) => {
    const call = record(route)
    const enabled = Boolean((call.body as { enabled?: boolean } | null)?.enabled)
    state.restrictionEnabled = enabled
    await route.fulfill({ json: { enabled } })
  })
  await page.route(/\/\.well-known\/subpanel-verify(?:\?|$)/, async (route) => {
    record(route)
    const headers = route.request().headers()
    state.lastProbe = {
      url: route.request().url(),
      cookie: headers.cookie ?? '',
      authorization: headers.authorization ?? '',
    }
    if (state.probeMode === 'fail') {
      await route.abort('failed')
      return
    }
    if (state.probeMode === 'status') {
      await route.fulfill({ status: 502, headers: { 'access-control-allow-origin': '*' }, body: 'bad' })
      return
    }
    if (state.probeMode === 'oversize') {
      await route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, body: 'x'.repeat(5000) })
      return
    }
    const url = new URL(route.request().url())
    await route.fulfill({
      status: 200,
      headers: { 'access-control-allow-origin': '*', 'cache-control': 'no-store' },
      json: {
        version: 1,
        hostname: url.hostname,
        challengeId: `chal-${url.hostname}`,
        expiresAt: new Date(Date.now() + 120_000).toISOString(),
        instanceId: `inst-${url.hostname}`,
        signature: 'c2lnbmF0dXJl',
      },
    })
  })
  await page.route('**/api/admin/system/domains**', async (route) => {
    const call = record(route)
    const match = call.path.match(/^\/api\/admin\/system\/domains(?:\/(panel|subscription)(?:\/([^/]+)(?:\/(primary|challenge|verify))?)?)?$/)
    if (!match) {
      await fail(route, 404, `未实现 ${call.method} ${call.path}`, 'NOT_FOUND')
      return
    }
    const kind = match[1] as Kind | undefined
    const id = match[2]
    const action = match[3]

    if (!kind && call.method === 'GET') {
      if (state.abortList) {
        await route.abort('failed')
        return
      }
      if (state.holdList) await state.holdList
      if (state.listStatus !== 200) {
        await fail(route, state.listStatus, state.listMessage, 'FORBIDDEN')
        return
      }
      await route.fulfill({ json: listPayload(state) })
      return
    }

    if (kind && !id && call.method === 'POST') {
      const body = call.body as { hostname: string; note?: string }
      if (state.createMode === 'invalid') {
        await fail(route, 400, '域名格式不正确', 'INVALID_HOSTNAME')
        return
      }
      if (state.createMode === 'empty') {
        await route.fulfill({ json: {} })
        return
      }
      const created = row({
        id: `${kind}-created`,
        hostname: body.hostname,
        note: body.note ?? '',
        createdAt: '2026-02-01T00:00:00Z',
      })
      state[kind].push(created)
      await route.fulfill({ status: 201, json: { domain: created } })
      return
    }

    if (!kind || !id) {
      await fail(route, 404, `未实现 ${call.method} ${call.path}`, 'NOT_FOUND')
      return
    }
    const current = state[kind].find((item) => item.id === id)
    if (!current) {
      await fail(route, 404, '域名不存在', 'NOT_FOUND')
      return
    }

    if (call.method === 'PATCH' && !action) {
      if (state.holdPatch) await state.holdPatch
      if (state.patchStatus !== 200) {
        await fail(route, state.patchStatus, state.patchMessage, 'DOMAIN_DISABLED')
        return
      }
      const body = call.body as { note?: string; enabled?: boolean }
      if (typeof body.note === 'string') current.note = body.note
      if (typeof body.enabled === 'boolean') current.enabled = body.enabled
      await route.fulfill({ json: { domain: current } })
      return
    }

    if (call.method === 'DELETE' && !action) {
      if (state.deleteStatus !== 204) {
        await fail(route, state.deleteStatus, state.deleteMessage, 'PRIMARY_PROTECTED')
        return
      }
      state[kind] = state[kind].filter((item) => item.id !== id)
      await route.fulfill({ status: 204 })
      return
    }

    if (call.method === 'POST' && action === 'primary') {
      if (state.holdPrimary) await state.holdPrimary
      if (state.primaryStatus !== 200) {
        await fail(route, state.primaryStatus, state.primaryMessage, 'NOT_VERIFIED')
        return
      }
      if (kind === 'panel') state.primaryPanelDomainId = id
      else state.primarySubscriptionDomainId = id
      await route.fulfill({ json: { domain: current } })
      return
    }

    if (call.method === 'POST' && action === 'challenge') {
      if (state.holdChallenge) await state.holdChallenge
      await route.fulfill({
        json: {
          challenge: {
            nonce: 'A'.repeat(43),
            expiresAt: new Date(Date.now() + 120_000).toISOString(),
            challengeId: `chal-${current.id}`,
          },
        },
      })
      return
    }

    if (call.method === 'POST' && action === 'verify') {
      const body = call.body as { challengeId?: string; reason?: string } | null
      if (body?.reason === 'PROBE_FAILED') {
        await route.fulfill({
          status: 422,
          json: { error: { code: 'VERIFY_FAILED', message: '域名验证失败', details: { reason: 'PROBE_FAILED' } } },
        })
        return
      }
      if (state.verifyStatus !== 200) {
        await route.fulfill({
          status: state.verifyStatus,
          json: { error: { code: 'VERIFY_FAILED', message: state.verifyMessage, details: { reason: state.verifyReason } } },
        })
        return
      }
      if (state.verifyShape === 'empty') {
        await route.fulfill({ json: {} })
        return
      }
      current.verificationStatus = 'verified'
      current.verifiedAt = '2026-03-01T00:00:00Z'
      current.health = { https: 'unknown', service: 'unknown' }
      await route.fulfill({ json: { domain: current } })
      return
    }

    await fail(route, 404, `未实现 ${call.method} ${call.path}`, 'NOT_FOUND')
  })
  return calls
}

function panel(page: Page) {
  return page.getByRole('region', { name: '面板域名', exact: true }).and(page.locator('.content-section'))
}

function subscription(page: Page) {
  return page.getByRole('region', { name: '订阅域名', exact: true }).and(page.locator('.content-section'))
}

function addPlatform(page: Page) {
  return page.getByRole('region', { name: '订阅平台展示', exact: true }).getByRole('button', { name: '添加', exact: true })
}

async function openMenu(page: Page, hostname: string) {
  await page.getByRole('button', { name: `${hostname} 更多操作` }).click()
}

test('switches domain pages and keeps restriction and platforms', async ({ page }) => {
  const state = fixture()
  const calls = await install(page, state)
  await page.goto('/system/site?subscription=sub_1')

  await expect(page.getByRole('heading', { name: '面板域名' })).toBeVisible()
  await expect(page.getByRole('link', { name: '站点设置', exact: true })).toHaveAttribute('aria-current', 'page')
  const purposeHint = panel(page).getByRole('button', { name: '面板域名用途说明' })
  await expect(purposeHint).toHaveAttribute('aria-expanded', 'false')
  await expect(purposeHint).toHaveAttribute('aria-describedby', /.+/ )
  await purposeHint.focus()
  await page.keyboard.press('Enter')
  await expect(purposeHint).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('note').getByText('主链接用于邀请链接等面板绝对链接')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByText('主链接用于邀请链接等面板绝对链接')).toBeHidden()
  await expect(panel(page).getByRole('searchbox')).toHaveCount(0)
  await expect(panel(page).getByRole('button', { name: '保存', exact: true })).toHaveCount(0)
  await expect(panel(page).locator('.ops-footer')).toHaveText('共 5 个域名')
  const hosts = panel(page).locator('.sys-domain-host')
  await expect(hosts).toHaveText(['primary.example.com', 'backup.example.com', 'old.example.com', 'pending.example.com', 'failed.example.com'])
  const primaryRow = panel(page).getByRole('listitem').filter({ hasText: 'primary.example.com' })
  await expect(primaryRow.locator('.sys-domain-mark')).toContainText('已验证')
  await expect(primaryRow.locator('.sys-domain-mark svg')).toHaveCount(1)
  await expect(panel(page).getByRole('listitem').filter({ hasText: 'failed.example.com' }).locator('.sys-domain-mark')).toContainText('验证失败')

  const alignedHosts = ['primary.example.com', 'backup.example.com', 'pending.example.com']
  const controlBoxes = await Promise.all(alignedHosts.map(async (hostname) => {
    const row = panel(page).getByRole('listitem').filter({ hasText: hostname })
    const read = async (selector: string) => {
      const box = await row.locator(selector).boundingBox()
      if (!box) throw new Error(`${hostname} ${selector} has no box`)
      return box
    }
    return { radio: await read('.sys-domain-primary-choice'), toggle: await read('.sys-domain-switch'), menu: await read('.sys-domain-menu') }
  }))
  for (const box of controlBoxes.slice(1)) {
    expect(Math.abs(box.radio.x - controlBoxes[0].radio.x)).toBeLessThan(2)
    expect(Math.abs(box.toggle.x - controlBoxes[0].toggle.x)).toBeLessThan(2)
    expect(Math.abs(box.menu.x - controlBoxes[0].menu.x)).toBeLessThan(2)
  }
  await expect(panel(page).locator('.sys-domain-lock-reason')).toHaveCount(0)
  await expect(panel(page).getByText('请先切换主链接')).toHaveCount(0)
  await expect(panel(page).getByText('请先验证')).toHaveCount(0)

  await page.getByRole('switch', { name: '域名限制' }).click()
  await expect(page.getByRole('switch', { name: '域名限制' })).toBeChecked()
  expect(calls.find((call) => call.path === '/api/admin/system/domain-restriction')?.body).toEqual({ enabled: true })
  const restrictionHint = page.getByRole('button', { name: '域名限制说明' })
  await expect(page.getByText('某一类没有已启用的域名时，该类不做限制')).toBeHidden()
  await restrictionHint.click()
  await expect(page.getByText('某一类没有已启用的域名时，该类不做限制')).toBeVisible()
  await page.keyboard.press('Escape')

  await page.goto('/operations/distribution?subscription=sub_1')
  const platformHint = '关闭的平台不会出现在用户的订阅页与首页入口中，订阅内容生成不受影响；渲染器决定该平台链接返回的客户端格式'
  await expect(page.getByText(platformHint)).toBeHidden()
  await page.getByRole('button', { name: platformHint }).click()
  await expect(page.getByRole('note', { name: platformHint })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByText(platformHint)).toBeHidden()
  await page.getByRole('button', { name: '下移 Mihomo' }).click()
  await expect(page.locator('.dom-platform-name strong')).toHaveText(['自动识别', 'Stash', 'Mihomo'])
  expect(calls.find((call) => call.path === '/api/admin/system/subscription-platforms' && call.method === 'PUT')?.body).toEqual({
    expectedRevision: 7,
    platforms: [
      { platform: 'auto', displayName: '自动识别', enabled: true, sortOrder: 0, renderer: 'auto' },
      { platform: 'stash', displayName: 'Stash', enabled: false, sortOrder: 10, renderer: 'mihomo' },
      { platform: 'mihomo', displayName: 'Mihomo', enabled: true, sortOrder: 20, renderer: 'mihomo' },
    ],
  })

  await expect(page).toHaveURL(/subscription=sub_1/)
  await expect(subscription(page)).toBeVisible()
  await expect(panel(page)).toHaveCount(0)
  await subscription(page).getByRole('button', { name: '订阅域名用途说明' }).click()
  await expect(page.getByText('备用域名不会出现在任何链接里')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(subscription(page).locator('.ops-footer')).toHaveText('共 1 个域名')
  await page.goBack()
  await expect(panel(page)).toBeVisible()
  await expect(page).toHaveURL(/subscription=sub_1/)
  await expect(page).not.toHaveURL(/domainKind=/)
})

async function chooseRenderer(page: Page, label: string) {
  await page.getByRole('combobox', { name: '渲染器' }).click()
  await page.getByRole('option', { name: label, exact: true }).click()
}

test('adds, edits and deletes a platform with a full replace payload', async ({ page }) => {
  const state = fixture()
  const calls = await install(page, state)
  await page.goto('/operations/distribution')

  const list = page.locator('.dom-platform-list')
  await expect(list.locator('.dom-platform-row')).toHaveCount(3)

  await addPlatform(page).click()
  const addDialog = page.getByRole('dialog', { name: '添加平台' })
  await expect(addDialog).toBeVisible()
  await expect(addDialog).not.toHaveAttribute('data-placement')
  await expect(addDialog.getByRole('button', { name: '添加', exact: true })).toBeEnabled()
  await addDialog.getByLabel('平台键').fill('ios')
  await addDialog.getByLabel('显示名').fill('iOS')
  await chooseRenderer(page, 'sing-box')
  await addDialog.getByRole('button', { name: '添加', exact: true }).click()
  await expect(addDialog).toBeHidden()

  await expect(list.locator('.dom-platform-name strong')).toHaveText(['自动识别', 'Mihomo', 'Stash', 'iOS'])
  await expect(list.locator('.dom-platform-row').last().locator('.dom-platform-renderer')).toHaveText('sing-box')
  expect(calls.filter((call) => call.method === 'PUT').at(-1)?.body).toEqual({
    expectedRevision: 7,
    platforms: [
      { platform: 'auto', displayName: '自动识别', enabled: true, sortOrder: 0, renderer: 'auto' },
      { platform: 'mihomo', displayName: 'Mihomo', enabled: true, sortOrder: 10, renderer: 'mihomo' },
      { platform: 'stash', displayName: 'Stash', enabled: false, sortOrder: 20, renderer: 'mihomo' },
      { platform: 'ios', displayName: 'iOS', enabled: true, sortOrder: 30, renderer: 'singbox' },
    ],
  })

  await page.getByRole('button', { name: 'iOS 更多操作' }).click()
  await page.getByRole('button', { name: '编辑', exact: true }).click()
  const editDialog = page.getByRole('dialog', { name: '编辑平台' })
  await expect(editDialog.getByLabel('平台键')).toHaveValue('ios')
  await editDialog.getByLabel('平台键').fill('ios-app')
  await editDialog.getByLabel('显示名').fill('iOS 客户端')
  await chooseRenderer(page, 'Surge')
  await editDialog.getByRole('button', { name: '保存', exact: true }).click()
  await expect(editDialog).toBeHidden()
  await expect(list.locator('.dom-platform-name strong')).toHaveText(['自动识别', 'Mihomo', 'Stash', 'iOS 客户端'])
  await expect(list.locator('.dom-platform-name span').filter({ hasText: 'ios-app' })).toHaveText('ios-app')
  expect(calls.filter((call) => call.method === 'PUT').at(-1)?.body).toEqual({
    expectedRevision: 8,
    platforms: [
      { platform: 'auto', displayName: '自动识别', enabled: true, sortOrder: 0, renderer: 'auto' },
      { platform: 'mihomo', displayName: 'Mihomo', enabled: true, sortOrder: 10, renderer: 'mihomo' },
      { platform: 'stash', displayName: 'Stash', enabled: false, sortOrder: 20, renderer: 'mihomo' },
      { platform: 'ios-app', displayName: 'iOS 客户端', enabled: true, sortOrder: 30, renderer: 'surge' },
    ],
  })

  await page.getByRole('button', { name: 'iOS 客户端 更多操作' }).click()
  await page.getByRole('button', { name: '删除', exact: true }).click()
  const confirm = page.getByRole('dialog', { name: '删除平台' })
  await expect(confirm).toContainText('删除 iOS 客户端 后，该平台的订阅链接将不可用')
  await confirm.getByRole('button', { name: '删除', exact: true }).click()
  await expect(confirm).toBeHidden()
  await expect(list.locator('.dom-platform-name strong')).toHaveText(['自动识别', 'Mihomo', 'Stash'])
  expect(calls.filter((call) => call.method === 'PUT').at(-1)?.body).toEqual({
    expectedRevision: 9,
    platforms: [
      { platform: 'auto', displayName: '自动识别', enabled: true, sortOrder: 0, renderer: 'auto' },
      { platform: 'mihomo', displayName: 'Mihomo', enabled: true, sortOrder: 10, renderer: 'mihomo' },
      { platform: 'stash', displayName: 'Stash', enabled: false, sortOrder: 20, renderer: 'mihomo' },
    ],
  })
})

test('validates platform keys, duplicates and the auto renderer inline', async ({ page }) => {
  const state = fixture()
  await install(page, state)
  await page.goto('/operations/distribution')
  await addPlatform(page).click()
  const dialog = page.getByRole('dialog', { name: '添加平台' })

  await dialog.getByRole('button', { name: '添加', exact: true }).click()
  await expect(dialog.getByText('请输入平台键')).toBeVisible()
  await expect(dialog.getByText('请输入显示名')).toBeVisible()

  await dialog.getByLabel('平台键').fill('Mihomo')
  await dialog.getByLabel('显示名').fill('Mihomo')
  await dialog.getByRole('button', { name: '添加', exact: true }).click()
  await expect(dialog.getByText('只能使用小写字母、数字与连字符')).toBeVisible()

  await dialog.getByLabel('平台键').fill('mihomo')
  await dialog.getByRole('button', { name: '添加', exact: true }).click()
  await expect(dialog.getByText('平台键已存在')).toBeVisible()

  await dialog.getByLabel('平台键').fill('auto')
  await expect(dialog.getByLabel('渲染器')).toHaveValue('自动识别')
  await expect(dialog.getByLabel('渲染器')).toBeDisabled()

  await dialog.getByLabel('平台键').fill('custom')
  await expect(dialog.getByRole('combobox', { name: '渲染器' })).toBeVisible()
  await dialog.getByLabel('显示名').fill('自定义')
  await chooseRenderer(page, '通用')
  await dialog.getByRole('button', { name: '添加', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(page.locator('.dom-platform-row').last().locator('.dom-platform-renderer')).toHaveText('通用')
})

test('rolls platform changes back when the save fails', async ({ page }) => {
  const state = fixture()
  state.platformStatus = 400
  state.platformMessage = '平台 io 缺少字段：renderer'
  const calls = await install(page, state)
  await page.goto('/operations/distribution')
  const list = page.locator('.dom-platform-list')
  await expect(list.locator('.dom-platform-name strong')).toHaveText(['自动识别', 'Mihomo', 'Stash'])

  await page.getByRole('switch', { name: 'Mihomo 展示' }).click()
  await expect(page.getByRole('alert').filter({ hasText: '平台 io 缺少字段：renderer' })).toBeVisible()
  await expect(list.locator('.dom-platform-name strong')).toHaveText(['自动识别', 'Mihomo', 'Stash'])
  await expect(page.getByRole('switch', { name: 'Mihomo 展示' })).toBeChecked()

  state.platformStatus = 422
  state.platformMessage = '请求体格式错误'
  await page.getByRole('button', { name: '下移 Mihomo' }).click()
  await expect(page.getByRole('alert').filter({ hasText: '请求格式无效：请求体格式错误' })).toBeVisible()
  await expect(list.locator('.dom-platform-name strong')).toHaveText(['自动识别', 'Mihomo', 'Stash'])
  expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(2)
})

test('selects a verified primary with the radio and restores a rejected switch', async ({ page }) => {
  const state = fixture()
  const gate = deferred()
  state.holdPrimary = gate.promise
  const calls = await install(page, state)
  await page.goto('/system/site')
  const group = page.getByRole('radiogroup', { name: '面板域名主链接' })
  const backup = group.getByRole('radio', { name: 'backup.example.com 主链接' })
  const previous = group.getByRole('radio', { name: 'primary.example.com 主链接' })
  await expect(previous).toBeChecked()
  await expect(group.getByRole('radio', { name: 'pending.example.com 主链接，需先验证并启用' })).toBeDisabled()

  await backup.focus()
  await page.keyboard.press('Space')
  await expect(group).toHaveAttribute('aria-busy', 'true')
  await expect(backup).toBeDisabled()
  await expect(previous).toBeDisabled()
  gate.release()
  state.holdPrimary = null

  await expect(backup).toBeChecked()
  await expect(backup).toBeFocused()
  await expect(previous).not.toBeChecked()
  await expect(panel(page).locator('.sys-domain-host')).toHaveText([
    'backup.example.com', 'old.example.com', 'pending.example.com', 'failed.example.com', 'primary.example.com',
  ])
  await expect(page.getByRole('switch', { name: 'backup.example.com 启用，请先切换主链接' })).toBeDisabled()
  await expect(page.getByRole('switch', { name: 'primary.example.com 启用' })).toBeEnabled()
  await expect(page.getByRole('switch', { name: 'primary.example.com 启用' })).toBeChecked()
  const primaryCall = calls.find((call) => call.path.endsWith('/primary'))
  expect(primaryCall?.method).toBe('POST')
  expect(primaryCall?.body).toEqual({})

  state.primaryStatus = 409
  const rejected = group.getByRole('radio', { name: 'old.example.com 主链接' })
  await rejected.click()
  await expect(page.locator('.sp-toast').getByRole('alert')).toHaveText('该域名不能设为主链接')
  await expect(backup).toBeChecked()
  await expect(rejected).not.toBeChecked()
  await expect(rejected).toBeFocused()
})

test('toggles enablement and keeps unverified or primary switches locked', async ({ page }) => {
  const state = fixture()
  const gate = deferred()
  state.holdPatch = gate.promise
  state.patchStatus = 409
  const calls = await install(page, state)
  await page.goto('/system/site')

  const primarySwitch = page.getByRole('switch', { name: 'primary.example.com 启用，请先切换主链接' })
  await expect(primarySwitch).toBeDisabled()
  await expect(primarySwitch).not.toHaveAttribute('aria-describedby')
  await expect(panel(page).getByRole('listitem').filter({ hasText: 'primary.example.com' })).not.toContainText('请先切换主链接')
  const pendingSwitch = page.getByRole('switch', { name: 'pending.example.com 启用，请先验证' })
  await expect(pendingSwitch).toBeDisabled()
  await expect(panel(page).getByRole('listitem').filter({ hasText: 'pending.example.com' })).not.toContainText('请先验证')
  const locked = await primarySwitch.evaluate((element) => {
    const label = element.closest('.sp-switch')
    const track = label?.querySelector('.sp-switch-track')
    if (!label || !track) return null
    const labelStyle = getComputedStyle(label)
    const trackStyle = getComputedStyle(track)
    return { cursor: labelStyle.cursor, opacity: labelStyle.opacity, track: trackStyle.backgroundColor }
  })
  const openTrack = await page.getByRole('switch', { name: 'backup.example.com 启用' }).evaluate((element) => {
    const track = element.closest('.sp-switch')?.querySelector('.sp-switch-track')
    return track ? getComputedStyle(track).backgroundColor : ''
  })
  expect(locked?.cursor).toBe('not-allowed')
  // 锁定但已启用的开关保持主色与不透明（pages-system.css），靠 cursor 区分。
  expect(locked?.opacity).toBe('1')
  expect(locked?.track).toBe(openTrack)

  const oldSwitch = page.getByRole('switch', { name: 'old.example.com 启用' })
  await expect(oldSwitch).toBeChecked()
  await oldSwitch.click()
  await expect(oldSwitch).toBeDisabled()
  await expect(oldSwitch).not.toBeChecked()
  gate.release()
  state.holdPatch = null
  await expect(page.locator('.sp-toast').getByRole('alert')).toHaveText('域名当前不可停用')
  await expect(oldSwitch).toBeChecked()
  await expect(oldSwitch).toBeEnabled()
  await expect(oldSwitch).toBeFocused()
  expect(calls.find((call) => call.method === 'PATCH' && call.path.endsWith('/panel-old'))?.body).toEqual({ enabled: false })

  // 验证失败但已启用的域名开关同样锁定，不能在此停用。
  const failedSwitch = page.getByRole('switch', { name: 'failed.example.com 启用' })
  await expect(failedSwitch).toBeChecked()
  await expect(failedSwitch).toBeDisabled()
})

test('protects the primary domain and confirms deletion', async ({ page }) => {
  test.setTimeout(60_000)
  const state = fixture()
  const calls = await install(page, state)
  await page.goto('/system/site')

  await openMenu(page, 'primary.example.com')
  const protectedDelete = page.getByRole('button', { name: '删除 primary.example.com，主链接不能删除，请先切换主链接' })
  await expect(protectedDelete).toBeDisabled()
  await page.keyboard.press('Escape')

  await openMenu(page, 'pending.example.com')
  await page.getByRole('button', { name: '删除 pending.example.com', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '删除域名' })
  await expect(dialog).toContainText('删除 pending.example.com 后，使用该域名的旧链接将停止服务。不会删除 Cloudflare 上的 DNS 或域名绑定')
  await expect(dialog).not.toContainText('TXT')
  await dialog.getByRole('button', { name: '取消' }).click()
  expect(calls.filter((call) => call.method === 'DELETE')).toHaveLength(0)
  await expect(panel(page).getByText('pending.example.com')).toBeVisible()

  await openMenu(page, 'pending.example.com')
  await page.getByRole('button', { name: '删除 pending.example.com', exact: true }).click()
  await dialog.getByRole('button', { name: '删除', exact: true }).click()
  await expect(panel(page).getByText('pending.example.com')).toHaveCount(0)
  await expect(panel(page).locator('.ops-footer')).toHaveText('共 4 个域名')
  expect(calls.filter((call) => call.method === 'DELETE').map((call) => call.path)).toEqual(['/api/admin/system/domains/panel/panel-pending'])

  await page.clock.install()
  state.deleteStatus = 409
  await openMenu(page, 'backup.example.com')
  await page.getByRole('button', { name: '删除 backup.example.com', exact: true }).click()
  await dialog.getByRole('button', { name: '删除', exact: true }).click()
  await expect(dialog.locator('.sp-toast').getByRole('alert')).toHaveText('主链接不能删除')
  await expect(panel(page).getByText('backup.example.com')).toBeVisible()
  const toast = dialog.locator('.sp-toast')
  const confirmDelete = dialog.getByRole('button', { name: '删除', exact: true })
  await page.mouse.move(0, 0)
  await confirmDelete.focus()
  await page.clock.fastForward(8100)
  await expect(toast).toHaveCount(0)

  state.deleteStatus = 429
  state.deleteMessage = '请求过于频繁'
  await confirmDelete.press('Enter')
  await expect(toast.getByRole('alert')).toHaveText('请求过于频繁')
  await page.clock.fastForward(8100)
  const retry = toast.getByRole('button', { name: '重试', exact: true })
  await expect(retry).toBeVisible()
  state.deleteStatus = 204
  await retry.click()
  await expect(dialog).toBeHidden()
  const success = page.locator('body > .sp-toast-stack .sp-toast')
  await expect(success.getByRole('status')).toHaveText('域名已删除')
  await page.mouse.move(0, 0)
  await page.clock.fastForward(3100)
  await expect(success).toHaveCount(0)
  await expect(panel(page).getByText('backup.example.com')).toHaveCount(0)
})

test('adds a domain and verifies it from the HTTPS probe', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const state = fixture()
  const challengeGate = deferred()
  state.holdChallenge = challengeGate.promise
  const calls = await install(page, state)
  await page.goto('/operations/distribution')

  await subscription(page).getByRole('button', { name: '添加', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '添加域名' })
  await expect(dialog).toHaveAttribute('data-size', 'm')
  await expect(dialog).not.toHaveAttribute('data-placement')
  await expect(dialog).toContainText('将添加到订阅域名')
  await expect(dialog.getByRole('button', { name: '添加', exact: true })).toBeDisabled()
  await dialog.getByLabel('域名', { exact: true }).fill('created.example.com')
  await expect(dialog.getByLabel('备注')).toHaveAttribute('maxlength', '200')
  await dialog.getByLabel('备注').fill('订阅入口')
  await dialog.getByRole('button', { name: '添加', exact: true }).click()

  const drawer = page.getByRole('dialog', { name: 'created.example.com' })
  await expect(drawer).toBeVisible()
  await expect(dialog).toBeHidden()
  await expect(drawer).not.toHaveAttribute('data-placement')
  await expect(drawer).toHaveAttribute('data-size', 'l')
  await expect(drawer).toContainText('挑战有效期 120 秒')
  await expect(drawer.getByText('未检测', { exact: true })).toHaveCount(2)
  await expect(drawer.getByText('正常', { exact: true })).toHaveCount(0)
  await expect(drawer.getByText('DNS', { exact: true })).toHaveCount(0)
  await expect(drawer.getByText('未启用', { exact: true })).toBeVisible()

  await drawer.getByRole('button', { name: '验证', exact: true }).click()
  await expect(drawer.locator('.sp-toast-message').getByText('验证中', { exact: true })).toBeVisible()
  await expect(drawer.getByText('检测中', { exact: true })).toHaveCount(2)
  await expect(drawer.getByText('正常', { exact: true })).toHaveCount(0)
  challengeGate.release()
  state.holdChallenge = null

  await expect(drawer.getByText('已验证', { exact: true }).first()).toBeVisible()
  await expect(drawer.getByText('正常', { exact: true })).toHaveCount(2)
  await expect(drawer.getByText('验证已通过，启用需手动打开')).toBeVisible()
  await expect(drawer.getByText(/剩余 \d+ 秒/)).toBeVisible()
  await expect(drawer.getByText('未启用', { exact: true })).toBeVisible()
  const probe = calls.find((call) => call.path === '/.well-known/subpanel-verify')
  expect(probe?.method).toBe('GET')
  const probeUrl = new URL(probe?.url ?? '')
  expect(probeUrl.origin).toBe('https://created.example.com')
  expect(probeUrl.pathname).toBe('/.well-known/subpanel-verify')
  expect(probeUrl.searchParams.get('challenge')).toBe('A'.repeat(43))
  expect(state.lastProbe?.cookie).toBe('')
  expect(state.lastProbe?.authorization).toBe('')
  const verify = calls.find((call) => call.path.endsWith('/verify'))
  expect(verify?.body).toEqual({
    proof: {
      version: 1,
      hostname: 'created.example.com',
      challengeId: 'chal-created.example.com',
      expiresAt: expect.any(String),
      instanceId: 'inst-created.example.com',
      signature: 'c2lnbmF0dXJl',
    },
  })
  expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(0)
  expect(calls.find((call) => call.method === 'POST' && call.path === '/api/admin/system/domains/subscription')?.body).toEqual({
    hostname: 'created.example.com', note: '订阅入口',
  })

  await drawer.getByRole('button', { name: '关闭', exact: true }).click()
  const createdSwitch = subscription(page).getByRole('switch', { name: 'created.example.com 启用' })
  await expect(createdSwitch).toBeEnabled()
  await expect(createdSwitch).not.toBeChecked()
  await openMenu(page, 'created.example.com')
  await page.getByRole('button', { name: '复制链接', exact: true }).click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('https://created.example.com')
})

test('reports verification failures and does not treat unchecked probes as healthy', async ({ page }) => {
  const state = fixture()
  const calls = await install(page, state)
  await page.goto('/system/site')

  await openMenu(page, 'failed.example.com')
  await page.getByRole('button', { name: '查看详情', exact: true }).click()
  let drawer = page.getByRole('dialog', { name: 'failed.example.com' })
  await expect(drawer).toContainText('证书不匹配')
  await expect(drawer).toContainText('挑战有效期 120 秒')
  await expect(drawer.getByText('异常', { exact: true })).toHaveCount(1)
  await expect(drawer.getByText('未检测', { exact: true })).toHaveCount(1)
  await expect(drawer.getByText('正常', { exact: true })).toHaveCount(0)
  await expect(drawer.getByText('DNS', { exact: true })).toHaveCount(0)
  await expect(drawer.getByText('验证失败', { exact: true })).toBeVisible()
  await drawer.getByRole('button', { name: '关闭', exact: true }).click()

  state.verifyStatus = 422
  state.verifyReason = 'PROOF_INVALID'
  state.verifyMessage = '实例证明无效'
  await openMenu(page, 'pending.example.com')
  await page.getByRole('button', { name: '重新验证' }).click()
  drawer = page.getByRole('dialog', { name: 'pending.example.com' })
  await expect(drawer.getByRole('alert')).toContainText('PROOF_INVALID')
  await expect(drawer.getByText('正常', { exact: true })).toHaveCount(2)
  await expect(drawer.getByText('待验证', { exact: true })).toBeVisible()
  await expect(drawer.locator('.sp-dialog-footer').getByRole('button', { name: '重试' })).toBeEnabled()
  await drawer.getByRole('button', { name: '关闭', exact: true }).click()

  state.verifyStatus = 200
  state.probeMode = 'fail'
  await openMenu(page, 'pending.example.com')
  await page.getByRole('button', { name: '查看详情', exact: true }).click()
  drawer = page.getByRole('dialog', { name: 'pending.example.com' })
  await drawer.getByRole('button', { name: '验证', exact: true }).click()
  await expect(drawer.getByRole('alert')).toContainText('PROBE_FAILED')
  await expect(drawer.getByText('正常', { exact: true })).toHaveCount(0)
  await expect(drawer.getByText('异常', { exact: true })).toHaveCount(2)
  await expect(drawer.locator('.sp-dialog-footer').getByRole('button', { name: '重试' })).toBeEnabled()
  await expect(drawer.getByText('待验证', { exact: true })).toBeVisible()
  const probeFailure = calls.filter((call) => call.path.endsWith('/verify'))
  expect(probeFailure.at(-1)?.body).toEqual({ challengeId: 'chal-panel-pending', reason: 'PROBE_FAILED' })
  await drawer.getByRole('button', { name: '关闭', exact: true }).click()

  state.probeMode = 'proof'
  state.verifyShape = 'empty'
  await openMenu(page, 'pending.example.com')
  await page.getByRole('button', { name: '重新验证' }).click()
  drawer = page.getByRole('dialog', { name: 'pending.example.com' })
  await expect(drawer.getByRole('alert')).toHaveText('服务返回了无效的域名状态')
  await expect(drawer.getByText('待验证', { exact: true })).toBeVisible()
  await expect(drawer.locator('.sp-dialog-footer').getByRole('button', { name: '重试' })).toBeEnabled()
})

test('edits a note without exposing the hostname and keeps the dialog on failure', async ({ page }) => {
  const state = fixture()
  const calls = await install(page, state)
  await page.goto('/system/site')
  const primaryRow = panel(page).getByRole('listitem').filter({ hasText: 'primary.example.com' })

  await openMenu(page, 'primary.example.com')
  await page.getByRole('button', { name: '编辑备注', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '编辑域名备注' })
  await expect(dialog).toContainText('域名 primary.example.com')
  await expect(dialog.getByRole('textbox')).toHaveCount(1)
  await dialog.getByLabel('备注').fill('')
  await dialog.getByRole('button', { name: '保存', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(primaryRow).not.toContainText('原备注')
  expect(calls.find((call) => call.method === 'PATCH' && call.path.endsWith('/panel-primary'))?.body).toEqual({ note: '' })

  state.patchStatus = 409
  state.patchMessage = '备注与其他记录冲突'
  await openMenu(page, 'primary.example.com')
  await page.getByRole('button', { name: '编辑备注', exact: true }).click()
  await dialog.getByLabel('备注').fill('新备注')
  await dialog.getByRole('button', { name: '保存', exact: true }).click()
  await expect(dialog.getByRole('alert')).toHaveText('备注与其他记录冲突')
  await expect(dialog.getByLabel('备注')).toHaveValue('新备注')
  await expect(primaryRow).not.toContainText('新备注')

  state.patchStatus = 200
  await dialog.getByRole('button', { name: '保存', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(primaryRow).toContainText('新备注')
})

test('keeps an empty create response from opening the verification drawer', async ({ page }) => {
  const state = fixture({ panel: [], subscription: [], primaryPanelDomainId: null, primarySubscriptionDomainId: null })
  state.createMode = 'invalid'
  const calls = await install(page, state)
  await page.goto('/system/site')
  await expect(panel(page).getByText('暂无域名')).toBeVisible()
  await expect(panel(page).locator('.ops-footer')).toHaveText('共 0 个域名')

  await panel(page).getByRole('button', { name: '添加域名' }).click()
  const dialog = page.getByRole('dialog', { name: '添加域名' })
  await dialog.getByLabel('域名', { exact: true }).fill('panel.example.test')
  await dialog.getByLabel('备注').fill('备注')
  await dialog.getByRole('button', { name: '添加', exact: true }).click()
  await expect(dialog.getByLabel('域名', { exact: true })).toHaveAccessibleDescription('域名格式不正确')
  await expect(dialog.getByLabel('域名', { exact: true })).toHaveValue('panel.example.test')
  await expect(dialog.getByLabel('备注')).toHaveValue('备注')

  state.createMode = 'empty'
  await dialog.getByRole('button', { name: '添加', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(calls.filter((call) => call.method === 'POST' && call.path === '/api/admin/system/domains/panel').map((call) => call.body)).toEqual([
    { hostname: 'panel.example.test', note: '备注' },
    { hostname: 'panel.example.test', note: '备注' },
  ])
})

test('covers loading, network, and permission states', async ({ page }) => {
  const held = fixture()
  const gate = deferred()
  held.holdList = gate.promise
  await install(page, held)
  await page.goto('/system/site')
  await expect(panel(page).getByRole('status', { name: '正在加载域名' })).toBeVisible()
  gate.release()
  held.holdList = null
  const loaded = panel(page).getByText('primary.example.com')
  const raced = panel(page).getByRole('alert')
  await expect(loaded.or(raced)).toBeVisible()
  // Bootstrap can invalidate the first cached read. Retry once the session has settled.
  if (await raced.count()) await raced.getByRole('button', { name: '重试' }).click()
  await expect(loaded).toBeVisible()

  // Start the error checks in a fresh tab so the loaded domains cannot be restored from session storage.
  const errorPage = await page.context().newPage()
  const read = fixture({ abortList: true })
  await install(errorPage, read)
  await errorPage.goto('/system/site')
  const deniedAlert = panel(errorPage).getByRole('alert')
  await expect(deniedAlert).toContainText('无法连接服务，请稍后重试')

  read.abortList = false
  read.listStatus = 403
  await deniedAlert.getByRole('button', { name: '重试' }).click()
  await expect(deniedAlert).toBeVisible()
  if ((await deniedAlert.textContent())?.includes('无法连接服务')) await deniedAlert.getByRole('button', { name: '重试' }).click()
  await expect(deniedAlert).toContainText('没有域名管理权限')
  read.listStatus = 200
  await deniedAlert.getByRole('button', { name: '重试' }).click()
  await expect(panel(errorPage).getByText('primary.example.com')).toBeVisible()
})

test('centers both domain dialogs on desktop and at 390px', async ({ page }) => {
  const state = fixture()
  await install(page, state)
  await page.goto('/system/site')

  const center = async (dialog: Locator, width: number) => {
    await expect(dialog).not.toHaveAttribute('data-placement')
    const box = await dialog.boundingBox()
    if (!box) throw new Error('dialog has no box')
    expect(Math.abs(box.x + box.width / 2 - width / 2)).toBeLessThan(2)
    expect(box.x).toBeGreaterThan(0)
    expect(box.x + box.width).toBeLessThan(width)
  }

  const desktop = page.viewportSize()?.width ?? 1280
  await panel(page).getByRole('button', { name: '添加域名' }).click()
  let dialog = page.getByRole('dialog', { name: '添加域名' })
  await expect(dialog).toBeVisible()
  await center(dialog, desktop)
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()

  await openMenu(page, 'primary.example.com')
  await page.getByRole('button', { name: '查看详情', exact: true }).click()
  dialog = page.getByRole('dialog', { name: 'primary.example.com' })
  await expect(dialog).toBeVisible()
  await expect(dialog).toHaveAttribute('data-size', 'l')
  await center(dialog, desktop)
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()

  await page.setViewportSize({ width: 390, height: 844 })
  await panel(page).getByRole('button', { name: '添加域名' }).click()
  dialog = page.getByRole('dialog', { name: '添加域名' })
  await expect(dialog).toBeVisible()
  await center(dialog, 390)
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()

  await openMenu(page, 'primary.example.com')
  await page.getByRole('button', { name: '查看详情', exact: true }).click()
  dialog = page.getByRole('dialog', { name: 'primary.example.com' })
  await expect(dialog).toBeVisible()
  await center(dialog, 390)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})

test.describe('390px domain list', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('wraps the hostname and keeps the menu inside the viewport', async ({ page }) => {
    const hostname = `${'long-domain-'.repeat(5)}example.com`
    const state = fixture({
      panel: [
        row({ id: 'panel-long', hostname, note: '一条很长的备注用来确认第一行可以换行而页面不出现横向滚动', enabled: true, verificationStatus: 'verified', verifiedAt: '2026-01-01T00:00:00Z', createdAt: '2026-01-01T00:00:00Z' }),
      ],
      subscription: [],
      primaryPanelDomainId: 'panel-long',
      primarySubscriptionDomainId: null,
    })
    await install(page, state)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/system/site')
    const rowItem = panel(page).getByRole('listitem')
    const host = rowItem.locator('.sys-domain-host')
    const controls = rowItem.locator('.sys-domain-controls')
    await expect(host).toBeVisible()
    const hostBox = await host.boundingBox()
    const controlsBox = await controls.boundingBox()
    expect(controlsBox!.y).toBeGreaterThan(hostBox!.y + hostBox!.height - 1)
    expect(await panel(page).evaluate((card) => card.scrollWidth <= card.clientWidth + 1)).toBe(true)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)

    await openMenu(page, hostname)
    const menu = page.getByRole('group', { name: '行操作' })
    await expect(menu).toBeVisible()
    const menuBox = await menu.boundingBox()
    expect(menuBox!.x).toBeGreaterThanOrEqual(0)
    expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(391)
    expect(menuBox!.y).toBeGreaterThanOrEqual(0)
    expect(menuBox!.y + menuBox!.height).toBeLessThanOrEqual(845)
    await page.keyboard.press('Escape')

    await page.getByRole('button', { name: '域名限制说明' }).click()
    const restrictionBubble = page.locator('.sys-domain-hint-popover:popover-open')
    await expect(restrictionBubble).toBeVisible()
    const restrictionBox = await restrictionBubble.boundingBox()
    expect(restrictionBox!.x).toBeGreaterThanOrEqual(0)
    expect(restrictionBox!.x + restrictionBox!.width).toBeLessThanOrEqual(391)
    expect(restrictionBox!.y).toBeGreaterThanOrEqual(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await page.keyboard.press('Escape')

    await panel(page).getByRole('button', { name: '面板域名用途说明' }).click()
    const purposeBubble = page.locator('.sys-domain-hint-popover:popover-open')
    await expect(purposeBubble).toBeVisible()
    const purposeBox = await purposeBubble.boundingBox()
    expect(purposeBox!.x).toBeGreaterThanOrEqual(0)
    expect(purposeBox!.x + purposeBox!.width).toBeLessThanOrEqual(391)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await page.keyboard.press('Escape')

    await openMenu(page, hostname)
    await page.getByRole('button', { name: '查看详情', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: hostname })
    await expect(dialog).toBeVisible()
    await expect(dialog).not.toHaveAttribute('data-placement')
    await expect(dialog).toHaveAttribute('data-size', 'l')
    const box = await dialog.boundingBox()
    expect(box).not.toBeNull()
    expect(Math.abs(box!.x + box!.width / 2 - 195)).toBeLessThan(2)
    expect(box!.x).toBeGreaterThanOrEqual(15)
    expect(box!.x + box!.width).toBeLessThanOrEqual(375)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await expect(dialog.getByText('挑战有效期 120 秒')).toBeVisible()
    await expect(dialog.getByRole('button', { name: '验证', exact: true })).toBeVisible()
  })
})
test('the Worker CSP permits both cross-origin verification paths', async ({ page }) => {
  const health = await page.request.get('/api/health')
  expect(health.ok()).toBe(true)
  const policy = health.headers()['content-security-policy']
  expect(policy).toBeTruthy()

  const probeOrigin = 'https://domain-probe.example'
  const requests: string[] = []
  await page.route(`${probeOrigin}/**`, (route) => {
    requests.push(new URL(route.request().url()).pathname)
    return route.fulfill({ json: { instanceId: 'fixture' }, headers: { 'access-control-allow-origin': '*' } })
  })
  await page.route('**/domain-probe-fixture', (route) => route.fulfill({
    headers: { 'content-security-policy': policy },
    contentType: 'text/html',
    body: '<!doctype html><title>Domain probe</title>',
  }))
  await page.goto('/domain-probe-fixture')
  const result = await page.evaluate(async (origin) => {
    const options = { credentials: 'omit', redirect: 'error' } as const
    const proof = await fetch(`${origin}/.well-known/subpanel-verify?challenge=${'A'.repeat(43)}`, options)
    const instance = await fetch(`${origin}/api/system/instance`, options)
    const blocked = await fetch(`${origin}/api/health`, { credentials: 'omit' }).then(() => false, () => true)
    return { proof: await proof.json(), instance: await instance.json(), blocked }
  }, probeOrigin)

  expect(result).toEqual({ proof: { instanceId: 'fixture' }, instance: { instanceId: 'fixture' }, blocked: true })
  expect(requests).toEqual([probePath, '/api/system/instance'])
})
