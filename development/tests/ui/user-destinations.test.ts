import { describe, expect, it } from 'vitest'
import { userDock } from '../../../src/app/user-navigation'
import {
  defaultUserMobileNavigation, isValidUserMobileNavigation, readUserMobileNavigation,
  userMobileDestinationIds,
} from '../../../shared/user-mobile-navigation'
import {
  activeUserMobileDestination, resolveUserNavigation, userDestinationMap,
} from '../../../src/app/user-destinations'

const enabled = { knowledge: true, downloads: true }
const disabled = { knowledge: false, downloads: false }

describe('user mobile navigation contract', () => {
  it('maps every stable ID to a distinct destination and validates the default', () => {
    expect(Object.keys(userDestinationMap)).toEqual([...userMobileDestinationIds])
    expect(new Set(userMobileDestinationIds).size).toBe(userMobileDestinationIds.length)
    expect(new Set(Object.values(userDestinationMap).map(({ to }) => to)).size).toBe(userMobileDestinationIds.length)
    expect(isValidUserMobileNavigation(defaultUserMobileNavigation)).toBe(true)
    expect(readUserMobileNavigation(null)).toEqual(['home', 'subscriptions', 'nodes', 'me'])
  })

  it('reads old or future configurations without moving valid configurable entries', () => {
    expect(readUserMobileNavigation(['future', 'me', 'tickets', 'tickets', 'nodes']))
      .toEqual(['tickets', 'nodes', 'me'])
    expect(readUserMobileNavigation(userMobileDestinationIds))
      .toEqual(['home', 'subscriptions', 'nodes', 'notices', 'me'])
    expect(readUserMobileNavigation(['future'])).toEqual(['me'])
  })

  it('rejects invalid writes and accepts two to five items without requiring home', () => {
    for (const input of [null, ['me'], ['home'], ['me', 'home'], ['home', 'home', 'me'],
      ['home', 'me', 'me'], ['future', 'me'], Array(1).concat('me'), userMobileDestinationIds]) {
      expect(isValidUserMobileNavigation(input)).toBe(false)
    }
    expect(isValidUserMobileNavigation(['nodes', 'me'])).toBe(true)
    expect(isValidUserMobileNavigation(['tickets', 'downloads', 'nodes', 'knowledge', 'me'])).toBe(true)
  })
})

describe('administrator preview destinations', () => {
  it('preserves defaults, includes every available module in Mine, and excludes Mine itself', () => {
    const { directory, dock } = resolveUserNavigation(undefined, enabled)
    expect(dock.map(({ id }) => id)).toEqual([...defaultUserMobileNavigation])
    expect(directory.map(({ id }) => id)).toEqual(userMobileDestinationIds.filter(id => id !== 'me'))
  })

  it('filters each conditional module and restores the stored order when enabled again', () => {
    const configuration = ['downloads', 'tickets', 'knowledge', 'me']
    const downloadsOnly = resolveUserNavigation(configuration, { ...disabled, downloads: true })
    expect(downloadsOnly.dock.map(({ id }) => id)).toEqual(['downloads', 'tickets', 'me'])
    expect(downloadsOnly.directory.map(({ id }) => id)).not.toContain('knowledge')
    const knowledgeOnly = resolveUserNavigation(configuration, { ...disabled, knowledge: true })
    expect(knowledgeOnly.dock.map(({ id }) => id)).toEqual(['tickets', 'knowledge', 'me'])
    expect(knowledgeOnly.directory.map(({ id }) => id)).not.toContain('downloads')
    expect(resolveUserNavigation(configuration, enabled).dock.map(({ id }) => id)).toEqual(configuration)
  })

  it('adds home when filtering leaves only Mine', () => {
    expect(resolveUserNavigation(['downloads', 'knowledge', 'me'], disabled).dock.map(({ id }) => id))
      .toEqual(['home', 'me'])
  })

  it.each([['/tickets/tkt_1', 'tickets'], ['/subscriptions/', 'subscriptions'], ['/nodes', 'nodes']])(
    'highlights %s under its visible module or falls back to Mine',
    (path, owner) => {
      expect(activeUserMobileDestination(path, resolveUserNavigation([owner, 'me'], enabled).dock)).toBe(owner)
      expect(activeUserMobileDestination(path, resolveUserNavigation(['notices', 'me'], enabled).dock)).toBe('me')
    },
  )

  it('prefers a nested route over its parent and respects segment boundaries', () => {
    const { dock } = resolveUserNavigation(['tickets', 'home', 'me'], enabled)
    const nested = dock.map(item => item.id === 'home' ? { ...item, to: '/tickets/new' } : item)
    expect(activeUserMobileDestination('/tickets/new', nested)).toBe('home')
    expect(activeUserMobileDestination('/tickets-old', nested)).toBe('me')
    expect(activeUserMobileDestination('/me/notifications', nested)).toBe('me')
  })
})

