import { seedRegisterVerification } from './verification-fixture'
import { mkdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { expect, test as base, type Page } from '@playwright/test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { refreshAuthorization, UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import type { OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import tools from '../fixtures/admin-tools.json' with { type: 'json' }
import { sdkLoopbackClient } from '../../../worker/mcp/clients'

const screenshots = 'development/screenshots/subpanel-mcp'
const password = 'correct horse battery staple'
const readTools = tools.filter(tool => tool.risk === 'read')
const readPermissions = [...new Set(readTools.map(tool => tool.permission))].sort()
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

test('authorizes an SDK connection, verifies the tool catalog and refuses a revoked connection', async ({ page, baseURL }) => {
  test.setTimeout(90_000)
  await runSdkScenario(page, baseURL!, false)
})

test('stage2 authorizes, refreshes and reconnects a read-only SDK client', async ({ page, baseURL }) => {
  await runSdkScenario(page, baseURL!, true)
})

async function listAllTools(client: Client): Promise<{ names: string[]; pages: number }> {
  const names: string[] = []
  let cursor: string | undefined
  let pages = 0
  do {
    const page = await client.listTools(cursor === undefined ? undefined : { cursor })
    names.push(...page.tools.map(tool => tool.name))
    cursor = page.nextCursor
    pages += 1
  } while (cursor !== undefined)
  return { names, pages }
}

// Seed the encrypted artifact normally produced after a successful upstream fetch.
async function seedSyncPreview(page: Page, sourceId: string, revision: number) {
  const localKv = '/cdn-cgi/local/explorer/api/storage/kv/namespaces'
  const response = await page.request.get(localKv)
  expect(response.ok()).toBe(true)
  const { result } = await response.json() as { result: { id: string; title: string }[] }
  const namespace = result.find(entry => entry.title === 'DATA')
  const localKey = process.env.DATA_ENCRYPTION_KEY
  if (!namespace || !localKey) throw new Error('Local KV fixture bindings are unavailable')
  const key = await crypto.subtle.importKey('raw', Buffer.from(localKey, 'base64url'), 'AES-GCM', false, ['encrypt'])
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const line = `ss://${btoa('aes-128-gcm:fixture')}@example.test:8388#sync`
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(line))
  const id = crypto.randomUUID()
  const saved = await page.request.put(`${localKv}/${namespace.id}/values/${encodeURIComponent('catalog:sync-preview:' + id)}`, {
    headers: { 'content-type': 'application/octet-stream' },
    data: Buffer.from(JSON.stringify({
      d1: true, revision, sourceId, format: 'uri-list', httpStatus: 200, durationMs: 1, startedAt: new Date().toISOString(),
      diff: { added: 1, updated: 0, missing: 0, duplicates: 0, parseFailed: 0, skipped: 0, filtered: 0 },
      content: { version: 1, algorithm: 'AES-GCM', iv: Buffer.from(iv).toString('base64url'),
        ciphertext: Buffer.from(encrypted).toString('base64url') },
    })),
  })
  expect(saved.ok()).toBe(true)
  return id
}

