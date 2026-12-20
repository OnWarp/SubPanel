import { expect, test, type Page } from '@playwright/test'

test.use({ viewport: { width: 390, height: 844 }, colorScheme: 'light', contextOptions: { reducedMotion: 'reduce' } })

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
    await page.getByRole('button', { name: '创建管理员' }).click()
    await expect(page).toHaveURL(/\/login$/)
  }
  await page.goto('/login')
  await page.getByLabel('用户名', { exact: true }).fill('admin')
  await page.getByLabel('密码', { exact: true }).fill(adminPassword)
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page).toHaveURL(/\/dashboard$/)
}

async function fits(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
}

test('plan and redeem admin actions fit a phone width', async ({ page }) => {
  await loginAdmin(page)
  await page.goto('/delivery/templates')
  await expect(page).toHaveURL(/\/plans$/)
  await expect(page.getByRole('heading', { name: '套餐管理', exact: true })).toBeVisible()
  const create = page.getByRole('button', { name: '新建套餐', exact: true })
  await expect(create).toBeVisible()
  await fits(page)
  await create.click()
  const editor = page.getByRole('dialog', { name: '新建套餐' })
  await expect(editor).toBeVisible()
  await expect(editor.getByRole('button', { name: '保存套餐' })).toBeVisible()
  await fits(page)
  await page.keyboard.press('Escape')

  await page.goto('/redeem-codes')
  await expect(page).toHaveURL(/\/delivery\/redemptions$/)
  await expect(page.getByRole('heading', { name: '兑换码', exact: true })).toBeVisible()
  const generate = page.getByRole('button', { name: '生成兑换码', exact: true })
  await expect(generate).toBeVisible()
  await fits(page)
  await generate.click()
  const dialog = page.getByRole('dialog', { name: '生成兑换码' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('button', { name: '生成兑换码' })).toBeVisible()
  await fits(page)
})

for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test.describe(`permanent deletion at ${viewport.width}px in ${colorScheme}`, () => {
      test.use({ viewport, colorScheme })

      test('only deletes an archived plan with no instances', async ({ page }, testInfo) => {
        // Phase 6: the default theme is light; seed an explicit dark
        // preference so this test keeps asserting the dark rendering (the
        // admin layout JSON is seeded from subpanel.theme on first login).
        if (colorScheme === 'dark') {
          await page.addInitScript(() => {
            localStorage.setItem('subpanel.theme', 'dark')
            localStorage.setItem('subpanel:layout:guest:theme', 'dark')
          })
        }
        await loginAdmin(page)
        const origin = new URL(page.url()).origin
        const post = async (path: string, data: unknown) => {
          const response = await page.request.post(path, { data, headers: { origin } })
          expect(response.ok(), await response.text()).toBe(true)
          return response.json()
        }
        const fixture = `${viewport.width} ${colorScheme} ${Date.now()}`
        const groupName = `硬删除节点组 ${fixture}`
        const { group } = await post('/api/admin/catalog/groups', {
          name: groupName, sourceIds: [], includedNodeIds: [], excludedNodeIds: [], nodeOrder: [],
        })
        const assignedName = `已有实例 ${fixture}`
        const { plan: assignedPlan } = await post('/api/admin/plan-definitions', {
          name: assignedName, nodeGroupIds: [group.id], durationSeconds: null,
        })
        const usersResponse = await page.request.get('/api/admin/users?q=admin')
        expect(usersResponse.ok()).toBe(true)
        const { users } = await usersResponse.json() as { users: Array<{ id: string; username: string }> }
        const admin = users.find(user => user.username === 'admin')
        expect(admin).toBeDefined()
        await post(`/api/admin/users/${admin!.id}/plans`, { planId: assignedPlan.id, durationMode: 'inherit' })

        await page.goto('/plans')
        await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme)
        const createName = `待硬删除 ${fixture}`
        await page.getByRole('button', { name: '新建套餐', exact: true }).click()
        const editor = page.getByRole('dialog', { name: '新建套餐' })
        await expect(editor.getByRole('switch', { name: '启用' })).toHaveCount(0)
        await editor.getByLabel('套餐名称').fill(createName)
        await editor.getByRole('checkbox', { name: `节点组 ${groupName}` }).check()
        await editor.getByRole('button', { name: '保存套餐' }).click()

        const created = page.getByRole('link', { name: createName, exact: true })
        await expect(created).toBeVisible()
        const href = await created.getAttribute('href')
        await page.getByRole('button', { name: `${createName} 的操作` }).click()
        const actions = page.getByRole('group', { name: '行操作' })
        const deleteAction = actions.getByRole('button', { name: '删除', exact: true })
        const archive = async (name: string) => {
          await actions.getByRole('button', { name: '归档', exact: true }).click()
          const dialog = page.getByRole('dialog', { name: '归档套餐' })
          await dialog.getByRole('button', { name: '归档套餐' }).click()
          await expect(page.getByRole('row').filter({ has: page.getByRole('link', { name, exact: true }) }).getByText('已归档')).toBeVisible()
          await page.getByRole('button', { name: `${name} 的操作` }).click()
        }
        await expect(deleteAction).toHaveCount(0)
        await expect(actions.getByRole('button', { name: /^(启用|停用)$/ })).toHaveCount(0)
        await archive(createName)
        await deleteAction.click()
        const confirm = page.getByRole('dialog', { name: '删除套餐' })
        await expect(confirm.getByText('不可恢复', { exact: false })).toBeVisible()
        await fits(page)
        await page.screenshot({ path: testInfo.outputPath('delete-confirmation.png') })
        await confirm.getByRole('button', { name: '删除套餐' }).click()
        await expect(page.getByText('套餐已删除', { exact: true })).toBeVisible()
        await expect(created).toHaveCount(0)
        expect((await page.request.get(`/api/admin${href}`)).status()).toBe(404)

        await page.getByRole('button', { name: `${assignedName} 的操作` }).click()
        await expect(actions.getByRole('button', { name: '归档', exact: true })).toBeVisible()
        await expect(deleteAction).toHaveCount(0)
        await archive(assignedName)
        await deleteAction.click()
        const notice = page.getByRole('dialog', { name: '无法删除套餐' })
        await expect(notice.getByText('该套餐下还有 1 位用户（1 个未撤销实例），无法删除，需先撤销全部实例')).toBeVisible()
        await notice.getByRole('button', { name: '知道了' }).click()
        expect((await page.request.get(`/api/admin/plan-definitions/${assignedPlan.id}`)).status()).toBe(200)
        await fits(page)
        await page.screenshot({ path: testInfo.outputPath('assigned-plan-actions.png') })
      })
    })
  }
}
