import { expect, test, type Locator } from '@playwright/test'
import { join } from 'node:path'

const tabs = [
  { name: '注册设置', file: 'registration', ready: '#sys-domain-input' },
  { name: '邮件设置', file: 'mail', ready: '#sys-mail-from' },
  { name: '审计日志', file: 'audit-logs', ready: '.audit-filters' },
  { name: '订阅分发', file: 'distribution', ready: '.dom-platform-row' },
]

const screenshotDir = join(import.meta.dirname, '../../screenshots/system-settings-alignment')
const settingsFields = [
  '.content-section h2',
  '.content-section h3',
  '.sp-form-field-label',
  '.sp-form-field :is(input, textarea):not([type="hidden"], [type="checkbox"], .sp-select-validation)',
  '.sp-form-field .sp-select-trigger',
  '.sp-form-field .sp-switch',
  '.notification-settings fieldset > label:not(:has(> input[type="checkbox"]))',
  '.notification-settings fieldset > label :is(.sp-input, .sp-select-trigger):not(.sp-select-validation)',
  '.audit-filters .filter-field > span',
  '.audit-filters .filter-field .sp-input',
  '.sys-domain-item > span',
  '.dom-platform-name',
  '.sys-domain-identity',
  '.user-navigation-name',
  '.key-value-rows dt',
].join(', ')

async function expectLeftEdge(content: Locator) {
  const { sectionOffsets, measurements } = await content.evaluate((root, selector) => {
    const innerLeft = (element: Element) => {
      const style = getComputedStyle(element)
      return element.getBoundingClientRect().left +
        parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft)
    }
    const pageLeft = innerLeft(root)
    const sectionOffsets = Array.from(root.querySelectorAll('.content-section:not(.content-section .content-section)'))
      .filter(section => section.getClientRects().length)
      .map(section => section.getBoundingClientRect().left - pageLeft)
    const measurements = Array.from(root.querySelectorAll<HTMLElement>(selector))
      .filter(element => element.getClientRects().length && !element.closest('dialog, [popover]'))
      .map(element => ({
        name: element.id || element.textContent?.trim() || element.getAttribute('aria-label') || element.className,
        offset: element.getBoundingClientRect().left - innerLeft(element.closest('.content-section') ?? root),
        fieldWidth: element.closest('.sp-form-field')?.clientWidth,
        indent: Number.parseFloat(getComputedStyle(element).textIndent),
      }))
    return { sectionOffsets, measurements }
  }, settingsFields)
  // 桌面设置卡片限宽居中：贴左边缘的卡彼此对齐，居中的窄卡左边缘也彼此对齐。
  const centered = sectionOffsets.filter(offset => offset > 1)
  for (const offset of centered) {
    expect.soft(Math.abs(offset - centered[0]), '设置卡片的左边缘偏移').toBeLessThanOrEqual(1)
  }
  expect(measurements.length).toBeGreaterThan(0)
  for (const { name, offset, indent, fieldWidth } of measurements) {
    // 表单行标签左、组件右：紧凑行按 88px 标签列加 12px 间距对齐，标签贴左边缘。
    const controlOffset = fieldWidth && fieldWidth < 420 ? 100 : 132
    const aligned = Math.abs(offset) <= 1 || Math.abs(offset - controlOffset) <= 1
    expect.soft(aligned, `${name} 的左边缘偏移 ${offset}`).toBe(true)
    expect.soft(indent, `${name} 的文字缩进`).toBe(0)
  }
}

async function expectTypography(content: Locator) {
  for (const [selector, size, weight] of [
    ['.content-section h2', '15px', '600'],
    ['.content-section h3', '14px', '600'],
    ['.sp-form-field-label, .audit-filters .filter-field > span', '12px', '400'],
  ]) {
    for (const heading of await content.locator(selector).all()) {
      if (!await heading.isVisible()) continue
      expect.soft(await heading.evaluate(node => getComputedStyle(node).fontSize)).toBe(size)
      expect.soft(await heading.evaluate(node => getComputedStyle(node).fontWeight)).toBe(weight)
    }
  }
}

function centerY(rect: { y: number; height: number }) {
  return rect.y + rect.height / 2
}

