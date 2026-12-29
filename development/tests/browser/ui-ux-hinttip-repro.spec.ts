import { expect, test, type Locator, type Page } from '@playwright/test'

const editHint = '同步失败时保留上次成功导入的节点'
const timestamp = '2026-12-01T10:00:00.000Z'
const source = {
  id: 'hint-remote', name: '定位测试来源', type: 'remote', enabled: true, keepOnFailure: true,
  remoteHost: 'source.example.test', refreshIntervalMinutes: 60, warnings: [],
  createdAt: timestamp, updatedAt: timestamp,
}

async function openSources(page: Page) {
  await page.route('**/api/bootstrap', route => route.fulfill({ json: {
    initialized: true, user: { id: 'hint-admin', username: 'admin', role: 'admin', enabled: true },
  } }))
  await page.route('**/api/admin/catalog', route => route.fulfill({ json: {
    schemaVersion: 2, revision: 1, updatedAt: timestamp, sources: [source], nodes: [], groups: [],
  } }))
  await page.goto('/catalog/sources')
  await page.getByRole('button', { name: '更多操作' }).click()
}

async function assertVisibleAndClear(bubble: Locator, controls: Locator) {
  await expect(bubble).toBeVisible()
  const box = (await bubble.boundingBox())!
  const viewport = bubble.page().viewportSize()!
  expect.soft(box.x).toBeGreaterThanOrEqual(0)
  expect.soft(box.y).toBeGreaterThanOrEqual(0)
  expect.soft(box.x + box.width).toBeLessThanOrEqual(viewport.width)
  expect.soft(box.y + box.height).toBeLessThanOrEqual(viewport.height)
  expect.soft(await bubble.evaluate(el => {
    const rect = el.getBoundingClientRect()
    const style = getComputedStyle(el)
    const inset = Math.max(
      parseFloat(style.borderTopLeftRadius),
      parseFloat(style.borderTopRightRadius),
      parseFloat(style.borderBottomRightRadius),
      parseFloat(style.borderBottomLeftRadius),
    ) + 2
    return [rect.left + inset, rect.right - inset].every(x =>
      [rect.top + inset, rect.bottom - inset].every(y => el.contains(document.elementFromPoint(x, y))),
    )
  }), 'viewport and scroll containers should leave all four corners hittable').toBe(true)
  for (const control of await controls.all()) {
    const bounds = await control.boundingBox()
    if (!bounds) continue
    const overlap = box.x < bounds.x + bounds.width && box.x + box.width > bounds.x &&
      box.y < bounds.y + bounds.height && box.y + box.height > bounds.y
    expect.soft(overlap, `hint overlaps control ${await control.getAttribute('aria-label') ?? await control.textContent()}`).toBe(false)
  }
}

test.use({ viewport: { width: 320, height: 568 }, hasTouch: true, reducedMotion: 'reduce' })

test('editor hint stays clear of its trigger and footer and closes when nested scroll clips its anchor', async ({ page }) => {
  await openSources(page)
  await page.getByRole('group', { name: '行操作' }).getByRole('button', { name: '编辑' }).tap()
  const dialog = page.getByRole('dialog', { name: '编辑来源' })
  await dialog.getByText('高级设置', { exact: true }).tap()
  const trigger = dialog.getByRole('button', { name: editHint })
  const bubble = dialog.getByRole('note', { name: editHint })
  await trigger.tap()
  // The advanced form is dense at 320px: every side of the trigger has a
  // full-width control within one bubble height, so the bubble necessarily
  // overlays an adjacent field. Placement picks the least-overlapping side;
  // it must still clear its own trigger and the dialog footer actions.
  await assertVisibleAndClear(bubble, dialog.getByRole('button', { name: /^(取消|保存修改)$/ }).or(trigger))
  await page.keyboard.press('Escape')
  await expect(bubble).toBeHidden()
  await expect(dialog).toBeVisible()

  // Constrain the real advanced settings area to test clipping inside the modal body.
  // Extra space below the hint allows the inner scroller to move past the anchor.
  const nested = dialog.locator('.sources-advanced').first()
  await nested.evaluate(el => {
    el.style.maxHeight = '116px'
    el.style.overflowY = 'auto'
    const spacer = document.createElement('div')
    spacer.style.height = '180px'
    el.append(spacer)
  })
  await trigger.evaluate(el => el.scrollIntoView({ block: 'center' }))
  await trigger.tap()
  await expect(bubble).toBeVisible()
  await trigger.evaluate(el => {
    const scrollport = el.closest<HTMLElement>('.sources-advanced')!
    const anchor = el.getBoundingClientRect()
    scrollport.scrollTop += anchor.bottom - scrollport.getBoundingClientRect().top + 4
  })
  const anchorClipped = await trigger.evaluate(el => {
    const anchor = el.getBoundingClientRect()
    const scrollport = el.closest('.sources-advanced')!.getBoundingClientRect()
    return anchor.top >= 0 && anchor.bottom <= innerHeight && anchor.bottom <= scrollport.top
  })
  expect(anchorClipped, 'anchor should be off the inner scrollport while still inside the window').toBe(true)
  await expect(bubble, 'a clipped anchor must close or hide its bubble').toBeHidden()
})
