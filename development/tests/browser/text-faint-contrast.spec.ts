import { expect, test } from '@playwright/test'
import { contrast } from '../../scripts/skin-phase6-contrast.mjs'

test('dark faint text meets WCAG AA contrast on the canvas', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('subpanel.theme', 'dark')
    localStorage.setItem('subpanel:layout:guest:theme', 'dark')
  })
  await page.goto('/')

  const root = page.locator('html')
  await expect(root).toHaveAttribute('data-theme', 'dark')
  const { foreground, background } = await root.evaluate(element => {
    const styles = getComputedStyle(element)
    return {
      foreground: styles.getPropertyValue('--color-text-faint').trim(),
      background: styles.getPropertyValue('--color-canvas').trim(),
    }
  })

  expect(foreground).toMatch(/^#[0-9a-f]{6}$/i)
  expect(background).toMatch(/^#[0-9a-f]{6}$/i)
  expect(contrast(foreground, background)).toBeGreaterThanOrEqual(4.5)
})
