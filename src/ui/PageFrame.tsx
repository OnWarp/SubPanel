import { useMemo, useState, type ReactNode, type Ref } from 'react'
import { PageHeaderSlots } from './page-header-slots'

export function PageFrame({ path, leadingTools, tools, account, mainRef, mobileAdmin, mobileTitle, children }: {
  path: string
  mobileAdmin?: boolean
  /** Mobile only: 'brand' shows the site name as the topbar title and
   * visually hides the page heading; 'page' shows the page title. */
  mobileTitle?: 'brand' | 'page'
  leadingTools?: ReactNode
  tools?: ReactNode
  account?: ReactNode
  mainRef?: Ref<HTMLElement>
  children: ReactNode
}) {
  const [breadcrumb, setBreadcrumb] = useState<HTMLDivElement | null>(null)
  const [title, setTitle] = useState<HTMLDivElement | null>(null)
  const [search, setSearch] = useState<HTMLDivElement | null>(null)
  const [trailing, setTrailing] = useState<HTMLDivElement | null>(null)
  const [navigation, setNavigation] = useState<HTMLDivElement | null>(null)
  const [actions, setActions] = useState<HTMLDivElement | null>(null)
  const slots = useMemo(() => ({ path, mobileAdmin, breadcrumb, title, search, trailing, navigation, actions }), [path, mobileAdmin, breadcrumb, title, search, trailing, navigation, actions])

  return (
    <PageHeaderSlots value={slots}>
      <div className="workspace">
        <div className="breadcrumb-slot" ref={setBreadcrumb} />
        <header className="workspace-topbar" data-mobile-title={mobileTitle}>
          {leadingTools}
          <div className="topbar-context">
            <div ref={setTitle} id="page-title-slot" className="topbar-title-slot" />
            {/* The one page search box lives here, beside the title;
                SearchInput portals into this slot with its page filter. */}
            <div ref={setSearch} id="page-search-slot" className="topbar-search-slot" />
            <div ref={setActions} id="page-actions-slot" className="topbar-page-actions" />
          </div>
          {tools}
          {account}
          <div className="topbar-right-group">
            <div ref={setTrailing} className="topbar-trailing-slot" />
            <div ref={setNavigation} id="page-navigation-slot" className="topbar-navigation-slot" />
          </div>
        </header>
        <main key={path} ref={mainRef} tabIndex={mainRef ? -1 : undefined} className="workspace-content content-scope">
          {children}
        </main>
      </div>
    </PageHeaderSlots>
  )
}
