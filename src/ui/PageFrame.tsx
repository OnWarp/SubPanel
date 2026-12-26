import { useMemo, useState, type ReactNode, type Ref } from 'react'
import { PageHeaderSlots } from './page-header-slots'

export function PageFrame({ path, leadingTools, titleSearch, tools, account, mainRef, children }: {
  path: string
  leadingTools?: ReactNode
  /** Page search seated beside the title; capsule navigation stays top right. */
  titleSearch?: ReactNode
  tools?: ReactNode
  account?: ReactNode
  mainRef?: Ref<HTMLElement>
  children: ReactNode
}) {
  const [title, setTitle] = useState<HTMLDivElement | null>(null)
  const [navigation, setNavigation] = useState<HTMLDivElement | null>(null)
  const [actions, setActions] = useState<HTMLDivElement | null>(null)
  const slots = useMemo(() => ({ title, navigation, actions }), [title, navigation, actions])

  return (
    <PageHeaderSlots value={slots}>
      <div className="workspace">
        <header className="workspace-topbar">
          {leadingTools}
          <div className="topbar-context">
            <div ref={setTitle} id="page-title-slot" className="topbar-title-slot" />
            {titleSearch}
            <div ref={setNavigation} id="page-navigation-slot" className="topbar-navigation-slot" />
          </div>
          {tools}
          <div ref={setActions} id="page-actions-slot" className="topbar-page-actions" />
          {account}
        </header>
        <main key={path} ref={mainRef} tabIndex={mainRef ? -1 : undefined} className="workspace-content content-scope">
          {children}
        </main>
      </div>
    </PageHeaderSlots>
  )
}
