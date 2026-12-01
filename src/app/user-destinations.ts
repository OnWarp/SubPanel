import { Bell, BookOpen, Download, Home, LifeBuoy, Network, Rss, UserRound } from 'lucide-react'
import { matchPath } from 'react-router-dom'
import {
  fixedUserMobileDestination, readUserMobileNavigation, userMobileDestinationIds, type UserMobileDestinationId,
} from '../../shared/user-mobile-navigation'
import type { NavItem } from './navigation'

type UserDestination = NavItem & { id: UserMobileDestinationId }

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

const destinations: UserDestination[] = userMobileDestinationIds.map(id => ({ id, ...userDestinationMap[id] }))

export type UserNavigationCapabilities = { knowledge: boolean; downloads: boolean }

export function resolveUserNavigation(configuration: unknown, capabilities: UserNavigationCapabilities) {
  const available = destinations.filter(({ id }) =>
    id === 'knowledge' || id === 'downloads' ? capabilities[id] : true)
  const byId = new Map(available.map(destination => [destination.id, destination]))
  const dock = readUserMobileNavigation(configuration).flatMap(id => {
    const destination = byId.get(id)
    return destination ? [destination] : []
  })
  if (dock.length === 1) dock.unshift({ id: 'home', ...userDestinationMap.home })
  return {
    dock,
    directory: available.filter(({ id }) => id !== fixedUserMobileDestination),
  }
}

export function activeUserMobileDestination(path: string, dock: readonly UserDestination[]) {
  const active = dock.reduce<UserDestination | undefined>((best, destination) => {
    if (!matchPath({ path: destination.to, end: false }, path)) return best
    return !best || destination.to.length > best.to.length ? destination : best
  }, undefined)
  return active?.id ?? dock.find(({ id }) => id === fixedUserMobileDestination)?.id
}
