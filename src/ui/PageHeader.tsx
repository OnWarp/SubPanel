import { BookOpen, ChevronRight, Layers3, Ticket, UserRound } from 'lucide-react'
import { adminDomainForPath, matchesSectionTab } from '../app/navigation'
import { useContext, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { usePageTitle } from '../app/site-brand'
import { PageHeaderSlots } from './page-header-slots'

function Breadcrumb({ path, title }: { path: string; title: string }) {
  const domain = adminDomainForPath(path)
  const tab = domain?.section?.tabs.find(item => matchesSectionTab(item, path))
  const parent = tab && domain ? { ...domain, ...(tab.to !== path ? tab : {}) }
    : path.startsWith('/me/plans/') ? { icon: Layers3, label: '我的套餐', to: '/me/plans' }
    : path.startsWith('/me/') ? { icon: UserRound, label: '个人中心', to: '/me' }
    : path.startsWith('/kb/') ? { icon: BookOpen, label: '知识库', to: '/kb' }
    : path.startsWith('/tickets/') ? { icon: Ticket, label: '工单', to: '/tickets' }
    : null
  if (!parent || parent.label === title) return null
  const Icon = parent.icon
  return <nav aria-label="面包屑">
    <Icon size={15} aria-hidden="true" />
    {parent.label}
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
    {slots.breadcrumb && createPortal(<Breadcrumb path={slots.path} title={title} />, slots.breadcrumb)}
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