describe('legacy preview directory filtering', () => {
  it('filters the default dock entries on mobile and keeps the rest in order', () => {
    const { directory, dock } = resolveUserNavigation(undefined, enabled, true)
    expect(dock.map(({ id }) => id)).toEqual([...defaultUserMobileNavigation])
    expect(directory.map(({ id }) => id)).toEqual(['notices', 'tickets', 'knowledge', 'downloads'])
  })

  it('keeps every available entry on desktop because there is no dock', () => {
    const { directory } = resolveUserNavigation(['home', 'tickets', 'notices', 'nodes', 'me'], enabled, false)
    expect(directory.map(({ id }) => id)).toEqual(userMobileDestinationIds.filter(id => id !== 'me'))
  })

  it('follows a custom dock configuration, including a reorder', () => {
    const { directory, dock } = resolveUserNavigation(['home', 'tickets', 'notices', 'nodes', 'me'], enabled, true)
    expect(dock.map(({ id }) => id)).toEqual(['home', 'tickets', 'notices', 'nodes', 'me'])
    expect(directory.map(({ id }) => id)).toEqual(['subscriptions', 'knowledge', 'downloads'])
    const reordered = resolveUserNavigation(['nodes', 'home', 'me'], enabled, true)
    expect(reordered.directory.map(({ id }) => id))
      .toEqual(['subscriptions', 'notices', 'tickets', 'knowledge', 'downloads'])
  })

  it('filters by the rendered dock, so the home fallback also hides home', () => {
    const { directory, dock } = resolveUserNavigation(['downloads', 'knowledge', 'me'], disabled, true)
    expect(dock.map(({ id }) => id)).toEqual(['home', 'me'])
    expect(directory.map(({ id }) => id)).toEqual(['subscriptions', 'nodes', 'notices', 'tickets'])
  })

  it('keeps entries the dock drops when their module is stopped', () => {
    const { directory, dock } = resolveUserNavigation(['home', 'downloads', 'knowledge', 'nodes', 'me'], disabled, true)
    expect(dock.map(({ id }) => id)).toEqual(['home', 'nodes', 'me'])
    expect(directory.map(({ id }) => id)).toEqual(['subscriptions', 'notices', 'tickets'])
  })

  it('falls back to the default dock filter when no configuration is published', () => {
    for (const configuration of [undefined, null, 'not-an-array']) {
      expect(resolveUserNavigation(configuration, enabled, true).directory.map(({ id }) => id))
        .toEqual(['notices', 'tickets', 'knowledge', 'downloads'])
    }
  })
})

it('uses the two canonical routes independently of the administrator preview', () => {
  expect(resolveUserNavigation(['tickets', 'knowledge', 'me'], enabled).dock.map(({ id }) => id))
    .toEqual(['tickets', 'knowledge', 'me'])
  expect(userDock.map(({ to, label }) => [to, label])).toEqual([['/me/plans', '我的套餐'], ['/nodes', '节点']])
  expect(activeUserMobileDestination('/me/plans/', userDock)).toBe('plans')
  expect(activeUserMobileDestination('/nodes', userDock)).toBe('nodes')
  expect(activeUserMobileDestination('/me/security', userDock)).toBeUndefined()
})
