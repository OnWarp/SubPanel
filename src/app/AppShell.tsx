import { SiteLogo, useSiteBrand } from './site-brand'
import { ChevronDown, ChevronRight, LayoutGrid, LogOut, Menu, Rss, Search, ShieldCheck, UserRound } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { Link, matchPath, useLocation, useNavigate } from 'react-router-dom'
import { useAccountProfile } from '../features/accounts/profile'
import { Button } from '../ui/Button'
import { PageFrame } from '../ui/PageFrame'
import { SectionTabs } from '../ui/SectionTabs'
import { ThemeMenu } from '../theme/ThemeMenu'
import { useSession } from './session'
import { MobileBarContext, useMobileBarPreference } from './mobile-bar'
import { useMobileViewport } from './layout'
import { DesktopAdminContext } from './desktop-admin'
import { Dialog } from '../ui/Dialog'
import { adminDomainForPath, adminDomains, contentOwnsModuleTabs, userSidebar, navigationActive } from './navigation'
import { useAdminLayout, type AdminLayout } from './admin-layout'
import { UserNavigationContext, useUserNavigation } from './user-navigation'
import { useUserEffectiveSettings, userPageEnabled } from './user-effective-settings'
import { UserMobileDock } from './UserMobileDock'

const pageSearchSelector = 'input[type="search"]:enabled:not(dialog input)'

const adminLayoutOptions = [
  { value: 'sidebar', label: '侧边栏' },
  { value: 'topbar', label: '顶部导航' },
] as const

function AdminNavigation({ activeDomain, layout, grouped, onSelect }: {
  activeDomain: ReturnType<typeof adminDomainForPath>
  layout: AdminLayout
  grouped?: boolean
  onSelect?: (event: MouseEvent<HTMLAnchorElement>, to: string) => void
}) {
  const link = (domain: (typeof adminDomains)[number]) => {
    const { to, label, shortLabel, icon: Icon } = domain
    const active = domain === activeDomain
    return (
      <Link key={to} to={to} onClick={onSelect ? event => onSelect(event, to) : undefined} className={active ? 'active' : undefined} aria-current={active ? (activeDomain?.section ? 'location' : 'page') : undefined}
        aria-label={layout === 'sidebar' ? label : undefined}>
        {layout === 'sidebar' ? <><Icon aria-hidden="true" size={18} /><span>{label}</span><ChevronRight className="admin-directory-chevron" size={16} aria-hidden="true" /></> : shortLabel ?? label}
      </Link>
    )
  }
  if (layout === 'topbar') {
    return (
      <nav className="admin-top-navigation" aria-label="主导航">
        {adminDomains.map(domain => link(domain))}
      </nav>
    )
  }
  if (!grouped) {
    return (
      <nav className="sidebar-nav admin-sidebar-nav" aria-label="主导航">
        {adminDomains.map(domain => link(domain))}
      </nav>
    )
  }
  // PC 侧栏按 domain.group 分组渲染（Nowdex 式分组小标题）；无 group 的域不进分组。
  const sections: { label?: string; domains: (typeof adminDomains)[number][] }[] = []
  for (const domain of adminDomains) {
    const last = sections[sections.length - 1]
    if (last && last.label === domain.group) last.domains.push(domain)
    else sections.push({ label: domain.group, domains: [domain] })
  }
  return (
    <nav className="sidebar-nav admin-sidebar-nav" aria-label="主导航">
      {sections.map((section, index) => (
        <div key={section.label ?? index} className="nav-section">
          {section.label ? <p className="nav-label">{section.label}</p> : null}
          {section.domains.map(domain => link(domain))}
        </div>
      ))}
    </nav>
  )
}

function UserCenter({ signOut, showIdentity }: { signOut: () => Promise<void>; showIdentity: boolean }) {
  const { user } = useSession()
  const { profile } = useAccountProfile()
  const [error, setError] = useState('')
  return <div className="user-center"><details onKeyDown={event => { if (event.key === 'Escape') { event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus() } }}><summary title="用户中心">
    {showIdentity && profile ? <img src={profile.avatar.url} alt="" width={32} height={32} /> : <UserRound size={24} aria-hidden="true" />}
    <span>{showIdentity ? profile?.user.email ?? user?.email ?? user?.username : '用户中心'}</span><ChevronDown size={16} aria-hidden="true" />
    </summary><nav aria-label="账号菜单">
      <Link to="/me"><span className="account-menu-icon" aria-hidden="true"><UserRound size={16} /></span>个人中心</Link>
      <Link to="/subscriptions"><span className="account-menu-icon" aria-hidden="true"><Rss size={16} /></span>我的订阅</Link>
      <Link to="/account"><span className="account-menu-icon" aria-hidden="true"><ShieldCheck size={16} /></span>安全与通知设置</Link>
      <ThemeMenu id="user-account-theme" label="外观" />
      <button type="button" onClick={() => { signOut().catch(() => setError('退出登录失败，请重试')) }}><span className="account-menu-icon" aria-hidden="true"><LogOut size={16} /></span>退出登录</button>
    </nav>
    </details>{error ? <p role="alert">{error}</p> : null}</div>
}

