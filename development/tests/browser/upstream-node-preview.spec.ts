import { expect, test, type Page } from '@playwright/test'
import { execFile } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { promisify } from 'node:util'

const run = promisify(execFile)
const password = 'local preview fixture password'
const providerPath = '/api/admin/provider-accounts'
const catalogPath = '/api/admin/catalog/sources'
const sourcePage = '/operations/providers?view=sources'
const date = '2026-12-01T00:00:00.000Z'
const nodePassword = 'private-fixture-preview-password'
const previewTitle = '节点预览'
const origin = new URL(process.env.PLAYWRIGHT_BASE_URL ?? 'http://127.0.0.1:4173').origin

let feedId: string

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ request }) => {
  const post = async (path: string, data: object, status: number) => {
    const response = await request.post(path, { data, headers: { origin } })
    expect(response.status(), await response.text()).toBe(status)
    return response.json()
  }
  await post('/api/setup', { username: 'admin', password, setupSecret: process.env.BOOTSTRAP_SECRET }, 201)
  await post('/api/login', { username: 'admin', password }, 200)

  // Source creation via the API only saves configuration. Import local data and
  // associate it with the fixture source to model a completed sync offline.
  const newFeed = (name: string) => post(catalogPath, {
    type: 'remote', name, url: 'https://feed.example.test/fixture', refreshIntervalMinutes: 60,
  }, 201)
  feedId = (await newFeed('本地测试订阅')).source.id
  await newFeed('待拉取订阅')
  const content = Array.from({ length: 12 }, (_, index) => {
    const number = String(index + 1).padStart(2, '0')
    const name = encodeURIComponent(index < 10 ? `东京线路 ${number}` : `新加坡线路 ${number}`)
    return index < 10
      ? `ss://${btoa(`aes-128-gcm:${nodePassword}`)}@tokyo-${number}.example.test:8388#${name}`
      : `trojan://${nodePassword}@singapore-${number}.example.test:443#${name}`
  }).join('\n')
  const { source: { id: imported } } = await post(catalogPath, { type: 'manual', name: '本地种子', content }, 201)

  const mitceNode = {
    id: 'fixture-export', protocol: 'shadowsocks', displayName: '日本出口',
    server: 'mitce.example.test', port: 8388, credentials: { password: nodePassword },
    extensions: {}, fingerprint: 'fixture-export', sourceIds: [], rawVariants: [], enabled: true,
    retained: false, order: 0, createdAt: date, updatedAt: date,
  }
  const sql = `
    UPDATE nodes SET source_ids=json_array('${feedId}') WHERE source_ids=json_array('${imported}');
    UPDATE node_raw_variants SET source_id='${feedId}' WHERE source_id='${imported}';
    UPDATE sources SET last_success_at='${date}' WHERE id='${feedId}';
    INSERT INTO users (id,username,role,enabled,password_algorithm,password_iterations,password_salt,
      password_hash,session_version,created_at,updated_at)
      SELECT 'usr_2','preview-reader','user',1,password_algorithm,password_iterations,password_salt,
        password_hash,0,created_at,updated_at FROM users WHERE username='admin';
    INSERT INTO provider_accounts (id,name,api_key_encrypted,api_key_tail,created_at)
      VALUES ('mitce-preview','Mitce 测试账户','fixture-key','0000','${date}'),
        ('mitce-empty','Mitce 待开通账户','fixture-key','0000','${date}');
    INSERT INTO provider_templates VALUES('preview-template',NULL,'mitce-preview','本地模板','plan',
      4,1000,2,'["jp"]','ss','speed','ip',1200,1,'${date}','${date}');
    INSERT INTO provider_pools VALUES('preview-pool','mitce-preview','preview-template','plan',
      'fixture-workspace','active',4,8000,0,1200,'manual',NULL,NULL,'${date}','${date}');
    INSERT INTO provider_slots VALUES('preview-slot','preview-pool','preview-template','usr_2',
      NULL,'jp','fixture-network','active',1000,2,0,0,NULL,NULL,'${date}','${date}');
    INSERT INTO provider_node_cache VALUES('preview-slot','${JSON.stringify([mitceNode])}',1,NULL);
  `
  await run(process.execPath, [
    'node_modules/wrangler/bin/wrangler.js', 'd1', 'execute', 'subpanel-d1', '--local', '--command', sql,
  ])
})

