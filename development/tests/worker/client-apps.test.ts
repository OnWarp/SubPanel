import { env, exports } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { createFixtureAccount, enableD1Modules, jsonRequest, login, resetData, setupAdmin, TEST_ORIGIN, withCookie } from './helpers'
import { adminActionRegistry } from '../../../worker/admin/actions/catalog'

type ClientApp = {
  id: string
  name: string
  platform: string
  url: string
  description: string
  iconUrl: string | null
  sortOrder: number
  enabled: boolean
  createdAt: string
  updatedAt: string
}

type ErrorBody = { error: { code: string, message: string } }

const HOSTED_INSTALL = 'https://example.com/example-app.ipa'
const MANIFEST_INSTALL = 'itms-services://?action=download-manifest&url=https://example.com/example-app.plist'

beforeEach(async () => {
  await resetData()
  await enableD1Modules()
  await setupAdmin()
})

async function expectError(response: Response, status: number, code: string): Promise<void> {
  expect(response.status).toBe(status)
  const body = await response.json() as ErrorBody
  expect(body.error.code).toBe(code)
}

function call(cookie: string, method: string, path: string, body?: unknown): Promise<Response> {
  const init = body === undefined
    ? withCookie(cookie, { method, headers: method === 'GET' ? {} : { origin: TEST_ORIGIN } })
    : jsonRequest(body, withCookie(cookie, { method }))
  return exports.default.fetch(`${TEST_ORIGIN}${path}`, init)
}

async function createApp(cookie: string, body: Record<string, unknown>): Promise<ClientApp> {
  const response = await call(cookie, 'POST', '/api/admin/client-apps', body)
  expect(response.status).toBe(201)
  return (await response.json() as { app: ClientApp }).app
}

async function listApps(cookie: string): Promise<ClientApp[]> {
  const response = await call(cookie, 'GET', '/api/admin/client-apps')
  expect(response.status).toBe(200)
  return (await response.json() as { apps: ClientApp[] }).apps
}

async function provisionUser(username: string, password: string): Promise<string> {
  expect((await createFixtureAccount(username, password)).status).toBe(201)
  return login(username, password)
}

