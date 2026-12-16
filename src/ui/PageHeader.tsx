import { useContext, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AdminWorkspaceTitle, PageHeaderSlots } from './page-header-slots'

type PageHeaderProps = {
  title: string
  id?: string
  actions?: ReactNode
  leading?: ReactNode
  status?: ReactNode
  description?: ReactNode
  showDescription?: boolean
  placement?: 'workspace' | 'inline'
  hideTitle?: boolean
}

export function PageHeader({ title, id, actions, leading, status, description, showDescription = false, placement = 'workspace', hideTitle = false }: PageHeaderProps) {
  const slots = useContext(PageHeaderSlots)
  const workspaceTitle = useContext(AdminWorkspaceTitle)
  const duplicateTitle = hideTitle || (workspaceTitle !== null && workspaceTitle === title)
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
    if (!leading && !heading && !actions) return null
    return (
      <header className="page-header">
        {leading && <div className="page-header-leading">{leading}</div>}
        {heading}
        {actions && <div className="page-header-actions">{actions}</div>}
      </header>
    )
  }

  if (!slots.title || !slots.actions) return null
  return <>{createPortal(<>{leading}{heading}</>, slots.title)}{actions ? createPortal(actions, slots.actions) : null}</>
}
