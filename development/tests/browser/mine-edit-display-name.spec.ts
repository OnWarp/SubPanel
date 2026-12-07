import { expect, test } from '@playwright/test'
import type { PlanOverview } from '../../../src/features/plans/my-plan-model'

const user = {
  id: 'mine-edit-fixture', username: 'wuyang', display_name: '显示名称示例',
  role: 'user', enabled: true, email: null, last_login_at: '2026-12-03T08:00:00Z',
}
const overview: PlanOverview = {
  user: { ...user, avatarUrl: null },
  plans: {
    total: 0, active: 0, expired: 0, pending: 0, disabled: 0, accessStatus: 'none',
    validUntil: null, hasPermanentActivePlan: false, nextExpiryAt: null, expiringSoonCount: 0, lastExpiredAt: null,
  },
  nodeCount: 0,
  serverTime: '2026-12-03T08:00:00Z',
}

const screenshots = 'development/screenshots/mine-edit-display-name'
const phase = process.env.MINE_EDIT_SCREENSHOT_PHASE === 'before' ? 'before' : 'after'

for (const [width, height] of [[390, 844], [1440, 900]]) {
  test.describe(`display name editor at ${width}px`, () => {
    test.use({ viewport: { width, height }, isMobile: width === 390, hasTouch: width === 390, reducedMotion: 'reduce' })

    test('keeps the field and focus ring inside the dialog and returns without a loading state', async ({ page }, testInfo) => {
      let documents = 0
      let profileRequests = 0
      let overviewRequests = 0
      const resumedProfile = Promise.withResolvers<string>()
      let returning = false
      page.on('request', request => {
        if (request.resourceType() === 'document' && request.frame() === page.mainFrame()) documents++
      })
      await page.route('**/api/bootstrap', route => route.fulfill({ json: { initialized: true, user } }))
      await page.route('**/api/me/overview', route => {
        overviewRequests++
        return route.fulfill({ json: overview })
      })
      await page.route('**/api/account/profile', async route => {
        profileRequests++
        const display_name = returning ? await resumedProfile.promise : user.display_name
        await route.fulfill({ json: { user: { ...user, display_name }, avatar: { url: '' }, emailBound: false, session: null } })
      })

      await page.goto('/me')
      const trigger = page.getByRole('button', { name: '编辑显示名称', exact: true })
      await expect(trigger).toBeVisible()
      await expect.soft(trigger).toHaveText('')
      await expect.soft(trigger.locator('svg')).toHaveCount(1)
      await expect.soft(trigger.locator('..')).toContainText(user.display_name)
      const initialProfile = await page.getByRole('region', { name: '账户信息' }).elementHandle()
      const beforeClose = { documents, profileRequests, overviewRequests }

      await trigger.click()
      const dialog = page.getByRole('dialog', { name: '编辑显示名称' })
      const input = dialog.getByRole('textbox', { name: '显示名称' })
      await expect(input).toBeFocused()
      await expect(input).toHaveValue(user.display_name)
      const geometry = await input.evaluate(field => {
        const panel = field.closest('.sp-dialog-panel')!
        const body = field.closest('.sp-dialog-body')!
        const label = (field as HTMLInputElement).labels![0]
        const heading = document.querySelector('#mine-directory-title')!
        const fieldBounds = field.getBoundingClientRect()
        const panelBounds = panel.getBoundingClientRect()
        const bodyBounds = body.getBoundingClientRect()
        const css = getComputedStyle(field)
        const bodyCss = getComputedStyle(body)
        const focusExtent = parseFloat(css.outlineWidth) + parseFloat(css.outlineOffset)
        return {
          input: fieldBounds.toJSON(), label: label.getBoundingClientRect().toJSON(),
          body: bodyBounds.toJSON(), panel: panelBounds.toJSON(), heading: heading.getBoundingClientRect().toJSON(),
          paddingLeft: parseFloat(bodyCss.paddingLeft), paddingRight: parseFloat(bodyCss.paddingRight),
          inputRadius: css.borderRadius, panelRadius: getComputedStyle(panel).borderRadius,
          bodyScrollWidth: body.scrollWidth, bodyClientWidth: body.clientWidth, focusExtent,
        }
      })
      await testInfo.attach('computed geometry', { body: JSON.stringify(geometry, null, 2), contentType: 'application/json' })
      await page.screenshot({ path: `${screenshots}/${width}-${phase}-dialog.png`, animations: 'disabled' })
      expect.soft(geometry.label.bottom).toBeLessThan(geometry.input.top)
      expect.soft(geometry.input.left).toBeGreaterThanOrEqual(geometry.body.left + geometry.paddingLeft - 1)
      expect.soft(geometry.input.right).toBeLessThanOrEqual(geometry.body.right - geometry.paddingRight + 1)
      expect.soft(geometry.bodyScrollWidth).toBe(geometry.bodyClientWidth)
      expect.soft(geometry.focusExtent).toBeGreaterThan(0)
      expect.soft(geometry.input.left - geometry.focusExtent).toBeGreaterThan(geometry.body.left)
      expect.soft(geometry.input.right + geometry.focusExtent).toBeLessThan(geometry.body.right)
      expect.soft(geometry.input.top - geometry.focusExtent).toBeGreaterThanOrEqual(geometry.body.top)
      expect.soft(geometry.input.bottom + geometry.focusExtent).toBeLessThanOrEqual(geometry.body.bottom)
      expect.soft(geometry.inputRadius).toBe('10px')
      expect.soft(geometry.panelRadius).toBe(width === 390 ? '10px 10px 0px 0px' : '10px')
      if (width === 390) expect.soft(geometry.panel.bottom).toBeLessThanOrEqual(geometry.heading.top)

      await dialog.getByRole('button', { name: '关闭', exact: true }).click()
      await expect(dialog).toBeHidden()
      await expect(trigger).toBeFocused()
      expect(await initialProfile!.evaluate(element => element.isConnected)).toBe(true)
      expect({ documents, profileRequests, overviewRequests }).toEqual(beforeClose)

      await page.getByRole('link', { name: '通知偏好', exact: true }).click()
      await expect(page).toHaveURL('/me/notifications')
      await expect.poll(() => initialProfile!.evaluate(element => element.isConnected), { timeout: 5000 }).toBe(false)
      returning = true
      const revalidation = page.waitForRequest('**/api/account/profile')
      try {
        await page.locator('.upd-mine-back').click()
        await expect(page).toHaveURL('/me')
        await revalidation
        expect(documents).toBe(beforeClose.documents)
        await expect(page.locator('.upd-mine-skeleton')).toHaveCount(0)
        await expect.soft(trigger).toBeVisible({ timeout: 1500 })
        await expect(page.getByText(user.display_name, { exact: true })).toBeVisible()
      } finally {
        resumedProfile.resolve('已更新的显示名称')
        await testInfo.attach('return navigation and requests', {
          body: JSON.stringify({ beforeClose, afterReturn: { documents, profileRequests, overviewRequests } }, null, 2),
          contentType: 'application/json',
        })
      }
      await expect(page.getByText('已更新的显示名称', { exact: true })).toBeVisible()
      expect(documents).toBe(1)
    })
  })
}
