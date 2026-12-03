import { expect, test } from '@playwright/test'

// SubPanel 换肤 Phase 6 截图：访客 `/` 在 390/1440 × 亮/暗下的渲染。
// - 无已存偏好：记录新默认（暗色系统不再跟随暗色，统一亮色）。本 spec 不断言
//   默认主题值，只截图并打印实际 data-theme，供改前/改后对照。
// - 显式深色偏好：断言 data-theme=dark，证明暖暗 token 仍可用。
// 输出目录由 SKIN6_SHOT_DIR 控制，默认 development/screenshots/skin-phase6/
// （改前在 HEAD 工作树里以 SKIN6_SHOT_DIR=development/screenshots/skin-phase6-before 跑）。
const shotDir = process.env.SKIN6_SHOT_DIR || 'development/screenshots/skin-phase6'

for (const width of [390, 1440]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`guest / at ${width}px, ${colorScheme} OS, no saved preference`, async ({ page }) => {
      test.setTimeout(60_000)
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
      await page.emulateMedia({ colorScheme })
      await page.goto('/')
      await expect(page.getByRole('button', { name: '主题' })).toBeVisible()
      const theme = await page.locator('html').getAttribute('data-theme')
      console.log(`[skin-phase6] ${width}px ${colorScheme} no-pref data-theme=${theme}`)
      await page.screenshot({ path: `${shotDir}/guest-${width}-${colorScheme}-nopref.png` })
    })

    test(`guest / at ${width}px, ${colorScheme} OS, explicit dark preference`, async ({ page }) => {
      test.setTimeout(60_000)
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
      await page.emulateMedia({ colorScheme })
      await page.addInitScript(() => {
        localStorage.setItem('subpanel.theme', 'dark')
        localStorage.setItem('subpanel:layout:guest:theme', 'dark')
      })
      await page.goto('/')
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
      await page.screenshot({ path: `${shotDir}/guest-${width}-${colorScheme}-dark.png` })
    })
  }
}
