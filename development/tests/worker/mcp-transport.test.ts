import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { buildAdminActionRegistry, defineAdminAction } from '../../../worker/admin/actions/registry.js'
import { serveMcp } from '../../../worker/mcp/transport.js'

describe('stateless MCP transport', () => {
  it('lists filtered tools, validates calls, and rechecks authorization after reconnecting', async () => {
    let allowed = true
    let auditCount = 0
    const action = defineAdminAction({
      id: 'test_write', title: 'Test write', description: 'Exercise the executor',
      permission: 'test.write', risk: 'write', retry: 'idempotency_key',
      input: z.strictObject({ key: z.string() }),
      output: z.strictObject({ key: z.string() }),
      handler: async (_context, input) => input,
    })
    const registry = buildAdminActionRegistry([action])
    const endpoint = new URL('https://panel.example/mcp')
    const open = async () => {
      const client = new Client({ name: 'stage1-sdk-test', version: '1' })
      await client.connect(new StreamableHTTPClientTransport(endpoint, {
        fetch: (input, init) => serveMcp(new Request(input, init), registry, {
          canList: () => allowed,
          executionPolicy: {
            loadIdentity: async () => ({
              env: {} as Env,
              principal: { id: 'test', username: 'test', role: 'admin', sessionVersion: 1 },
              requestId: 'test',
              grantId: 'test',
              grantRevision: 1,
              userScope: 'all',
            }),
            allows: async () => allowed,
            checkVersion: async () => {},
            audit: async () => { auditCount++ },
          },
        }),
      }))
      return client
    }

    const client = await open()
    expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(['test_write'])
    expect((await client.callTool({ name: action.id, arguments: { key: 'one' } })).structuredContent).toEqual({ key: 'one' })
    expect(await client.callTool({
      name: action.id, arguments: { key: 'one', confirmed: true },
    })).toMatchObject({ isError: true, content: [{ type: 'text', text: expect.stringContaining('VALIDATION_FAILED') }] })
    allowed = false
    expect(await client.callTool({
      name: action.id, arguments: { key: 'one' },
    })).toMatchObject({ isError: true, content: [{ type: 'text', text: expect.stringContaining('FORBIDDEN') }] })
    await client.close()
    const reconnected = await open()
    expect((await reconnected.listTools()).tools).toEqual([])
    await reconnected.close()
    expect(auditCount).toBe(1)
  })
})

it('paginates the current authorized tool directory and rejects invalid cursors', async () => {
  const hidden = new Set<string>()
  const actions = Array.from({ length: 53 }, (_, index) => defineAdminAction({
    id: 'tool_' + String(index).padStart(2, '0'),
    title: 'Test read', description: 'Exercise discovery pagination',
    permission: 'test.read', risk: 'read', retry: 'safe',
    input: z.strictObject({}), output: z.strictObject({}),
    handler: async () => ({}),
  }))
  const registry = buildAdminActionRegistry([...actions].reverse())
  const endpoint = new URL('https://panel.example/mcp')
  const client = new Client({ name: 'stage2-sdk-test', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(endpoint, {
    fetch: (input, init) => serveMcp(new Request(input, init), registry, {
      canList: action => !hidden.has(action.id),
      executionPolicy: {
        loadIdentity: async () => null,
        allows: async () => false,
        checkVersion: async () => {},
        audit: async () => {},
      },
    }),
  }))
  try {
    const first = await client.listTools()
    expect(first.tools.map(tool => tool.name)).toEqual(actions.slice(0, 50).map(action => action.id))
    expect(first.nextCursor).toEqual(expect.any(String))
    hidden.add('tool_00')
    hidden.add('tool_51')
    const second = await client.listTools({ cursor: first.nextCursor })
    expect(second.tools.map(tool => tool.name)).toEqual(['tool_50', 'tool_52'])
    expect(second).not.toHaveProperty('nextCursor')
    expect((await client.listTools()).tools[0].name).toBe('tool_01')
    await expect(client.listTools({ cursor: '!' })).rejects.toMatchObject({
      code: -32602, data: { code: 'INVALID_CURSOR' },
    })
  } finally {
    await client.close()
  }
})
