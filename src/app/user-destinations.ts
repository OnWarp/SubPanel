import { Bell, BookOpen, Download, Home, Layers3, LifeBuoy, Network, Rss, UserRound } from 'lucide-react'
import { matchPath } from 'react-router-dom'
import {
  fixedUserMobileDestination, readUserMobileNavigation, userMobileDestinationIds, type UserMobileDestinationId,
} from '../../shared/user-mobile-navigation'
import type { NavItem } from './navigation'

type LegacyUserDestination = NavItem & { id: UserMobileDestinationId }
export type UserDestination = NavItem & { id: UserMobileDestinationId | 'plans' }

export const userDestinations: UserDestination[] = [
  { id: 'plans', to: '/me/plans', label: '我的套餐', icon: Layers3 },
  { id: 'nodes', to: '/nodes', label: '节点', icon: Network },
]

export const userDestinationMap = {
  home: { to: '/home', label: '首页', icon: Home },
  subscriptions: { to: '/subscriptions', label: '订阅', icon: Rss },
  nodes: { to: '/nodes', label: '节点', icon: Network },
  notices: { to: '/notices', label: '公告', icon: Bell },
  tickets: { to: '/tickets', label: '工单', icon: LifeBuoy },
  knowledge: { to: '/kb', label: '知识库', icon: BookOpen },
  downloads: { to: '/apps', label: '下载', icon: Download },
  me: { to: '/me', label: '我的', icon: UserRound },
} satisfies Record<UserMobileDestinationId, NavItem>

const destinations: LegacyUserDestination[] = userMobileDestinationIds.map(id => ({ id, ...userDestinationMap[id] }))

export type UserNavigationCapabilities = {
  knowledge: boolean
  downloads: boolean
  /** Page switches are optional; a missing flag means the page is enabled. */
  nodes?: boolean
  subscriptions?: boolean
}

export function resolveUserNavigation(configuration: unknown, capabilities: UserNavigationCapabilities, isMobile = false) {
  const available = destinations.filter(({ id }) =>
    id === 'knowledge' || id === 'downloads' ? capabilities[id]
      : id === 'nodes' ? capabilities.nodes !== false
        : id === 'subscriptions' ? capabilities.subscriptions !== false
          : true)
  const byId = new Map(available.map(destination => [destination.id, destination]))
  const dock = readUserMobileNavigation(configuration).flatMap(id => {
    const destination = byId.get(id)
    return destination ? [destination] : []
  })
  if (dock.length === 1) dock.unshift({ id: 'home', ...userDestinationMap.home })
  // On mobile the dock is visible, so the Mine directory hides the entries it
  // already shows. The filter reads the rendered dock (after capability
  // filtering and the home fallback), not the raw configuration: an entry the
  // dock drops stays in the directory when it is available. Desktop has no
  // dock, so the directory keeps every available entry.
  const dockIds = new Set(dock.map(({ id }) => id))
  return {
    dock,
    directory: available.filter(({ id }) =>
      id !== fixedUserMobileDestination && !(isMobile && dockIds.has(id))),
  }
}

export function activeUserMobileDestination(path: string, dock: readonly UserDestination[]) {
  const active = dock.reduce<UserDestination | undefined>((best, destination) => {
    if (!matchPath({ path: destination.to, end: false }, path)) return best
    return !best || destination.to.length > best.to.length ? destination : best
  }, undefined)
  return active?.id ?? dock.find(({ id }) => id === fixedUserMobileDestination)?.id
}