describe('client app install links', () => {
  it('rejects every scheme outside https and the itms-services manifest form', async () => {
    const cookie = await login()
    const rejected = [
      'javascript:alert(1)',
      'JavaScript:alert(1)',
      'data:text/html;base64,PHNjcmlwdD4=',
      'file:///etc/passwd',
      'http://example.com/example-app.apk',
      'ftp://example.com/example-app.apk',
      '//example.com/example-app.apk',
      '/downloads/example-app.apk',
      'itms-services://?action=download-manifest&url=http://example.com/example-app.plist',
      'itms-services://?action=download-manifest',
      'itms-services://?action=purchaseIntent&url=https://example.com/example-app.plist',
    ]
    for (const url of rejected) {
      const response = await call(cookie, 'POST', '/api/admin/client-apps', {
        name: `拒绝 ${url.slice(0, 12)}`, platform: 'ios', url,
      })
      expect(response.status, url).toBe(422)
      const body = await response.json() as ErrorBody
      expect(body.error.code, url).toBe('VALIDATION_FAILED')
    }
    expect(await listApps(cookie)).toEqual([])
  })

  it('rejects a javascript or data scheme submitted through the update action too', async () => {
    const cookie = await login()
    const app = await createApp(cookie, { name: '示例客户端', platform: 'android', url: HOSTED_INSTALL })
    for (const url of ['javascript:alert(1)', 'data:text/html,<script>alert(1)</script>']) {
      await expectError(await call(cookie, 'PUT', `/api/admin/client-apps/${app.id}`, {
        name: '示例客户端', platform: 'android', url,
      }), 422, 'VALIDATION_FAILED')
    }
    const stored = (await listApps(cookie))[0]
    expect(stored?.url).toBe(HOSTED_INSTALL)
  })

  it('rejects a non-https icon and keeps the icon optional', async () => {
    const cookie = await login()
    await expectError(await call(cookie, 'POST', '/api/admin/client-apps', {
      name: '示例客户端', platform: 'generic', url: HOSTED_INSTALL, iconUrl: 'http://example.com/icon.png',
    }), 422, 'VALIDATION_FAILED')
    const app = await createApp(cookie, { name: '无图标客户端', platform: 'generic', url: HOSTED_INSTALL })
    expect(app.iconUrl).toBeNull()
  })

  it('creates, updates, reorders, toggles and deletes a link', async () => {
    const cookie = await login()
    const first = await createApp(cookie, {
      name: '示例客户端 A', platform: 'ios', url: MANIFEST_INSTALL,
      description: 'iOS 安装清单', iconUrl: 'https://example.com/icon-a.png',
    })
    expect(first.id).toMatch(/^cli_1$/u)
    expect(first.url).toBe(MANIFEST_INSTALL)
    expect(first.sortOrder).toBe(0)
    expect(first.enabled).toBe(true)
    expect(first.iconUrl).toBe('https://example.com/icon-a.png')

    const second = await createApp(cookie, { name: '示例客户端 B', platform: 'windows', url: HOSTED_INSTALL })
    const third = await createApp(cookie, { name: '示例客户端 C', platform: 'android', url: HOSTED_INSTALL })
    expect(second.id).toBe('cli_2')
    expect(third.sortOrder).toBe(2)

    const updated = await call(cookie, 'PUT', `/api/admin/client-apps/${second.id}`, {
      name: '示例客户端 B（改）', platform: 'macos', url: HOSTED_INSTALL, description: '', enabled: false,
    })
    expect(updated.status).toBe(200)
    const updatedApp = (await updated.json() as { app: ClientApp }).app
    expect(updatedApp.name).toBe('示例客户端 B（改）')
    expect(updatedApp.platform).toBe('macos')
    expect(updatedApp.enabled).toBe(false)

    const reordered = await call(cookie, 'PUT', '/api/admin/client-apps/order', { ids: [third.id, first.id, second.id] })
    expect(reordered.status).toBe(200)
    expect((await reordered.json() as { apps: ClientApp[] }).apps.map(app => app.id))
      .toEqual([third.id, first.id, second.id])

    // A partial or unknown order is refused so the list can never lose a row.
    await expectError(await call(cookie, 'PUT', '/api/admin/client-apps/order', { ids: [third.id, first.id] }),
      409, 'CLIENT_APP_ORDER_MISMATCH')
    await expectError(await call(cookie, 'PUT', '/api/admin/client-apps/order', { ids: [third.id, first.id, 'cli_999'] }),
      409, 'CLIENT_APP_ORDER_MISMATCH')

    const toggled = await call(cookie, 'POST', `/api/admin/client-apps/${third.id}/enabled`, { enabled: false })
    expect(toggled.status).toBe(200)
    expect((await toggled.json() as { app: ClientApp }).app.enabled).toBe(false)

    const deleted = await call(cookie, 'DELETE', `/api/admin/client-apps/${first.id}`)
    expect(deleted.status).toBe(200)
    expect((await deleted.json() as { state: string }).state).toBe('deleted')
    expect((await listApps(cookie)).map(app => app.id)).toEqual([third.id, second.id])

    // Deleting the same row twice reports a missing link, not a server error.
    await expectError(await call(cookie, 'DELETE', `/api/admin/client-apps/${first.id}`), 404, 'CLIENT_APP_NOT_FOUND')
  })

  it('shows only enabled links to a signed-in user and keeps the itms-services URL verbatim', async () => {
    const admin = await login()
    const iOS = await createApp(admin, { name: '示例客户端 iOS', platform: 'ios', url: MANIFEST_INSTALL, description: '点按安装' })
    const windows = await createApp(admin, { name: '示例客户端 Windows', platform: 'windows', url: HOSTED_INSTALL })
    const hidden = await createApp(admin, { name: '示例客户端 隐藏', platform: 'android', url: HOSTED_INSTALL })
    expect((await call(admin, 'POST', `/api/admin/client-apps/${hidden.id}/enabled`, { enabled: false })).status).toBe(200)

    const user = await provisionUser('reader', 'reader password 123')
    const response = await call(user, 'GET', '/api/client-apps')
    expect(response.status).toBe(200)
    const body = await response.json() as { apps: Array<{ id: string, url: string, platform: string }> }
    expect(body.apps.map(app => app.id)).toEqual([iOS.id, windows.id])
    expect(body.apps[0]?.url).toBe(MANIFEST_INSTALL)
    expect(JSON.stringify(body)).not.toContain(hidden.id)
    expect(response.headers.get('cache-control')).toBe('private, no-store')

    // The admin keeps seeing the disabled row.
    expect((await listApps(admin)).map(app => app.id)).toContain(hidden.id)
  })

  it('hides the whole read from anonymous visitors and from non-admins on the admin route', async () => {
    const response = await exports.default.fetch(`${TEST_ORIGIN}/api/client-apps`)
    expect(response.status).toBe(401)
    const user = await provisionUser('plain', 'plain password 123')
    await expectError(await call(user, 'GET', '/api/admin/client-apps'), 403, 'ADMIN_REQUIRED')
    await expectError(await call(user, 'POST', '/api/admin/client-apps', {
      name: '越权客户端', platform: 'generic', url: HOSTED_INSTALL,
    }), 403, 'ADMIN_REQUIRED')
  })

  it('leaves the table empty until an administrator adds a link', async () => {
    const rows = await env.DB.prepare('SELECT COUNT(*) AS count FROM client_apps').all<{ count: number }>()
    expect(rows.results[0]?.count).toBe(0)
  })

  it('exposes list, create, update, reorder, enabled and delete as administrator actions', () => {
    const ids = ['client_apps_list', 'client_apps_create', 'client_apps_update',
      'client_apps_reorder', 'client_apps_enabled', 'client_apps_delete']
    for (const id of ids) expect(adminActionRegistry.get(id), id).toBeTruthy()
    expect(adminActionRegistry.get('client_apps_delete')?.risk).toBe('high')
    expect(adminActionRegistry.get('client_apps_delete')?.retry).toBe('approval')
    expect(adminActionRegistry.get('client_apps_list')?.permission).toBe('content.client_apps.read')
  })
})
