import { expect, test, type Page } from '@playwright/test'
import { DEFAULT_SITE_BRAND } from '../../../shared/site-brand'

const user = { id: 'pattern-admin', username: 'pattern-admin', role: 'admin', enabled: true }

test.beforeEach(async ({ page }) => {
  await page.route('**/api/**', route => {
    switch (new URL(route.request().url()).pathname) {
      case '/api/bootstrap': return route.fulfill({ json: { initialized: true, user } })
      case '/api/public/site': return route.fulfill({ json: DEFAULT_SITE_BRAND })
      case '/api/account/profile': return route.fulfill({ json: { user, avatar: { url: '' }, session: null } })
      default: throw new Error(`Unexpected example request: ${route.request().url()}`)
    }
  })
})

async function openExample(page: Page, example: string) {
  await page.goto(`/__examples/patterns/${example}`)
  const content = page.locator('.content-page')
  await expect(content).toBeVisible()
  return content
}

async function expectNoOverflow(page: Page) {
  expect(await page.evaluate(() => ['html', '.workspace-content', '.content-page', '.sp-table-wrap']
    .flatMap(selector => [...document.querySelectorAll(selector)]
      .filter(element => element.scrollWidth > element.clientWidth + 1)
      .map(() => selector)))).toEqual([])
}

test('patterns list keeps old rows during pagination and handles empty, loading and error states', async ({ page }) => {
  await openExample(page, 'list?state=loading')
  await expect(page.getByRole('table')).toHaveAttribute('aria-busy', 'true')
  await expect(page.getByText('正在加载通知规则')).toHaveCount(1)

  await openExample(page, 'list?state=empty')
  await expect(page.getByText('暂无通知规则')).toBeVisible()
  await expect(page.getByRole('button', { name: '下一页' })).toBeDisabled()

  await openExample(page, 'list?state=error')
  await expect(page.getByRole('alert')).toHaveText('加载通知规则失败重试')
  await page.getByRole('button', { name: '重试' }).click()
  const firstRow = page.getByText(/^Weekly-operations/)
  await expect(firstRow).toBeVisible()
  await page.getByRole('searchbox', { name: '搜索规则' }).fill('no match')
  await expect(page.getByText('暂无匹配规则')).toBeVisible()
  await page.getByRole('searchbox', { name: '搜索规则' }).clear()
  await page.getByRole('checkbox', { name: '选择规则' }).check()
  await expect(page.getByRole('toolbar', { name: '批量操作' })).toBeVisible()
  await page.getByRole('button', { name: '清除选择' }).click()
  await expect(page.getByRole('toolbar', { name: '批量操作' })).toHaveCount(0)

  await page.clock.install()
  await page.getByRole('button', { name: '下一页' }).click()
  await expect(firstRow).toBeVisible()
  await expect(page.getByRole('table')).toHaveAttribute('aria-busy', 'true')
  await page.clock.runFor(500)
  await expect(page.getByText('服务状态通知')).toBeVisible()
  await expect(page.getByRole('table')).not.toHaveAttribute('aria-busy')
})

test('patterns settings retains failed drafts and supports keyboard retry', async ({ page }) => {
  await openExample(page, 'settings?state=error')
  await page.clock.install()
  const name = page.getByRole('textbox', { name: '显示名称' })
  const save = page.getByRole('button', { name: '保存设置' })
  await expect(save).toBeDisabled()
  await name.fill('新运维团队')
  await expect(save).toBeEnabled()
  await name.press('Enter')
  await expect(save).toBeDisabled()
  await expect(name).toBeDisabled()
  await expect(page.getByText('正在保存设置')).toBeVisible()
  await page.clock.runFor(500)
  const failure = page.getByRole('alert', { name: '' }).filter({ hasText: '保存失败' })
  await expect(failure).toBeVisible()
  await expect(failure.locator('..')).toBeFocused()
  await expect(name).toHaveValue('新运维团队')
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: '重试保存' })).toBeFocused()
  await page.keyboard.press('Enter')
  await page.clock.runFor(500)
  await expect(page.getByText('设置已保存')).toBeVisible()
  await expect(save).toBeDisabled()
})

