import { createFixtureAccount } from './helpers'
import { env, exports } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import mcpMigration from '../../../migrations/0050_mcp_admin.sql?raw'
import approvalsMigration from '../../../migrations/0052_plan_mcp_tasks.sql?raw'
import { ACCOUNTS_D1_READY_KEY, markModuleReady } from '../../../worker/db/module-switch'
import { tokenDigest } from '../../../worker/mcp/oauth'
import { app as workerApp } from '../../../worker/app'
import { splitSqlStatements } from './d1'
import { enableD1Modules, jsonRequest, login, resetData, setupAdmin, TEST_ORIGIN, withCookie } from './helpers'

type Ticket = {
  id: number
  userId: string
  username: string
  title: string
  level: 0 | 1
  status: 'open' | 'closed'
  createdAt: string
  updatedAt: string
  lastReplyBy: 'user' | 'admin' | null
  lastReplyAt: string | null
}

type TicketReply = {
  id: number
  ticketId: number
  authorId: string
  authorRole: 'user' | 'admin'
  body: string
  createdAt: string
}

type Notice = {
  id: number
  title: string
  body: string
  sortOrder: number
  visible: boolean
  publishedAt: string
  createdAt: string
  updatedAt: string
}

type ErrorBody = { error: { code: string, message: string } }

beforeEach(async () => {
  await resetData()
  await enableD1Modules()
  await setupAdmin()
})

async function expectError(response: Response, status: number, code: string): Promise<void> {
  expect(response.status).toBe(status)
  const body = await response.json() as ErrorBody
  expect(body.error.code).toBe(code)
  expect(body.error.message.endsWith('。')).toBe(false)
  expect(body.error.message.endsWith('.')).toBe(false)
}

async function provisionUser(
  adminCookie: string,
  username: string,
  password: string,
): Promise<{ id: string, cookie: string }> {
  const redeemed = await createFixtureAccount(username, password)
  expect(redeemed.status).toBe(201)
  const users = await (await exports.default.fetch(`${TEST_ORIGIN}/api/admin/users`, withCookie(adminCookie))).json() as {
    users: Array<{ id: string, username: string }>
  }
  const user = users.users.find((item) => item.username === username)
  if (!user) throw new Error(`missing user ${username}`)
  return { id: user.id, cookie: await login(username, password) }
}

function call(cookie: string, method: string, path: string, body?: unknown): Promise<Response> {
  const init = body === undefined
    ? withCookie(cookie, { method, headers: method === 'GET' ? {} : { origin: TEST_ORIGIN } })
    : jsonRequest(body, withCookie(cookie, { method }))
  return exports.default.fetch(`${TEST_ORIGIN}${path}`, init)
}

async function createTicket(
  cookie: string,
  body: { title: string, body: string, level?: 0 | 1 },
): Promise<Ticket> {
  const response = await call(cookie, 'POST', '/api/tickets', { level: 0, ...body })
  expect(response.status).toBe(201)
  return (await response.json() as { ticket: Ticket }).ticket
}

async function readThread(cookie: string, path: string): Promise<{ ticket: Ticket, replies: TicketReply[] }> {
  const response = await call(cookie, 'GET', path)
  expect(response.status).toBe(200)
  return response.json() as Promise<{ ticket: Ticket, replies: TicketReply[] }>
}

async function createNotice(
  admin: string,
  body: { title: string, body: string, sortOrder?: number, visible?: boolean, publishedAt?: string },
): Promise<Notice> {
  const response = await call(admin, 'POST', '/api/admin/notices', body)
  expect(response.status).toBe(201)
  return (await response.json() as { notice: Notice }).notice
}