function AdminAccount({ signOut, onError, placement, layout, onLayoutChange }: {
  signOut: () => Promise<void>
  onError: (message: string) => void
  placement: AdminLayout | 'mobile'
  layout?: AdminLayout
  onLayoutChange?: (layout: AdminLayout) => void
}) {
  const { user } = useSession()
  const { profile } = useAccountProfile()
  const { pathname } = useLocation()
  const avatar = profile?.avatar.url
  const menu = useRef<HTMLDetailsElement>(null)
  useLayoutEffect(() => {
    if (placement === 'mobile') return
    const closeOutside = (event: PointerEvent) => {
      const details = menu.current
      if (details?.open && event.target instanceof Node && !details.contains(event.target)) {
        const restoreFocus = details.contains(document.activeElement)
        details.open = false
        if (restoreFocus) details.querySelector('summary')?.focus({ preventScroll: true })
      }
    }
    document.addEventListener('pointerdown', closeOutside)
    return () => document.removeEventListener('pointerdown', closeOutside)
  }, [placement])
  return (
    <div className="user-center admin-account">
      <details ref={menu} key={pathname} onKeyDown={event => {
        if (event.key === 'Escape') {
          event.currentTarget.open = false
          event.currentTarget.querySelector('summary')?.focus()
        }
      }}>
        <summary title="管理员账号菜单" aria-label={`${user?.username ?? ''}，管理员账号菜单`}>
          {avatar ? <img src={avatar} alt="" width={32} height={32} /> : <UserRound className="admin-avatar" size={32} aria-hidden="true" />}
          <span className="admin-account-info"><strong>{user?.username}</strong></span>
          <ChevronDown size={16} aria-hidden="true" />
        </summary>
        <nav aria-label="管理员账号菜单">
          <Link to="/account"><span className="account-menu-icon" aria-hidden="true"><ShieldCheck size={16} /></span>账户安全</Link>
          {layout && onLayoutChange && (
            <div className="admin-layout-options" role="group" aria-label="布局">
              <span className="account-menu-label"><span className="account-menu-icon" aria-hidden="true"><LayoutGrid size={16} /></span>布局</span>
              <div className="account-menu-choices">
                {adminLayoutOptions.map(({ value, label }) => (
                  <button key={value} type="button" aria-pressed={layout === value} onClick={event => {
                    const details = event.currentTarget.closest('details')
                    if (details) {
                      details.open = false
                      if (layout === value) details.querySelector('summary')?.focus()
                    }
                    onLayoutChange(value)
                  }}>{label}</button>
                ))}
              </div>
            </div>
          )}
          <ThemeMenu id={placement === 'sidebar' ? 'admin-theme-menu' : placement === 'mobile' ? 'admin-theme-menu-topbar' : 'admin-theme-menu-desktop'} label="外观" />
          <button type="button" onClick={() => { signOut().catch(() => onError('退出登录失败，请重试')) }}><span className="account-menu-icon" aria-hidden="true"><LogOut size={16} /></span>退出登录</button>
        </nav>
      </details>
    </div>
  )
}

