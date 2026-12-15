import { useMemo, useState, type ReactNode, type Ref } from 'react'
import { PageHeaderSlots } from './page-header-slots'

export function PageFrame({ path, leadingTools, tools, account, tabs, mainRef, inlineHeaders, children }: {
  path: string
  leadingTools?: ReactNode
  tools?: ReactNode
  account?: ReactNode
  tabs?: ReactNode
  inlineHeaders?: boolean
  mainRef?: Ref<HTMLElement>
  children: ReactNode
}) {
  const [title, setTitle] = useState<HTMLDivElement | null>(null)
  const [actions, setActions] = useState<HTMLDivElement | null>(null)
  const slots = useMemo(() => ({ title, actions }), [title, actions])

  return (
    <PageHeaderSlots value={inlineHeaders ? null : slots}>
      <div className="workspace">
        <header className="workspace-topbar">
          {leadingTools}
          <div ref={setTitle} id="page-title-slot" className="topbar-context" />
          {tools}
          <div ref={setActions} id="page-actions-slot" className="topbar-page-actions" />
          {account}
        </header>
        <main key={path} ref={mainRef} tabIndex={mainRef ? -1 : undefined} className="workspace-content content-scope">
          {tabs}
          {children}
        </main>
      </div>
    </PageHeaderSlots>
  )
}
