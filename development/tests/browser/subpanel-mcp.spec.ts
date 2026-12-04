import { mkdir } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { refreshAuthorization, UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import type { OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import { sdkLoopbackClient } from '../../../worker/mcp/clients'

const screenshots = 'development/screenshots/subpanel-mcp'
const password = 'correct horse battery staple'

test('authorizes an SDK connection, approves a purge and refuses a revoked connection', async ({ page, baseURL }) => {
  await mkdir(screenshots, { recursive: true })
  const origin = new URL(baseURL!).origin
  const headers = { origin }
  const api = (path: string, method: string, data?: unknown) => page.request.fetch(path, { method, headers, data })
  if (!(await (await page.request.get('/api/bootstrap')).json()).initialized) {
    expect((await api('/api/setup', 'POST', { username: 'admin', password, setupSecret: process.env.BOOTSTRAP_SECRET })).status()).toBe(201)
  }
  expect((await api('/api/login', 'POST', { username: 'admin', password })).ok()).toBe(true)
  expect((await api('/api/admin/system/registration', 'PUT', { mode: 'invite' })).ok()).toBe(true)
  const { invite } = await (await api('/api/admin/invites', 'POST', {})).json()
  const username = `mcp-test-${Date.now()}`
  const response = await api('/api/register', 'POST', {
    username, email: `${username}@example.com`, inviteCode: invite.code, password,
  })
  expect(response.status()).toBe(201)
  const { user } = await response.json()
  expect((await api('/api/login', 'POST', { username: 'admin', password })).ok()).toBe(true)
  expect((await api(`/api/admin/users/${user.id}`, 'DELETE')).ok()).toBe(true)

  await page.goto('/system/agent')
  const toggle = page.getByRole('switch', { name: '启用 Agent 接入' })
  await expect(toggle).toBeEnabled()
  if (!await toggle.isChecked()) await toggle.check()
  await expect(toggle).toBeChecked()

  const endpoint = new URL('/mcp', origin)
  const callback = sdkLoopbackClient.redirectUris[0]
  const clientInformation = { client_id: sdkLoopbackClient.id, issuer: origin }
  let tokens: OAuthTokens | undefined
  let verifier = ''
  let authorizationCode = ''
  const provider: OAuthClientProvider = {
    redirectUrl: callback,
    clientMetadata: { redirect_uris: [callback], token_endpoint_auth_method: 'none' },
    clientInformation: () => clientInformation,
    tokens: () => tokens,
    saveTokens: value => { tokens = value },
    state: () => 'stage1-browser-test',
    redirectToAuthorization: async url => {
      await page.goto(url.href)
      await expect(page.getByRole('heading', { name: 'Agent 授权' })).toBeVisible()
      await page.screenshot({ path: `${screenshots}/authorization.png` })
      await page.route(callback + '**', async route => {
        const redirected = new URL(route.request().url())
        expect(redirected.searchParams.get('state')).toBe('stage1-browser-test')
        authorizationCode = redirected.searchParams.get('code') ?? ''
        await route.fulfill({ body: 'OAuth callback' })
      })
      await page.getByRole('button', { name: '同意所列权限' }).click()
      await expect(page).toHaveURL(new RegExp('^' + callback.replaceAll('.', '\\.') + '\\?'))
    },
    saveCodeVerifier: value => { verifier = value },
    codeVerifier: () => verifier,
  }
  const open = () => new StreamableHTTPClientTransport(endpoint, { authProvider: provider })
  const client = new Client({ name: 'stage1-playwright-sdk', version: '1' })
  const transport = open()
  await expect(client.connect(transport)).rejects.toBeInstanceOf(UnauthorizedError)
  await transport.finishAuth(authorizationCode)
  await client.connect(open())
  expect((await client.listTools()).tools.map(tool => tool.name)).toContain('user_purge')

  await page.goto('/system/agent')
  await expect(page.getByText('MCP SDK 本地测试', { exact: true })).toBeVisible()
  await page.screenshot({ path: `${screenshots}/connections.png` })
  const preview = await client.callTool({ name: 'user_purge', arguments: { userId: user.id } })
  expect(preview.structuredContent).toMatchObject({ state: 'approval_required', userId: user.id })
  const approvalId = preview.structuredContent?.approvalId
  await page.goto(String(preview.structuredContent?.approvalUrl))
  await expect(page.getByRole('heading', { name: '永久删除审批' })).toBeVisible()
  await page.screenshot({ path: `${screenshots}/approval.png` })
  await page.getByRole('button', { name: '确认永久删除' }).click()
  await expect(page.getByText('已确认，等待客户端提交')).toBeVisible()
  const completed = await client.callTool({ name: 'user_purge', arguments: { userId: user.id, approvalId } })
  expect(completed.structuredContent).toMatchObject({ state: 'queued', userId: user.id })
  expect((await client.callTool({ name: 'user_purge', arguments: { userId: user.id, approvalId } })).isError).toBe(true)

  const metadata = await (await page.request.get('/.well-known/oauth-authorization-server')).json()
  const initialRefresh = tokens?.refresh_token
  expect(initialRefresh).toBeTruthy()
  tokens = await refreshAuthorization(origin, { metadata, clientInformation, refreshToken: initialRefresh!, resource: endpoint })
  expect(tokens.refresh_token).not.toBe(initialRefresh)
  await client.close()
  const reconnected = new Client({ name: 'stage1-playwright-sdk', version: '1' })
  await reconnected.connect(open())
  expect((await reconnected.listTools()).tools.length).toBe(3)
  await page.goto('/system/agent')
  await page.getByRole('button', { name: 'MCP SDK 本地测试 更多操作' }).click()
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await page.getByRole('button', { name: '确认撤销' }).click()
  await expect(page.getByText('已撤销', { exact: true })).toBeVisible()
  expect((await page.request.get('/mcp', { headers: { authorization: `Bearer ${tokens.access_token}` } })).status()).toBe(401)
  await page.screenshot({ path: `${screenshots}/revoked.png` })
  await reconnected.close()
})
