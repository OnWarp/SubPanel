import { BookOpen, ChevronRight, Layers3, Ticket, UserRound } from 'lucide-react'
import { adminDomainForPath, adminSidebarGroups } from '../app/navigation'
import { useContext, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Link, useLocation } from 'react-router-dom'
import { usePageTitle } from '../app/site-brand'
import { PageHeaderSlots } from './page-header-slots'

function Breadcrumb({ title }: { title: string }) {
  const { pathname } = useLocation()
  const path = pathname.replace(/\/$/u, '')
  const item = adminDomainForPath(path)
  const group = item && adminSidebarGroups.find(({ links }) => links.includes(item))
  const parent = item && item.to !== path && !item.section ? item
    : item && item.label !== title && (!group || item.section) ? item
    : item && group && group !== adminSidebarGroups[0] ? { icon: item.icon, label: group.label }
    : path.startsWith('/me/plans/') ? { icon: Layers3, label: '我的套餐', to: '/me/plans' }
    : path.startsWith('/me/') ? { icon: UserRound, label: '个人中心', to: '/me' }
    : path.startsWith('/knowledge/') ? { icon: BookOpen, label: '知识库', to: '/knowledge' }
    : path.startsWith('/tickets/') ? { icon: Ticket, label: '工单', to: '/tickets' }
    : null
  if (!parent || parent.label === title) return null
  const Icon = parent.icon
  return <nav aria-label="面包屑">
    <Icon size={15} aria-hidden="true" />
    {'to' in parent && parent.to !== path ? <Link to={parent.to}>{parent.label}</Link> : parent.label}
    <ChevronRight size={14} aria-hidden="true" />
    <span aria-current="page">{title}</span>
  </nav>
}

type PageHeaderProps = {
  title: string
  id?: string
  actions?: ReactNode
  /** Capsule page selector, pinned top-right rightmost by PageFrame;
   * actions render beside the title on the left. */
  navigation?: ReactNode
  trailing?: ReactNode
  leading?: ReactNode
  status?: ReactNode
  description?: ReactNode
  showDescription?: boolean
}

export function PageHeader({ title, id, actions, navigation, trailing, leading, status, description, showDescription = false }: PageHeaderProps) {
  usePageTitle(title)
  const slots = useContext(PageHeaderSlots)
  const heading = (
    <div className="topbar-page-title">
      <h1 id={id}>{title}</h1>
      {status}
      {showDescription && description ? <p>{description}</p> : null}
    </div>
  )
  if (!slots) {
    return (
      <header className="page-header">
        {leading && <div className="page-header-leading">{leading}</div>}
        {heading}
        {actions && <div className="page-header-actions">{actions}</div>}
        {trailing && <div className="page-header-trailing">{trailing}</div>}
        {navigation && <div className="page-header-navigation">{navigation}</div>}
      </header>
    )
  }

  if (!slots.title || !slots.actions) return null
  return <>
    {slots.breadcrumb && createPortal(<Breadcrumb title={title} />, slots.breadcrumb)}
    {createPortal(<>
      {!navigation && leading}
      {heading}
    </>, slots.title)}
    {trailing && slots.trailing && createPortal(trailing, slots.trailing)}
    {navigation && slots.navigation && createPortal(
      <div className="page-header-navigation">{navigation}</div>, slots.navigation)}
    {(actions || (navigation && leading)) && createPortal(<>
      {navigation && leading}
      {actions}
    </>, slots.actions)}
  </>
}
