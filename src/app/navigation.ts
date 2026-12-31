import {
  Bell, BookOpen, Download, FileClock, Gift, History, Home, Layers3, LayoutDashboard, Megaphone, Network,
  Rss, Send, Server, SlidersHorizontal, Ticket, Trash2, UserPlus, UserRound, Users, type LucideIcon,
} from 'lucide-react'
import { matchPath } from 'react-router-dom'

export type NavItem = { to: string; label: string; icon: LucideIcon }
export type SectionTab = { to: string; label: string; includeChildren?: boolean }
type AdminLink = NavItem & { exact?: boolean; section?: { label: string; tabs: SectionTab[]; preserveSearch?: boolean } }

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
  ],
}

export const adminMainGroup = { label: '管理', links: [
  { to: '/admin', label: '概览', icon: LayoutDashboard, exact: true },
  { to: '/admin/plans', label: '套餐', icon: Layers3 },
  { to: '/admin/users', label: '用户', icon: Users },
  { to: upstreamPath, label: '上游', icon: Server },
  { to: '/admin/settings/registration', label: '设置', icon: SlidersHorizontal, section: adminSettingsTabs },
] satisfies AdminLink[] }

export const adminSidebarGroups: { label: string; links: AdminLink[] }[] = [
  adminMainGroup,
  { label: '用户管理', links: [
    { to: '/admin/users/invites', label: '邀请', icon: UserPlus },
    { to: '/admin/users/recycle-bin', label: '回收站', icon: Trash2 },
    { to: '/admin/tickets', label: '工单', icon: Ticket },
    { to: '/admin/redeem-codes', label: '兑换码', icon: Gift },
  ] },
  { label: '节点', links: [
    { to: '/admin/nodes', label: '节点目录', icon: Network },
  ] },
  { label: '内容与分发', links: [
    { to: '/admin/notices', label: '公告', icon: Megaphone },
    { to: '/admin/knowledge', label: '知识库', icon: BookOpen },
    { to: '/admin/downloads', label: '客户端下载', icon: Download },
    { to: '/admin/distribution', label: '订阅分发', icon: Send },
  ] },
  { label: '记录与通知', links: [
    { to: '/admin/notifications', label: '通知中心', icon: Bell },
    { to: '/admin/activity', label: '操作记录', icon: History },
    { to: '/admin/audit', label: '审计日志', icon: FileClock },
  ] },
]

export function matchesSectionTab(tab: SectionTab, path: string) {
  return Boolean(matchPath({ path: tab.to, end: !tab.includeChildren }, path))
}

export function adminDomainForPath(path: string) {
  let active: AdminLink | undefined
  for (const { links } of adminSidebarGroups) {
    for (const link of links) {
      const matches = link.section
        ? link.section.tabs.some(tab => matchesSectionTab(tab, path))
        : matchPath({ path: link.to, end: link.exact ?? false }, path)
      if (matches && (!active || link.to.length > active.to.length)) active = link
    }
  }
  return active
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
