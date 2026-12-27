import { useLayoutEffect, useRef } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { matchesSectionTab, type SectionTab } from '../app/navigation'

export function SectionTabs({ label, tabs, preserveSearch, variant, activeTo, replace }: {
  label: string
  tabs: ReadonlyArray<SectionTab>
  preserveSearch?: boolean
  replace?: boolean
  variant?: 'module' | 'detail' | 'settings'
  /** Pass the selected destination for routes that differ only by query string. */
  activeTo?: string
}) {
  const { pathname, search } = useLocation()
  const track = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const nav = track.current
    const current = nav?.querySelector('a[aria-current]')
    if (!nav || !current || nav.scrollWidth <= nav.clientWidth) return
    const item = current.getBoundingClientRect()
    const frame = nav.getBoundingClientRect()
    nav.scrollLeft += item.left - frame.left - (frame.width - item.width) / 2
  }, [pathname, activeTo])
  return (
    <nav ref={track} className="section-tabs" data-variant={variant} aria-label={label}>
      {tabs.map(tab => {
        const active = activeTo === undefined ? matchesSectionTab(tab, pathname) : activeTo === tab.to
        return (
          <Link key={tab.to} replace={replace} to={tab.to + (preserveSearch ? search : '')} className={active ? 'active' : undefined} aria-current={active ? 'page' : undefined}>
            {tab.label}
          </Link>
        )
      })}
    </nav>
  )
}

type ContentTabsProps = Omit<Parameters<typeof SectionTabs>[0], 'variant'>

export function ModuleTabs(props: ContentTabsProps) {
  return <SectionTabs {...props} variant="module" />
}

export function DetailTabs(props: ContentTabsProps) {
  return <SectionTabs {...props} variant="detail" />
}

export function SettingsTabs(props: ContentTabsProps) {
  return <SectionTabs {...props} variant="settings" />
}