for (const width of [390, 1440]) {
  test.describe(`系统设置 ${width}px`, () => {
    test.use({ viewport: { width, height: width === 390 ? 844 : 1000 }, colorScheme: 'light' })

    test('全部页签共用内容左边缘与标题层级', async ({ page, baseURL }, testInfo) => {
      test.setTimeout(90_000)
      const password = 'correct horse battery staple'
      const headers = { origin: new URL(baseURL!).origin }
      if (!(await (await page.request.get('/api/bootstrap')).json()).initialized) {
        expect((await page.request.post('/api/setup', {
          headers, data: { username: 'admin', password, setupSecret: process.env.BOOTSTRAP_SECRET },
        })).status()).toBe(201)
      }

      await page.goto('/login')
      await page.getByLabel('用户名', { exact: true }).fill('admin')
      await page.getByLabel('密码', { exact: true }).fill(password)
      await page.getByRole('button', { name: '登录', exact: true }).click()
      await expect(page).toHaveURL(/\/dashboard$/)
      await page.goto('/system/registration')
      const content = page.locator('.workspace-content .content-page')
      const nav = page.getByRole('navigation', { name: '系统设置导航' })

      for (const tab of tabs) {
        await test.step(tab.name, async () => {
          const errorsBefore = testInfo.errors.length
          const distribution = tab.file === 'distribution'
          const section = distribution ? page.getByRole('navigation', { name: '运营管理导航' }) : nav
          const link = section.getByRole('link', { name: tab.name, exact: true })
          if (distribution) await page.goto('/operations/distribution')
          else await link.click()
          await expect(link).toHaveAttribute('aria-current', 'page')
          await expect(content.locator(tab.ready).first()).toBeVisible()

          if (tab.file === 'notifications') {
            await content.getByRole('button', { name: '渠道连接', exact: true }).click()
            await expect(content.getByRole('textbox', { name: '连接名称', exact: true }).first()).toBeVisible()
          }
          if (tab.file === 'audit-logs') {
            await content.getByText('更多筛选', { exact: true }).click()
            await expect(content.getByLabel('开始时间')).toBeVisible()
          }
          if (tab.file === 'mail') {
            await expect(content.getByRole('heading', { name: '群发邮件' })).toBeVisible()
            const mail = content.getByRole('region', { name: '到期提醒', exact: true })
            const title = await mail.getByRole('heading', { name: '到期提醒', exact: true }).boundingBox()
            const save = await mail.getByRole('button', { name: '保存天数', exact: true }).boundingBox()
            expect(title && save).toBeTruthy()
            expect.soft(Math.abs(centerY(title!) - centerY(save!))).toBeLessThanOrEqual(1)
          }
          if (tab.file === 'registration') {
            const form = content.locator('.sys-domain-form')
            const input = await form.getByLabel('邮箱域名白名单').boundingBox()
            const add = await form.getByRole('button', { name: '添加', exact: true }).boundingBox()
            const formBox = await form.boundingBox()
            expect(input && add && formBox).toBeTruthy()
            expect.soft(Math.abs(centerY(input!) - centerY(add!))).toBeLessThanOrEqual(1)
            if (width === 390) {
              expect.soft(Math.abs(input!.x - formBox!.x - 100)).toBeLessThanOrEqual(1)
              expect.soft(Math.abs(add!.x - input!.x - input!.width - 8)).toBeLessThanOrEqual(1)
              expect.soft(Math.abs(add!.x + add!.width - formBox!.x - formBox!.width)).toBeLessThanOrEqual(1)
            }
          }
          if (tab.file === 'distribution') {
            const rows = content.locator('.dom-platform-row')
            await expect(rows.nth(2)).toBeVisible()
            const rowMeasurements = await rows.evaluateAll(items => items.map(item => {
              const center = (element: Element) => {
                const { top, height } = element.getBoundingClientRect()
                return top + height / 2
              }
              const name = item.querySelector('.dom-platform-name')!
              return {
                nameY: center(name),
                identityColumns: Array.from(name.children, part => part.getBoundingClientRect().left),
                actions: Array.from(item.querySelectorAll('.dom-platform-actions > :is(button, label)'), action => ({
                  left: action.getBoundingClientRect().left,
                  centerY: center(action),
                })),
              }
            }))
            for (const row of rowMeasurements) {
              expect(row.actions).toHaveLength(4)
              for (const [index, left] of row.identityColumns.entries()) {
                expect.soft(Math.abs(left - rowMeasurements[0].identityColumns[index])).toBeLessThanOrEqual(1)
                if (width === 390) expect.soft(Math.abs(left - row.identityColumns[0])).toBeLessThanOrEqual(1)
              }
              for (const [index, action] of row.actions.entries()) {
                expect.soft(Math.abs(action.left - rowMeasurements[0].actions[index].left)).toBeLessThanOrEqual(1)
                expect.soft(Math.abs(action.centerY - row.nameY)).toBeLessThanOrEqual(1)
              }
            }
          }

          await expectLeftEdge(content)
          await expectTypography(content)
          expect.soft(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
          if (testInfo.errors.length === errorsBefore) {
            await page.locator('.workspace-content').evaluate(element => { element.scrollTop = 0 })
            await page.screenshot({
              path: join(screenshotDir, `${width}-${tab.file}.png`),
              fullPage: true,
              animations: 'disabled',
              // The admin shell scrolls the workspace independently of the document.
              style: `
                .app-layout.admin-layout,
                .app-layout.admin-layout > .workspace { height: auto; overflow: visible; }
                .app-layout.admin-layout .workspace-content { overflow: visible; }
              `,
            })
          }
        })
      }
    })
  })
}
