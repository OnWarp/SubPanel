import {
  ClipboardList, Home, Layers3, LayoutDashboard, Megaphone, Network, Rss, Server, SlidersHorizontal, UserRound, Users,
  type LucideIcon,
} from 'lucide-react'
import { matchPath } from 'react-router-dom'

export type NavItem = { to: string; label: string; icon: LucideIcon }
export type SectionTab = { to: string; label: string; includeChildren?: boolean }
type AdminSection = { label: string; tabs: readonly SectionTab[]; preserveSearch?: boolean }
type AdminLink = NavItem & { exact?: boolean; secondary?: boolean; section?: AdminSection }

export const upstreamPath = '/admin/upstream'
export const sourcesAnchor = '#subscription-sources'
export const sourcesPath = upstreamSourcesPath()

export function upstreamSourcesPath(search = '') {
  const params = new URLSearchParams(search)
  params.set('view', 'sources')
  return upstreamPath + '?' + params.toString()
}

export const adminSettingsTabs = {
  label: '系统设置导航',
  preserveSearch: true,
  tabs: [
    { to: '/admin/settings/registration', label: '注册设置' },
    { to: '/admin/settings/mail', label: '邮件设置' },
    { to: '/admin/settings/site', label: '站点设置' },
    { to: '/admin/settings/users', label: '用户端设置' },
    { to: '/admin/settings/mcp', label: 'MCP' },
    { to: '/admin/notifications', label: '外部通知', includeChildren: true },
  ],
}

export const adminUserTabs = {
  label: '用户管理导航',
  tabs: [
    { to: '/admin/users', label: '用户', includeChildren: true },
    { to: '/admin/users/invites', label: '邀请' },
    { to: '/admin/users/recycle-bin', label: '回收站' },
    { to: '/admin/tickets', label: '工单', includeChildren: true },
    { to: '/admin/redeem-codes', label: '兑换码' },
  ],
} satisfies AdminSection

export const adminContentTabs = {
  label: '运营管理导航',
  tabs: [
    { to: '/admin/notices', label: '公告' },
    { to: '/admin/knowledge', label: '知识库' },
    { to: '/admin/downloads', label: '客户端下载' },
    { to: '/admin/distribution', label: '订阅分发' },
  ],
} satisfies AdminSection

export const adminRecordTabs = {
  label: '操作与审计记录导航',
  tabs: [
    { to: '/admin/activity', label: '操作记录', includeChildren: true },
    { to: '/admin/audit', label: '审计日志' },
  ],
} satisfies AdminSection

export const adminLinks: readonly AdminLink[] = [
  { to: '/admin', label: '运营概览', icon: LayoutDashboard, exact: true },
  { to: '/admin/plans', label: '套餐管理', icon: Layers3 },
  { to: '/admin/users', label: '用户管理', icon: Users, section: adminUserTabs },
  { to: upstreamPath, label: '上游供应', icon: Server },
  { to: '/admin/nodes', label: '节点目录', icon: Network, secondary: true },
  { to: '/admin/notices', label: '运营管理', icon: Megaphone, section: adminContentTabs, secondary: true },
  { to: '/admin/activity', label: '操作与审计记录', icon: ClipboardList, section: adminRecordTabs, secondary: true },
  { to: '/admin/settings/registration', label: '系统设置', icon: SlidersHorizontal, section: adminSettingsTabs },
]

export function sectionTabForPath(tabs: readonly SectionTab[], path: string) {
  let active: SectionTab | undefined
  for (const tab of tabs) {
    if (matchPath({ path: tab.to, end: !tab.includeChildren }, path) && (!active || tab.to.length > active.to.length)) {
      active = tab
    }
  }
  return active
}

export function adminDomainForPath(path: string) {
  return adminLinks.find(link => link.section
    ? sectionTabForPath(link.section.tabs, path)
    : matchPath({ path: link.to, end: link.exact ?? false }, path))
}

export const userSidebar: NavItem[] = [
  { to: '/home', label: '首页', icon: Home },
  { to: '/subscriptions', label: '订阅', icon: Rss },
  { to: '/nodes', label: '节点', icon: Network },
  { to: '/me', label: '我的', icon: UserRound },
]

export function navigationActive(path: string, to: string) {
  const primary = userSidebar.find(item => matchPath({ path: item.to, end: false }, path))
  return (primary?.to ?? '/me') === to
}
