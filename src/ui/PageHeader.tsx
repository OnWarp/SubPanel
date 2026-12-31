import { useContext, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { usePageTitle } from '../app/site-brand'
import { PageHeaderSlots } from './page-header-slots'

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