test('patterns settings distinguishes read-only permission from a recoverable conflict', async ({ page }) => {
  await openExample(page, 'settings?state=readonly')
  await expect(page.getByText('你只有查看权限')).toBeVisible()
  await expect(page.getByRole('textbox', { name: '显示名称' })).toHaveAttribute('readonly', '')
  await expect(page.getByRole('button', { name: '保存设置' })).toBeDisabled()
  await openExample(page, 'settings?state=conflict')
  const address = page.getByRole('textbox', { name: '收件地址' })
  await address.fill('draft@example.test')
  await page.getByRole('button', { name: '保存设置' }).click()
  await expect(page.getByText(/其他人已更新设置/)).toBeVisible()
  await expect(address).toHaveValue('draft@example.test')
  await expect(page.getByRole('button', { name: '保存设置' })).toBeDisabled()
  await page.getByRole('button', { name: '保留草稿并继续编辑' }).click()
  await expect(address).toBeFocused()
  await expect(page.getByRole('button', { name: '保存设置' })).toBeEnabled()
})

test('patterns detail shows expired status and handles confirmation and focus restoration', async ({ page }) => {
  await openExample(page, 'detail?state=expired')
  await expect(page.getByText('暂无属性')).toBeVisible()
  await expect(page.getByText('已过期')).toBeVisible()
  await expect(page.getByRole('button', { name: '撤销规则' })).toBeDisabled()
  await page.getByRole('link', { name: '返回通知规则' }).click()
  await expect(page).toHaveURL(/\/list$/)

  await openExample(page, 'detail')
  const trigger = page.getByRole('button', { name: '撤销规则' })
  await trigger.focus()
  await trigger.press('Enter')
  const dialog = page.getByRole('dialog', { name: '撤销通知规则' })
  await expect(dialog.getByRole('button', { name: '取消' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(trigger).toBeFocused()
  await trigger.click()
  await dialog.getByRole('button', { name: '确认撤销' }).click()
  await expect(dialog).toBeHidden()
  await expect(trigger).toBeFocused()
  await expect(page.getByText('已撤销')).toBeVisible()
})

for (const width of [320, 767, 768, 1440]) {
  test(`patterns fit the actual workspace and keep actions reachable at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await openExample(page, 'list')
    const trigger = page.getByRole('button', { name: '打开导航' })
    if (width < 768) await expect(trigger).toBeVisible()
    else await expect(trigger).toHaveCount(0)
    await expectNoOverflow(page)
    await page.getByRole('button', { name: '创建通知规则' }).click()
    await expect(page.getByText('已创建通知规则')).toBeVisible()
    await page.getByRole('button', { name: '更多操作' }).click()
    await page.getByRole('button', { name: '查看规则' }).click()
    await expect(page.getByText('已查看通知规则')).toBeVisible()
    await page.getByRole('button', { name: '下一页' }).click()
    await expect(page.getByText('服务状态通知')).toBeVisible()

    await openExample(page, 'settings')
    await expectNoOverflow(page)
    await page.getByRole('textbox', { name: '显示名称' }).fill('新团队')
    await page.getByRole('button', { name: '保存设置' }).click()
    await expect(page.getByText('设置已保存')).toBeVisible()

    await openExample(page, 'detail')
    await expectNoOverflow(page)
    const title = page.getByRole('heading', { level: 1, name: /^Weekly-operations/ })
    await expect(title).toHaveCSS('white-space', 'nowrap')
    if (width === 320) {
      await expect(title).toHaveCSS('text-overflow', 'ellipsis')
      expect(await title.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true)
    }
    await page.getByRole('button', { name: '撤销规则' }).click()
    await page.getByRole('button', { name: '确认撤销' }).click()
    await expect(page.getByText('已撤销')).toBeVisible()
  })
}
