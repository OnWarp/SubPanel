import { ProviderAccountsPage } from '../features/providers/ProviderAccountsPage'
import { useSiteBrand } from './site-brand'
import { LoadingScreen } from '../ui/LoadingState'
import { ActivityPage } from '../features/activity/ActivityPage'
import { RedeemCodes } from '../features/plans/RedeemCodesPage'
import { PlanDetailPage, PlansPage } from '../features/plans/PlansPage'
import { MyPlanDetailPage } from '../features/plans/MyPlanDetailPage'
import { MyPlansPage } from '../features/plans/MyPlansPage'
import { AuditLogsPage } from '../features/admin/AuditLogsPage'
import { UserDetailPage } from '../features/accounts/UserDetailPage'
import { lazy, Suspense, type ReactNode } from 'react'
import { Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom'
import { AccountPage } from '../features/accounts/AccountPage'
import { InvitePage } from '../features/accounts/InvitePage'
import { LoginPage } from '../features/accounts/LoginPage'
import { RegisterPage } from '../features/accounts/RegisterPage'
import { SetupPage } from '../features/accounts/SetupPage'
import { UserManagementPage } from '../features/accounts/UserManagementPage'
import { AdminNoticesPage } from '../features/system/AdminNoticesPage'
import { DistributionPage } from '../features/system/DistributionPage'
import { DashboardPage } from '../features/dashboard/DashboardPage'
import { AppsPage as UserAppsPage } from '../features/apps/AppsPage'
import { AppsPage } from '../features/catalog/AppsPage'
import { upstreamPath } from './navigation'
import { legacyAdminPage, legacyUserPage } from './page-redirects'
import { NodesPage } from '../features/catalog/NodesPage'
import { NoticesPage } from '../features/notices/NoticesPage'
import { AdminKbPage } from '../features/kb/AdminKbPage'
import { KbAccess } from '../features/kb/KbAccess'
import { KbArticlePage } from '../features/kb/KbArticlePage'
import { KbPage } from '../features/kb/KbPage'
import { AdminTicketDetailPage } from '../features/tickets/AdminTicketDetailPage'
import { AdminTicketsPage } from '../features/tickets/AdminTicketsPage'
import { TicketDetailPage } from '../features/tickets/TicketDetailPage'
import { TicketsPage } from '../features/tickets/TicketsPage'
import { SystemPage } from '../features/system/SystemPage'
import { NotificationCenterPage } from '../features/notifications/NotificationCenterPage'
import { MySubscriptionsPage } from '../features/delivery/MySubscriptionsPage'
import { HomePage } from '../features/user/HomePage'
import { MinePage, MineSettingsPage } from '../features/user/MinePage'
import { MyNodesPage } from '../features/user/MyNodesPage'
import { AppShell } from './AppShell'
import { useSession } from './session'

const PatternExamples = import.meta.env.DEV ? lazy(() => import('../ui/patterns/__examples__/PatternExamples')) : null

function RootRedirect() {
  const { initialized, user } = useSession()
  const home = user?.role === 'admin' ? '/admin' : '/home'
  const signedOut = initialized ? '/login' : '/setup'
  return <Navigate to={user ? home : signedOut} replace />
}

export function AppRouter() {
  const location = useLocation()
  const { initialized, loading, user, bootstrapError, retryBootstrap } = useSession()
  const { maintenanceEnabled, maintenanceMessage } = useSiteBrand()
  if (loading) return <LoadingScreen />
  if (maintenanceEnabled && user?.role !== 'admin'
    && !(location.pathname === '/login' && !user)) {
    return <main className="phase-shell"><section className="auth-panel">
      <div className="auth-heading"><h1>站点维护</h1><p role="status">{maintenanceMessage}</p></div>
      {!user && <a href="/login">管理员登录</a>}
    </section></main>
  }
  if (bootstrapError) {
    return (
      <main className="phase-shell">
        <section className="auth-panel" aria-labelledby="bootstrap-error-title">
          <div className="auth-heading"><h1 id="bootstrap-error-title">服务暂不可用</h1><p role="alert">{bootstrapError}</p></div>
          <button className="button primary" type="button" onClick={() => retryBootstrap()}>重试</button>
        </section>
      </main>
    )
  }

  const home = user?.role === 'admin' ? '/admin' : '/home'
  const signedOut = initialized ? '/login' : '/setup'
  const shell = (content: ReactNode) => user ? <AppShell key={user.id}>{content}</AppShell> : <Navigate to={signedOut} replace />

  const legacyAdmin = legacyAdminPage(location)
  if (legacyAdmin) return <Navigate to={user?.role === 'admin' ? legacyAdmin : user ? home : signedOut} replace />
  const legacyUser = legacyUserPage(location)
  if (legacyUser) return <Navigate to={legacyUser} replace />
  if (/^\/account\/?$/iu.test(location.pathname)) {
    const account = user?.role === 'admin' ? '/admin/account' : '/me'
    return <Navigate to={user ? account + location.search + location.hash : signedOut} replace />
  }

  return (
    <Routes>
      <Route path="/" element={<RootRedirect />} />
      <Route path="/invite/:token" element={<InvitePage />} />
      <Route path="/setup" element={initialized ? <Navigate to="/login" replace /> : <SetupPage />} />
      <Route path="/register" element={!initialized ? <Navigate to="/setup" replace /> : user ? <Navigate to={home} replace /> : <RegisterPage />} />
      <Route path="/login" element={!initialized ? <Navigate to="/setup" replace /> : user ? <Navigate to={home} replace /> : <LoginPage />} />
      <Route path="/admin" element={user?.role === 'admin' ? shell(<Outlet />) : <Navigate to={user ? home : signedOut} replace />}>
        <Route index element={<DashboardPage />} />
        <Route path="plans" element={<PlansPage />} />
        <Route path="plans/:id" element={<PlanDetailPage />} />
        <Route path="redeem-codes" element={<RedeemCodes />} />
        <Route path="users" element={<UserManagementPage />} />
        <Route path="users/invites" element={<UserManagementPage />} />
        <Route path="users/recycle-bin" element={<UserManagementPage />} />
        <Route path="users/:id" element={<UserDetailPage />} />
        <Route path={upstreamPath} element={<ProviderAccountsPage />} />
        <Route path="nodes" element={<NodesPage />} />
        <Route path="tickets" element={<AdminTicketsPage />} />
        <Route path="tickets/:id" element={<AdminTicketDetailPage />} />
        <Route path="notices" element={<AdminNoticesPage />} />
        <Route path="knowledge" element={<AdminKbPage />} />
        <Route path="downloads" element={<AppsPage />} />
        <Route path="distribution" element={<DistributionPage />} />
        <Route path="notifications/:tab?" element={<NotificationCenterPage />} />
        <Route path="activity/:id?" element={<ActivityPage />} />
        <Route path="audit" element={<AuditLogsPage />} />
        <Route path="settings/:section" element={<SystemPage />} />
        <Route path="account" element={<AccountPage />} />
      </Route>
      <Route path="/downloads" element={user ? shell(<UserAppsPage />) : <Navigate to={signedOut} replace />} />
      <Route path="/home" element={user?.role === 'user' ? shell(<HomePage />) : <Navigate to={user ? home : signedOut} replace />} />
      <Route path="/me" element={user?.role === 'user' ? shell(<Outlet />) : <Navigate to={user ? home : signedOut} replace />}>
        <Route index element={<MinePage />} />
        <Route path="plans" element={<MyPlansPage />} />
        <Route path="plans/:instanceId" element={<MyPlanDetailPage />} />
        <Route path=":section" element={<MineSettingsPage />} />
      </Route>
      <Route path="/subscriptions" element={user?.role === 'user' ? shell(<MySubscriptionsPage />) : <Navigate to={user ? home : signedOut} replace />} />
      <Route path="/nodes" element={user?.role === 'user' ? shell(<MyNodesPage />) : <Navigate to={user ? home : signedOut} replace />} />
      <Route path="/notices" element={user?.role === 'user' ? shell(<NoticesPage />) : <Navigate to={user ? home : signedOut} replace />} />
      <Route path="/knowledge" element={user?.role === 'user' ? shell(<KbAccess>{(categories) => <KbPage categories={categories} />}</KbAccess>) : <Navigate to={user ? home : signedOut} replace />} />
      <Route path="/knowledge/:id" element={user?.role === 'user' ? shell(<KbAccess key={location.pathname}>{() => <KbArticlePage />}</KbAccess>) : <Navigate to={user ? home : signedOut} replace />} />
      <Route path="/tickets" element={user?.role === 'user' ? shell(<TicketsPage />) : <Navigate to={user ? home : signedOut} replace />} />
      <Route path="/tickets/:id" element={user?.role === 'user' ? shell(<TicketDetailPage />) : <Navigate to={user ? home : signedOut} replace />} />
      {PatternExamples && <Route path="/__examples/patterns/:pattern" element={shell(
        <Suspense fallback={null}><PatternExamples /></Suspense>,
      )} />}
      <Route path="*" element={<Navigate to={user ? home : signedOut} replace />} />
    </Routes>
  )
}