async function login(page: Page, username = 'admin') {
  const response = await page.request.post('/api/login', { headers: { origin }, data: { username, password } })
  expect(response.status(), await response.text()).toBe(200)
}

test('previews a remote source and filters and pages the saved results at all viewports', async ({ page }) => {
  test.setTimeout(90_000)
  await login(page)
  await page.setViewportSize({ width: 1280, height: 1000 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const mutations: string[] = []
  page.on('request', request => {
    if (request.url().startsWith(`${origin}/api/`) && request.method() !== 'GET') mutations.push(request.url())
  })

  await page.goto(sourcePage)
  const button = page.getByRole('button', { name: '预览 本地测试订阅 的节点' })
  await expect(button).toHaveText('12 个节点')
  await expect(page.getByRole('button', { name: '预览 本地种子 的节点' })).toHaveCount(0)
  await button.click()
  const dialog = page.getByRole('dialog', { name: previewTitle })
  const stats = dialog.locator('.upstream-preview-stats .sp-stat-value')
  await expect(stats).toHaveText(['12', '2', '2', '2'])
  await expect(dialog.getByRole('columnheader')).toHaveText(['节点名', '服务器地址', '端口', '类型', '地区', '操作'])
  await expect(dialog.getByRole('row')).toHaveCount(11)
  await dialog.getByRole('button', { name: '下一页' }).click()
  await expect(dialog.getByRole('row')).toHaveCount(3)
  await expect(dialog.getByText('新加坡线路 12')).toBeVisible()

  const select = async (name: string, value: string) => {
    await dialog.getByRole('combobox', { name, exact: true }).click()
    const option = dialog.getByRole('option', { name: value, exact: true })
    await expect(option).toBeVisible()
    await option.click()
  }
  await select('协议', 'shadowsocks')
  await expect(stats).toHaveText(['12', '2', '2', '1'])
  await expect(dialog.getByText('东京线路 01')).toBeVisible()
  await select('地区', '新加坡')
  await expect(dialog.getByText('没有匹配的节点')).toBeVisible()
  await dialog.getByRole('button', { name: '重置筛选' }).click()
  await select('地区', '新加坡')
  await expect(dialog.getByRole('row')).toHaveCount(3)
  const search = dialog.getByRole('searchbox', { name: '搜索节点' })
  await search.fill('singapore-12')
  await expect(dialog.getByRole('row')).toHaveCount(2)
  await dialog.getByRole('button', { name: '卡片' }).click()
  await expect(dialog.getByRole('article')).toHaveCount(1)
  await expect(dialog.getByRole('button', { name: '卡片' })).toHaveAttribute('aria-pressed', 'true')
  await dialog.getByRole('button', { name: '查看 新加坡线路 12' }).click()
  const detail = page.getByRole('dialog', { name: '节点详情' })
  await expect(detail.getByText('singapore-12.example.test')).toBeVisible()
  await expect(detail).not.toContainText(nodePassword)
  await page.keyboard.press('Escape')
  await expect(detail).toBeHidden()
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '重置筛选' }).click()
  await expect(dialog.getByRole('article')).toHaveCount(10)
  await dialog.getByRole('button', { name: '下一页' }).click()
  await expect(dialog.getByRole('article')).toHaveCount(2)
  await dialog.getByRole('button', { name: '上一页' }).click()
  await dialog.getByRole('button', { name: '列表', exact: true }).click()
  await expect(dialog.getByRole('row')).toHaveCount(11)

  const shots = process.env.NODE_PREVIEW_SHOTS
  if (shots) await mkdir(shots, { recursive: true })
  const fit = async () => {
    await expect.poll(() => dialog.evaluate(element => {
      const body = element.querySelector('.sp-dialog-body')!
      return document.documentElement.scrollWidth <= innerWidth && body.scrollWidth <= body.clientWidth &&
        element.getBoundingClientRect().right <= innerWidth
    })).toBe(true)
  }
  const theme = page.locator('html')
  await expect(theme).toHaveAttribute('data-theme', 'light')
  const capture = async (name: string) => {
    await dialog.locator('.sp-dialog-body').evaluate(element => element.scrollTop = 0)
    await expect(dialog.getByRole('note')).toBeHidden()
    await page.screenshot({ path: `${shots}/${name}.png` })
  }
  for (const width of [1280, 1920, 768, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 })
    await fit()
    if (shots && [1280, 390].includes(width)) await capture(`preview-${width}-light`)
    await dialog.getByRole('button', { name: '卡片' }).click()
    await fit()
    await dialog.getByRole('button', { name: '列表', exact: true }).click()
  }
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(button).toBeFocused()
  await expect(page.getByRole('navigation', { name: '快捷导航' })).toHaveCount(0)
  const drawer = page.getByRole('button', { name: '打开导航' })
  await drawer.click()
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible()
  await page.keyboard.press('Escape')

  const { user } = await (await page.request.get('/api/bootstrap')).json()
  await page.evaluate(userId => localStorage.setItem(`subpanel:layout:admin:${encodeURIComponent(userId)}`,
    JSON.stringify({ pc: { navigation: 'sidebar' }, theme: 'dark' })), user.id)
  await page.reload()
  await expect(theme).toHaveAttribute('data-theme', 'dark')
  await button.click()
  await expect(stats).toHaveText(['12', '2', '2', '2'])
  await fit()
  if (shots) await capture('preview-390-dark')
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  await page.getByRole('button', { name: '预览 待拉取订阅 的节点' }).click()
  await expect(dialog.getByText('尚无成功拉取记录')).toBeVisible()
  await expect(stats).toHaveText(['0', '0', '0', '0'])
  expect(mutations).toEqual([])
})

