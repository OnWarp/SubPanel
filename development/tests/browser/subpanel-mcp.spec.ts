import { mkdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { expect, test as base, type Page } from '@playwright/test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { refreshAuthorization, UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import type { OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import { sdkLoopbackClient } from '../../../worker/mcp/clients'

const screenshots = 'development/screenshots/subpanel-mcp'
const password = 'correct horse battery staple'
const callback = new URL(sdkLoopbackClient.redirectUris[0])

const test = base.extend<{ oauthCallback: void }>({
  // Playwright requires fixture dependencies to be destructured, including an empty set.
  // eslint-disable-next-line no-empty-pattern
  oauthCallback: [async ({}, runTest) => {
    const server = createServer((request, response) => {
      const path = new URL(request.url ?? '/', callback).pathname
      response.writeHead(path === callback.pathname ? 200 : 404, { 'Content-Type': 'text/plain' })
      response.end('OAuth callback')
    })
    server.listen(Number(callback.port), callback.hostname)
    await once(server, 'listening')
    try {
      await runTest()
    } finally {
      server.close()
      server.closeAllConnections()
    }
  }, { auto: true }],
})

test('authorizes an SDK connection, verifies all three tools and refuses a revoked connection', async ({ page, baseURL }) => {
  await runSdkScenario(page, baseURL!, false)
})

test('stage2 authorizes, refreshes and reconnects a read-only SDK client', async ({ page, baseURL }) => {
  await runSdkScenario(page, baseURL!, true)
})

async function runSdkScenario(page: Page, baseURL: string, readOnly: boolean) {
  await mkdir(screenshots, { recursive: true })
  const prefix = readOnly ? 'stage2-' : ''
  const state = readOnly ? 'stage2-browser-test' : 'stage1-browser-test'
  const origin = new URL(baseURL).origin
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
  const post = async (path: string, data: unknown) => {
    const result = await api(path, 'POST', data)
    expect(result.ok(), await result.text()).toBe(true)
    return result.json()
  }
  const { group } = await post('/api/admin/catalog/groups', {
    name: username, sourceIds: [], includedNodeIds: [], excludedNodeIds: [], nodeOrder: [],
  })
  const { plan } = await post('/api/admin/plan-definitions', {
    name: username, nodeGroupIds: [group.id], durationSeconds: 60,
  })

  await page.goto('/system/agent')
  const toggle = page.getByRole('switch', { name: '启用 Agent 接入' })
  await expect(toggle).toBeEnabled()
  if (!await toggle.isChecked()) await toggle.click()
  await expect(toggle).toBeChecked()

  const endpoint = new URL('/mcp', origin)
  const clientInformation = { client_id: sdkLoopbackClient.id, issuer: origin }
  let tokens: OAuthTokens | undefined
  let verifier = ''
  let authorizationCode = ''
  const provider: OAuthClientProvider = {
    redirectUrl: callback,
    clientMetadata: { redirect_uris: [callback.href], token_endpoint_auth_method: 'none' },
    clientInformation: () => clientInformation,
    tokens: () => tokens,
    saveTokens: value => { tokens = value },
    state: () => state,
    redirectToAuthorization: async url => {
      await page.goto(url.href)
      await expect(page.getByRole('heading', { name: 'Agent 授权' })).toBeVisible()
      await page.screenshot({ path: `${screenshots}/${prefix}authorization.png` })
      await page.getByRole('button', { name: readOnly ? '同意只读授权' : '同意所列权限' }).click()
      await expect(page).toHaveURL(url => url.origin === callback.origin && url.pathname === callback.pathname)
      const redirected = new URL(page.url())
      expect(redirected.searchParams.get('state')).toBe(state)
      authorizationCode = redirected.searchParams.get('code') ?? ''
      expect(authorizationCode).toBeTruthy()
    },
    saveCodeVerifier: value => { verifier = value },
    codeVerifier: () => verifier,
  }
  const open = () => new StreamableHTTPClientTransport(endpoint, { authProvider: provider })
  const client = new Client({ name: sdkLoopbackClient.id, version: '1' })
  const transport = open()
  await client.connect(transport).then(
    () => { throw new Error('SDK initialized before OAuth consent') },
    error => { if (!(error instanceof UnauthorizedError)) throw error },
  )
  await transport.finishAuth(authorizationCode)
  await client.connect(open())
  expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(readOnly
    ? ['user_search'] : ['user_plan_assign', 'user_purge', 'user_search'])

  const search = await client.callTool({ name: 'user_search', arguments: { q: username, pageSize: 1 } })
  expect(search.structuredContent).toEqual({
    users: [{ id: user.id, username, role: 'user', enabled: true }], total: 1, page: 1, pageSize: 1,
  })
  const assignment = {
    userId: user.id, key: crypto.randomUUID(), assignment: { planId: plan.id, durationMode: 'inherit' },
  }
  if (readOnly) {
    expect(tokens?.scope).toBe('users.read')
    expect(await client.callTool({ name: 'user_plan_assign', arguments: assignment }))
      .toMatchObject({ isError: true, content: [{ text: expect.stringContaining('FORBIDDEN') }] })
    const metadata = await (await page.request.get('/.well-known/oauth-authorization-server')).json()
    const initialRefresh = tokens?.refresh_token
    expect(initialRefresh).toBeTruthy()
    tokens = await refreshAuthorization(origin, { metadata, clientInformation, refreshToken: initialRefresh!, resource: endpoint })
    expect(tokens.refresh_token).not.toBe(initialRefresh)
    expect(tokens.scope).toBe('users.read')
    await client.close()
    const reconnected = new Client({ name: sdkLoopbackClient.id, version: '1' })
    await reconnected.connect(open())
    expect((await reconnected.listTools()).tools.map(tool => tool.name)).toEqual(['user_search'])
    expect((await reconnected.callTool({ name: 'user_search', arguments: { q: username } })).structuredContent)
      .toEqual({ ...search.structuredContent, pageSize: 20 })
    await page.goto('/system/agent')
    await expect(page.getByText('MCP SDK 本地测试', { exact: true }).first()).toBeVisible()
    await page.screenshot({ path: `${screenshots}/stage2-connections.png` })
    await reconnected.close()
    return
  }
  const assign = (args: typeof assignment) => client.callTool({ name: 'user_plan_assign', arguments: args })
  const [first, retry] = await Promise.all([assign(assignment), assign(assignment)])
  expect(first.structuredContent).toMatchObject({ assignmentId: expect.any(String), userId: user.id, planId: plan.id })
  expect(retry.structuredContent).toEqual(first.structuredContent)
  const { assignmentId, startsAt, expiresAt } = first.structuredContent as {
    assignmentId: string; startsAt: number; expiresAt: number
  }
  expect(expiresAt - startsAt).toBe(60_000)
  const conflict = await assign({ ...assignment, assignment: { ...assignment.assignment, durationMode: 'permanent' } })
  expect(conflict).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('IDEMPOTENCY_CONFLICT') }] })
  const plans = await page.request.get(`/api/admin/users/${user.id}/plans`)
  expect(plans.ok()).toBe(true)
  expect((await plans.json()).instances).toMatchObject([{ id: assignmentId, plan_id: plan.id }])
  expect((await api(`/api/admin/users/${user.id}`, 'DELETE')).ok()).toBe(true)

  await page.goto('/system/agent')
  await expect(page.getByText('MCP SDK 本地测试', { exact: true }).first()).toBeVisible()
  await page.screenshot({ path: `${screenshots}/connections.png` })
  const preview = await client.callTool({ name: 'user_purge', arguments: { userId: user.id } })
  expect(preview.structuredContent).toMatchObject({ state: 'approval_required', userId: user.id })
  const approvalId = preview.structuredContent?.approvalId
  const purge = () => client.callTool({ name: 'user_purge', arguments: { userId: user.id, approvalId } })
  const selfConfirmed = await client.callTool({
    name: 'user_purge', arguments: { userId: user.id, approvalId, confirmed: true },
  })
  expect(selfConfirmed).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('VALIDATION_FAILED') }] })
  expect(await purge()).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('APPROVAL_EXPIRED') }] })
  const recycledSearch = () => client.callTool({ name: 'user_search', arguments: { q: username, deleted: 'only' } })
  expect((await recycledSearch()).structuredContent).toMatchObject({ total: 1 })
  await page.goto(String(preview.structuredContent?.approvalUrl))
  await expect(page.getByRole('heading', { name: '永久删除审批' })).toBeVisible()
  await page.screenshot({ path: `${screenshots}/approval.png` })
  await page.getByRole('button', { name: '确认永久删除' }).click()
  await expect(page.getByText('已确认，等待客户端提交')).toBeVisible()
  const completed = await purge()
  expect(completed).toMatchObject({ structuredContent: { state: 'queued', userId: user.id } })
  expect((await purge()).isError).toBe(true)
  expect((await recycledSearch()).structuredContent).toMatchObject({ total: 0 })

  const metadata = await (await page.request.get('/.well-known/oauth-authorization-server')).json()
  const initialRefresh = tokens?.refresh_token
  expect(initialRefresh).toBeTruthy()
  tokens = await refreshAuthorization(origin, { metadata, clientInformation, refreshToken: initialRefresh!, resource: endpoint })
  expect(tokens.refresh_token).not.toBe(initialRefresh)
  await client.close()
  const reconnected = new Client({ name: sdkLoopbackClient.id, version: '1' })
  await reconnected.connect(open())
  expect((await reconnected.listTools()).tools.length).toBe(3)
  const agentSettings = await page.request.get('/api/admin/system/agent')
  expect(agentSettings.ok()).toBe(true)
  const { connections } = await agentSettings.json()
  const [newest] = connections
  expect(newest).toMatchObject({ client: sdkLoopbackClient.name, status: 'active' })
  expect((await api(`/api/admin/system/agent/${newest.id}`, 'PATCH', {
    action: 'restrict', permissions: ['users.read'],
  })).ok()).toBe(true)
  expect((await reconnected.listTools()).tools.map(tool => tool.name)).toEqual(['user_search'])
  expect((await reconnected.callTool({ name: 'user_search', arguments: { q: username } })).structuredContent)
    .toMatchObject({ total: 0 })
  expect(await reconnected.callTool({ name: 'user_plan_assign', arguments: assignment }))
    .toMatchObject({ isError: true, content: [{ text: expect.stringContaining('FORBIDDEN') }] })
  await page.goto('/system/agent')
  await page.getByRole('button', { name: 'MCP SDK 本地测试 更多操作' }).first().click()
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await page.getByRole('button', { name: '确认撤销' }).click()
  await expect(page.getByRole('listitem').filter({ hasText: 'MCP SDK 本地测试' }).first()
    .getByText('已撤销', { exact: true })).toBeVisible()
  expect((await page.request.get('/mcp', { headers: { authorization: `Bearer ${tokens.access_token}` } })).status()).toBe(401)
  await page.screenshot({ path: `${screenshots}/revoked.png` })
  await reconnected.close()
}
