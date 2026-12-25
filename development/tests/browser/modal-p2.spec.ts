import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { expect, test, type Locator, type Page, type Route } from '@playwright/test'

const screenshots = 'development/screenshots/sub-modal-p2'
type Handler = (route: Route) => Promise<void>

async function mock(page: Page, handlers: Record<string, unknown | Handler>, role = 'admin') {
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname
    const user = { id: 'fixture', username: 'fixture', role, enabled: true }
    if (path === '/api/bootstrap') return route.fulfill({ json: { initialized: true, user } })
    const entry = handlers[path]
    if (typeof entry === 'function') return (entry as Handler)(route)
    return route.fulfill({ status: entry === undefined ? 404 : 200, json: entry ?? {} })
  })
}

async function verify(dialog: Locator, size: string, width: number, screenshot?: string) {
  await expect(dialog).toHaveAttribute('data-size', size)
  await expect(dialog).toHaveAttribute('aria-modal', 'true')
  const area = await dialog.boundingBox()
  expect(area!.x + area!.width / 2).toBeCloseTo(width / 2, 0)
  expect(area!.width).toBeLessThan(width)
  await expect(dialog.getByRole('heading', { level: 2 })).toBeInViewport()
  if (screenshot) {
    await mkdir(screenshots, { recursive: true })
    await dialog.page().screenshot({ path: `${screenshots}/${screenshot}-${width}.png` })
  }
}

