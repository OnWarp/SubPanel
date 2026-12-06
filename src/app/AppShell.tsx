import { SiteLogo, useSiteBrand } from './site-brand'
import { ChevronDown, ChevronsLeft, ChevronsRight, LayoutGrid, LogOut, Menu, Rss, ShieldCheck, UserRound } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { Link, matchPath, useLocation, useNavigate } from 'react-router-dom'
import { useAccountProfile } from '../features/accounts/profile'
import { PageFrame } from '../ui/PageFrame'
import { SectionTabs } from '../ui/SectionTabs'
import { ThemeMenu } from '../theme/ThemeMenu'
import { useSession } from './session'
import { MobileBarContext, useMobileBarPreference } from './mobile-bar'
import { useMobileViewport } from './layout'
import { Dialog } from '../ui/Dialog'
import { adminDomainForPath, adminDomains, contentOwnsModuleTabs, userSidebar, navigationActive } from './navigation'
import { useAdminLayout, sidebarCollapsedKey, type AdminLayout } from './admin-layout'
import { UserNavigationContext, useUserNavigation } from './user-navigation'
import { useUserEffectiveSettings, userPageEnabled } from './user-effective-settings'
import { UserMobileDock } from './UserMobileDock'

const adminLayoutOptions = [
  { value: 'sidebar', label: '侧边栏' },
  { value: 'topbar', label: '顶部导航' },
] as const

function AdminNavigation({ activeDomain, layout, collapsed, onSelect }: {
  activeDomain: ReturnType<typeof adminDomainForPath>
  layout: AdminLayout
  collapsed?: boolean
  onSelect?: (event: MouseEvent<HTMLAnchorElement>, to: string) => void
}) {
  return (
    <nav className={layout === 'topbar' ? 'admin-top-navigation' : 'sidebar-nav admin-sidebar-nav'} aria-label="主导航">
      {adminDomains.map(domain => {
        const { to, label, shortLabel, icon: Icon } = domain
        const active = domain === activeDomain
        return (
          <Link key={to} to={to} onClick={onSelect ? event => onSelect(event, to) : undefined} title={collapsed ? label : undefined} className={active ? 'active' : undefined} aria-current={active ? (activeDomain?.section ? 'location' : 'page') : undefined}
            aria-label={layout === 'sidebar' ? label : undefined}>
            {layout === 'sidebar' ? <><Icon aria-hidden="true" size={18} /><span>{label}</span></> : shortLabel ?? label}
          </Link>
        )
      })}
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
  return (
    <div className="user-center admin-account">
      <details key={pathname} onKeyDown={event => {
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
  const [userSidebarCollapsed, setUserSidebarCollapsed] = useState(() => {
    if (admin) return false
    try { return localStorage.getItem(sidebarCollapsedKey) === '1' } catch { return false }
  })
  const sidebarCollapsed = admin?.preferences.pc.sidebarCollapsed ?? userSidebarCollapsed
  const toggleSidebar = admin?.toggleSidebar ?? (() => {
    setUserSidebarCollapsed((current) => {
      const next = !current
      try { localStorage.setItem(sidebarCollapsedKey, next ? '1' : '0') } catch { /* storage unavailable */ }
      return next
    })
  })
  const isAdmin = user?.role === 'admin'
  const hasAdminTopbar = isAdmin && !isMobile && adminLayout === 'topbar'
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

  const signOut = async () => {
    await logout()
    navigate('/login', { replace: true })
  }

  return (
    <div ref={shell} data-mobile-bar={isAdmin ? (isMobile ? undefined : admin?.preferences.mobile.bar ?? 'floating') : mobileBar.style} className={`app-layout${isAdmin ? ' admin-layout' : ''}${sidebarCollapsed && !hasAdminDrawer ? ' sidebar-collapsed' : ''}${hasAdminTopbar ? ' admin-topbar-layout' : ''}${mobileHomeTopbar ? ' mobile-home-topbar' : ''}`}>
      {!hasAdminTopbar && !hasAdminDrawer && <aside className="sidebar">
        <div className="sidebar-brand">
          <SiteLogo />
          <div><strong>{brand.siteName}</strong></div>
        </div>
        {isAdmin ? (
          <AdminNavigation activeDomain={adminDomain} layout="sidebar" collapsed={sidebarCollapsed} />
        ) : (
          <nav className="sidebar-nav nav-sidebar" aria-label="主导航">
            {visibleUserSidebar.map(({ to, label, icon: Icon }) => (
              <Link key={to} to={to} title={label} className={navigationActive(location.pathname, to) ? 'active' : undefined} aria-current={!isMobile && desktopCurrent === to ? 'page' : undefined}>
                <Icon aria-hidden="true" size={17} /><span>{label}</span>
              </Link>
            ))}
          </nav>
        )}
        {isAdmin ? <AdminAccount placement="sidebar" layout={isMobile ? undefined : adminLayout} onLayoutChange={changeAdminLayout} signOut={signOut} onError={setSignOutError} /> : <UserCenter key={location.pathname} signOut={signOut} showIdentity={!isUserHome} />}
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
          mainRef={hasAdminDrawer ? main : undefined}
          leadingTools={hasAdminDrawer ? (
            <button ref={drawerTrigger} className="icon-button admin-drawer-toggle" type="button" aria-label="打开管理菜单" aria-haspopup="dialog" aria-controls={drawerId} aria-expanded={drawerOpen} onClick={() => {
              drawerReturnFocus.current = drawerTrigger.current
              setDrawerLocation(location)
            }}><Menu size={20} aria-hidden="true" /></button>
          ) : !hasAdminTopbar && <button className="icon-button sidebar-toggle" type="button" aria-label={sidebarCollapsed ? '展开侧栏' : '收起侧栏'} aria-expanded={!sidebarCollapsed} title={sidebarCollapsed ? '展开侧栏' : '收起侧栏'} onClick={toggleSidebar}>{sidebarCollapsed ? <ChevronsRight aria-hidden="true" size={18} /> : <ChevronsLeft aria-hidden="true" size={18} />}</button>}
          tools={!isAdmin && <>
            {isMobile && <span className="brand site-mobile-brand" title={brand.siteName}><SiteLogo /><span>{narrowBrand}</span></span>}
            <ThemeMenu />
          </>}
          account={isAdmin && <div className="topbar-account"><AdminAccount placement="mobile" signOut={signOut} onError={setSignOutError} /></div>}
          tabs={adminDomain?.section && !contentOwnsModuleTabs(location.pathname)
            && !matchPath('/users/:id', location.pathname)
            && !matchPath('/plans/:id', location.pathname)
            && !matchPath('/delivery/tickets/:id', location.pathname)
            ? <SectionTabs {...adminDomain.section} /> : undefined}
        >
          {signOutError ? <p role="alert">{signOutError}</p> : null}
          <UserNavigationContext value={userNavigation.directory}>{children}</UserNavigationContext>
        </PageFrame>
        {!isAdmin && <UserMobileDock dock={userNavigation.dock} path={location.pathname} isMobile={isMobile} />}
        {hasAdminDrawer && (
          <Dialog id={drawerId} open={drawerOpen} onClose={closeDrawer} title={narrowBrand} className="admin-drawer" returnFocusRef={drawerReturnFocus} readReturnFocusOnClose>
            <SiteLogo />
            <AdminNavigation activeDomain={adminDomain} layout="sidebar" onSelect={selectDrawerDestination} />
          </Dialog>
        )}
      </MobileBarContext>
    </div>
  )
}
