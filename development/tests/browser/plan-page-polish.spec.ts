import { expect, test, type Page } from '@playwright/test'

// Plan page UI polish: search input width / focus ring.
// Runs against the configured dev server (SUBPANEL_EXTERNAL_SERVER=1).

const measureBaseline = process.env.SUBPANEL_PLAN_SEARCH_BASELINE === '1'

const adminPassword = 'correct horse battery staple'

async function loginAdmin(page: Page) {
  await page.goto('/')
  const setup = page.getByRole('heading', { name: '初始化管理员' })
  const loginForm = page.getByRole('button', { name: '登录', exact: true })
  await expect(setup.or(loginForm)).toBeVisible()
  if (await setup.isVisible()) {
    await page.getByLabel('管理员用户名').fill('Admin')
    await page.getByLabel('管理员密码').fill(adminPassword)
    await page.getByLabel('初始化密钥').fill(process.env.BOOTSTRAP_SECRET!)
    await page.getByRole('button', { name: '创建', exact: true }).click()
    await expect(page).toHaveURL(/\/login$/)
  }
  await page.goto('/login')
  await page.getByLabel('用户名', { exact: true }).fill('admin')
  await page.getByLabel('密码', { exact: true }).fill(adminPassword)
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page).toHaveURL(/\/dashboard$/)
}

async function openSeededPlans(page: Page) {
  await loginAdmin(page)
  const seed = `搜索布局检查 ${Date.now()}`
  const headers = { origin: new URL(page.url()).origin }
  const planResponse = await page.request.post('/api/admin/plan-definitions', {
    headers,
    data: { name: `${seed} 套餐`, durationSeconds: 30 * 86400 },
  })
  expect(planResponse.ok(), await planResponse.text()).toBe(true)
  await page.goto('/plans')
  await expect(page.getByRole('link', { name: `${seed} 套餐`, exact: true }).first()).toBeVisible({ timeout: 15_000 })
}

async function measure(page: Page) {
  return page.evaluate(() => {
    const pick = (sel: string) => {
      const el = document.querySelector(sel)
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, bottom: r.bottom, right: r.right, left: r.left }
    }
    const search = document.querySelector('.sp-search') as HTMLElement | null
    const input = search?.querySelector('input') as HTMLElement | null
    const cs = search ? getComputedStyle(search) : null
    return {
      viewport: window.innerWidth,
      docScrollWidth: document.documentElement.scrollWidth,
      contentPage: pick('.content-page'),
      filterBar: pick('.sp-filter-bar'),
      search: pick('.workspace-topbar .sp-search'),
      status: pick('.plans-filter .filter-field'),
      searchBorder: cs?.border,
      searchBoxShadow: cs?.boxShadow,
      searchWrapperOutlineWidth: cs?.outlineWidth,
      searchOutlineWidth: input ? getComputedStyle(input).outlineWidth : null,
      inputBoxShadow: input ? getComputedStyle(input).boxShadow : null,
      inputBorder: input ? getComputedStyle(input).border : null,
      table: pick('.sp-table-wrap, table, .data-table, [class*="table"]'),
    }
  })
}

test.describe('plan page polish', () => {
  test('desktop: search aligns with table, no horizontal overflow', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await openSeededPlans(page)
    await expect(page.getByRole('heading', { name: '套餐', exact: true })).toBeVisible()
    const before = await measure(page)
    console.log('DESKTOP BEFORE-FOCUS ' + JSON.stringify(before))
    if (measureBaseline) return
    // 搜索框在顶栏标题旁，宽度封顶 300px，不再占筛选栏。
    expect(before.search!.width).toBeLessThanOrEqual(301)
    // Search box must not stick out past the content column / table.
    expect(before.docScrollWidth).toBeLessThanOrEqual(before.viewport)
    if (before.search && before.contentPage) {
      expect(before.search.right).toBeLessThanOrEqual(before.contentPage.right + 1)
      expect(before.search.left).toBeGreaterThanOrEqual(before.contentPage.left - 1)
      expect(before.search.width).toBeLessThanOrEqual(301)
    }
    if (before.search && before.table) {
      expect(before.search.right).toBeLessThanOrEqual(before.table.right + 1)
    }
    await page.getByLabel('搜索套餐').click()
    await page.waitForTimeout(200)
    const focused = await measure(page)
    console.log('DESKTOP FOCUSED ' + JSON.stringify(focused))
    expect(focused.docScrollWidth).toBeLessThanOrEqual(focused.viewport)
    if (focused.search && focused.contentPage) {
      expect(focused.search.right).toBeLessThanOrEqual(focused.contentPage.right + 1)
    }
    // Single focus frame, kept inside the box: no inner input outline, and
    // the wrapper draws the focus outline.
    expect(focused.searchOutlineWidth).toBe('0px')
    expect(focused.searchBoxShadow).toBe('none')
    expect(focused.searchWrapperOutlineWidth).toBe('3px')
    await page.screenshot({ path: 'screenshots/plans-search-desktop-1280.png' })
    // 桌面侧栏默认展开，折叠开关在侧栏里。
    await expect(page.locator('.sidebar-toggle')).toBeVisible()
    await expect(page.locator('.app-layout.sidebar-collapsed')).toHaveCount(0)
    const sidebarWidth = await page.locator('aside.sidebar').evaluate(el => el.getBoundingClientRect().width)
    expect(sidebarWidth).toBeGreaterThan(200)
  })

  test('wide 1600: search still aligns with table', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1600, height: 900 })
    await loginAdmin(page)
    await page.goto('/plans')
    await expect(page.getByRole('heading', { name: '套餐', exact: true })).toBeVisible()
    const expanded = await measure(page)
    console.log('WIDE EXPANDED ' + JSON.stringify(expanded))
    expect(expanded.docScrollWidth).toBeLessThanOrEqual(expanded.viewport)
    if (expanded.search && expanded.table) {
      expect(expanded.search.right).toBeLessThanOrEqual(expanded.table.right + 1)
      expect(expanded.search.width).toBeLessThanOrEqual(301)
    }
    await page.screenshot({ path: testInfo.outputPath('plan-polish-wide-1600.png') })
  })

  test('mobile 390: search fits, no horizontal overflow', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await openSeededPlans(page)
    await expect(page.getByRole('heading', { name: '套餐', exact: true })).toBeVisible()
    const m = await measure(page)
    console.log('MOBILE ' + JSON.stringify(m))
    if (measureBaseline) return
    // 顶栏搜索在内容区上方，状态筛选在内容区筛选栏里。
    expect(m.status!.y).toBeGreaterThan(m.search!.bottom)
    expect(m.docScrollWidth).toBeLessThanOrEqual(m.viewport)
    if (m.search && m.contentPage) {
      expect(m.search.right).toBeLessThanOrEqual(m.contentPage.right + 1)
      expect(m.search.width).toBeLessThanOrEqual(301)
      expect(m.search.right).toBeLessThanOrEqual(m.viewport)
    }
    await page.getByLabel('搜索套餐').click()
    await page.waitForTimeout(200)
    const f = await measure(page)
    expect(f.docScrollWidth).toBeLessThanOrEqual(f.viewport)
    expect(f.searchBoxShadow).toBe('none')
    expect(f.searchWrapperOutlineWidth).toBe('3px')
    expect(f.searchOutlineWidth).toBe('0px')
    await page.screenshot({ path: 'screenshots/plans-search-mobile-390.png' })
  })
})
