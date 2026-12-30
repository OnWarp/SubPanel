import { describe, expect, it, vi } from 'vitest'
import { cacheable, requestPath, restorePersistedCache, sensitivePath, setPersistIdentity } from '../../../src/app/data-cache'

describe('N06 sensitive delivery cache exclusion', () => {
  it('keeps provider operations out of the session cache', () => {
    expect(cacheable('/api/admin/providers/slots?status=active')).toBe(false)
    expect(sensitivePath('/api/admin/providers/usage')).toBe(true)
  })

  it('keeps both upstream node previews out of the session cache', () => {
    expect(cacheable('/api/admin/catalog/sources/src_1/nodes')).toBe(false)
    expect(cacheable('/api/admin/provider-accounts/example/nodes')).toBe(false)
    expect(cacheable('/api/admin/catalog/sources/src_1/sync-runs')).toBe(true)
  })

  it('never treats plan-deliveries as cacheable', () => {
    expect(sensitivePath('/api/admin/plan-deliveries/abc-123')).toBe(true)
    expect(cacheable('/api/admin/plan-deliveries/abc-123')).toBe(false)
    expect(cacheable('/api/admin/plan-deliveries/abc-123/anything')).toBe(false)
    // Ordinary admin reads stay cacheable.
    expect(cacheable('/api/admin/overview-x')).toBe(true)
    expect(requestPath('/api/admin/plan-deliveries/abc/')).toBe('/api/admin/plan-deliveries/abc')
  })

  it('purges persisted sensitive entries on restore', () => {
    const store: Record<string, unknown> = {
      [JSON.stringify(['/api/admin/plan-deliveries/abc', [], undefined, undefined, undefined, undefined, undefined, undefined])]:
        { identity: '"usr_1","admin"', at: Date.now(), value: { codes: [{ code: 'SECRET' }] } },
      [JSON.stringify(['/api/admin/users', [], undefined, undefined, undefined, undefined, undefined, undefined])]:
        { identity: '"usr_1","admin"', at: Date.now(), value: { users: [] } },
    }
    const sessionStore = new Map<string, string>([['subpanel:data-cache:v1', JSON.stringify(store)]])
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => sessionStore.get(key) ?? null,
      setItem: (key: string, value: string) => { sessionStore.set(key, value) },
      removeItem: (key: string) => { sessionStore.delete(key) },
    })
    setPersistIdentity('"usr_1","admin"')
    restorePersistedCache('"usr_1","admin"')
    const persisted = JSON.parse(sessionStore.get('subpanel:data-cache:v1')!)
    const keys = Object.keys(persisted)
    expect(keys).toHaveLength(1)
    expect(keys[0]).toContain('/api/admin/users')
    expect(JSON.stringify(persisted)).not.toContain('SECRET')
    vi.unstubAllGlobals()
  })
})
