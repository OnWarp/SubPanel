import { Bell, History, Home, type LucideIcon, LayoutDashboard, Megaphone, Network, Rss, Send, SlidersHorizontal, UserRound, Users } from 'lucide-react'
import { matchPath } from 'react-router-dom'

export type NavItem = { to: string; label: string; icon: LucideIcon }
export type SectionTab = { to: string; label: string; includeChildren?: boolean }
type AdminDomain = NavItem & { shortLabel?: string; group?: string; section?: { label: string; tabs: SectionTab[]; preserveSearch?: boolean } }

export const adminDomains: AdminDomain[] = [
  { to: '/dashboard', label: '概览', icon: LayoutDashboard },
  {
    to: '/catalog/nodes', label: '节点管理', shortLabel: '节点', group: '管理', icon: Network,
    section: { label: '节点管理导航', tabs: [
      { to: '/catalog/nodes', label: '节点' },
      { to: '/catalog/sources', label: '来源' },
      { to: '/catalog/groups', label: '节点组' },
    ] },
  },
  {
    to: '/plans', label: '套餐管理', shortLabel: '套餐', group: '管理', icon: Send,
    section: { label: '套餐管理导航', tabs: [
      { to: '/plans', label: '套餐', includeChildren: true },
      { to: '/delivery/shares', label: '分享' },
      { to: '/delivery/redemptions', label: '兑换码' },
    ] },
  },
  {
    to: '/users', label: '用户管理', shortLabel: '用户', group: '管理', icon: Users,
    section: { label: '用户管理子页', preserveSearch: true, tabs: [
      { to: '/users', label: '用户', includeChildren: true },
      { to: '/invites', label: '邀请' },
      { to: '/users/recycle-bin', label: '回收站' },
    ] },
  },
  { to: '/activity-events', label: '操作记录', shortLabel: '记录', group: '运营', icon: History },
  {
    to: '/notifications/policies', label: '通知中心', shortLabel: '通知', group: '运营', icon: Bell,
    section: { label: '通知中心导航', tabs: [
      { to: '/notifications/policies', label: '通知策略' },
      { to: '/notifications/channels', label: '通知渠道' },
      { to: '/notifications/templates', label: '通知模板' },
      { to: '/notifications/deliveries', label: '投递记录' },
      { to: '/notifications/advanced', label: '高级设置' },
    ] },
  },
  {
    to: '/delivery/tickets', label: '运营管理', shortLabel: '运营', group: '运营', icon: Megaphone,
    section: { label: '运营管理导航', tabs: [
      { to: '/delivery/tickets', label: '工单', includeChildren: true },
      { to: '/operations/notices', label: '公告' },
      { to: '/kb/manage', label: '知识库' },
      { to: '/catalog/apps', label: '客户端下载' },
    ] },
  },
  {
    to: '/system/registration', label: '系统设置', shortLabel: '设置', group: '系统', icon: SlidersHorizontal,
    section: { label: '系统设置导航', preserveSearch: true, tabs: [
      { to: '/system/registration', label: '注册设置' },
      { to: '/system/mail', label: '邮件设置' },
      { to: '/system/site', label: '站点设置' },
      { to: '/system/distribution', label: '订阅分发' },
      { to: '/system/user-settings', label: '用户端设置' },
      { to: '/system/agent', label: 'MCP' },
      { to: '/system/client-apps', label: '客户端' },
      { to: '/system/status', label: '运行状态' },
      { to: '/audit-logs', label: '审计日志' },
    ] },
  },
]

const contentModulePaths = new Set([
  '/users', '/invites', '/users/recycle-bin',
  '/catalog/nodes', '/catalog/sources', '/catalog/groups', '/catalog/apps',
  '/plans', '/delivery/shares', '/delivery/redemptions',
  '/system/registration', '/system/mail', '/system/distribution', '/system/site', '/system/user-settings', '/system/agent', '/system/client-apps', '/system/status', '/audit-logs',
  '/notifications/policies', '/notifications/channels', '/notifications/templates', '/notifications/deliveries', '/notifications/advanced',
  '/delivery/tickets', '/operations/notices', '/kb/manage',
])

/** These list routes render ModuleTabs in the content page, so the shell must not repeat them. */
export function contentOwnsModuleTabs(path: string) {
  return contentModulePaths.has(path)
}

export function matchesSectionTab(tab: SectionTab, path: string) {
  if (tab.to === '/users' && path === '/users/recycle-bin') return false
  return Boolean(matchPath({ path: tab.to, end: !tab.includeChildren }, path))
}

export function adminDomainForPath(path: string) {
  return adminDomains.find(({ to, section }) => section
    ? section.tabs.some(tab => matchesSectionTab(tab, path))
    : matchPath({ path: to, end: false }, path))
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
