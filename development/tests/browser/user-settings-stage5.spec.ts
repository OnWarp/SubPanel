import { expect, test, type Page } from '@playwright/test'

// Stage 5 (plan §5): legacy entries jump to their unified-page sections, and the
// verification-period snapshots list + per-version rollback work end to end.
const adminPath = '/api/admin/system/user-settings'
const snapshotsPath = `${adminPath}/snapshots`
const rollbackPath = `${adminPath}/rollback`
const adminPassword = 'correct horse battery staple'
const noticesKey = 'user_settings.mine.show_notification_prefs_entry'
const summaryKey = 'user_settings.mine.show_subscription_summary'

async function login(page: Page, username: string, secret: string) {
  await page.goto('/login')
  await page.getByLabel('用户名', { exact: true }).fill(username)
  await page.getByLabel('密码', { exact: true }).fill(secret)
  await page.getByRole('button', { name: '登录', exact: true }).click()
}

async function signInAdmin(page: Page, baseURL: string) {
  const headers = { origin: new URL(baseURL).origin }
  if (!(await (await page.request.get('/api/bootstrap')).json()).initialized) {
    expect((await page.request.post('/api/setup', {
      headers, data: { username: 'admin', password: adminPassword, setupSecret: process.env.BOOTSTRAP_SECRET },
    })).status()).toBe(201)
  }
  await login(page, 'admin', adminPassword)
  await expect(page).toHaveURL(/\/dashboard$/)
}

type SettingsDocument = { revision: number; fields: Record<string, { value: unknown; source: string }> }

async function readAdminSettings(page: Page): Promise<SettingsDocument> {
  return (await page.request.get(adminPath)).json() as Promise<SettingsDocument>
}

async function changeSettings(page: Page, headers: Record<string, string>, changes: Record<string, unknown>) {
  const current = await readAdminSettings(page)
  const response = await page.request.put(adminPath, { headers, data: { expectedRevision: current.revision, changes } })
  expect(response.status(), JSON.stringify(await response.json())).toBe(200)
  return response.json() as Promise<SettingsDocument>
}

test.describe('stage 5: legacy entry migration and rollback snapshots', () => {
  test('legacy page entries jump to the matching unified-page section', async ({ page, baseURL }) => {
    test.setTimeout(90_000)
    await signInAdmin(page, baseURL!)
    // 旧入口改为跳转到对应分区 (already wired in stage 2, re-verified for §5).
    await page.goto('/system/user-navigation')
    await expect(page).toHaveURL(/\/system\/user-settings#user-settings-navigation$/)
    await expect(page.locator('#user-settings-navigation')).toBeVisible()

    await page.goto('/system/home-shortcuts')
    await expect(page).toHaveURL(/\/system\/user-settings#user-settings-home$/)
    await expect(page.locator('#user-settings-home')).toBeVisible()

    await page.goto('/system/user-settings?section=user-navigation')
    await expect(page).toHaveURL(/\/system\/user-settings#user-settings-navigation$/)
    await page.goto('/system/user-settings?tab=home-shortcuts')
    await expect(page).toHaveURL(/\/system\/user-settings#user-settings-home$/)
  })

  test('saves append snapshots and the panel lists them newest first', async ({ page, baseURL }) => {
    test.setTimeout(90_000)
    await signInAdmin(page, baseURL!)
    const headers = { origin: new URL(baseURL!).origin }
    const before = await readAdminSettings(page)
    await changeSettings(page, headers, { [noticesKey]: !before.fields[noticesKey].value })
    await changeSettings(page, headers, { [summaryKey]: !before.fields[summaryKey].value })

    const list = await (await page.request.get(snapshotsPath)).json() as { snapshots: Array<{ id: number; revision: number; source: string }> }
    expect(list.snapshots.length).toBeGreaterThanOrEqual(2)
    expect(list.snapshots[0].revision).toBeGreaterThan(list.snapshots[1].revision)
    expect(list.snapshots.every(row => row.source === 'user-settings')).toBe(true)

    await page.goto('/system/user-settings')
    const panel = page.locator('.user-settings-snapshots')
    await expect(panel.getByRole('heading', { name: '版本快照' })).toBeVisible()
    await expect(panel.locator('li').first()).toContainText(`版本 ${list.snapshots[0].revision}`)
    await expect(panel.getByRole('button', { name: '回滚到此版本' }).first()).toBeVisible()
  })

  test('rollback restores an older version as a new revision', async ({ page, baseURL }) => {
    test.setTimeout(90_000)
    await signInAdmin(page, baseURL!)
    const headers = { origin: new URL(baseURL!).origin }
    const start = await readAdminSettings(page)
    const firstValue = start.fields[noticesKey].value
    // revision A: flip notices; revision B: flip it back plus summary off.
    await changeSettings(page, headers, { [noticesKey]: !firstValue })
    await changeSettings(page, headers, { [noticesKey]: firstValue, [summaryKey]: !start.fields[summaryKey].value })
    const list = await (await page.request.get(snapshotsPath)).json() as { snapshots: Array<{ id: number; revision: number }> }
    const revisionA = list.snapshots.find(row => row.revision === start.revision + 1)!

    const current = await readAdminSettings(page)
    expect(current.fields[noticesKey].value).toBe(firstValue)
    const rollbackResponse = await page.request.post(rollbackPath, {
      headers, data: { expectedRevision: current.revision, snapshotId: revisionA.id },
    })
    expect(rollbackResponse.status(), JSON.stringify(await rollbackResponse.json())).toBe(200)
    const after = await rollbackResponse.json() as SettingsDocument
    expect(after.revision).toBe(current.revision + 1)
    expect(after.fields[noticesKey].value).toBe(!firstValue)
    expect(after.fields[summaryKey].value).toBe(start.fields[summaryKey].value)

    // The UI panel offers the rollback too and reflects the restored state.
    await page.goto('/system/user-settings')
    await expect(page.getByText(`当前版本 ${after.revision}`)).toBeVisible()
    await expect(page.locator('.user-settings-snapshots li').first()).toContainText(`版本 ${after.revision}`)
    const rollbackButtons = page.locator('.user-settings-snapshots').getByRole('button', { name: '回滚到此版本' })
    await rollbackButtons.first().click()
    await expect(page.getByRole('status').filter({ hasText: '已回滚到版本' })).toBeVisible()

    // A stale expectedRevision is rejected as a conflict.
    const stale = await page.request.post(rollbackPath, {
      headers, data: { expectedRevision: current.revision, snapshotId: revisionA.id },
    })
    expect(stale.status()).toBe(409)
  })
})
