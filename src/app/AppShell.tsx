import { Avatar } from '../ui/Avatar'
import { SiteLogo, useSiteBrand } from './site-brand'
import { ChevronDown, Menu, X, LayoutGrid, LogOut, PanelLeftClose, PanelLeftOpen, Rss, ShieldCheck, UserRound } from 'lucide-react'
import { NavigationCountContext, type NavigationCounts, type NavigationCountSource } from './navigation-counts'
import { useCallback, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Link, matchPath, useLocation, useNavigate } from 'react-router-dom'
import { useAccountProfile } from '../features/accounts/profile'
import { PageFrame } from '../ui/PageFrame'
import { AccountThemeControl } from '../theme/ThemeMenu'
import { useSession } from './session'
import { useMobileBarPreference } from './mobile-bar'
import { useMobileViewport } from './layout'
import { adminDomainForPath, adminMainGroup, adminSidebarGroups, userSidebar, navigationActive } from './navigation'
import { useAdminLayout, type AdminLayout } from './admin-layout'
import { UserNavigationContext, useUserNavigation } from './user-navigation'
import { UserMobileDock } from './UserMobileDock'

const sidebarStorageKey = 'subpanel:sidebar-collapsed'

const adminLayoutOptions = [
  { value: 'sidebar', label: '侧边栏' },
  { value: 'topbar', label: '顶部导航' },
] as const

function AdminNavigation({ layout, counts }: {
  counts?: NavigationCounts
  layout: AdminLayout | 'sections'
}) {
  const { pathname } = useLocation()
  const activeLink = adminDomainForPath(pathname)
  const groups = layout === 'topbar' ? [adminMainGroup]
    : layout === 'sections' ? adminSidebarGroups.slice(1) : adminSidebarGroups
  const nav = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (layout === 'topbar' || nav.current?.closest('dialog')) return
    nav.current?.querySelector('.active')?.scrollIntoView({ block: 'nearest' })
  }, [activeLink, layout])

  return (
    <nav ref={nav} className={layout === 'topbar' ? 'admin-top-navigation' : 'sidebar-nav admin-sidebar-nav'}
      aria-label={layout === 'sections' ? '管理板块' : '主导航'}>
      {groups.map(({ label, links }) => (
        <div className="admin-nav-group" key={label} role={layout === 'topbar' ? undefined : 'group'}
          aria-label={layout === 'topbar' ? undefined : label}>
          {layout !== 'topbar' && <h2 aria-hidden="true">{label}</h2>}
          {links.map(link => {
            const { to, label: text, icon: Icon } = link
            const active = link === activeLink
            const count = counts?.[to]
            return (
              <Link key={to} to={to} className={active ? 'active' : undefined}
                aria-current={active ? (link.section ? 'location' : 'page') : undefined}
                title={layout === 'topbar' ? undefined : text} aria-label={text}>
                {layout === 'topbar' ? text : <><Icon aria-hidden="true" size={18} /><span>{text}</span>
                  {count != null && <span className="nav-count" aria-hidden="true">{count}</span>}</>}
              </Link>
            )
          })}
        </div>
      ))}
    </nav>
  )
}

function AdminSidebar({ mobile, sectionsOnly, sidebarId, brand, toggle, counts, drawer, account }: {
  mobile: boolean
  sectionsOnly: boolean
  sidebarId: string
  brand: string
  toggle?: ReactNode
  counts: NavigationCounts
  drawer: RefObject<HTMLDialogElement | null>
  account?: ReactNode
}) {
  const content = <>
    {!sectionsOnly && <div className="sidebar-brand">
      <SiteLogo />
      <div><strong translate="no">{brand}</strong></div>
      {mobile ? <button type="button" className="icon-button sidebar-toggle" aria-label="关闭导航" onClick={() => drawer.current?.close()}>
        <X size={20} aria-hidden="true" />
      </button> : toggle}
    </div>}
    <AdminNavigation layout={sectionsOnly ? 'sections' : 'sidebar'} counts={counts} />
    {account}
  </>
  if (!mobile) return <aside id={sidebarId} className={sectionsOnly ? 'sidebar admin-sections-sidebar' : 'sidebar'}>{content}</aside>

  return (
    <dialog id={sidebarId} ref={drawer} className="sidebar admin-drawer" aria-label="管理导航" onClick={event => {
      if (event.target instanceof Element && event.target.closest('a')) event.currentTarget.close()
      else if (event.target === event.currentTarget && event.clientX > event.currentTarget.getBoundingClientRect().right) event.currentTarget.close()
    }} onClose={event => event.currentTarget.querySelector('details')?.removeAttribute('open')}>
      {content}
    </dialog>
  )
}

