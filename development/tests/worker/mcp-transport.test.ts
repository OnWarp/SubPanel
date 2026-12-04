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
