import { AppWindow, BookOpen, Bot, FileClock, Gift, Layers3, Mail, Megaphone, Network, Send, Settings2, Ticket, Trash2, UserPlus, Users, Globe, type LucideIcon } from 'lucide-react'
import { useLayoutEffect, useRef } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { matchesSectionTab, type SectionTab } from '../app/navigation'
import { useMobileViewport } from '../app/layout'
import { revealMobileTab } from './mobile-tab-scroll'

const icons: Record<string, LucideIcon> = {
  '/catalog/nodes': Network, '/plans': Layers3, '/delivery/redemptions': Gift,
  '/users': Users, '/invites': UserPlus, '/users/recycle-bin': Trash2, '/delivery/tickets': Ticket,
  '/operations/notices': Megaphone, '/kb/manage': BookOpen, '/catalog/apps': AppWindow,
  '/system/user-settings': Settings2, '/operations/distribution': Send, '/system/registration': UserPlus,
  '/system/mail': Mail, '/system/site': Globe, '/system/agent': Bot, '/audit-logs': FileClock,
}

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
  const mobile = useMobileViewport()
  const track = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const nav = track.current
    const current = nav?.querySelector('a[aria-current]')
    if (!nav || !current) return
    if (mobile && nav.closest('.admin-layout .workspace-topbar')) return revealMobileTab(nav, current)
    if (nav.scrollWidth <= nav.clientWidth) return
    const item = current.getBoundingClientRect()
    const frame = nav.getBoundingClientRect()
    nav.scrollLeft += item.left - frame.left - (frame.width - item.width) / 2
  }, [pathname, activeTo, mobile])
  return (
    <nav ref={track} className="section-tabs" data-variant={variant} aria-label={label}>
      {tabs.map(tab => {
        const Icon = icons[tab.to]
        const active = activeTo === undefined ? matchesSectionTab(tab, pathname) : activeTo === tab.to
        return (
          <Link key={tab.to} replace={replace} to={tab.to + (preserveSearch ? search : '')} className={active ? 'active' : undefined} aria-current={active ? 'page' : undefined}>
            {Icon && <Icon aria-hidden="true" size={15} />}{tab.label}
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