function UserCenter({ signOut, showIdentity, mobile }: { signOut: () => Promise<void>; showIdentity: boolean; mobile?: boolean }) {
  const { user } = useSession()
  const { profile } = useAccountProfile()
  const [error, setError] = useState('')
  return <div className={mobile ? 'user-center mobile-user-center' : 'user-center'}><details onKeyDown={event => { if (event.key === 'Escape') { event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus() } }}><summary title="用户中心" aria-label="用户中心">
    {showIdentity && profile ? <Avatar src={profile.avatar.url} size={32} /> : <UserRound size={24} aria-hidden="true" />}
    {!mobile && <span>{showIdentity ? profile?.user.email ?? user?.email ?? user?.username : '用户中心'}</span>}
    <ChevronDown className="account-chevron" size={16} aria-hidden="true" />
    </summary><nav aria-label="账号菜单">
      <Link to="/me"><span className="account-menu-icon" aria-hidden="true"><UserRound size={16} /></span>个人中心</Link>
      <Link to="/subscriptions"><span className="account-menu-icon" aria-hidden="true"><Rss size={16} /></span>我的订阅</Link>
      <Link to="/me/security"><span className="account-menu-icon" aria-hidden="true"><ShieldCheck size={16} /></span>安全设置</Link>
      <AccountThemeControl />
      <button type="button" onClick={() => { signOut().catch(() => setError('退出登录失败，请重试')) }}><span className="account-menu-icon" aria-hidden="true"><LogOut size={16} /></span>退出登录</button>
      {error && <p role="alert">{error}</p>}
    </nav>
    </details></div>
}

