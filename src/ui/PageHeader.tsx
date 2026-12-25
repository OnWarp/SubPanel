import { useContext, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { PageHeaderSlots } from './page-header-slots'

type PageHeaderProps = {
  title: string
  id?: string
  actions?: ReactNode
  /** Capsule page switching, rendered on the title row (title left, tabs right). */
  navigation?: ReactNode
  leading?: ReactNode
  status?: ReactNode
  description?: ReactNode
  showDescription?: boolean
  placement?: 'workspace' | 'inline'
  hideTitle?: boolean
}

export function PageHeader({ title, id, actions, navigation, leading, status, description, showDescription = false, placement = 'workspace', hideTitle = false }: PageHeaderProps) {
  const slots = useContext(PageHeaderSlots)
  const duplicateTitle = hideTitle
  const heading = duplicateTitle
    ? (status || (showDescription && description) ? <div className="topbar-page-title">{status}{showDescription && description ? <p>{description}</p> : null}</div> : null)
    : (
      <div className="topbar-page-title">
        <h1 id={id}>{title}</h1>
        {status}
        {showDescription && description ? <p>{description}</p> : null}
      </div>
    )
  if (placement === 'inline' || !slots) {
    if (!leading && !heading && !navigation && !actions) return null
    return (
      <header className="page-header">
        {leading && <div className="page-header-leading">{leading}</div>}
        {heading}
        {navigation && <div className="page-header-navigation">{navigation}</div>}
        {actions && <div className="page-header-actions">{actions}</div>}
      </header>
    )
  }

  if (!slots.title || !slots.actions) return null
  return <>{createPortal(<>{leading}{heading}</>, slots.title)}{actions ? createPortal(actions, slots.actions) : null}</>
}