for (const width of [1440, 1024, 390]) {
  test.describe(`${width}px P2 dialogs`, () => {
    test.use({ viewport: { width, height: 800 }, hasTouch: width === 390, reducedMotion: 'reduce' })

    test('announcement validates, saves, edits and confirms deletion', async ({ page }) => {
      const notices: { id: number; title: string }[] = []
      await mock(page, {
        '/api/admin/notices': async (route: Route) => {
          if (route.request().method() === 'POST') notices.push({
            id: 1, publishedAt: '2026-01-01T00:00:00Z', ...route.request().postDataJSON(),
          })
          await route.fulfill({ json: { notices } })
        },
        '/api/admin/notices/1': async (route: Route) => {
          if (route.request().method() === 'DELETE') notices.pop()
          else Object.assign(notices[0], route.request().postDataJSON())
          await route.fulfill({ json: { notice: notices[0] ?? null } })
        },
      })
      await page.goto('/operations/notices')
      const trigger = page.getByRole('button', { name: '新建公告' })
      await trigger.click()
      const dialog = page.getByRole('dialog', { name: '新建公告' })
      await verify(dialog, 'l', width, 'notice')
      await expect(dialog.getByLabel('标题')).toBeFocused()
      await dialog.getByRole('button', { name: '发布公告' }).click()
      await expect(dialog.getByRole('alert')).toHaveText('请填写标题和正文')
      await dialog.getByLabel('标题').fill('测试公告')
      await page.mouse.click(2, 2)
      await expect(dialog).toBeVisible()
      await page.keyboard.press('Escape')
      await dialog.getByRole('button', { name: '继续编辑' }).click()
      await expect(dialog.getByLabel('标题')).toHaveValue('测试公告')
      await dialog.getByLabel('正文').fill('公告内容')
      await dialog.getByRole('button', { name: '发布公告' }).click()
      await expect(dialog).toBeHidden()
      await expect(trigger).toBeFocused()
      await page.getByRole('button', { name: '管理公告 测试公告' }).click()
      await page.getByRole('button', { name: '编辑', exact: true }).click()
      const edit = page.getByRole('dialog', { name: '编辑公告' })
      await expect(edit.getByLabel('正文')).toHaveValue('公告内容')
      await edit.getByLabel('标题').fill('已修改的公告')
      await edit.getByRole('button', { name: '保存修改' }).click()
      await page.getByRole('button', { name: '管理公告 已修改的公告' }).click()
      await page.getByRole('button', { name: '删除', exact: true }).click()
      const confirmation = page.getByRole('dialog', { name: '删除公告' })
      await verify(confirmation, 's', width)
      await page.mouse.click(2, 2)
      await expect(confirmation).toBeVisible()
      await confirmation.getByRole('button', { name: '删除公告' }).click()
      await expect(page.getByText('暂无公告')).toBeVisible()
    })

    test('plan nodes opens an L picker and saves the included node', async ({ page }) => {
      let saved = false
      const candidate = {
        nodeId: 'node-1', displayName: '测试节点', originalName: null, protocol: 'ss',
        regionLabel: null, sourceIds: [], enabled: true, relation: null, origin: null,
      }
      const result = () => ({
        planId: 'plan', planName: '测试套餐',
        members: saved ? [{ ...candidate, relation: 'included', origin: 'manual' }] : [],
        sourceRules: [], outboundRename: null,
      })
      await mock(page, {
        '/api/admin/catalog': { schemaVersion: 2, revision: 1, updatedAt: '2026-01-01T00:00:00Z', sources: [], nodes: [] },
        '/api/admin/plan-definitions/plan': { plan: {
          id: 'plan', name: '测试套餐', description: '', remark: null, note: '',
          duration_seconds: null, enabled: true, archived_at: null, version: 1, status: 'enabled',
          nodeCount: saved ? 1 : 0, userCount: 0, instanceCount: 0,
          created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
        } },
        '/api/admin/plan-definitions/plan/nodes': async (route: Route) => {
          if (route.request().method() === 'PUT') {
            expect(route.request().postDataJSON()).toEqual({ includedNodeIds: ['node-1'], excludedNodeIds: [], clearedNodeIds: [] })
            saved = true
          }
          await route.fulfill({ json: result() })
        },
        '/api/admin/plan-definitions/plan/node-candidates': async (route: Route) => {
          await route.fulfill({ json: { candidates: [{ ...candidate, relation: saved ? 'included' : null }] } })
        },
      })
      await page.goto('/plans/plan?tab=nodes')
      const trigger = page.getByRole('button', { name: '选节点', exact: true })
      await trigger.click()
      const picker = page.getByRole('dialog', { name: '选节点' })
      await verify(picker, 'l', width, 'plan-nodes')
      await expect(page.locator('dialog:modal')).toHaveCount(1)
      await picker.getByRole('checkbox', { name: '包含节点 测试节点' }).check()
      await expect(picker.getByRole('status').filter({ hasText: '已包含 1 个' })).toBeVisible()
      await picker.getByRole('button', { name: '保存节点', exact: true }).click()
      await expect(picker).toBeHidden()
      expect(saved).toBe(true)
      await expect(page.getByText('包含节点（1）')).toBeVisible()
      await expect(trigger).toBeFocused()
    })

    test('invitation keeps its result in the original dialog', async ({ page }) => {
      const code = randomUUID()
      await mock(page, { '/api/admin/invitations': async (route: Route) => {
        if (route.request().method() === 'POST') {
          expect(route.request().postDataJSON()).toMatchObject({ type: 'multi', maxUses: 3 })
          await route.fulfill({ json: { invitations: [{ id: 'fixture', code, link: `https://example.test/invite/${code}` }] } })
        } else await route.fulfill({ json: { invitations: [] } })
      } })
      await page.goto('/invites')
      const trigger = page.getByRole('button', { name: '创建邀请码' })
      await trigger.click()
      const form = page.getByRole('dialog', { name: '创建邀请码' })
      await verify(form, 'm', width, 'invitation')
      await form.getByLabel('可用次数').fill('3')
      await form.getByRole('button', { name: '生成邀请码' }).click()
      const result = page.getByRole('dialog', { name: '邀请码已生成' })
      await expect(result.getByText(code)).toBeVisible()
      await page.mouse.click(2, 2)
      await expect(result).toBeVisible()
      await result.getByRole('button', { name: '完成' }).click()
      await expect(trigger).toBeFocused()
    })

    test('app creates and edits using the platform fields', async ({ page }) => {
      let apps: Array<{ id: string; name: string }> = []
      await mock(page, {
        '/api/admin/system/app-downloads': { enabled: true },
        '/api/admin/apps': async (route: Route) => {
          if (route.request().method() === 'POST') {
            const body = route.request().postDataJSON()
            apps = [{ ...body, id: 'app', platforms: body.platforms.map((platform: object) => ({ sortOrder: 0, ...platform })) }]
          }
          await route.fulfill({ json: { apps, schemaVersion: 1, revision: 1, updatedAt: null } })
        },
        '/api/admin/apps/app': async (route: Route) => {
          expect(route.request().method()).toBe('PUT')
          Object.assign(apps[0], route.request().postDataJSON())
          await route.fulfill({ json: {} })
        },
      })
      await page.goto('/catalog/apps')
      await page.getByRole('button', { name: '添加客户端' }).click()
      const add = page.getByRole('dialog', { name: '添加客户端' })
      await verify(add, 'l', width, 'app')
      await add.getByLabel('名称', { exact: true }).fill('测试客户端')
      await add.getByLabel('下载链接', { exact: true }).fill('https://example.test/download')
      await add.getByRole('button', { name: '保存客户端' }).click()
      await expect(add).toBeHidden()
      await page.getByRole('button', { name: '管理客户端 测试客户端' }).click()
      await page.getByRole('button', { name: '编辑 测试客户端' }).click()
      const edit = page.getByRole('dialog', { name: '编辑客户端' })
      await expect(edit.getByLabel('下载链接', { exact: true })).toHaveValue('https://example.test/download')
      await edit.getByLabel('名称', { exact: true }).fill('测试客户端二')
      await edit.getByRole('button', { name: '保存修改' }).click()
      await expect(page.getByText('测试客户端二', { exact: true })).toBeVisible()
    })

    test('domain errors stay in the M dialog until the request succeeds', async ({ page }) => {
      let attempts = 0
      await mock(page, {
        '/api/admin/system/domains': { panel: [], subscription: [], primaryPanelDomainId: null, primarySubscriptionDomainId: null, restrictionEnabled: false },
        '/api/admin/system/subscription-platforms': { platforms: [] },
        '/api/admin/system/domains/panel': async (route: Route) => {
          expect(route.request().postDataJSON()).toEqual({ hostname: 'panel.example.test', note: '备注' })
          attempts++
          if (attempts === 1) await route.fulfill({ status: 400, json: { error: { message: '添加失败，请重试' } } })
          else await route.fulfill({ json: {} })
        },
      })
      await page.goto('/system/distribution')
      await page.getByRole('region', { name: '面板域名' }).getByRole('button', { name: '添加域名' }).click()
      const dialog = page.getByRole('dialog', { name: '添加域名' })
      await verify(dialog, 'm', width, 'domain')
      await dialog.getByLabel('域名', { exact: true }).fill('panel.example.test')
      await dialog.getByLabel('备注').fill('备注')
      const submit = dialog.getByRole('button', { name: '添加', exact: true })
      await submit.click()
      await expect(dialog.getByRole('alert')).toContainText('添加失败，请重试')
      await expect(dialog.getByLabel('备注')).toHaveValue('备注')
      await submit.click()
      await expect(dialog).toBeHidden()
      expect(attempts).toBe(2)
    })

    for (const theme of ['light', 'dark'] as const) {
      test(`unified subscription manages imports and shares in ${theme}`, async ({ page, context }) => {
        test.setTimeout(60_000)
        await page.emulateMedia({ colorScheme: theme })
        await page.addInitScript(() => localStorage.setItem('subpanel.theme', 'system'))
        await context.grantPermissions(['clipboard-read', 'clipboard-write'])
        const shareToken = randomUUID()
        let revoked = false
        let shareEnabled = true
        let downloadsEnabled = true
        let platformCount = 2
        const platforms = [
          ['mihomo', 'Mihomo'], ['clash-meta', 'Clash Meta'], ['shadowrocket', 'Shadowrocket'],
          ['stash', 'Stash'], ['surge', 'Surge'],
        ].map(([platform, displayName]) => ({ platform, displayName }))
        const screenshot = async (name: string) => {
          await mkdir(screenshots, { recursive: true })
          await page.screenshot({ path: `${screenshots}/${name}-${width}-${theme}.png` })
        }
        await mock(page, {
          '/api/user/subscription/presentation': (route: Route) => route.fulfill({ json: {
            ownsInstances: false, importPlatforms: platforms.slice(0, platformCount), shareEnabled,
          } }),
          '/api/user/subscription': (route: Route) => route.fulfill({ json: {
            status: 'active', expiresAt: null, lastExpiredAt: null, permanent: true,
            subscriptionUrl: 'https://example.test/s/subscription-token',
            supportedFormats: ['mihomo'], importPlatforms: platforms.slice(0, platformCount),
            shareEnabled, hasAvailableNodes: true, nodeCount: 1,
          } }),
          '/api/apps': (route: Route) => route.fulfill({ json: { apps: [], downloadsEnabled } }),
          '/api/shares': async (route: Route) => {
            expect(route.request().method()).toBe('POST')
            expect(route.request().postDataJSON()).toMatchObject({ scope: { type: 'unified' }, remark: '分享测试' })
            await route.fulfill({ status: 201, json: {
              share: { id: 'share', scope: { type: 'unified' }, status: 'active' },
              token: shareToken,
              linkBaseUrl: 'https://example.test',
            } })
          },
          '/api/shares/revoke-all': async (route: Route) => {
            expect(route.request().method()).toBe('POST')
            revoked = true
            await route.fulfill({ status: 204 })
          },
        }, 'user')
        await page.goto('/subscriptions')
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
        const manage = page.getByRole('button', { name: '分享管理' })
        const importButton = page.getByRole('button', { name: '导入客户端' })
        await expect(manage).toBeVisible()
        await screenshot('subscription-share-on')
        await importButton.click()
        const imports = page.getByRole('dialog', { name: '导入客户端' })
        await verify(imports, 'm', width)
        await expect(imports.getByRole('link')).toHaveCount(2)
        await expect(imports.getByRole('button', { name: /^复制 / })).toHaveCount(2)
        await expect(imports.getByRole('link', { name: 'Mihomo' })).toHaveAttribute('href', /^clash:/)
        await page.keyboard.press('Escape')
        platformCount = 5
        await page.reload()
        await importButton.click()
        await expect(imports.getByRole('link')).toHaveCount(5)
        await expect(imports.getByRole('button', { name: /^复制 / })).toHaveCount(5)
        for (const { displayName } of platforms) {
          await expect(imports.getByRole('link', { name: displayName, exact: true })).toBeInViewport({ ratio: 1 })
          await expect(imports.getByRole('button', { name: `复制 ${displayName} 链接`, exact: true })).toBeInViewport({ ratio: 1 })
        }
        await screenshot('client-import')
        await page.keyboard.press('Escape')

        await manage.click()
        const share = page.getByRole('dialog', { name: '分享管理' })
        await verify(share, 'm', width)
        await screenshot('share-management')
        await share.getByLabel('备注').fill('分享测试')
        await share.getByRole('button', { name: '创建', exact: true }).click()
        await share.getByRole('button', { name: '复制分享链接' }).click()
        await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(`https://example.test/s/${shareToken}`)
        await page.keyboard.press('Escape')

        await manage.click()
        await share.getByRole('button', { name: '撤销全部分享' }).click()
        const confirm = page.getByRole('dialog', { name: '撤销全部分享' })
        await verify(confirm, 's', width)
        await confirm.getByRole('button', { name: '撤销', exact: true }).click()
        await expect(confirm).toBeHidden()
        await expect(page.getByRole('status')).toHaveText('已撤销全部分享')
        expect(revoked).toBe(true)

        shareEnabled = false
        await page.reload()
        await expect(page.getByRole('button', { name: '重置链接' })).toBeVisible()
        await expect(manage).toHaveCount(0)
        await expect(page.getByRole('button', { name: '撤销全部分享' })).toHaveCount(0)
        await screenshot('subscription-share-off')

        await page.goto('/me')
        const directory = page.getByRole('navigation', { name: '常用功能' })
        const downloads = directory.getByRole('link', { name: '下载', exact: true })
        await expect(downloads).toHaveAttribute('href', '/apps')
        await screenshot('mine-download')
        downloadsEnabled = false
        await page.reload()
        await expect(directory).toBeVisible()
        await expect(downloads).toHaveCount(0)
      })
    }

    test('knowledge base creates an article and reloads it for editing', async ({ page }) => {
      const category = { id: 1, name: '文档分类', sort: 0 }
      let article: Record<string, unknown> | undefined
      await mock(page, {
        '/api/admin/kb/categories': { categories: [category] },
        '/api/admin/kb/articles': async (route: Route) => {
          if (route.request().method() === 'POST') article = {
            id: 1, createdAt: '2026-01-01', updatedAt: '2026-01-01', ...route.request().postDataJSON(),
          }
          await route.fulfill({ json: { articles: article ? [article] : [], total: article ? 1 : 0 } })
        },
        '/api/admin/kb/articles/1': async (route: Route) => {
          if (route.request().method() === 'PUT') article = { ...article, ...route.request().postDataJSON() }
          await route.fulfill({ json: { article } })
        },
      })
      await page.goto('/kb/manage')
      await page.getByRole('button', { name: '新建文章' }).click()
      const create = page.getByRole('dialog', { name: '新建文章' })
      await verify(create, 'xl', width, 'knowledge-base')
      await create.getByLabel('标题').fill('测试文章')
      await create.getByLabel('正文').fill('# 示例')
      await create.getByRole('button', { name: '创建文章' }).click()
      await page.getByRole('button', { name: '测试文章', exact: true }).click()
      const edit = page.getByRole('dialog', { name: '编辑文章' })
      await expect(edit.getByLabel('正文')).toHaveValue('# 示例')
      await edit.getByLabel('标题').fill('更新后的文章')
      await edit.getByRole('button', { name: '保存修改' }).click()
      await expect(page.getByRole('button', { name: '更新后的文章', exact: true })).toBeVisible()
    })

    test('mail template saves and confirms restoring the default', async ({ page }) => {
      const template = { key: 'verification', subject: '邮件标题', body: '邮件正文' }
      let writes = 0
      await mock(page, {
        '/api/admin/mail-templates': { templates: [template] },
        '/api/admin/mail-broadcasts': { broadcasts: [] },
        '/api/admin/system/reminders': { reminder_days: 3 },
        '/api/admin/mail-templates/verification': async (route: Route) => {
          writes++
          if (route.request().method() === 'PUT') Object.assign(template, route.request().postDataJSON())
          else expect(route.request().method()).toBe('DELETE')
          await route.fulfill({ json: {} })
        },
      })
      await page.goto('/system/mail')
      const trigger = page.getByRole('button', { name: '编辑 verification' })
      await trigger.click()
      const editor = page.getByRole('dialog', { name: '编辑邮件模板 · verification' })
      await verify(editor, 'xl', width, 'mail-template')
      await editor.getByLabel('标题').fill('新邮件标题')
      await editor.getByRole('button', { name: '保存模板' }).click()
      await expect(editor).toBeHidden()
      expect(writes).toBe(1)
      await trigger.click()
      await editor.getByRole('button', { name: '恢复默认' }).click()
      const confirmation = page.getByRole('dialog', { name: '恢复默认模板' })
      await verify(confirmation, 's', width)
      await expect(page.locator('dialog:modal')).toHaveCount(1)
      await confirmation.getByRole('button', { name: '恢复默认' }).click()
      await expect(confirmation).toBeHidden()
      expect(writes).toBe(2)
    })

    test('account email moves to verification in the same M window', async ({ page }) => {
      const currentPassword = randomUUID()
      const nextPassword = randomUUID()
      const verificationCode = String(Math.floor(100_000 + Math.random() * 900_000))
      const user = { id: 'fixture', username: 'fixture', role: 'user', enabled: true, email: null }
      const profile = { user, emailBound: false, avatar: { type: 'none' }, session: null }
      await mock(page, {
        '/api/account/profile': profile,
        '/api/account/email/bind': {},
        '/api/account/email/bind/confirm': async (route: Route) => {
          expect(route.request().postDataJSON()).toMatchObject({ code: verificationCode })
          await route.fulfill({ json: {} })
        },
        '/api/account/password': {},
      }, 'user')
      await page.goto('/me/security')
      await page.getByRole('button', { name: '修改密码' }).click()
      const password = page.getByRole('dialog', { name: '修改密码' })
      await expect(password.getByText('用户名不可修改，新密码须为 12 至 128 个字符', { exact: true })).toBeVisible()
      await verify(password, 'm', width, 'account-password')
      await password.getByLabel('当前密码').fill(currentPassword)
      await password.getByLabel('新密码', { exact: true }).fill(nextPassword)
      await password.getByLabel('确认新密码').fill(randomUUID())
      await password.getByRole('button', { name: '更新密码' }).click()
      await expect(password.getByRole('alert')).toHaveText('两次输入的新密码不一致')
      await password.getByLabel('确认新密码').fill(nextPassword)
      await password.getByRole('button', { name: '更新密码' }).click()
      await expect(password).toBeHidden()
      await page.getByRole('button', { name: '绑定邮箱' }).click()
      const email = page.getByRole('dialog', { name: '绑定邮箱' })
      await verify(email, 'm', width)
      await email.getByLabel('邮箱', { exact: true }).fill('example@example.test')
      await email.getByRole('button', { name: '获取验证码' }).click()
      const code = email.getByLabel('邮箱验证码')
      await expect(code).toBeFocused()
      await expect(page.locator('dialog:modal')).toHaveCount(1)
      await code.fill(verificationCode)
      await email.getByRole('button', { name: '确认绑定' }).click()
      await expect(email).toBeHidden()
      await expect(page.getByText('邮箱已绑定')).toBeVisible()
    })

    test('ticket status uses M reopening and S closing', async ({ page }) => {
      const ticket = {
        id: 1, userId: 'fixture', username: 'fixture', title: '测试工单', level: 0,
        status: 'closed', createdAt: '2026-01-01', updatedAt: '2026-01-01',
      }
      await mock(page, {
        '/api/admin/tickets/1': { ticket, replies: [] },
        '/api/admin/tickets/1/reopen': { ticket: { ...ticket, status: 'open' } },
        '/api/admin/tickets/1/close': { ticket },
      })
      await page.goto('/delivery/tickets/1')
      await page.getByRole('button', { name: '重开工单' }).click()
      const reopen = page.getByRole('dialog', { name: '重开工单' })
      await verify(reopen, 'm', width, 'ticket-status')
      await reopen.getByRole('button', { name: '确认重开' }).click()
      await expect(reopen).toBeHidden()
      await page.getByRole('button', { name: '关闭工单' }).click()
      const close = page.getByRole('dialog', { name: '关闭工单' })
      await verify(close, 's', width)
      await close.getByRole('button', { name: '关闭工单' }).click()
      await expect(close).toBeHidden()
      await expect(page.getByRole('button', { name: '重开工单' })).toBeVisible()
    })

    test('plan editor submits name and duration from L; nodes are picked on the detail page', async ({ page }) => {
      const name = '测试套餐'
      let created = false
      await mock(page, {
        '/api/admin/plan-definitions': async (route: Route) => {
          if (route.request().method() === 'POST') {
            expect(route.request().postDataJSON()).toEqual({
              name, description: '', durationSeconds: 7 * 86_400, remark: null, enabled: true,
            })
            created = true
            return route.fulfill({ status: 201, json: {} })
          }
          await route.fulfill({ json: { plans: created ? [{
            id: 'plan', name, nodeCount: 0, duration_seconds: 7 * 86_400, userCount: 0, instanceCount: 0, status: 'enabled', version: 1,
          }] : [], total: created ? 1 : 0, limit: 50, offset: 0 } })
        },
      })
      await page.goto('/delivery/templates')
      await expect(page).toHaveURL(/\/plans$/u)
      await page.getByRole('button', { name: '新建套餐' }).click()
      const dialog = page.getByRole('dialog', { name: '新建套餐' })
      await verify(dialog, 'l', width)
      const save = dialog.getByRole('button', { name: '保存套餐' })
      await save.click()
      await expect(dialog.getByText('请填写套餐名称')).toBeVisible()
      expect(created).toBe(false)
      await dialog.getByLabel('套餐名称').fill(name)
      await expect(dialog.getByText('创建后在套餐详情的「节点」页选节点')).toBeVisible()
      await dialog.getByLabel('默认时长').click()
      await dialog.getByRole('option', { name: '7 天', exact: true }).click()
      await save.click()
      await expect(dialog).toBeHidden()
      const row = page.getByRole('row').filter({ hasText: name })
      await expect(row.locator('td[data-label="节点"]')).toHaveText('0 个')
      await expect(row.locator('td[data-label="用户数"]')).toHaveText('0')
      await expect(row.locator('td[data-label="默认时长"]')).toHaveText('7 天')
    })
  })
}