describe('tickets', () => {
  it('isolates tickets to their owner and guards the admin queue', async () => {
    const admin = await login()
    const alice = await provisionUser(admin, 'ticket-alice', 'alice ticket password')
    const bob = await provisionUser(admin, 'ticket-bob', 'bob ticket password')

    await expectError(
      await exports.default.fetch(`${TEST_ORIGIN}/api/tickets`),
      401,
      'AUTH_REQUIRED',
    )

    const ticket = await createTicket(alice.cookie, {
      title: '节点无法连接',
      body: '今天上午开始连不上，换了好几个客户端',
      level: 1,
    })
    expect(ticket).toMatchObject({
      userId: alice.id,
      username: 'ticket-alice',
      title: '节点无法连接',
      level: 1,
      status: 'open',
      lastReplyBy: 'user',
    })
    expect(ticket.lastReplyAt).toEqual(expect.any(String))

    const aliceList = await call(alice.cookie, 'GET', '/api/tickets')
    expect(aliceList.status).toBe(200)
    expect((await aliceList.json() as { tickets: Ticket[] }).tickets.map((item) => item.id)).toEqual([ticket.id])

    const bobList = await call(bob.cookie, 'GET', '/api/tickets')
    expect(bobList.status).toBe(200)
    expect((await bobList.json() as { tickets: Ticket[] }).tickets).toEqual([])

    await expectError(await call(bob.cookie, 'GET', `/api/tickets/${ticket.id}`), 404, 'TICKET_NOT_FOUND')
    await expectError(
      await call(bob.cookie, 'POST', `/api/tickets/${ticket.id}/replies`, { body: '越权回复' }),
      404,
      'TICKET_NOT_FOUND',
    )
    await expectError(await call(bob.cookie, 'POST', `/api/tickets/${ticket.id}/close`, {}), 404, 'TICKET_NOT_FOUND')
    await expectError(await call(alice.cookie, 'GET', '/api/admin/tickets'), 403, 'ADMIN_REQUIRED')

    const adminThread = await readThread(admin, `/api/admin/tickets/${ticket.id}`)
    expect(adminThread.ticket.username).toBe('ticket-alice')
    expect(adminThread.replies).toHaveLength(1)
    expect(adminThread.replies[0]).toMatchObject({ authorId: alice.id, authorRole: 'user', body: '今天上午开始连不上，换了好几个客户端' })

    const queue = await call(admin, 'GET', '/api/admin/tickets')
    expect(queue.status).toBe(200)
    expect(await queue.json()).toMatchObject({ total: 1, page: 1, pageSize: 20 })

    await expectError(
      await call(alice.cookie, 'POST', '/api/tickets', { title: '', body: '正文', level: 0 }),
      422,
      'VALIDATION_FAILED',
    )
    await expectError(
      await call(alice.cookie, 'POST', '/api/tickets', { title: '标题', body: '', level: 0 }),
      422,
      'VALIDATION_FAILED',
    )
    await expectError(
      await call(alice.cookie, 'POST', '/api/tickets', { title: '标题', body: '正文', level: 2 }),
      422,
      'VALIDATION_FAILED',
    )
    await expectError(await call(alice.cookie, 'GET', '/api/tickets/not-a-number'), 404, 'TICKET_NOT_FOUND')
  })

  it('runs create -> reply -> close and reopens on an admin reply', async () => {
    const admin = await login()
    const alice = await provisionUser(admin, 'lifecycle-user', 'lifecycle password')
    const ticket = await createTicket(alice.cookie, {
      title: '订阅更新失败',
      body: '订阅链接更新后客户端没有新节点',
      level: 0,
    })

    const firstReply = await call(alice.cookie, 'POST', `/api/tickets/${ticket.id}/replies`, { body: '已重启客户端，仍然没有' })
    expect(firstReply.status).toBe(200)
    const firstReplyBody = await firstReply.json() as { ticket: Ticket, reply: TicketReply }
    expect(firstReplyBody.reply).toMatchObject({ authorRole: 'user', body: '已重启客户端，仍然没有' })
    expect(firstReplyBody.ticket.lastReplyBy).toBe('user')

    const closed = await call(alice.cookie, 'POST', `/api/tickets/${ticket.id}/close`, {})
    expect(closed.status).toBe(200)
    expect((await closed.json() as { ticket: Ticket }).ticket.status).toBe('closed')
    await expectError(
      await call(alice.cookie, 'POST', `/api/tickets/${ticket.id}/replies`, { body: '关单后回复' }),
      409,
      'TICKET_CLOSED',
    )

    const adminReply = await call(admin, 'POST', `/api/admin/tickets/${ticket.id}/replies`, { body: '已定位到缓存问题，请重新拉取' })
    expect(adminReply.status).toBe(200)
    const adminReplyBody = await adminReply.json() as { ticket: Ticket, reply: TicketReply, reopened: boolean }
    expect(adminReplyBody.reopened).toBe(true)
    expect(adminReplyBody.ticket.status).toBe('open')
    expect(adminReplyBody.ticket.lastReplyBy).toBe('admin')
    expect(adminReplyBody.reply.authorRole).toBe('admin')

    const userReply = await call(alice.cookie, 'POST', `/api/tickets/${ticket.id}/replies`, { body: '好，已经恢复，谢谢' })
    expect(userReply.status).toBe(200)

    const thread = await readThread(alice.cookie, `/api/tickets/${ticket.id}`)
    expect(thread.replies.map((reply) => reply.body)).toEqual([
      '订阅链接更新后客户端没有新节点',
      '已重启客户端，仍然没有',
      '已定位到缓存问题，请重新拉取',
      '好，已经恢复，谢谢',
    ])

    const closedAgain = await call(admin, 'POST', `/api/admin/tickets/${ticket.id}/close`, {})
    expect(closedAgain.status).toBe(200)
    await expectError(
      await call(admin, 'POST', `/api/admin/tickets/${ticket.id}/close`, {}),
      409,
      'TICKET_ALREADY_CLOSED',
    )

    const reopened = await call(admin, 'POST', `/api/admin/tickets/${ticket.id}/reopen`, {})
    expect(reopened.status).toBe(200)
    expect((await reopened.json() as { ticket: Ticket }).ticket.status).toBe('open')
    await expectError(
      await call(admin, 'POST', `/api/admin/tickets/${ticket.id}/reopen`, {}),
      409,
      'TICKET_ALREADY_OPEN',
    )
  })

  it('filters and paginates the admin queue by last reply', async () => {
    const admin = await login()
    const alice = await provisionUser(admin, 'queue-alice', 'queue alice password')
    const bob = await provisionUser(admin, 'queue-bob', 'queue bob password')

    const oldest = await createTicket(alice.cookie, { title: '最早工单', body: '一' })
    const middle = await createTicket(bob.cookie, { title: '中间工单', body: '二' })
    const newest = await createTicket(alice.cookie, { title: '最新工单', body: '三' })

    await env.DB.prepare('UPDATE tickets SET last_reply_at = ? WHERE id = ?')
      .bind('2026-01-01T00:00:00.000Z', oldest.id).run()
    await env.DB.prepare('UPDATE tickets SET last_reply_at = ? WHERE id = ?')
      .bind('2026-02-01T00:00:00.000Z', middle.id).run()
    await env.DB.prepare('UPDATE tickets SET last_reply_at = ? WHERE id = ?')
      .bind('2026-03-01T00:00:00.000Z', newest.id).run()

    const firstPage = await call(admin, 'GET', '/api/admin/tickets?page=1&pageSize=2')
    expect(firstPage.status).toBe(200)
    expect(await firstPage.json()).toMatchObject({
      total: 3,
      page: 1,
      pageSize: 2,
      tickets: [{ id: newest.id }, { id: middle.id }],
    })

    const secondPage = await call(admin, 'GET', '/api/admin/tickets?page=2&pageSize=2')
    expect((await secondPage.json() as { tickets: Ticket[] }).tickets.map((item) => item.id)).toEqual([oldest.id])

    const close = await call(admin, 'POST', `/api/admin/tickets/${middle.id}/close`, {})
    expect(close.status).toBe(200)

    const closedQueue = await call(admin, 'GET', '/api/admin/tickets?status=closed')
    const closedQueueBody = await closedQueue.json() as { tickets: Ticket[], total: number }
    expect(closedQueueBody.total).toBe(1)
    expect(closedQueueBody.tickets.map((item) => item.id)).toEqual([middle.id])

    const openQueue = await call(admin, 'GET', '/api/admin/tickets?status=open')
    expect((await openQueue.json() as { tickets: Ticket[] }).tickets.map((item) => item.id)).toEqual([newest.id, oldest.id])

    await expectError(
      await call(admin, 'GET', '/api/admin/tickets?status=pending'),
      422,
      'VALIDATION_FAILED',
    )
  })
})