test('previews Mitce exports and empty accounts through the admin UI and restricts both APIs', async ({ page, request }) => {
  const endpoints = [`${catalogPath}/${feedId}/nodes`, `${providerPath}/mitce-preview/nodes`]
  for (const endpoint of endpoints) expect((await request.get(endpoint)).status()).toBe(401)
  await login(page, 'preview-reader')
  for (const endpoint of endpoints) expect((await page.request.get(endpoint)).status()).toBe(403)
  await login(page)
  for (const endpoint of endpoints) {
    const response = await page.request.get(endpoint)
    const body = await response.json()
    expect(response.ok()).toBe(true)
    expect(response.headers()['cache-control']).toBe('no-store')
    expect(body.nodes.length).toBeGreaterThan(0)
    for (const node of body.nodes) {
      expect(Object.keys(node).sort()).toEqual(['displayName', 'port', 'protocol', 'regionLabel', 'server'])
    }
    expect(JSON.stringify(body)).not.toContain(nodePassword)
  }

  await page.goto('/operations/providers')
  const dialog = page.getByRole('dialog', { name: previewTitle })
  await page.getByRole('button', { name: '预览 Mitce 测试账户 的节点' }).click()
  await expect(dialog.getByText('日本出口')).toBeVisible()
  await expect(dialog.locator('.upstream-preview-stats .sp-stat-value')).toHaveText(['1', '1', '1', '1'])
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  await page.getByRole('button', { name: '预览 Mitce 待开通账户 的节点' }).click()
  await expect(dialog.getByText('暂无已开通的工作区')).toBeVisible()
})
