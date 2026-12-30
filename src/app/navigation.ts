import { Home, type LucideIcon, LayoutDashboard, Network, Rss, Layers3, Server, SlidersHorizontal, UserRound, Users } from 'lucide-react'
import { matchPath } from 'react-router-dom'

export type NavItem = { to: string; label: string; icon: LucideIcon }
export type SectionTab = { to: string; label: string; includeChildren?: boolean }
type AdminDomain = NavItem & {
  matchPrefixes: string[]
  section?: { label: string; tabs: SectionTab[]; preserveSearch?: boolean }
}

export const upstreamPath = '/operations/providers'
export const sourcesAnchor = '#subscription-sources'
export const sourcesPath = upstreamSourcesPath()

export function upstreamSourcesPath(search = '') {
  const params = new URLSearchParams(search)
  params.set('view', 'sources')
  return upstreamPath + '?' + params.toString()
}

export const adminSettingsGroups = [
  { label: '节点', links: [
    { to: '/catalog/nodes', label: '节点目录' },
  ] },
  { label: '内容与分发', links: [
    { to: '/operations/notices', label: '公告' },
    { to: '/kb/manage', label: '知识库' },
    { to: '/catalog/apps', label: '客户端下载' },
    { to: '/operations/distribution', label: '订阅分发' },
  ] },
  { label: '记录与通知', links: [
    { to: '/notifications', label: '通知中心' },
    { to: '/activity-events', label: '操作记录' },
    { to: '/audit-logs', label: '审计日志' },
  ] },
]

export const adminDomains: AdminDomain[] = [
  { to: '/dashboard', label: '概览', icon: LayoutDashboard, matchPrefixes: ['/dashboard'] },
  {
    to: '/plans', label: '套餐', icon: Layers3, matchPrefixes: ['/plans', '/delivery/redemptions'],
    section: { label: '套餐管理导航', tabs: [
      { to: '/plans', label: '套餐', includeChildren: true },
      { to: '/delivery/redemptions', label: '兑换码' },
    ] },
  },
  {
    to: '/users', label: '用户', icon: Users, matchPrefixes: ['/users', '/invites', '/delivery/tickets'],
    section: { label: '用户管理子页', preserveSearch: true, tabs: [
      { to: '/users', label: '用户', includeChildren: true },
      { to: '/invites', label: '邀请' },
      { to: '/users/recycle-bin', label: '回收站' },
      { to: '/delivery/tickets', label: '工单', includeChildren: true },
    ] },
  },
  { to: upstreamPath, label: '上游', icon: Server, matchPrefixes: [upstreamPath] },
  {
    to: '/system/registration', label: '设置', icon: SlidersHorizontal,
    matchPrefixes: ['/system', ...adminSettingsGroups.flatMap(group => group.links.map(link => link.to))],
    section: { label: '系统设置导航', preserveSearch: true, tabs: [
      { to: '/system/registration', label: '注册设置' },
      { to: '/system/mail', label: '邮件设置' },
      { to: '/system/site', label: '站点设置' },
      { to: '/system/user-settings', label: '用户端设置' },
      { to: '/system/agent', label: 'MCP' },
    ] },
  },
]

export function matchesSectionTab(tab: SectionTab, path: string) {
  if (tab.to === '/users' && matchPath('/users/recycle-bin', path)) return false
  return Boolean(matchPath({ path: tab.to, end: !tab.includeChildren }, path))
}

export function adminDomainForPath(path: string) {
  return adminDomains.find(({ matchPrefixes }) =>
    matchPrefixes.some(prefix => matchPath({ path: prefix, end: false }, path)))
}

export const userSidebar: NavItem[] = [
  { to: '/home', label: '首页', icon: Home },
  { to: '/subscriptions', label: '订阅', icon: Rss },
  { to: '/nodes', label: '节点', icon: Network },
  { to: '/me', label: '我的', icon: UserRound },
]

export function navigationActive(path: string, to: string) {
  if (to === '/users') return path === '/invites' || path === '/users' || path.startsWith('/users/')
  if (to === '/me') return !['/home', '/subscriptions', '/nodes'].includes(path)
  return path === to || path.startsWith(to + '/')
}
