import { useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
import { PageHeaderSlots } from './page-header-slots'

export function PageFrame({ path, historyKey, leadingTools, tools, account, mainRef, mobileTitle, children }: {
  path: string
  historyKey?: string
  /** Mobile only: 'brand' shows the site name as the topbar title and
   * visually hides the page heading; 'page' shows the page title. */
  mobileTitle?: 'brand' | 'page'
  leadingTools?: ReactNode
  tools?: ReactNode
  account?: ReactNode
  mainRef?: Ref<HTMLElement>
  children: ReactNode
}) {
  // The workspace scrolls independently of window. Retry restoration while
  // async content grows, stopping as soon as the user takes over.
  const positions = useRef(new Map<string, number>())
  useLayoutEffect(() => {
    const main = document.getElementById('workspace-content')
    if (!main || !historyKey) return
    const saved = positions.current
    const top = saved.get(historyKey)
    let observer: ResizeObserver | undefined
    if (top && main.firstElementChild) {
      const restore = () => {
        main.scrollTop = top
        if (main.scrollTop >= top - 1) observer?.disconnect()
      }
      observer = new ResizeObserver(restore)
      observer.observe(main.firstElementChild)
      restore()
    }
    const stop = () => observer?.disconnect()
    const inputs = ['wheel', 'touchstart', 'keydown', 'pointerdown']
    inputs.forEach(type => main.addEventListener(type, stop, { passive: true }))
    return () => {
      stop()
      inputs.forEach(type => main.removeEventListener(type, stop))
      saved.set(historyKey, main.scrollTop)
      if (saved.size > 64) saved.delete(saved.keys().next().value!)
    }
  }, [historyKey, path])

  const [breadcrumb, setBreadcrumb] = useState<HTMLDivElement | null>(null)
  const [title, setTitle] = useState<HTMLDivElement | null>(null)
  const [search, setSearch] = useState<HTMLDivElement | null>(null)
  const [trailing, setTrailing] = useState<HTMLDivElement | null>(null)
  const [navigation, setNavigation] = useState<HTMLDivElement | null>(null)
  const [actions, setActions] = useState<HTMLDivElement | null>(null)
  const slots = useMemo(() => ({ path, breadcrumb, title, search, trailing, navigation, actions }), [path, breadcrumb, title, search, trailing, navigation, actions])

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
        <main key={path} ref={mainRef} id="workspace-content" tabIndex={-1} className="workspace-content content-scope">
          {children}
        </main>
      </div>
    </PageHeaderSlots>
  )
}
