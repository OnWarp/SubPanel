import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'

const shotDir = process.env.SUBPANEL_AUTH_LAYOUT_SHOTS

async function screenshot(page: Page, name: string) {
  if (shotDir) await page.screenshot({ path: join(shotDir, name + '.png'), animations: 'disabled', fullPage: true })
}

async function bounds(target: Locator) {
  return target.evaluate(element => {
    const { x, y, width, height } = element.getBoundingClientRect()
    return { x, y, width, height }
  })
}

async function verifyPositions(targets: Locator[], action: () => Promise<unknown>) {
  const before = await Promise.all(targets.map(bounds))
  await action()
  const after = await Promise.all(targets.map(bounds))
  const maximumDrift = Math.max(...before.flatMap((box, index) =>
    (['x', 'y', 'width', 'height'] as const).map(axis => Math.abs(box[axis] - after[index][axis]))))
  expect(maximumDrift).toBeLessThanOrEqual(1)
  return maximumDrift
}

function contrast(first: string, second: string) {
  const luminance = (rgb: string) => {
    const [r, g, b] = rgb.match(/[\d.]+/gu)!.map(component => Number(component) / 255)
      .map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
    return r * 0.2126 + g * 0.7152 + b * 0.0722
  }
  const [low, high] = [luminance(first), luminance(second)].sort((a, b) => a - b)
  return (high + 0.05) / (low + 0.05)
}

test.beforeEach(async ({ page }) => {
  await page.route('**/api/bootstrap', route => route.fulfill({ json: { initialized: true, user: null, mailConfigured: true } }))
  await page.route('**/api/register/config', route => route.fulfill({ json: { mode: 'open' } }))
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' })
  await page.addInitScript(() => {
    localStorage.setItem('subpanel:layout:guest:theme', 'system')
    localStorage.setItem('subpanel.theme', 'system')
  })
  await page.setViewportSize({ width: 390, height: 844 })
})

