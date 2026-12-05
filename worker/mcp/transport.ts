import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema, ErrorCode, McpError, type Tool } from '@modelcontextprotocol/sdk/types.js'
import { ApiError } from '../platform/api-error.js'
import type { ActionExecutionPolicy, AdminAction, buildAdminActionRegistry } from '../admin/actions/registry.js'

import { decodeCursor, encodeCursor } from '../platform/cursor.js'

const toolPageSize = 50
const publicCodes = new Set([
  'VALIDATION_FAILED', 'OBJECT_NOT_FOUND', 'VERSION_CONFLICT', 'APPROVAL_EXPIRED',
  'IDEMPOTENCY_CONFLICT', 'RATE_LIMITED', 'FORBIDDEN', 'INVALID_CURSOR',
  'ASSET_CLEANUP_IN_PROGRESS', 'FILE_TOO_LARGE', 'CHECK_BUSY', 'DOMAIN_RETIRED', 'LAST_DOMAIN_REQUIRED',
  'NOT_FOUND', 'NOT_VERIFIED', 'PRIMARY_PROTECTED', 'REPLACEMENT_UNAVAILABLE', 'SCOPE_MISMATCH',
  'SITE_SETTINGS_MISSING', 'USE_REPLACEMENT_HOST',
  // Client-actionable catalog and refresh codes. The web already exposes them
  // through mapCatalogError; MCP used to collapse them to INTERNAL_ERROR.
  'CATALOG_SOURCE_INVALID', 'CATALOG_SOURCE_NOT_FOUND', 'CATALOG_SOURCE_TYPE_INVALID',
  'CATALOG_NODE_LIMIT', 'IMPORT_ZERO_NODES', 'UNSUPPORTED_IMPORT_FORMAT', 'IMPORT_FAILED',
  'SOURCE_CHANGED', 'CATALOG_SYNC_BUSY', 'CATALOG_PREVIEW_STALE', 'GROUP_NOT_FOUND',
  'REMOTE_URL_INVALID', 'REMOTE_TARGET_BLOCKED', 'REMOTE_HEADERS_INVALID',
  'REMOTE_REDIRECT_INVALID', 'REMOTE_TOO_MANY_REDIRECTS', 'REMOTE_HTTP_ERROR',
  'REMOTE_BODY_TOO_LARGE', 'REMOTE_TIMEOUT', 'REMOTE_CANCELLED', 'REMOTE_BODY_INVALID',
  'REMOTE_FETCH_FAILED', 'REFRESH_QUEUE_UNAVAILABLE',
  'COMPILE_JOB_NOT_FOUND', 'COMPILE_JOB_UNAVAILABLE', 'SUBSCRIPTION_BATCH_ACTION_REMOVED',
])

function toolError(code: string, requestId: string) {
  const result = { code, requestId, retryable: code === 'RATE_LIMITED' || code === 'CHECK_BUSY' }
  return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify(result) }] }
}

type Registry = ReturnType<typeof buildAdminActionRegistry>
type McpAuthorization = {
  canList: (action: AdminAction) => boolean
  executionPolicy: ActionExecutionPolicy
}

export async function serveMcp(request: Request, registry: Registry, authorization: McpAuthorization, requestId: string = crypto.randomUUID()) {
  const origin = request.headers.get('Origin')
  if (origin && origin !== new URL(request.url).origin) return new Response(null, { status: 403 })
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } })

  const server = new Server({ name: 'subpanel', version: '0.1.0' }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, async ({ params }) => {
    let after = ''
    if (params?.cursor !== undefined) {
      try {
        after = decodeCursor(params.cursor, /^tools:[a-z][a-z0-9_]*$/).slice('tools:'.length)
      } catch {
        throw new McpError(ErrorCode.InvalidParams, 'INVALID_CURSOR', { code: 'INVALID_CURSOR' })
      }
    }
    const page = [...registry.values()].filter(action => action.id > after && authorization.canList(action))
      .sort((left, right) => left.id < right.id ? -1 : Number(left.id > right.id))
      .slice(0, toolPageSize + 1)
    const tools = page.slice(0, toolPageSize).map(action => ({
      name: action.id, title: action.title, description: action.description,
      inputSchema: action.inputSchema as Tool['inputSchema'],
      outputSchema: action.outputSchema as Tool['outputSchema'],
    }))
    return { tools, ...(page.length > toolPageSize ? { nextCursor: encodeCursor('tools:' + tools[tools.length - 1].name) } : {}) }
  })
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const action = registry.get(params.name)
    if (!action || !authorization.canList(action)) return toolError('FORBIDDEN', requestId)
    try {
      const result = await action.execute(params.arguments ?? {}, authorization.executionPolicy)
      return { structuredContent: result, content: [{ type: 'text', text: JSON.stringify(result) }] }
    } catch (error) {
      return toolError(error instanceof ApiError && publicCodes.has(error.code) ? error.code : 'INTERNAL_ERROR', requestId)
    }
  })
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true })
  await server.connect(transport)
  try {
    const response = await transport.handleRequest(request)
    const headers = new Headers(response.headers)
    headers.set('Cache-Control', 'no-store')
    return new Response(response.body, { status: response.status, headers })
  } finally {
    await server.close()
  }
}
