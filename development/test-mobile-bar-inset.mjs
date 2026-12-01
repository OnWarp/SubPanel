import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'

const baseURL = process.env.MOBILE_BAR_BASE_URL ?? 'http://127.0.0.1:4182'
const output = 'development/screenshots/mobile-bar-inset'
const key = 'subpanel:mobile-bar'
const browser = await chromium.launch({ headless: true })
const page = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' })
const role = 'user'
await page.route('**/api/**', route => {
  const user = { id: role, username: role, role, enabled: true, email: null, emailVerifiedAt: null }
  const fixtures = {
    '/api/bootstrap': { initialized: true, user },
    '/api/account/profile': { user, emailBound: false, avatar: { url: '/logo.png' }, session: null },
    '/api/user/navigation': { schemaVersion: 1, revision: 0, items: ['home', 'subscriptions', 'nodes', 'me'] },
    '/api/user/subscription': {
      source: 'plans', status: 'none', expiresAt: null, lastExpiredAt: null, latestExpiresAt: null,
      nextExpiryAt: null, expiringSoonCount: 0, permanent: false, subscriptionUrl: null,
      supportedFormats: [], importPlatforms: [], shareEnabled: false, hasAvailableNodes: false, nodeCount: 0, packages: [],
    },
    '/api/notices': { notices: [], total: 0 },
    '/api/apps': { downloadsEnabled: true, apps: [] },
  }
  const path = new URL(route.request().url()).pathname
  return route.fulfill({ status: path in fixtures ? 200 : 404, json: fixtures[path] ?? {} })
})

const shell = page.locator('.app-layout')
const panel = page.locator('.workspace')
const main = page.getByRole('main')
const dock = page.locator('.nav-dock')
const group = page.getByRole('group', { name: '底栏样式' })
const option = style => group.getByRole('button', { name: style === 'inset' ? '内嵌' : '悬浮' })

async function choose(style) {
  await option(style).focus()
  await page.keyboard.press('Enter')
  await expect(option(style)).toBeFocused()
  await expect(option(style)).toHaveAttribute('aria-pressed', 'true')
  await expect(shell).toHaveAttribute('data-mobile-bar', style)
  assert.equal(await page.evaluate(key => localStorage.getItem(key), key), style)
}

async function seedPreference(key, value) {
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [key, value])
}

function panelEdges(el) {
  const { top, left, right } = el.getBoundingClientRect()
  const css = getComputedStyle(el)
  return {
    top, left, right,
    marginTop: css.marginTop,
    marginLeft: css.marginLeft,
    marginRight: css.marginRight,
    topLeftRadius: css.borderTopLeftRadius,
    topRightRadius: css.borderTopRightRadius,
  }
}