export function AppShell({ children }: { children: ReactNode }) {
  const { user, logout } = useSession()
  const brand = useSiteBrand()
  const narrowBrand = brand.siteShortName || brand.siteName
  const navigate = useNavigate()
  const location = useLocation()
  const admin = useAdminLayout()
  const mobileBar = useMobileBarPreference()
  const isMobile = useMobileViewport()
  const shell = useRef<HTMLDivElement>(null)
  const restoreLayoutFocus = useRef(false)
  const adminLayout = admin?.preferences.pc.navigation ?? 'sidebar'
  useLayoutEffect(() => {
    if (!restoreLayoutFocus.current) return
    restoreLayoutFocus.current = false
    const summaries = shell.current?.querySelectorAll<HTMLElement>('.admin-account summary')
    if (summaries) Array.from(summaries).find(summary => summary.getClientRects().length > 0)?.focus({ preventScroll: true })
  }, [adminLayout])

  const changeAdminLayout = (next: AdminLayout) => {
    if (!admin || next === adminLayout) return
    restoreLayoutFocus.current = true
    admin.changeNavigation(next)
  }
  const [signOutError, setSignOutError] = useState('')
  const isAdmin = user?.role === 'admin'
  const hasAdminTopbar = isAdmin && !isMobile && adminLayout === 'topbar'
  const hasSharedDirectory = isAdmin && Boolean(matchPath('/apps', location.pathname))
  const adminDomain = isAdmin ? adminDomainForPath(location.pathname) : undefined
  const userNavigation = useUserNavigation(user?.role === 'user' ? user.id : undefined, location.pathname, isMobile)
  const { settings: effectiveSettings } = useUserEffectiveSettings(user?.role === 'user' ? user.id : undefined)
  // A closed user page loses its desktop sidebar entry too (§6: navigation disappears together).
  const visibleUserSidebar = userSidebar.filter(({ to }) =>
    to === '/nodes' ? userPageEnabled(effectiveSettings, 'nodes')
      : to === '/subscriptions' ? userPageEnabled(effectiveSettings, 'subscriptions')
        : true)
  // The legacy desktop matcher can style overlapping paths, such as /subscriptions/.
  // Only one visible navigation link should expose the current page to assistive technology.
  const desktopCurrent = visibleUserSidebar.find(({ to }) => navigationActive(location.pathname, to))?.to
  const isUserHome = Boolean(matchPath('/home', location.pathname))
  // 移动端首页顶栏展示品牌而非标题（mobile-home-topbar 标记供 CSS 使用）。
  const mobileHomeTopbar = !isAdmin && isMobile && isUserHome

  const hasAdminDrawer = isAdmin && isMobile
  const drawerId = useId()
  const drawerTrigger = useRef<HTMLButtonElement>(null)
  const drawerReturnFocus = useRef<HTMLElement | null>(null)
  const main = useRef<HTMLElement>(null)
  const [drawerLocation, setDrawerLocation] = useState<typeof location | null>(null)
  const drawerOpen = hasAdminDrawer && drawerLocation === location

  useLayoutEffect(() => {
    if (!drawerLocation || drawerOpen) return
    drawerReturnFocus.current = drawerLocation !== location ? main.current : drawerTrigger.current
    setDrawerLocation(null)
  }, [drawerLocation, drawerOpen, location])

  const closeDrawer = () => {
    drawerReturnFocus.current = drawerTrigger.current
    setDrawerLocation(null)
  }

  const selectDrawerDestination = (event: MouseEvent<HTMLAnchorElement>, to: string) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    if (to === location.pathname) {
      event.preventDefault()
      closeDrawer()
    }
  }

  const [pageSearchAvailable, setPageSearchAvailable] = useState(false)
  useLayoutEffect(() => {
    const content = main.current
    if (!isAdmin || !content) return
    const update = () => setPageSearchAvailable(Boolean(content.querySelector(pageSearchSelector)))
    update()
    const observer = new MutationObserver(update)
    observer.observe(content, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'type'] })
    return () => observer.disconnect()
  }, [isAdmin, location.pathname])

  useLayoutEffect(() => {
    if (!isAdmin || isMobile || !pageSearchAvailable) return
    const focusSearch = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'k') return
      if (document.querySelector('dialog[open]')) return
      const input = main.current?.querySelector<HTMLInputElement>(pageSearchSelector)
      if (!input) return
      event.preventDefault()
      input.focus()
    }
    document.addEventListener('keydown', focusSearch)
    return () => document.removeEventListener('keydown', focusSearch)
  }, [isAdmin, isMobile, pageSearchAvailable])

  const pageSearch = pageSearchAvailable && <Button variant="secondary" type="button" onClick={() => {
    main.current?.querySelector<HTMLInputElement>(pageSearchSelector)?.focus()
  }}><Search size={16} aria-hidden="true" /><span>搜索本页</span></Button>

  const signOut = async () => {
    await logout()
    navigate('/login', { replace: true })
  }

  return (
    <div ref={shell} data-mobile-bar={isAdmin ? (isMobile ? undefined : admin?.preferences.mobile.bar ?? 'floating') : mobileBar.style} className={`app-layout${isAdmin ? ' admin-layout' : ''}${hasAdminTopbar ? ' admin-topbar-layout' : ''}${hasSharedDirectory ? ' admin-shared-directory' : ''}${mobileHomeTopbar ? ' mobile-home-topbar' : ''}`}>
      {!hasAdminTopbar && !hasAdminDrawer && <aside className="sidebar">
        <div className="sidebar-brand">
          <SiteLogo />
          <div><strong>{brand.siteName}</strong></div>
        </div>
        {isAdmin ? (
          <AdminNavigation activeDomain={adminDomain} layout="sidebar" grouped />
        ) : (
          <nav className="sidebar-nav nav-sidebar" aria-label="主导航">
            {visibleUserSidebar.map(({ to, label, icon: Icon }) => (
              <Link key={to} to={to} title={label} className={navigationActive(location.pathname, to) ? 'active' : undefined} aria-current={!isMobile && desktopCurrent === to ? 'page' : undefined}>
                <Icon aria-hidden="true" size={17} /><span>{label}</span>
              </Link>
            ))}
          </nav>
        )}
        {!isAdmin && <UserCenter key={location.pathname} signOut={signOut} showIdentity={!isUserHome} />}
      </aside>}
      {hasAdminTopbar && (
        <header className="admin-desktop-topbar">
          <div className="admin-topbar-brand"><SiteLogo /><strong>{brand.siteName}</strong></div>
          <AdminNavigation activeDomain={adminDomain} layout="topbar" />
          <AdminAccount placement="topbar" layout={isMobile ? undefined : adminLayout} onLayoutChange={changeAdminLayout} signOut={signOut} onError={setSignOutError} />
        </header>
      )}
      <MobileBarContext value={mobileBar}>
        <PageFrame
          path={!isMobile && adminDomain?.to === '/activity-events' ? adminDomain.to : location.pathname}
          mainRef={isAdmin ? main : undefined}
          inlineHeaders={isAdmin}
          leadingTools={isAdmin && <Link className="admin-workspace-brand" to="/dashboard">
            {isMobile && <SiteLogo />}<strong>{isMobile ? narrowBrand : adminDomain?.label ?? '账户'}</strong>
          </Link>}
          tools={!isAdmin && <>
            {isMobile && <span className="brand site-mobile-brand" title={brand.siteName}><SiteLogo /><span>{narrowBrand}</span></span>}
            <ThemeMenu />
          </>}
          account={isAdmin && <div className="admin-toolbar-account">
            {pageSearch}
            {!hasAdminTopbar && <AdminAccount placement={isMobile ? 'mobile' : 'sidebar'}
              layout={isMobile ? undefined : adminLayout} onLayoutChange={changeAdminLayout} signOut={signOut} onError={setSignOutError} />}
          </div>}
          tabs={adminDomain?.section && !contentOwnsModuleTabs(location.pathname)
            && !matchPath('/users/:id', location.pathname)
            && !matchPath('/plans/:id', location.pathname)
            && !matchPath('/delivery/tickets/:id', location.pathname)
            ? <SectionTabs {...adminDomain.section} /> : undefined}
        >
          {signOutError ? <p role="alert">{signOutError}</p> : null}
          <DesktopAdminContext value={isAdmin && !isMobile && !hasSharedDirectory}>
            <UserNavigationContext value={userNavigation.directory}>{children}</UserNavigationContext>
          </DesktopAdminContext>
        </PageFrame>
        {!isAdmin && <UserMobileDock dock={userNavigation.dock} path={location.pathname} isMobile={isMobile} />}
        {hasAdminDrawer && (
          <>
            <nav className="admin-mobile-dock" aria-label="管理快捷入口">
              {[adminDomains[0], adminDomains[1], adminDomains[3]].map(({ to, label, shortLabel, icon: Icon }) => (
                <Link key={to} to={to} aria-current={adminDomain?.to === to ? 'location' : undefined}>
                  <Icon size={20} aria-hidden="true" /><span>{shortLabel ?? label}</span>
                </Link>
              ))}
              <button ref={drawerTrigger} type="button" aria-label="打开管理菜单" aria-haspopup="dialog" aria-controls={drawerId} aria-expanded={drawerOpen} onClick={() => {
                drawerReturnFocus.current = drawerTrigger.current
                setDrawerLocation(location)
              }}><Menu size={20} aria-hidden="true" /><span>菜单</span></button>
            </nav>
            <Dialog id={drawerId} open={drawerOpen} onClose={closeDrawer} title="管理菜单" className="admin-drawer admin-directory" returnFocusRef={drawerReturnFocus} readReturnFocusOnClose>
              <AdminNavigation activeDomain={adminDomain} layout="sidebar" grouped onSelect={selectDrawerDestination} />
            </Dialog>
          </>
        )}
      </MobileBarContext>
    </div>
  )
}
