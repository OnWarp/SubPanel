// Phase 6 screenshot run. It drives the real local app (Vite on 4173) with a
// seeded admin + member + plan + redemption, then captures /me, /me/plans,
// the plan detail and /subscriptions in light and dark at 390px, plus a
// desktop personal center and plan list in both themes. Output: development/screenshots/phase6/.
import { mkdir } from 'node:fs/promises'
import { chromium } from '@playwright/test'

const baseURL = process.env.PHASE6_BASE_URL ?? 'http://127.0.0.1:4173'
const out = 'development/screenshots/phase6'
const adminPassword = 'correct horse battery staple'
const userPassword = 'phase6 member password 123456'
const username = `phase6-shot-${Date.now().toString(36)}`

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH ?? '/usr/bin/chromium' })
const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } })
const page = await context.newPage()
const admin = await browser.newPage({ baseURL })

async function api(path, data, method = "POST") {
  const origin = new URL(admin.url()).origin
  const response = await admin.request.fetch(path, { method, data, headers: { origin, 'content-type': 'application/json' } })
  if (!response.ok()) throw new Error(`${method} ${path} -> ${response.status()} ${await response.text()}`)
  return response.status() === 204 ? null : response.json()
}

async function login(page, username, password) {
  await page.goto('/login')
  await page.getByLabel('用户名', { exact: true }).fill(username)
  await page.getByLabel('密码', { exact: true }).fill(password)
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await page.waitForURL(/\/(home|dashboard)$/)
}

async function shot(name) {
  await page.screenshot({ path: `${out}/${name}.png`, fullPage: true })
}

async function seed() {
  await admin.goto('/')
  const setup = admin.getByRole('heading', { name: '初始化管理员' })
  await setup.or(admin.getByRole('button', { name: '登录', exact: true })).waitFor()
  if (await setup.isVisible()) {
    await admin.getByLabel('管理员用户名').fill('Admin')
    await admin.getByLabel('管理员密码').fill(adminPassword)
    const bootstrapSecret = process.env.BOOTSTRAP_SECRET
    if (!bootstrapSecret || bootstrapSecret.length < 32) throw new Error('Load BOOTSTRAP_SECRET from .dev.vars')
    await admin.getByLabel('初始化密钥').fill(bootstrapSecret)
    await admin.getByRole('button', { name: '创建管理员' }).click()
    await admin.waitForURL(/\/login$/)
  }
  await login(admin, 'admin', adminPassword)
  const { status } = await api('/api/admin/system/status', undefined, 'GET')
  if (!status.modules.some(module => module.module === 'catalog' && module.backend === 'd1')) {
    await api('/api/admin/migration/run', { module: 'catalog' })
  }
  await api('/api/admin/system/registration', { mode: 'invite' }, 'PUT')
  const invite = await api('/api/admin/invites', {})
  const registered = await admin.request.post('/api/register', {
    headers: { origin: new URL(admin.url()).origin, 'content-type': 'application/json' },
    data: { username, password: userPassword, email: `${username}@example.com`, inviteCode: invite.invite.code },
  })
  if (!registered.ok()) throw new Error(`register ${registered.status()}`)
  await api('/api/login', { username: 'admin', password: adminPassword })
  const source = await api('/api/admin/catalog/sources', {
    name: 'Phase 6 source', type: 'manual',
    content: `ss://${btoa('aes-128-gcm:fixture')}@p6.example.com:8388#P6Node`,
  })
  const group = await api('/api/admin/catalog/groups', {
    name: '阶段六节点组', sourceIds: [source.source.id], includedNodeIds: [], excludedNodeIds: [], nodeOrder: [],
  })
  const { plan } = await api('/api/admin/plans', {
    name: '阶段六套餐', description: '阶段六个人中心套餐', nodeGroupIds: [group.group.id],
    durationSeconds: 30 * 86400, enabled: true, remark: null,
  })
  const codes = await api('/api/admin/redeem-codes', {
    planId: plan.id, quantity: 1, maxUses: 1, perUserLimit: 1, durationMode: 'snapshot',
  })
  await admin.close()
  await login(page, username, userPassword)
  const redeemed = await page.request.post('/api/me/plans/redeem', {
    headers: { origin: new URL(page.url()).origin, 'content-type': 'application/json' },
    data: { code: codes.codes[0].code, idempotencyKey: crypto.randomUUID() },
  })
  if (!redeemed.ok()) throw new Error(`redeem ${redeemed.status()} ${await redeemed.text()}`)
  const body = await redeemed.json()
  return body.instance.id
}

await mkdir(out, { recursive: true })
const instanceId = await seed()

for (const theme of ['light', 'dark']) {
  await page.emulateMedia({ colorScheme: theme })
  await page.goto('/me')
  await page.getByRole('heading', { name: '个人中心' }).waitFor()
  await page.getByRole('region', { name: '套餐概览' }).getByRole('link', { name: /1 个套餐/u }).waitFor()
  await shot(`me-390-${theme}`)

  await page.goto('/me/plans')
  await page.getByRole('heading', { name: '我的套餐' }).waitFor()
  await page.getByRole('link', { name: /阶段六套餐 有效/u }).waitFor()
  await shot(`plans-390-${theme}`)

  await page.goto(`/me/plans/${instanceId}`)
  await page.getByRole('heading', { name: '阶段六套餐' }).waitFor()
  await shot(`plan-detail-390-${theme}`)

  await page.goto('/subscriptions')
  await page.getByRole('heading', { name: '套餐订阅' }).waitFor()
  await shot(`subscriptions-390-${theme}`)
}

await page.setViewportSize({ width: 1440, height: 900 })
for (const theme of ['light', 'dark']) {
  await page.emulateMedia({ colorScheme: theme })
  await page.goto('/me')
  await page.getByRole('region', { name: '套餐概览' }).getByRole('link', { name: /1 个套餐/u }).waitFor()
  await shot(`me-1440-${theme}`)
  await page.goto('/me/plans')
  await page.getByRole('link', { name: /阶段六套餐 有效/u }).waitFor()
  await shot(`plans-1440-${theme}`)
}

await browser.close()
console.log('screenshots written to', out)
