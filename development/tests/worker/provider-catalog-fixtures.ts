import { expect } from 'vitest'
import { encryptText, readCryptoMaterial } from '../../../worker/platform/crypto'

export const fixturePlan = 'traffic-fixture'
const apiKey = 'akp_' + 'a'.repeat(64)

export async function fixtureCredential(data: KVNamespace) {
  const { encryptionKey } = await readCryptoMaterial(data)
  return JSON.stringify(await encryptText(apiKey, encryptionKey))
}

export async function mockCatalog(input: Parameters<typeof fetch>[0], init?: RequestInit) {
  expect(init?.method).toBe('GET')
  expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer ' + apiKey)
  const url = new URL(String(input))
  switch (url.pathname) {
    case '/api/v1/workspaces': return Response.json({ workspaces: [{ number: 'workspace-fixture', deleted: false }] })
    case '/api/v1/workspaces/workspace-fixture/traffic-plan':
      return Response.json({ plans: [{ number: fixturePlan, listed: true }], workspaces: [] })
    case '/api/v1/catalog': return Response.json({ ipOptions: [{ id: 'ips', enabled: true }, { id: 'disabled', enabled: false }] })
    case '/api/v1/catalog/protocols': return Response.json({ protocols: [{ id: 'protocol' }] })
    case '/api/v1/catalog/speed-options': return Response.json({
      regions: url.searchParams.getAll('regionId').filter(id => ['us-lax', 'jp-tokyo', 'jp-osaka'].includes(id))
        .map(id => ({ id, speedOptions: [{ id: 'speed', enabled: true }] })),
    })
    default: throw new Error('Unexpected upstream path ' + url.pathname)
  }
}
