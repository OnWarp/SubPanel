import { SiteLogo, useSiteBrand } from './site-brand'
import { ChevronDown, ChevronRight, LayoutGrid, LogOut, Menu, PanelLeftClose, PanelLeftOpen, Rss, ShieldCheck, UserRound } from 'lucide-react'
import { NavigationCountContext, type NavigationCounts } from './navigation-counts'
import { useCallback, useId, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { Link, matchPath, useLocation, useNavigate } from 'react-router-dom'
import { useAccountProfile } from '../features/accounts/profile'
import { PageFrame } from '../ui/PageFrame'
import { AccountThemeControl } from '../theme/ThemeMenu'
import { useSession } from './session'
import { useMobileBarPreference } from './mobile-bar'
import { useMobileViewport } from './layout'
import { Dialog } from '../ui/Dialog'
import { adminDomainForPath, adminDomains, userSidebar, navigationActive } from './navigation'
import { useAdminLayout, type AdminLayout } from './admin-layout'
import { UserNavigationContext, useUserNavigation } from './user-navigation'
import { UserMobileDock } from './UserMobileDock'

const sidebarStorageKey = 'subpanel:sidebar-collapsed'

const adminLayoutOptions = [
  { value: 'sidebar', label: '侧边栏' },
  { value: 'topbar', label: '顶部导航' },
] as const

function NavigationGroup({ label, rail, children }: { label: string; rail: boolean; children: ReactNode }) {
  const key = 'subpanel:nav:closed:' + label
  const [closed, setClosed] = useState(() => {
    try { return localStorage.getItem(key) === 'true' } catch { return false }
  })
  const id = useId()
  function toggle() {
    setClosed(!closed)
    try { localStorage.setItem(key, String(!closed)) } catch { /* session only */ }
  }
  return <div className="nav-section">
    <button className="nav-label" type="button" aria-controls={id} aria-expanded={!closed} onClick={toggle}>
      {label}<ChevronDown size={14} aria-hidden="true" />
    </button>
    <div id={id} className="nav-children" hidden={!rail && closed}>{children}</div>
  </div>
}

function AdminNavigation({ activeDomain, layout, grouped, onSelect, rail = false, counts }: {
  rail?: boolean
  counts?: Record<string, number>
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
        title={layout === 'sidebar' ? label : undefined} aria-label={layout === 'sidebar' ? label : undefined}>
        {layout === 'sidebar' ? <><Icon aria-hidden="true" size={18} /><span>{label}</span>
          {counts?.[to] != null && <span className="nav-count" aria-hidden="true">{counts[to]}</span>}
          <ChevronRight className="admin-directory-chevron" size={16} aria-hidden="true" /></> : shortLabel ?? label}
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
      {sections.map(({ label, domains }, index) => label
        ? <NavigationGroup key={label} label={label} rail={rail}>{domains.map(link)}</NavigationGroup>
        : <div key={index} className="nav-section">{domains.map(link)}</div>)}
    </nav>
  )
}

function UserCenter({ signOut, showIdentity, mobile }: { signOut: () => Promise<void>; showIdentity: boolean; mobile?: boolean }) {
  const { user } = useSession()
  const { profile } = useAccountProfile()
  const [error, setError] = useState('')
  return <div className={mobile ? 'user-center mobile-user-center' : 'user-center'}><details onKeyDown={event => { if (event.key === 'Escape') { event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus() } }}><summary title="用户中心" aria-label="用户中心">
    {showIdentity && profile ? <img src={profile.avatar.url} alt="" width={32} height={32} /> : <UserRound size={24} aria-hidden="true" />}
    {!mobile && <span>{showIdentity ? profile?.user.email ?? user?.email ?? user?.username : '用户中心'}</span>}
    <ChevronDown className="account-chevron" size={16} aria-hidden="true" />
    </summary><nav aria-label="账号菜单">
      <Link to="/me"><span className="account-menu-icon" aria-hidden="true"><UserRound size={16} /></span>个人中心</Link>
      <Link to="/subscriptions"><span className="account-menu-icon" aria-hidden="true"><Rss size={16} /></span>我的订阅</Link>
      <Link to="/account"><span className="account-menu-icon" aria-hidden="true"><ShieldCheck size={16} /></span>安全与通知设置</Link>
      <AccountThemeControl />
      <button type="button" onClick={() => { signOut().catch(() => setError('退出登录失败，请重试')) }}><span className="account-menu-icon" aria-hidden="true"><LogOut size={16} /></span>退出登录</button>
      {error && <p role="alert">{error}</p>}
    </nav>
    </details></div>
}

function AdminAccount({ signOut, onError, placement, layout, onLayoutChange }: {
  signOut: () => Promise<void>
  onError: (message: string) => void
  placement: 'sidebar' | 'topbar' | 'drawer'
  layout?: AdminLayout
  onLayoutChange?: (layout: AdminLayout) => void
}) {
  const { user } = useSession()
  const { profile } = useAccountProfile()
  const { pathname } = useLocation()
  const avatar = profile?.avatar.url
  return (
    <div className={`user-center admin-account admin-account-${placement}`}>
      <details key={pathname} onKeyDown={event => {
        if (event.key === 'Escape') {
          event.currentTarget.open = false
          event.currentTarget.querySelector('summary')?.focus()
        }
      }}>
        <summary title="管理员账号菜单" aria-label={`${user?.username ?? ''}，管理员账号菜单`}>
          {avatar ? <img src={avatar} alt="" width={32} height={32} /> : <UserRound className="admin-avatar" size={32} aria-hidden="true" />}
          <span className="admin-account-info"><strong>{user?.username}</strong></span>
          <ChevronDown className="account-chevron" size={16} aria-hidden="true" />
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
          <AccountThemeControl />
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
  const mobileBar = useMobileBarPreference(user?.role === 'user' ? user.id : undefined)
  const isMobile = useMobileViewport()
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try { return localStorage.getItem(sidebarStorageKey) === 'true' } catch { return false }
  })
  const [counts, setCounts] = useState<NavigationCounts>({})
  const reportCount = useCallback((to: keyof NavigationCounts, total: number) => {
    setCounts(previous => previous[to] === total ? previous : { ...previous, [to]: total })
  }, [])
  const sidebarId = useId()
  const toggleSidebar = () => {
    const next = !sidebarCollapsed
    setSidebarCollapsed(next)
    try { localStorage.setItem(sidebarStorageKey, String(next)) } catch { /* use in-memory state */ }
  }
  const sidebarToggleLabel = sidebarCollapsed ? '展开侧栏' : '收起侧栏'
  const SidebarToggleIcon = sidebarCollapsed ? PanelLeftOpen : PanelLeftClose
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
  const adminDomain = isAdmin ? adminDomainForPath(location.pathname) : undefined
  // Notification settings URLs keep the delivery list mounted behind the drawer.
  const workspacePath = adminDomain?.to === '/notifications' || (!isMobile && adminDomain?.to === '/activity-events')
    ? adminDomain.to : location.pathname
  const userNavigation = useUserNavigation(user?.role === 'user' ? user.id : undefined, location.pathname, isMobile)
  const visibleUserSidebar = userSidebar
  // The legacy desktop matcher can style overlapping paths, such as /subscriptions/.
  // Only one visible navigation link should expose the current page to assistive technology.
  const desktopCurrent = visibleUserSidebar.find(({ to }) => navigationActive(location.pathname, to))?.to
  const isUserHome = Boolean(matchPath('/home', location.pathname))
  // Mobile topbar carries one title text: the site name on the home page
  // (admin overview / user home), the page title everywhere else. The logo
  // stays in the same slot so the text starts at the same x on every page.
  const isMobileHome = isMobile && (isAdmin
    ? Boolean(matchPath('/dashboard', location.pathname))
    : isUserHome)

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

  const signOut = async () => {
    await logout()
    navigate('/login', { replace: true })
  }

  return (
    <div ref={shell} data-mobile-bar={isAdmin ? (isMobile ? undefined : admin?.preferences.mobile.bar ?? 'floating') : mobileBar.style} className={`app-layout${isAdmin ? ' admin-layout' : ''}${hasAdminTopbar ? ' admin-topbar-layout' : ''}${!isMobile && !hasAdminTopbar && sidebarCollapsed ? ' sidebar-collapsed' : ''}`}>
      {!hasAdminTopbar && !hasAdminDrawer && <aside id={sidebarId} className="sidebar">
        <div className="sidebar-brand">
          <SiteLogo />
          <div><strong>{brand.siteName}</strong></div>
          {!isMobile && <button className="icon-button sidebar-toggle" type="button" onClick={toggleSidebar}
            aria-label={sidebarToggleLabel} title={sidebarToggleLabel} aria-expanded={!sidebarCollapsed} aria-controls={sidebarId}>
            <SidebarToggleIcon size={18} aria-hidden="true" />
          </button>}
        </div>
        {isAdmin ? (
          <AdminNavigation activeDomain={adminDomain} layout="sidebar" grouped rail={sidebarCollapsed} counts={counts} />
        ) : (
          <nav className="sidebar-nav nav-sidebar" aria-label="主导航">
            {visibleUserSidebar.map(({ to, label, icon: Icon }) => (
              <Link key={to} to={to} title={label} aria-label={label} className={navigationActive(location.pathname, to) ? 'active' : undefined} aria-current={!isMobile && desktopCurrent === to ? 'page' : undefined}>
                <Icon aria-hidden="true" size={17} /><span>{label}</span>
              </Link>
            ))}
          </nav>
        )}
        {isAdmin
          ? <AdminAccount placement="sidebar" layout={adminLayout} onLayoutChange={changeAdminLayout} signOut={signOut} onError={setSignOutError} />
          : !isMobile && <UserCenter key={location.pathname} signOut={signOut} showIdentity={!isUserHome} />}
      </aside>}
      {hasAdminTopbar && (
        <header className="admin-desktop-topbar">
          <div className="admin-topbar-brand"><SiteLogo /><strong>{brand.siteName}</strong></div>
          <AdminNavigation activeDomain={adminDomain} layout="topbar" />
          <AdminAccount placement="topbar" layout={adminLayout} onLayoutChange={changeAdminLayout} signOut={signOut} onError={setSignOutError} />
        </header>
      )}
        <PageFrame
          path={workspacePath}
          mainRef={isAdmin ? main : undefined}
          mobileTitle={isMobile ? (isMobileHome ? 'brand' : 'page') : undefined}
          leadingTools={isMobile && (
            <Link className="site-mobile-brand" to={isAdmin ? '/dashboard' : '/home'} title={brand.siteName} aria-label={brand.siteName}>
              <SiteLogo />
              {isMobileHome && <strong className="mobile-topbar-title">{narrowBrand}</strong>}
            </Link>
          )}
          account={!isAdmin && isMobile && <UserCenter key={location.pathname} mobile showIdentity signOut={signOut} />}
        >
          {signOutError ? <p role="alert">{signOutError}</p> : null}
          <UserNavigationContext value={userNavigation.directory}>
            <NavigationCountContext value={reportCount}>{children}</NavigationCountContext>
          </UserNavigationContext>
        </PageFrame>
        {!isAdmin && (userNavigation.ready
          ? <UserMobileDock dock={userNavigation.dock} path={location.pathname} isMobile={isMobile} />
          : <nav className="dock nav-dock dock-skeleton" aria-hidden="true"><span /><span /><span /><span /></nav>)}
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
              <AdminNavigation activeDomain={adminDomain} layout="sidebar" grouped counts={counts} onSelect={selectDrawerDestination} />
              <AdminAccount placement="drawer" signOut={signOut} onError={setSignOutError} />
            </Dialog>
          </>
        )}
    </div>
  )
}