describe('notices', () => {
  it('searches visible titles and bodies with literal input and stable server pagination', async () => {
    const admin = await login()
    const reader = await provisionUser(admin, 'search-reader', 'search reader password')
    await createNotice(admin,{ title: 'Secret match', body: 'Needle', visible: false })
    const first = await createNotice(admin,{ title: 'NEEDLE title', body: 'First', sortOrder: 1 })
    const second = await createNotice(admin,{ title: 'Body match', body: 'A needle in text', sortOrder: 2 })
    const literal = await createNotice(admin,{ title: '100%_literal', body: '中文内容', sortOrder: 3 })
    await createNotice(admin,{ title: 'Unrelated', body: 'Other' })
    const query = (q: string, page = 1) => call(reader.cookie, 'GET', `/api/notices?q=${encodeURIComponent(q)}&page=${page}&pageSize=1`)
    expect(await (await query(' needle ')).json()).toMatchObject({ notices: [{ id: first.id }], total: 2, page: 1, pageSize: 1 })
    expect(await (await query('needle',2)).json()).toMatchObject({ notices: [{ id: second.id }], total: 2, page: 2 })
    expect(await (await query('needle',3)).json()).toMatchObject({ notices: [], total: 2 })
    expect(await (await query('%_')).json()).toMatchObject({ notices: [{ id: literal.id }], total: 1 })
    expect(await (await query('中文')).json()).toMatchObject({ total: 1 })
    expect(await (await query("' OR 1=1 --")).json()).toMatchObject({ notices: [], total: 0 })
    const bounded = await call(reader.cookie, 'GET', '/api/notices?q=&page=-1&pageSize=999')
    expect(await bounded.json()).toMatchObject({ total: 4, page: 1, pageSize: 100 })
    await expectError(await exports.default.fetch(`${TEST_ORIGIN}/api/notices?q=needle`),401,'AUTH_REQUIRED')
  })
  it('filters by visibility and orders by sort order then publish time', async () => {
    const admin = await login()
    const reader = await provisionUser(admin, 'notice-reader', 'notice reader password')

    await expectError(await exports.default.fetch(`${TEST_ORIGIN}/api/notices`), 401, 'AUTH_REQUIRED')
    await expectError(await call(reader.cookie, 'GET', '/api/admin/notices'), 403, 'ADMIN_REQUIRED')
    await expectError(
      await call(reader.cookie, 'POST', '/api/admin/notices', { title: '越权', body: '正文' }),
      403,
      'ADMIN_REQUIRED',
    )

    const hidden = await createNotice(admin, {
      title: '内部草稿',
      body: '尚未发布',
      sortOrder: 0,
      visible: false,
      publishedAt: '2026-01-01T00:00:00.000Z',
    })
    const later = await createNotice(admin, {
      title: '第二条公告',
      body: '正文二',
      sortOrder: 10,
      publishedAt: '2026-01-03T00:00:00.000Z',
    })
    const earlier = await createNotice(admin, {
      title: '第一条公告',
      body: '正文一',
      sortOrder: 20,
      publishedAt: '2026-01-02T00:00:00.000Z',
    })

    const adminList = await call(admin, 'GET', '/api/admin/notices')
    expect(adminList.status).toBe(200)
    expect((await adminList.json() as { notices: Notice[] }).notices.map((item) => item.id))
      .toEqual([hidden.id, later.id, earlier.id])

    const visible = await call(reader.cookie, 'GET', '/api/notices')
    expect(visible.status).toBe(200)
    const visibleBody = await visible.json() as { notices: Notice[] }
    expect(visibleBody.notices.map((item) => item.id)).toEqual([later.id, earlier.id])
    expect(visibleBody.notices[0]?.body).toBe('正文二')
    expect(JSON.stringify(visibleBody)).not.toContain('尚未发布')

    const publish = await call(admin, 'PUT', `/api/admin/notices/${hidden.id}`, { visible: true })
    expect(publish.status).toBe(200)
    expect((await publish.json() as { notice: Notice }).notice.visible).toBe(true)

    const afterPublish = await call(reader.cookie, 'GET', '/api/notices')
    expect((await afterPublish.json() as { notices: Notice[] }).notices.map((item) => item.id))
      .toEqual([hidden.id, later.id, earlier.id])

    const hide = await call(admin, 'PUT', `/api/admin/notices/${later.id}`, { visible: false, title: '第二条公告（修订）' })
    expect(hide.status).toBe(200)
    const afterHide = await call(reader.cookie, 'GET', '/api/notices')
    expect((await afterHide.json() as { notices: Notice[] }).notices.map((item) => item.id))
      .toEqual([hidden.id, earlier.id])

    const adminAfterHide = await call(admin, 'GET', '/api/admin/notices')
    expect((await adminAfterHide.json() as { notices: Notice[] }).notices.find((item) => item.id === later.id)?.title)
      .toBe('第二条公告（修订）')

    const removed = await call(admin, 'DELETE', `/api/admin/notices/${earlier.id}`)
    expect(removed.status).toBe(204)
    const afterDelete = await call(admin, 'GET', '/api/admin/notices')
    expect((await afterDelete.json() as { notices: Notice[] }).notices.map((item) => item.id))
      .not.toContain(earlier.id)

    await expectError(await call(admin, 'DELETE', '/api/admin/notices/9999'), 404, 'NOTICE_NOT_FOUND')
    await expectError(
      await call(admin, 'PUT', '/api/admin/notices/9999', { title: '不存在' }),
      404,
      'NOTICE_NOT_FOUND',
    )
    await expectError(
      await call(admin, 'POST', '/api/admin/notices', { title: '', body: '正文' }),
      422,
      'VALIDATION_FAILED',
    )
  })
})