async function runSdkScenario(page: Page, baseURL: string, readOnly: boolean) {
  await mkdir(screenshots, { recursive: true })
  const prefix = readOnly ? 'stage3-read-only-' : 'stage3-'
  const state = readOnly ? 'stage2-browser-test' : 'stage1-browser-test'
  const origin = new URL(baseURL).origin
  const headers = { origin }
  const api = (path: string, method: string, data?: unknown) => page.request.fetch(path, { method, headers, data })
  if (!(await (await page.request.get('/api/bootstrap')).json()).initialized) {
    expect((await api('/api/setup', 'POST', { username: 'admin', password, setupSecret: process.env.BOOTSTRAP_SECRET })).status()).toBe(201)
  }
  expect((await api('/api/login', 'POST', { username: 'admin', password })).ok()).toBe(true)
  expect((await api('/api/admin/system/registration', 'PUT', { mode: 'invite' })).ok()).toBe(true)
  const { invitations: [invite] } = await (await api('/api/admin/invitations', 'POST', { type: 'batch', count: 1 })).json()
  const username = `mcp-test-${Date.now()}`
  const response = await api('/api/register', 'POST', {
    username, email: `${username}@example.com`, code: await seedRegisterVerification(`${username}@example.com`), inviteCode: invite.code, password,
  })
  expect(response.status()).toBe(201)
  const { user } = await response.json()
  expect((await api('/api/login', 'POST', { username: 'admin', password })).ok()).toBe(true)
  const post = async (path: string, data: unknown) => {
    const result = await api(path, 'POST', data)
    expect(result.ok(), await result.text()).toBe(true)
    return result.json()
  }
  const { plan } = await post('/api/admin/plan-definitions', {
    name: username, durationSeconds: 60,
  })

  await page.goto('/system/agent')
  const toggle = page.getByRole('switch', { name: '启用 MCP' })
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
      const authorization = await page.goto(url.href)
      expect(authorization?.status()).toBe(200)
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
  const { names: listedTools, pages: listPages } = await listAllTools(client)
  if (!readOnly) expect(listPages).toBeGreaterThan(1)
  expect(listedTools).toEqual(readOnly
    ? readTools.map(tool => tool.id) : tools.map(tool => tool.id))

  const search = await client.callTool({ name: 'user_search', arguments: { q: username, pageSize: 1 } })
  expect(search.structuredContent).toEqual({
    users: [{ id: user.id, username, role: 'user', enabled: true }], total: 1, page: 1, pageSize: 1,
  })
  const assignment = {
    userId: user.id, key: crypto.randomUUID(), assignment: { planId: plan.id, durationMode: 'inherit' },
  }
  if (readOnly) {
    expect(tokens?.scope?.split(' ').sort()).toEqual(readPermissions)
    expect(await client.callTool({ name: 'user_plan_assign', arguments: assignment }))
      .toMatchObject({ isError: true, content: [{ text: expect.stringContaining('FORBIDDEN') }] })
    const metadata = await (await page.request.get('/.well-known/oauth-authorization-server')).json()
    const initialRefresh = tokens?.refresh_token
    expect(initialRefresh).toBeTruthy()
    tokens = await refreshAuthorization(origin, { metadata, clientInformation, refreshToken: initialRefresh!, resource: endpoint })
    expect(tokens.refresh_token).not.toBe(initialRefresh)
    expect(tokens.scope?.split(' ').sort()).toEqual(readPermissions)
    await client.close()
    const reconnected = new Client({ name: sdkLoopbackClient.id, version: '1' })
    await reconnected.connect(open())
    expect((await listAllTools(reconnected)).names).toEqual(readTools.map(tool => tool.id))
    expect((await reconnected.callTool({ name: 'user_search', arguments: { q: username } })).structuredContent)
      .toEqual({ ...search.structuredContent, pageSize: 20 })
    // P4: the approved read-only client runs the notification connection test
    // (plan §13): list the notification operations, read a policy and a
    // delivery record, with channel secrets staying unreadable.
    const notificationTools = readTools
      .filter(tool => tool.permission === 'notifications.read' || tool.permission === 'mail.settings.read')
      .map(tool => tool.id).sort()
    expect(listedTools.filter(name => notificationTools.includes(name)).sort()).toEqual(notificationTools)
    const secondPlan = await api('/api/admin/plan-definitions', 'POST', {
      name: `${username}-p4`, durationSeconds: 60,
    })
    expect(secondPlan.status()).toBe(201)
    // Switch the plan.created producer to unified through the web admin API
    // so the read-only client has a real delivery record to read.
    expect((await api('/api/admin/notifications/channels/inapp', 'PATCH', { enabled: false })).status()).toBe(422)
    expect((await api('/api/admin/notifications/channels/telegram', 'PATCH', { enabled: true })).ok()).toBe(true)
    expect((await api('/api/admin/notifications/policies', 'PATCH', {
      eventId: 'plan.created', channelId: 'inapp', priority: 'optional',
    })).status()).toBe(422)
    const switched = await api('/api/admin/notifications/producer-modes', 'PATCH',
      { eventKey: 'plan.created', channelId: 'telegram', mode: 'unified' })
    expect(switched.ok(), await switched.text()).toBe(true)
    const unifiedPlan = await api('/api/admin/plan-definitions', 'POST', {
      name: `${username}-p4-unified`, durationSeconds: 60,
    })
    expect(unifiedPlan.status()).toBe(201)
    expect((await reconnected.callTool({ name: 'notification_center_events_list', arguments: {} })).structuredContent)
      .toMatchObject({ events: expect.arrayContaining([expect.objectContaining({ id: 'plan.created' })]) })
    const policyRead = await reconnected.callTool({ name: 'notification_center_policies_list', arguments: {} })
    const policies = (policyRead.structuredContent as { policies: Array<{ eventId: string; channelId: string; priority: string }> }).policies
    expect(policies.map(policy => policy.channelId)).not.toContain('inapp')
    expect(policies).toContainEqual(expect.objectContaining({ eventId: 'user_plan.assigned', channelId: 'email', priority: 'optional' }))
    const channelsRead = await reconnected.callTool({ name: 'notification_center_channels_list', arguments: {} })
    expect((channelsRead.structuredContent as { channels: Array<{ id: string }> }).channels.map(channel => channel.id))
      .not.toContain('inapp')
    const channelsText = JSON.stringify(channelsRead.structuredContent)
    expect(channelsText).toContain('botTokenRef')
    expect(channelsText).not.toContain(process.env.TELEGRAM_BOT_TOKEN ?? 'no-token-env')
    expect(channelsText).not.toContain(process.env.TELEGRAM_WEBHOOK_SECRET ?? 'no-secret-env')
    const mailRead = await reconnected.callTool({ name: 'system_mail_list', arguments: {} })
    expect(Object.keys((mailRead.structuredContent as { settings: Record<string, unknown> }).settings).sort())
      .toEqual(['from', 'provider', 'resendApiKeySet', 'smtpHost', 'smtpPasswordSet', 'smtpPort', 'smtpUser'])
    const deliveryRead = await reconnected.callTool({ name: 'notification_center_deliveries_list', arguments: {} })
    expect((deliveryRead.structuredContent as { items: Array<{ channel_id: string }>; total: number }).total)
      .toBeGreaterThanOrEqual(1)
    await page.goto('/system/agent')
    await expect(page.getByText('MCP SDK 本地测试', { exact: true }).first()).toBeVisible()
    await page.screenshot({ path: `${screenshots}/stage3-read-only-connections.png` })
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
  const missingUser = await api(`/api/admin/users/${'x'.repeat(513)}/plans`, 'POST', assignment.assignment)
  expect(missingUser.status()).toBe(404)
  const webAssignment = await api(`/api/admin/users/${user.id}/plans`, 'POST', assignment.assignment)
  expect(webAssignment.status()).toBe(201)
  const { instance } = await webAssignment.json()
  expect(instance).toMatchObject({ user_id: user.id, plan_id: plan.id, status: 'active' })
  expect(instance.expires_at - instance.starts_at).toBe(expiresAt - startsAt)
  const previewResponse = await page.request.get(`/api/admin/plan-definitions/${plan.id}/preview`)
  expect(previewResponse.status()).toBe(200)
  const planPreview = await previewResponse.json()
  expect((await client.callTool({ name: 'plan_definitions_preview_saved', arguments: { planId: plan.id } })).structuredContent)
    .toEqual(planPreview)
  // Only the canonical plan-definitions endpoint is supported.
  expect((await page.request.get(`/api/admin/plans/${plan.id}/preview`)).status()).toBe(404)
  expect((await client.callTool({ name: 'plan_definitions_preview_saved', arguments: { planId: plan.id } })).structuredContent)
    .toEqual(planPreview)

  const definitions = await page.request.get(`/api/admin/plan-definitions/${plan.id}`)
  expect(definitions.status()).toBe(200)
  expect((await client.callTool({ name: 'plan_definitions_detail', arguments: { planId: plan.id } })).structuredContent)
    .toEqual(await definitions.json())

  const webRenewal = await api(`/api/admin/user-plans/${instance.id}/renew`, 'POST', { durationSeconds: 30, version: instance.version })
  expect(webRenewal.status()).toBe(200)
  const { instance: renewedInWeb } = await webRenewal.json()
  const toolRenewal = await client.callTool({
    name: 'user_plan_renew', arguments: { id: assignmentId, durationSeconds: 30, version: 1 },
  })
  expect(toolRenewal.structuredContent).toMatchObject({
    instance: { id: assignmentId, status: renewedInWeb.status, version: renewedInWeb.version, expires_at: expiresAt + 30_000 },
  })
  expect(renewedInWeb.expires_at - instance.expires_at).toBe(30_000)

  const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args })
  const approve = async (
    name: string, args: Record<string, unknown>, title: string, button: string, screenshot: string,
  ) => {
    const preview = await call(name, args)
    expect(preview.structuredContent).toMatchObject({
      state: 'approval_required', approvalId: expect.any(String), approvalUrl: expect.any(String),
    })
    await page.goto(String(preview.structuredContent?.approvalUrl))
    await expect(page.getByRole('heading', { name: title })).toBeVisible()
    await page.screenshot({ path: `${screenshots}/stage3-r2-${screenshot}.png` })
    await page.getByRole('button', { name: button }).click()
    await expect(page.getByText('已确认，等待客户端提交')).toBeVisible()
    return call(name, { ...args, approvalId: preview.structuredContent?.approvalId })
  }

  const { plan: unusedPlan } = await post('/api/admin/plan-definitions', {
    name: `${username}-unused`, durationSeconds: 60,
  })
  expect((await approve('plan_definitions_delete_permanent', { planId: unusedPlan.id },
    '删除套餐审批', '确认删除套餐', 'delete-plan')).structuredContent)
    .toMatchObject({ state: 'deleted', planId: unusedPlan.id })

  const { instance: permanent } = await post(`/api/admin/users/${user.id}/plans`, {
    planId: plan.id, durationMode: 'permanent',
  })
  expect((await approve('user_plans_batch_revoke', { instanceIds: [permanent.id] },
    '批量撤销审批', '确认批量撤销', 'batch-revoke')).structuredContent)
    .toMatchObject({ state: 'queued', count: 1, taskId: expect.any(String) })

  const codes = await call('redeem_codes_create', { planId: plan.id, key: crypto.randomUUID() })
  expect(codes.structuredContent).toMatchObject({ deliveryId: expect.any(String), deliveryUrl: expect.any(String) })
  await page.goto(String(codes.structuredContent?.deliveryUrl))
  await expect(page.getByRole('heading', { name: '兑换码交付' })).toBeVisible()
  const deliveredCode = page.locator('li code')
  await expect(deliveredCode).toHaveCount(1)
  await page.screenshot({ path: `${screenshots}/stage3-r2-redeem-delivery.png`, mask: [deliveredCode] })
  // N06: the one-time delivery is claimed with POST; a GET no longer consumes it.
  expect((await page.request.get(`/api/admin/plan-deliveries/${codes.structuredContent?.deliveryId}`)).status()).not.toBe(200)
  expect((await page.request.post(`/api/admin/plan-deliveries/${codes.structuredContent?.deliveryId}`, { headers: { origin: new URL(page.url()).origin } })).status()).toBe(409)

  const { source } = await post('/api/admin/catalog/sources', {
    type: 'manual', name: `${username}-source`,
    content: `ss://${btoa('aes-128-gcm:fixture')}@example.test:8388#fixture`,
  })
  expect((await approve('catalog_sources_delete', { sourceId: source.id },
    '删除节点来源审批', '确认删除来源', 'delete-source')).structuredContent)
    .toMatchObject({ state: 'deleted', sourceId: source.id })

  const { source: remoteSource } = await post('/api/admin/catalog/sources', {
    type: 'remote', name: `${username}-remote`, url: 'https://example.com/subscription',
    refreshIntervalMinutes: 60, enabled: false,
  })
  const { revision } = await (await page.request.get('/api/admin/catalog')).json()
  const syncPreviewId = await seedSyncPreview(page, remoteSource.id, revision)
  expect((await approve('catalog_sources_confirm_sync_create', { sourceId: remoteSource.id, previewId: syncPreviewId },
    '提交来源同步审批', '确认提交同步', 'confirm-sync')).structuredContent)
    .toMatchObject({
      success: true, source: { id: remoteSource.id },
      changes: { added: 1, updated: 0, removed: 0 }, filtered: 0, durationMs: 1, lastSuccessAt: expect.any(String),
    })
  const afterSync = await (await page.request.get('/api/admin/catalog')).json()
  const webSyncPreviewId = await seedSyncPreview(page, remoteSource.id, afterSync.revision)
  const webSync = await api(`/api/admin/catalog/sources/${remoteSource.id}/confirm-sync`, 'POST', { previewId: webSyncPreviewId })
  expect(webSync.status()).toBe(200)
  expect(await webSync.json()).toMatchObject({
    success: true, source: { id: remoteSource.id },
    changes: { added: 0, updated: 0, removed: 0 }, filtered: 0, durationMs: 1, lastSuccessAt: expect.any(String),
  })
  const syncAudit = await page.request.get('/api/admin/audit-logs?action=catalog.source.confirm_sync')
  expect(syncAudit.status()).toBe(200)
  const { logs: syncLogs } = await syncAudit.json() as { logs: { target_id: string; detail: string }[] }
  expect(syncLogs.filter(log => log.target_id === remoteSource.id).map(log => JSON.parse(log.detail).source).sort())
    .toEqual(['mcp', 'web'])

  const selection = { ids: [user.id], operation: { action: 'assign', templateId: plan.id } }
  const picked = await call('compile_jobs_batch_preview_create', selection)
  expect(picked.structuredContent).toMatchObject({ previewId: expect.any(String), fingerprint: expect.any(String) })
  const batch = await approve('compile_jobs_batch_create', {
    ...selection, previewId: picked.structuredContent?.previewId, fingerprint: picked.structuredContent?.fingerprint,
  }, '批量订阅变更审批', '确认提交批量变更', 'compile-batch')
  expect(batch.structuredContent).toMatchObject({ created: true, job: { id: expect.any(String), status: 'queued', total: 1 } })
  const { job: mcpJob } = batch.structuredContent as { job: { id: string; status: string; total: number } }
  const { invitations: [webInvite] } = await post('/api/admin/invitations', { type: 'batch', count: 1 })
  const webUsername = `compile-web-${Date.now()}`
  const webRegistration = await api('/api/register', 'POST', {
    username: webUsername, email: `${webUsername}@example.com`, code: await seedRegisterVerification(`${webUsername}@example.com`), inviteCode: webInvite.code, password,
  })
  expect(webRegistration.status()).toBe(201)
  const { user: webUser } = await webRegistration.json()
  expect((await api('/api/login', 'POST', { username: 'admin', password })).ok()).toBe(true)
  const webSelection = { ...selection, ids: [webUser.id] }
  const webPreview = await post('/api/admin/compile-jobs/batch/preview', webSelection)
  const confirmation = { ...webSelection, previewId: webPreview.previewId, fingerprint: webPreview.fingerprint }
  const submitWeb = () => api('/api/admin/compile-jobs/batch', 'POST', confirmation)
  const webBatch = await submitWeb()
  expect(webBatch.status()).toBe(201)
  const { job: webJob } = await webBatch.json()
  expect(webJob).toMatchObject({ status: mcpJob.status, total: mcpJob.total })
  const webBatchReplay = await submitWeb()
  expect(webBatchReplay.status()).toBe(200)
  expect(await webBatchReplay.json()).toMatchObject({ job: { id: webJob.id } })

  const exported = await call('compile_jobs_items_list', { jobId: mcpJob.id })
  const webItems = await page.request.get(`/api/admin/compile-jobs/${webJob.id}/items`)
  expect(webItems.status()).toBe(200)
  expect(await webItems.json()).toEqual({
    items: [{ id: webUser.id, outcome: null, errorCode: null, copyId: null }],
  })
  expect(exported.structuredContent).toEqual({
    items: [{ id: user.id, outcome: null, errorCode: null, copyId: null }],
  })
  const audit = await page.request.get('/api/admin/audit-logs?pageSize=100')
  expect(audit.status()).toBe(200)
  const { logs } = await audit.json() as { logs: { action: string; target_id: string; detail: string }[] }
  for (const [job, source] of [[mcpJob, 'mcp'], [webJob, 'web']] as const) {
    const jobAudits = logs.filter(log => log.target_id === job.id)
    expect(jobAudits).toHaveLength(1)
    expect(jobAudits[0].action).toBe('subscription_batch.created')
    expect(JSON.parse(jobAudits[0].detail)).toMatchObject({ source })
  }

  const webRun = await api(`/api/admin/compile-jobs/${webJob.id}/run`, 'POST')
  expect(webRun.status()).toBe(200)
  const completedJob = { status: 'completed', total: 1, compiled: 1, failures: 0, processed: 1, busy: 0 }
  expect(await webRun.json()).toMatchObject({ job: { id: webJob.id, ...completedJob } })
  const mcpRun = await call('compile_jobs_run', { jobId: mcpJob.id })
  expect(mcpRun.structuredContent).toMatchObject({ job: { id: mcpJob.id, ...completedJob } })
  const webRunItems = await page.request.get(`/api/admin/compile-jobs/${webJob.id}/items`)
  expect(webRunItems.status()).toBe(200)
  expect(await webRunItems.json()).toEqual({
    items: [{ id: webUser.id, outcome: 'applied', errorCode: null, copyId: null }],
  })
  expect((await call('compile_jobs_items_list', { jobId: mcpJob.id })).structuredContent).toEqual({
    items: [{ id: user.id, outcome: 'applied', errorCode: null, copyId: null }],
  })
  const runAudit = await page.request.get('/api/admin/audit-logs?pageSize=100')
  expect(runAudit.status()).toBe(200)
  const { logs: runLogs } = await runAudit.json() as { logs: typeof logs }
  for (const [job, source] of [[mcpJob, 'mcp'], [webJob, 'web']] as const) {
    const jobAudits = runLogs.filter(log => log.target_id === job.id)
    expect(jobAudits.map(log => log.action).sort()).toEqual(['compile_job.run', 'subscription_batch.created'])
    expect(JSON.parse(jobAudits.find(log => log.action === 'compile_job.run')!.detail)).toMatchObject({ source })
  }

  expect((await api(`/api/admin/users/${webUser.id}`, 'DELETE')).ok()).toBe(true)
  expect((await api(`/api/admin/users/${user.id}`, 'DELETE')).ok()).toBe(true)

  await page.goto('/system/agent')
  await expect(page.getByText('MCP SDK 本地测试', { exact: true }).first()).toBeVisible()
  await page.screenshot({ path: `${screenshots}/stage3-connections.png` })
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
  await page.screenshot({ path: `${screenshots}/stage3-approval.png` })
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
  expect((await listAllTools(reconnected)).names).toEqual(tools.map(tool => tool.id))
  const agentSettings = await page.request.get('/api/admin/system/agent')
  expect(agentSettings.ok()).toBe(true)
  const { connections } = await agentSettings.json()
  const [newest] = connections
  expect(newest).toMatchObject({ client: sdkLoopbackClient.name, status: 'active' })
  expect((await api(`/api/admin/system/agent/${newest.id}`, 'PATCH', {
    action: 'restrict', permissions: ['users.read'],
  })).ok()).toBe(true)
  expect((await listAllTools(reconnected)).names).toEqual(['user_search'])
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
  await page.screenshot({ path: `${screenshots}/stage3-revoked.png` })
  await reconnected.close()
}