async function verifyDock(style, entries, active, floatingPanel, safeBottom = 0) {
  await expect(dock.getByRole('link')).toHaveText(entries)
  await expect(dock.locator('[aria-current]')).toHaveText(active)
  await expect(dock.locator('[aria-current]')).toHaveCSS('background-color', 'rgb(94, 106, 210)')
  const [bar, workspace] = await Promise.all([dock.boundingBox(), panel.boundingBox()])
  const { width, height } = page.viewportSize()
  const sheetRadius = (await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--radius-sheet'))).trim()
  assert(await dock.evaluate(el =>
    el.parentElement.matches('.app-layout') && el.previousElementSibling.matches('.workspace'),
  ), 'The dock and workspace must be direct siblings in the app shell')
  assert.equal(bar.height, 68 + (style === 'inset' ? safeBottom : 0))
  if (style === 'inset') {
    assert.deepEqual(await panel.evaluate(panelEdges), {
      top: 0, left: 0, right: width,
      marginTop: '0px', marginLeft: '0px', marginRight: '0px',
      topLeftRadius: '0px', topRightRadius: '0px',
    })
    await expect(panel).toHaveCSS('border-bottom-left-radius', sheetRadius)
    await expect(panel).toHaveCSS('border-bottom-right-radius', sheetRadius)
    assert.equal(bar.y + bar.height, height)
    assert(parseFloat(sheetRadius) > 0, 'Inset panel bottom corners must have a positive radius')
    const gap = bar.y - (workspace.y + workspace.height)
    assert(gap > 0, 'The inset panel must end above the dock')
    assert.equal(gap, parseFloat(floatingPanel.marginLeft), 'The bottom gap must match the baseline')
    await expect(panel).toHaveCSS('margin-bottom', floatingPanel.marginLeft)
    const content = await main.boundingBox()
    assert.equal(content.y + content.height, workspace.y + workspace.height - 1)
    await expect(dock).toHaveCSS('padding-bottom', `${6 + safeBottom}px`)
    await expect(dock).toHaveCSS('border-top-width', '0px')
    await expect(dock).toHaveCSS('border-left-width', '0px')
    await expect(dock).toHaveCSS('border-top-left-radius', '0px')
    await expect(dock).toHaveCSS('border-top-right-radius', '0px')
    await expect(dock).toHaveCSS('border-bottom-left-radius', sheetRadius)
    await expect(dock).toHaveCSS('border-bottom-right-radius', sheetRadius)
    await expect(dock).toHaveCSS('background-color', await page.locator('body').evaluate(el => getComputedStyle(el).backgroundColor))
    await expect(dock).toHaveCSS('box-shadow', 'none')
    assert.deepEqual(await dock.evaluate(el =>
      ['::before', '::after'].map(pseudo => getComputedStyle(el, pseudo).content),
    ), ['none', 'none'])
    assert.equal(await dock.locator(':scope > :not(a)').count(), 0)
  } else {
    assert.deepEqual(await panel.evaluate(panelEdges), floatingPanel)
    await expect(panel).toHaveCSS('border-bottom-left-radius', floatingPanel.topLeftRadius)
    await expect(panel).toHaveCSS('border-bottom-right-radius', floatingPanel.topLeftRadius)
    assert.equal(bar.x, 19)
    assert.equal(bar.width, width - 38)
    assert.equal(bar.y + bar.height, height - 9 - safeBottom)
    assert.deepEqual(workspace, { x: 8, y: 8, width: width - 16, height: height - 16 })
    await expect(dock).toHaveCSS('position', 'fixed')
    await expect(dock).toHaveCSS('border-radius', '999px')
    await expect(dock).toHaveCSS('box-shadow', 'rgba(0, 0, 0, 0.12) 0px 8px 24px 0px, rgba(0, 0, 0, 0.06) 0px 2px 6px 0px')
    await expect(dock).toHaveCSS('backdrop-filter', 'blur(18px)')
  }
}

try {
  await mkdir(output, { recursive: true })
  const settings = '/me/display'
  const entries = ['首页', '订阅', '节点', '我的']
  await page.goto(settings)
  await expect(shell).toHaveAttribute('data-mobile-bar', 'floating')
  assert.equal(await page.evaluate(key => localStorage.getItem(key), key), null)

  let floatingPanel
  for (const style of ['floating', 'inset']) {
    await page.goto(settings)
    assert.match(await option(style).evaluate(el => getComputedStyle(el).transitionDuration), /^0(m?s)?$/)
    await choose(style)
    if (style === 'floating') floatingPanel = await panel.evaluate(panelEdges)
    await verifyDock(style, entries, '我的', floatingPanel)
    await shell.evaluate(el => el.style.setProperty('--mobile-bar-safe-bottom', '34px'))
    await verifyDock(style, entries, '我的', floatingPanel, 34)
    await shell.evaluate(el => el.style.removeProperty('--mobile-bar-safe-bottom'))
    if (style === 'inset') {
      const topbar = panel.locator('.workspace-topbar')
      const topbarHeight = (await topbar.boundingBox()).height
      await shell.evaluate(el => el.style.setProperty('--mobile-bar-safe-top', '47px'))
      await expect(topbar).toHaveCSS('padding-top', '47px')
      assert.equal((await topbar.boundingBox()).height, topbarHeight + 47)
      // The title block wraps to two lines at 390px and is centred, so its top
      // sits 6px inside the safe-top padding; the interactive theme control is
      // the element that must clear the inset.
      assert((await topbar.locator('.theme-control').boundingBox()).y >= 47)
      await verifyDock(style, entries, '我的', floatingPanel)
    }
    await dock.getByRole('link', { name: '首页' }).click()
    await expect(page).toHaveURL(/\/home$/)
    await page.reload()
    await expect(shell).toHaveAttribute('data-mobile-bar', style)
    await expect(page.getByText('未开通', { exact: true })).toBeVisible()

    for (const theme of ['light', 'dark']) {
      await seedPreference('subpanel.theme', theme)
      await page.reload()
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      await verifyDock(style, entries, '首页', floatingPanel)
      if (style === 'inset') {
        await page.screenshot({ path: join(output, `user-390-inset-${theme}.png`), animations: 'disabled' })
      }
    }
  }

  await page.setViewportSize({ width: 767, height: 844 })
  await page.goto(settings)
  await expect(shell).toHaveAttribute('data-mobile-bar', 'inset')
  await verifyDock('inset', entries, '我的', floatingPanel)
  await seedPreference(key, 'floating')
  await page.reload()
  await expect(shell).toHaveAttribute('data-mobile-bar', 'floating')
  await expect(dock).toBeVisible()

  for (const width of [768, 1440]) {
    await page.setViewportSize({ width, height: 844 })
    for (const style of ['floating', 'inset']) {
      await seedPreference(key, style)
      await page.goto(settings)
      await expect(shell).toHaveAttribute('data-mobile-bar', style)
      await expect(group).toBeVisible()
      await expect(dock).toBeHidden()
    }
  }

  await seedPreference(key, 'unknown')
  await page.reload()
  await expect(shell).toHaveAttribute('data-mobile-bar', 'floating')
  console.log('User mobile bar persistence, geometry, focus, safe area, desktop visibility and screenshots passed')
} finally {
  await browser.close()
}