it('separates delegated drafts from release and keeps application downloads behind permission checks', async () => {
  const db = env.DB
  await markModuleReady(db, ACCOUNTS_D1_READY_KEY)
  await setupAdmin()
  const cookie = await login()
  await db.batch([mcpMigration, approvalsMigration].flatMap(splitSqlStatements).map(sql => db.prepare(sql)))
  const now = Date.now()
  const resource = 'http://127.0.0.1:49158/mcp'
  const token = 'c'.repeat(64)
  await db.prepare("INSERT INTO system_settings(key,value,updated_at) VALUES ('mcp_enabled','true',?)")
    .bind(new Date(now).toISOString()).run()
  await db.prepare(`INSERT INTO mcp_grants(id,admin_id,session_version,client_id,resource,permissions,resource_scope,expires_at,created_at)
    SELECT 'content-test', id, session_version, 'subpanel-sdk-local', ?, ?, '{"users":"all"}', ?, ? FROM users WHERE role='admin'`)
    .bind(resource, JSON.stringify(['content.notices.create', 'content.notices.write', 'content.notices.delete', 'content.kb.write',
      'content.kb.read', 'content.apps.read', 'content.apps.write',
      'mail.templates.read', 'mail.templates.write', 'mail.settings.read', 'mail.settings.write',
      'mail.broadcasts.read', 'mail.broadcasts.send', 'mail.test.send', 'audit.logs.read']), now + 300_000, now).run()
  await db.prepare("INSERT INTO mcp_tokens(digest,grant_id,kind,expires_at) VALUES (?,'content-test','access',?)")
    .bind(await tokenDigest(token), now + 300_000).run()

  async function tool<T>(name: string, args: Record<string, unknown> = {}) {
    const response = await workerApp.fetch(new Request(resource, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    }), { ...env, MCP_MAIL_RESEND_KEY_ROTATED: 'synthetic-resend-credential' })
    expect(response.status).toBe(200)
    return (await response.json<{ result: { structuredContent?: T; content: { text: string }[] } }>()).result
  }

  const create = { key: 'notice-1', title: '公告草稿', body: '待发布' }
  const created = await tool<{ notice: Notice }>('notices_create', create)
  expect(created.structuredContent?.notice.visible).toBe(false)
  expect(await tool('notices_create', create)).toEqual(created)
  expect(JSON.stringify(await tool('notices_create', { ...create, body: '变更' }))).toContain('IDEMPOTENCY_CONFLICT')
  const id = created.structuredContent!.notice.id
  const proposed = { id, visible: true }
  const draft = await tool<{ preview: { version: string } }>('notices_update', { ...proposed, previewOnly: true })
  expect(draft.structuredContent?.preview).toMatchObject({ before: 0, after: 1 })
  const version = draft.structuredContent!.preview.version
  expect(JSON.stringify(await tool('notices_update', { ...proposed, expectedVersion: version, title: '混合发布' })))
    .toContain('VALIDATION_FAILED')
  const released = await tool('notices_update', { ...proposed, expectedVersion: version })
  expect(released.structuredContent).toMatchObject({ notice: { id, visible: true } })
  expect(await (await call(cookie, 'GET', '/api/admin/notices')).json()).toMatchObject({ notices: [released.structuredContent && { id, visible: true }] })

  const categoryInput = { name: '手册', key: 'category-1' }
  const category = await tool<{ category: { id: number } }>('kb_categories_create', categoryInput)
  expect(await tool('kb_categories_create', categoryInput)).toEqual(category)
  const categoryId = category.structuredContent!.category.id
  const articleInput = { categoryId, title: '文档', content: '正文', key: 'article-1' }
  const article = await tool<{ article: { id: number; published: boolean } }>('kb_articles_create', articleInput)
  expect(article.structuredContent?.article.published).toBe(false)
  expect(await tool('kb_articles_create', articleInput)).toEqual(article)
  const articleId = article.structuredContent!.article.id
  const articlePreview = await tool<{ preview: { version: string } }>('kb_articles_update', { id: articleId, published: true, previewOnly: true })
  expect(articlePreview.structuredContent?.preview).toMatchObject({ before: 0, after: 1 })
  expect((await tool('kb_articles_update', { id: articleId, published: true, expectedVersion: articlePreview.structuredContent!.preview.version }))
    .structuredContent).toMatchObject({ article: { id: articleId, published: true } })
  expect(await (await call(cookie, 'GET', '/api/admin/kb/articles/' + articleId)).json())
    .toEqual((await tool('kb_articles_detail', { id: articleId })).structuredContent)

  const appInput = { key: 'app-1', name: '客户端', description: '', enabled: false, sortOrder: 0,
    platforms: [{ platform: 'linux', downloadUrl: 'https://downloads.example/demo' }] }
  const app = await tool<{ app: { id: string; platforms: { downloadPath: string }[] } }>('apps_create', appInput)
  expect(await tool('apps_create', appInput)).toEqual(app)
  expect(JSON.stringify(app)).not.toContain('downloads.example')
  const { id: appId, platforms } = app.structuredContent!.app
  const route = platforms[0].downloadPath
  const download = (session: string) => exports.default.fetch(TEST_ORIGIN + route, withCookie(session, { redirect: 'manual' }))
  expect((await download(cookie)).status).toBe(404)
  const appPreview = await tool<{ preview: { revision: number } }>('apps_enabled', { id: appId, enabled: true, previewOnly: true })
  expect(appPreview.structuredContent?.preview).toMatchObject({ before: 0, after: 1 })
  expect((await tool('apps_enabled', { id: appId, enabled: true, expectedRevision: appPreview.structuredContent!.preview.revision }))
    .structuredContent).toMatchObject({ app: { id: appId, enabled: true } })
  expect((await download('')).status).toBe(401)
  const allowed = await download(cookie)
  expect(allowed.status).toBe(302)
  expect(allowed.headers.get('location')).toBe('https://downloads.example/demo')
  expect(allowed.headers.get('cache-control')).toContain('no-store')

  const beforeDraftWrites = await db.prepare('SELECT coalesce(max(rowid),0) AS last FROM audit_logs').first<number>('last')
  const categories = '/api/admin/kb/categories'
  const categoryResponse = await call(cookie, 'POST', categories, { name: '网页临时分类' })
  expect(categoryResponse.status).toBe(201)
  const { category: temporaryCategory } = await categoryResponse.json<{ category: { id: number } }>()
  const temporary = (await tool<{ category: { id: number } }>('kb_categories_create', { key: 'temporary-category', name: '委托临时分类' })).structuredContent!.category
  expect(temporaryCategory).toMatchObject({ name: '网页临时分类' })
  expect(temporary).toMatchObject({ name: '委托临时分类' })
  const edit = { name: '已编辑临时分类' }
  const edited = await call(cookie, 'PUT', categories + '/' + temporaryCategory.id, edit)
  expect(edited.status).toBe(200)
  expect(await edited.json()).toMatchObject({ category: edit })
  const delegatedEdit = { name: '委托已编辑临时分类' }
  expect((await tool('kb_categories_update', { ...delegatedEdit, id: temporary.id })).structuredContent).toMatchObject({ category: delegatedEdit })

  const drafts = [
    { path: '/api/admin/notices', name: 'notices', field: 'notice', input: { title: '用于删除的草稿', body: '测试正文' } },
    { path: '/api/admin/kb/articles', name: 'kb_articles', field: 'article', input: { categoryId, title: '用于删除的文章', content: '测试正文' } },
    { path: '/api/admin/apps', name: 'apps', field: 'app', input: { ...appInput, name: '用于删除的应用' } },
  ]
  for (const { path, name, field, input } of drafts) {
    const webCreate = await call(cookie, 'POST', path, input)
    expect(webCreate.status).toBe(201)
    const webDraft = await webCreate.json<Record<string, { id: string | number }>>()
    const draftInput = 'title' in input ? { ...input, title: '委托' + input.title } : { ...input, name: '委托' + input.name }
    const mcpDraft = (await tool<Record<string, { id: string | number }>>(name + '_create', { ...draftInput, key: name + '-to-delete' })).structuredContent!
    const webId = webDraft[field].id
    const mcpId = mcpDraft[field].id
    const expected = 'title' in input ? { title: input.title } : { name: input.name }
    expect(webDraft).toMatchObject({ [field]: expected })
    expect(mcpDraft).toMatchObject({ [field]: 'title' in draftInput ? { title: draftInput.title } : { name: draftInput.name } })

    const { key: _draftKey, ...updateBase } = input as typeof input & { key?: string }
    const update = 'title' in input ? { title: '更新后的草稿' } : { ...updateBase, name: '更新后的应用' }
    const webUpdate = await call(cookie, 'PUT', path + '/' + webId, update)
    expect(webUpdate.status).toBe(200)
    const updatedFields = 'title' in update ? { title: update.title } : { name: update.name, enabled: false }
    expect(await webUpdate.json()).toMatchObject({ [field]: { id: webId, ...updatedFields } })
    expect((await tool(name + '_update', { ...update, id: mcpId })).structuredContent)
      .toMatchObject({ [field]: { id: mcpId, ...updatedFields } })

    if (name === 'apps') {
      const webEnabled = await call(cookie, 'POST', path + '/' + webId + '/enabled', { enabled: true })
      expect(webEnabled.status).toBe(200)
      expect(await webEnabled.json()).toMatchObject({ app: { id: webId, enabled: true } })
      const enabledAudits = await db.prepare(`SELECT target_id, json_extract(detail,'$.source') AS source
        FROM audit_logs WHERE action='apps_enabled' AND target_id IN (?,?) ORDER BY source`).bind(appId, webId).all()
      expect(enabledAudits.results).toEqual([{ target_id: appId, source: 'mcp' }, { target_id: webId, source: 'web' }])
    }

    const remove = await call(cookie, 'DELETE', path + '/' + webDraft[field].id)
    expect(remove.status).toBe(204)
    expect(await remove.text()).toBe('')
    const delegatedRemove = await tool(name + '_delete', { id: mcpDraft[field].id })
    expect(delegatedRemove.structuredContent, `${name}: ${JSON.stringify(delegatedRemove.content)}`).toEqual({ ok: true })
  }
  expect((await call(cookie, 'DELETE', categories + '/' + temporaryCategory.id)).status).toBe(204)
  expect((await tool('kb_categories_delete', { id: temporary.id })).structuredContent).toEqual({ ok: true })
  for (const action of [
    'notices_create', 'notices_update', 'notices_delete',
    'kb_articles_create', 'kb_articles_update', 'kb_articles_delete',
    'apps_create', 'apps_update', 'apps_delete',
    'kb_categories_create', 'kb_categories_delete', 'kb_categories_update',
  ]) {
    const writes = await db.prepare(`SELECT json_extract(detail,'$.source') AS source
      FROM audit_logs WHERE action=? AND rowid>? ORDER BY source`).bind(action, beforeDraftWrites).all()
    expect(writes.results, action).toEqual([{ source: 'mcp' }, { source: 'web' }])
  }

  const templatePath = '/api/admin/mail-templates/verification'
  const template = { subject: '新主题', body: '模板正文 {{code}}' }
  const saved = await call(cookie, 'PUT', templatePath, template)
  expect(saved.status).toBe(200)
  expect((await tool('mail_templates_update', { key: 'verification', ...template })).structuredContent)
    .toEqual(await saved.json())
  const webTemplates = await call(cookie, 'GET', '/api/admin/mail-templates')
  expect((await tool('mail_templates_list')).structuredContent).toEqual(await webTemplates.json())
  expect((await call(cookie, 'DELETE', templatePath)).status).toBe(204)
  expect((await tool('mail_templates_delete', { key: 'verification' })).structuredContent).toEqual({ ok: true })

  const smtpUser = 'fixture-mail-user'
  const password = 'synthetic-only-password'
  const configured = await call(cookie, 'PUT', '/api/admin/system/mail', { smtpUser, smtpPassword: password })
  expect(configured.status).toBe(200)
  const settings = await tool('system_mail_list')
  expect(settings.structuredContent).toMatchObject({ settings: { smtpUser: '••••••••', smtpPasswordSet: true } })
  expect(JSON.stringify(settings)).not.toContain(password)
  expect(JSON.stringify(settings)).not.toContain(smtpUser)
  const webSettings = await call(cookie, 'GET', '/api/admin/system/mail')
  const mailPayload = await webSettings.json()
  expect(await configured.json()).toEqual(mailPayload)
  expect(mailPayload).toMatchObject({ settings: { smtpUser, smtpPasswordSet: true } })

  const resendApiKeyRef = 'MCP_MAIL_RESEND_KEY_ROTATED'
  const updated = await tool('system_mail_update', { provider: 'resend', resendApiKeyRef })
  expect(updated.structuredContent).toEqual({ ok: true })
  expect(await db.prepare("SELECT value FROM system_settings WHERE key='mail_resend_api_key_ref'").first('value'))
    .toBe(JSON.stringify(resendApiKeyRef))
  const invalid = await tool('system_mail_update', { resendApiKeyRef: 'synthetic-resend-credential' })
  expect(JSON.stringify(invalid)).toContain('VALIDATION_FAILED')
  const mailAudits = await db.prepare(`SELECT detail FROM audit_logs WHERE action='system_mail_update'
    ORDER BY json_extract(detail,'$.source')`).all<{ detail: string }>()
  expect(mailAudits.results.map(row => JSON.parse(row.detail).source)).toEqual(['mcp', 'web'])
  const exportedAudits = await tool('audit_logs_list', { action: 'system_mail_update' })
  expect(exportedAudits.structuredContent).toMatchObject({ total: 2 })
  for (const payload of [updated, invalid, mailAudits.results, exportedAudits, await tool('system_mail_list')]) {
    expect(JSON.stringify(payload)).not.toContain('synthetic-resend-credential')
    expect(JSON.stringify(payload)).not.toContain(password)
  }

  const body = '测试群发任务的正文'
  await db.prepare(`INSERT INTO mail_broadcasts (id, subject, body, target, status, created_by, created_at)
    VALUES ('read-fixture','测试',?,'all','sent','usr_1',?)`).bind(body, new Date().toISOString()).run()
  const webHistory = await call(cookie, 'GET', '/api/admin/mail-broadcasts')
  expect(await webHistory.json()).toMatchObject({ broadcasts: [{ id: 'read-fixture', body }] })
  const history = await tool('mail_broadcasts_list')
  expect(history.structuredContent).toMatchObject({ broadcasts: [{ id: 'read-fixture', status: 'sent' }] })
  expect(JSON.stringify(history)).not.toContain(body)
  const templateAudits = await db.prepare(`SELECT action,json_extract(detail,'$.source') AS source
    FROM audit_logs WHERE action IN ('mail_templates_update','mail_templates_delete')
    ORDER BY action, source`).all()
  expect(templateAudits.results).toEqual([
    { action: 'mail_templates_delete', source: 'mcp' }, { action: 'mail_templates_delete', source: 'web' },
    { action: 'mail_templates_update', source: 'mcp' }, { action: 'mail_templates_update', source: 'web' },
  ])


  // Stage a synthetic recipient, but never run the network sender in this test.
  await db.prepare("UPDATE users SET email='broadcast-recipient@example.com' WHERE id='usr_1'").run()
  const send = { subject: '需要审批', body: '测试正文', target: 'all' }
  const offer = (await tool<{ approvalId: string; count: number }>('mail_broadcasts_create', send)).structuredContent!
  expect(offer.count).toBe(1)
  const approvalUrl = '/api/admin/system/agent/approvals/' + offer.approvalId
  expect(await (await call(cookie, 'GET', approvalUrl)).json())
    .toMatchObject({ actionId: 'mail_broadcasts_create', subject: send.subject, count: 1 })
  expect(JSON.stringify(await tool('mail_broadcasts_create', { ...send, approvalId: offer.approvalId })))
    .toContain('APPROVAL_EXPIRED')
  expect((await call(cookie, 'POST', approvalUrl, {})).status).toBe(200)
  await db.prepare("UPDATE users SET email='changed-recipient@example.com' WHERE id='usr_1'").run()
  expect(JSON.stringify(await tool('mail_broadcasts_create', { ...send, approvalId: offer.approvalId })))
    .toContain('APPROVAL_EXPIRED')
  const fresh = (await tool<{ approvalId: string }>('mail_broadcasts_create', send)).structuredContent!
  expect((await call(cookie, 'POST', '/api/admin/system/agent/approvals/' + fresh.approvalId, {})).status).toBe(200)
  const execution = { ...send, approvalId: fresh.approvalId }
  const queued = await tool('mail_broadcasts_create', execution)
  expect(queued.structuredContent).toMatchObject({ id: fresh.approvalId, status: 'sending', total: 1 })
  expect(await tool('mail_broadcasts_create', execution)).toEqual(queued)
  expect((await tool('mail_broadcasts_list', { jobId: fresh.approvalId })).structuredContent)
    .toMatchObject({ items: [{ user_id: 'usr_1', status: 'pending' }] })
  expect((await tool('mail_broadcasts_create', { cancelJobId: fresh.approvalId })).structuredContent)
    .toMatchObject({ id: fresh.approvalId, failed: 1 })
  expect((await tool('mail_broadcasts_list', { jobId: fresh.approvalId })).structuredContent)
    .toMatchObject({ items: [{ user_id: 'usr_1', status: 'cancelled' }] })
  expect(JSON.stringify(await tool('system_mail_update', { smtpUrlRef: 'MCP_MAIL_SMTP_URL_UNCONFIGURED' })))
    .toContain('VALIDATION_FAILED')

})