for (const theme of ['dark', 'light'] as const) {
  test(`mobile login stays in place during validation and feedback in ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme })
    let requests = 0
    let serviceDown = false
    await page.route('**/api/login', route => {
      requests++
      return route.fulfill({
        status: serviceDown ? 503 : 401,
        json: { error: serviceDown ? { code: 'UNAVAILABLE', message: '服务暂不可用' }
          : { code: 'INVALID_CREDENTIALS', message: '用户名或密码错误' } },
      })
    })
    await page.goto('/login')
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    const username = page.getByLabel('用户名', { exact: true })
    const password = page.getByLabel('密码', { exact: true })
    const submit = page.getByRole('button', { name: '登录', exact: true })
    const register = page.getByRole('link', { name: '注册' })
    const forgot = page.getByRole('button', { name: '忘记密码' })
    const eye = page.getByRole('button', { name: '显示密码' })
    await expect(register).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    await expect(submit.locator('..')).toHaveAttribute('novalidate', '')
    await expect(password).toHaveCSS('font-size', '16px')
    const [field, label, toggle] = await Promise.all([
      bounds(password), bounds(page.locator('label[for=login-password]')), bounds(eye),
    ])
    expect(label.x).toBe(field.x)
    expect(label.y + label.height).toBeLessThanOrEqual(field.y)
    expect((await bounds(username)).width).toBe(field.width)
    expect(toggle.width).toBeGreaterThanOrEqual(44)
    expect(toggle.height).toBeGreaterThanOrEqual(44)
    expect(toggle.x + toggle.width).toBeLessThanOrEqual(field.x + field.width)
    expect(toggle.y + toggle.height).toBeLessThanOrEqual(field.y + field.height)
    expect((await bounds(register)).y).toBe((await bounds(forgot)).y)
    const colors = await submit.evaluate(button => ({
      canvas: getComputedStyle(document.documentElement).backgroundColor,
      background: getComputedStyle(button).backgroundColor,
      text: getComputedStyle(button).color,
    }))
    const ratios = [contrast(colors.background, colors.canvas), contrast(colors.text, colors.background)]
    for (const ratio of ratios) expect(ratio).toBeGreaterThanOrEqual(4.5)
    await screenshot(page, `login-390-${theme}`)

    const tracked = [username, password, submit, register, forgot]
    const validation = await verifyPositions(tracked, async () => {
      await submit.click()
      await expect(username).toHaveAttribute('aria-invalid', 'true')
      await expect(password).toHaveAccessibleDescription('请填写此项')
      await expect(username).toBeFocused()
    })
    expect(requests).toBe(0)
    await screenshot(page, `login-390-${theme}-validation`)
    await username.fill('fixture')
    await password.fill('fixture password')
    const credentials = await verifyPositions(tracked, async () => {
      await submit.click()
      await expect(password).toHaveAccessibleDescription('用户名或密码错误')
    })
    serviceDown = true
    const toast = await verifyPositions(tracked, async () => {
      await submit.click()
      await expect(page.locator('.sp-toast-error')).toHaveText('服务暂不可用')
    })
    console.log(`[${theme}] ${JSON.stringify(colors)} contrast=${ratios.map(ratio => ratio.toFixed(2))} validation/credentials/toast drift=${validation}/${credentials}/${toast}px`)
  })
}

test('centers the 420px panel at tablet and desktop widths', async ({ page }) => {
  for (const width of [768, 1280, 1920]) {
    await page.setViewportSize({ width, height: width === 768 ? 1024 : 900 })
    await page.goto('/login')
    await expect(page.getByRole('link', { name: '注册' })).toBeVisible()
    const panel = await bounds(page.locator('.auth-panel'))
    expect(panel.width).toBe(420)
    expect(panel.x).toBe((width - 420) / 2)
    await screenshot(page, `login-${width}-dark`)
  }
})

test('register validates without moving fields, then shows send-code feedback in a toast', async ({ page }) => {
  await page.route('**/api/register/send-code', route => route.fulfill({ json: { ok: true } }))
  await page.goto('/register')
  const email = page.getByLabel('邮箱')
  const username = page.getByLabel('用户名')
  const submit = page.getByRole('button', { name: '注册', exact: true })
  const login = page.getByRole('link', { name: '直接登录' })
  const send = page.locator('.auth-send-code')
  await expect(submit).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  await screenshot(page, 'register-390-dark')
  const tracked = [username, email, submit, login, send]
  const validation = await verifyPositions(tracked, async () => {
    await submit.evaluate(button => button.click())
    await expect(email).toHaveAccessibleDescription('请填写此项')
  })
  await email.fill('fixture@example.com')
  const toast = await verifyPositions(tracked, async () => {
    await send.click()
    await expect(page.locator('.sp-toast-note')).toHaveText('验证码已发送')
    await expect(send).toHaveText(/秒后可重新发送/u)
  })
  console.log(`[register] validation/toast drift=${validation}/${toast}px`)
})

test('recovery validates in place, closes on reset and focuses the login input', async ({ page }) => {
  await page.route('**/api/password/*', route => route.fulfill({ json: { ok: true } }))
  await page.goto('/login')
  await page.getByRole('button', { name: '忘记密码' }).click()
  const dialog = page.getByRole('dialog', { name: '找回密码' })
  const email = dialog.getByLabel('已绑定邮箱')
  const send = dialog.getByRole('button', { name: '发送验证码' })
  await expect(email).toBeFocused()
  await screenshot(page, 'recovery-390-dark')
  const emailDrift = await verifyPositions([email, send], async () => {
    await send.click()
    await expect(email).toHaveAccessibleDescription('请填写此项')
  })
  await email.fill('fixture@example.com')
  await send.click()
  const code = dialog.getByLabel('验证码')
  const password = dialog.getByLabel('新密码（至少 12 字符）')
  const reset = dialog.getByRole('button', { name: '重置密码' })
  await expect(code).toBeFocused()
  const codeDrift = await verifyPositions([code, password, reset], async () => {
    await reset.click()
    await expect(password).toHaveAccessibleDescription('请填写此项')
  })
  await code.fill('123456')
  await password.fill('fixture password')
  await reset.click()
  await expect(dialog).toBeHidden()
  await expect(page.getByLabel('用户名')).toBeFocused()
  await expect(page.locator('.sp-toast-note').filter({ hasText: '密码已重置' })).toBeVisible()
  console.log(`[recovery] email/code validation drift=${emailDrift}/${codeDrift}px`)
})

test('first-run setup remains scrollable in a short mobile viewport', async ({ page }) => {
  await page.route('**/api/bootstrap', route => route.fulfill({ json: { initialized: false } }))
  await page.goto('/setup')
  const submit = page.getByRole('button', { name: '创建', exact: true })
  const username = page.getByLabel('管理员用户名')
  await expect(submit).toBeVisible()
  await screenshot(page, 'setup-390-dark')
  const drift = await verifyPositions([username, page.getByLabel('管理员密码'), submit], async () => {
    await submit.click()
    await expect(username).toHaveAccessibleDescription('请填写此项')
  })
  await page.setViewportSize({ width: 390, height: 360 })
  await submit.scrollIntoViewIfNeeded()
  await expect(submit).toBeInViewport()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  console.log(`[setup] validation drift=${drift}px`)
})

test('uses readable primary buttons on every public surface in both themes', async ({ page }) => {
  for (const theme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme: theme })
    await page.goto('/register')
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    const registration = page.getByRole('button', { name: '注册', exact: true })
    await verifyContrast(registration, '.auth-page', 'register', theme)
    await page.goto('/login')
    await page.getByRole('button', { name: '忘记密码' }).click()
    await verifyContrast(page.getByRole('button', { name: '发送验证码' }), '.sp-dialog-panel', 'recovery', theme)
    const setupRoute = '**/api/bootstrap'
    await page.route(setupRoute, route => route.fulfill({ json: { initialized: false } }))
    await page.goto('/setup')
    await verifyContrast(page.getByRole('button', { name: '创建', exact: true }), '.auth-page', 'setup', theme)
    await page.unroute(setupRoute)
    await page.route(setupRoute, route => route.fulfill({ json: { initialized: true, user: null, mailConfigured: true } }))
  }
})

async function verifyContrast(button: Locator, surface: string, name: string, theme: string) {
  const colors = await button.evaluate((element, selector) => {
    const surface = getComputedStyle(element.closest(selector)!).backgroundColor
    return {
      surface: surface === 'rgba(0, 0, 0, 0)' ? getComputedStyle(document.documentElement).backgroundColor : surface,
      background: getComputedStyle(element).backgroundColor,
      text: getComputedStyle(element).color,
    }
  }, surface)
  const ratios = [contrast(colors.background, colors.surface), contrast(colors.text, colors.background)]
  for (const ratio of ratios) expect(ratio).toBeGreaterThanOrEqual(4.5)
  console.log(`[${name}/${theme}] ${JSON.stringify(colors)} contrast=${ratios.map(ratio => ratio.toFixed(2))}`)
}