function AdminAccount({ signOut, onError, placement, layout, onLayoutChange }: {
  signOut: () => Promise<void>
  onError: (message: string) => void
  placement: 'sidebar' | 'topbar'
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
        if (event.key === 'Escape' && event.currentTarget.open) {
          event.preventDefault()
          event.currentTarget.open = false
          event.currentTarget.querySelector('summary')?.focus()
        }
      }}>
        <summary title="管理员账号菜单" aria-label={`${user?.username ?? ''}，管理员账号菜单`}>
          <Avatar src={avatar} size={32} className="admin-avatar" />
          <span className="admin-account-info"><strong>{user?.username}</strong></span>
          <ChevronDown className="account-chevron" size={16} aria-hidden="true" />
        </summary>
        <nav aria-label="管理员账号菜单">
          <Link to="/admin/account"><span className="account-menu-icon" aria-hidden="true"><ShieldCheck size={16} /></span>账户安全</Link>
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
  const [collapsedPreference, setSidebarCollapsed] = useState(() => {
    try { return localStorage.getItem(sidebarStorageKey) } catch { return null }
  })
  const sidebarCollapsed = collapsedPreference === 'true'
  const [counts, setCounts] = useState<NavigationCounts>({})
  const reportCount = useCallback((to: NavigationCountSource, total: number) => {
    setCounts(previous => previous[to] === total ? previous : { ...previous, [to]: total })
  }, [])
  const sidebarId = useId()
  const toggleSidebar = () => {
    const next = !sidebarCollapsed
    setSidebarCollapsed(String(next))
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
  // Notification settings URLs keep the delivery list mounted behind the drawer.
  const workspacePath = isAdmin && matchPath({ path: '/admin/notifications', end: false }, location.pathname)
    ? '/admin/notifications'
    : isAdmin && !isMobile && matchPath({ path: '/admin/activity', end: false }, location.pathname)
      ? '/admin/activity' : location.pathname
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
    ? Boolean(matchPath('/admin', location.pathname))
    : isUserHome)

  const hasAdminMobileNav = isAdmin && isMobile
  const drawer = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => { drawer.current?.close() }, [location.key])
  const main = useRef<HTMLElement>(null)

  const signOut = async () => {
    await logout()
    navigate('/login', { replace: true })
  }

  return (
    <div ref={shell} data-mobile-bar={isAdmin ? undefined : mobileBar.style} className={`app-layout${isAdmin ? ' admin-layout' : ''}${hasAdminTopbar ? ' admin-topbar-layout' : ''}${!isMobile && !hasAdminTopbar && sidebarCollapsed ? ' sidebar-collapsed' : ''}`}>
      <a className="skip-content" href="#workspace-content">跳至正文</a>
      {!isAdmin && <aside id={sidebarId} className="sidebar">
        <div className="sidebar-brand">
          <SiteLogo />
          <div><strong translate="no">{brand.siteName}</strong></div>
          {!isMobile && <button className="icon-button sidebar-toggle" type="button" onClick={toggleSidebar}
            aria-label={sidebarToggleLabel} title={sidebarToggleLabel} aria-expanded={!sidebarCollapsed} aria-controls={sidebarId}>
            <SidebarToggleIcon size={18} aria-hidden="true" />
          </button>}
        </div>
        <nav className="sidebar-nav nav-sidebar" aria-label="主导航">
          {visibleUserSidebar.map(({ to, label, icon: Icon }) => (
            <Link key={to} to={to} title={label} aria-label={label} className={desktopCurrent === to ? 'active' : undefined} aria-current={!isMobile && desktopCurrent === to ? 'page' : undefined}>
              <Icon aria-hidden="true" size={17} /><span>{label}</span>
            </Link>
          ))}
        </nav>
        {!isMobile && <UserCenter key={location.pathname} signOut={signOut} showIdentity={!isUserHome} />}
      </aside>}
      {hasAdminTopbar && (
        <header className="admin-desktop-topbar">
          <div className="admin-topbar-brand"><SiteLogo /><strong translate="no">{brand.siteName}</strong></div>
          <AdminNavigation layout="topbar" />
          <AdminAccount placement="topbar" layout={adminLayout} onLayoutChange={changeAdminLayout} signOut={signOut} onError={setSignOutError} />
        </header>
      )}
      {isAdmin && <AdminSidebar mobile={hasAdminMobileNav} sectionsOnly={hasAdminTopbar} sidebarId={sidebarId}
        brand={brand.siteName} counts={counts} drawer={drawer}
        toggle={<button className="icon-button sidebar-toggle" type="button" onClick={toggleSidebar}
          aria-label={sidebarToggleLabel} title={sidebarToggleLabel} aria-expanded={!sidebarCollapsed} aria-controls={sidebarId}>
          <SidebarToggleIcon size={18} aria-hidden="true" />
        </button>}
        account={!hasAdminTopbar && <AdminAccount placement="sidebar" layout={isMobile ? undefined : adminLayout}
          onLayoutChange={isMobile ? undefined : changeAdminLayout} signOut={signOut} onError={setSignOutError} />} />}
        <PageFrame
          path={workspacePath}
          historyKey={location.key}
          mainRef={isAdmin ? main : undefined}
          mobileTitle={isMobile ? (isMobileHome ? 'brand' : 'page') : undefined}
          leadingTools={hasAdminMobileNav ? <>
            <div className="admin-drawer-slot">
              <button type="button" className="icon-button admin-menu-trigger" aria-label="打开导航" aria-haspopup="dialog"
                aria-controls={sidebarId} onClick={() => {
                  drawer.current?.showModal()
                  drawer.current?.querySelector('.active')?.scrollIntoView({ block: 'nearest' })
                }}>
                <Menu size={22} aria-hidden="true" />
              </button>
            </div>
            {isMobileHome && <strong translate="no" className="mobile-topbar-title">{narrowBrand}</strong>}
          </> : isMobile && (
            <Link className="site-mobile-brand" to="/home" title={brand.siteName} aria-label={brand.siteName}>
              <SiteLogo />
              {isMobileHome && <strong translate="no" className="mobile-topbar-title">{narrowBrand}</strong>}
            </Link>
          )}
          account={isMobile && !isAdmin && <UserCenter key={location.pathname} mobile showIdentity signOut={signOut} />}
        >
          {signOutError ? <p role="alert">{signOutError}</p> : null}
          <UserNavigationContext value={userNavigation.directory}>
            <NavigationCountContext value={reportCount}>{children}</NavigationCountContext>
          </UserNavigationContext>
        </PageFrame>
        {!isAdmin && (userNavigation.ready
          ? <UserMobileDock dock={userNavigation.dock} path={location.pathname} isMobile={isMobile} />
          : <nav className="dock nav-dock dock-skeleton" aria-hidden="true"><span /><span /><span /><span /></nav>)}
    </div>
  )
}
