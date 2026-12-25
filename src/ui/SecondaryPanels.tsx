import { useEffect, useState, type ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import { SectionTabs } from './SectionTabs'

export type SecondaryPanel = {
  value: string
  label: string
  content: ReactNode
}

/**
 * Secondary menu for long settings pages: capsule tabs switch one
 * panel at a time instead of stacking every section on one page.
 * Inactive panels stay mounted (hidden) so unsaved drafts, loaded
 * data and editor state survive switching. The active panel lives
 * in the URL — a query parameter, or the hash for pages whose deep
 * links are already anchors — so old links keep landing correctly.
 */
export function SecondaryPanels({ label, storage, panels }: {
  label: string
  storage: { kind: 'query'; param: string } | { kind: 'hash' }
  panels: SecondaryPanel[]
}) {
  const location = useLocation()
  const [hash, setHash] = useState(() => window.location.hash.slice(1))
  useEffect(() => {
    if (storage.kind !== 'hash') return
    const sync = () => setHash(window.location.hash.slice(1))
    sync()
    window.addEventListener('hashchange', sync)
    return () => window.removeEventListener('hashchange', sync)
  }, [storage.kind])

  const requested = storage.kind === 'query'
    ? new URLSearchParams(location.search).get(storage.param)
    : hash
  const active = panels.some(panel => panel.value === requested) ? requested : panels[0].value

  const tabs = panels.map(panel => {
    if (storage.kind === 'hash') return { to: `#${panel.value}`, label: panel.label }
    const query = new URLSearchParams(location.search)
    if (panel.value === panels[0].value) query.delete(storage.param)
    else query.set(storage.param, panel.value)
    const search = query.size ? `?${query}` : ''
    return { to: `${location.pathname}${search}`, label: panel.label }
  })
  const activeTo = tabs[panels.findIndex(panel => panel.value === active)].to

  return (
    <>
      <div className="page-secondary-tabs">
        {storage.kind === 'hash' ? (
          <nav className="section-tabs" data-variant="detail" aria-label={label}>
            {tabs.map(tab => (
              <a key={tab.to} href={tab.to} aria-current={tab.to === activeTo ? 'page' : undefined}
                className={tab.to === activeTo ? 'active' : undefined}>{tab.label}</a>
            ))}
          </nav>
        ) : (
          <SectionTabs label={label} variant="detail" tabs={tabs} activeTo={activeTo} />
        )}
      </div>
      {panels.map(panel => (
        <div key={panel.value} className="secondary-panel content-stack" hidden={panel.value !== active}>
          {panel.content}
        </div>
      ))}
    </>
  )
}

