import { ArrowLeft, Bell, ChevronRight, Monitor, Pencil, ShieldCheck } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Link, Navigate, useParams } from 'react-router-dom'
import { ApiClientError } from '../../app/api'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { MobileBarOptions } from '../../app/MobileBarOptions'
import { useSession } from '../../app/session'
import { ErrorState } from '../../ui/ErrorState'
import { FormField } from '../../ui/FormField'
import { Skeleton } from '../../ui/LoadingState'
import { PageContainer } from '../../ui/PageContainer'
import { PageHeader } from '../../ui/PageHeader'
import { SettingsPage } from '../../ui/patterns/SettingsPage'
import { Switch } from '../../ui/Switch'
import { AccountPage } from '../accounts/AccountPage'
import { formatProfileDate, useAccountProfile } from '../accounts/profile'
import { useUserDirectory } from '../../app/user-navigation'
import { useUserEffectiveSettings } from '../../app/user-effective-settings'
import { NotificationInbox, NotificationPreferences } from './notification-preferences'
import { ClientDownloads } from './ClientDownloads'
import {
  accessStatusLabels, expiringSoonText, formatPlanDate, planStatusLine, type PlanOverview, type PlanSummary,
} from '../plans/my-plan-model'
import { usePlanOverview } from '../plans/use-plan-overview'
import { reminderEnabled, reminderKey } from './reminder'

function MineFrame({ title, width = 'detail', children }: { title: string; width?: 'list' | 'detail' | 'form'; children: ReactNode }) {
  return (
    <PageContainer width={width}>
      <div className="page-stack upd-page upd-mine">
        <PageHeader title={title} />
        {children}
      </div>
    </PageContainer>
  )
}

function NotificationSettings() {
  const { user } = useSession()
  const [reminder, setReminder] = useState(() => reminderEnabled(user?.id))
  const [preferenceError, setPreferenceError] = useState('')
  const updateReminder = (checked: boolean) => {
    try {
      localStorage.setItem(reminderKey(user?.id), checked ? '1' : '0')
      setReminder(checked)
      setPreferenceError('')
    } catch {
      setPreferenceError('浏览器无法保存提醒设置')
    }
  }
  return <section className="data-section user-account-card">
    <NotificationPreferences />
    <NotificationInbox />
    <h3>本地到期提醒</h3>
    <Switch label="到期提醒" checked={reminder} onChange={updateReminder} />
    <p className="profile-hint">仅在此浏览器生效，到期前 7 天在首页提醒</p>
    {preferenceError ? <p role="alert">{preferenceError}</p> : null}
  </section>
}

function DisplaySettings() {
  return <section className="data-section user-account-card"><MobileBarOptions /></section>
}

function SecuritySettings() {
  return <AccountPage embedded />
}

const mineSettings = [
  { path: 'security', label: '安全', icon: ShieldCheck, Content: SecuritySettings },
  { path: 'notifications', label: '通知偏好', icon: Bell, Content: NotificationSettings },
  { path: 'display', label: '显示设置', icon: Monitor, Content: DisplaySettings },
] as const

// Old links keep working: subscription info moves to the subscription page and
// the old redemption entry becomes My Plans.
const mineRedirects: Record<string, string> = {
  subscription: '/subscriptions',
  subscriptions: '/subscriptions',
  redemption: '/me/plans',
}

export function MineSettingsPage() {
  const { section } = useParams()
  const redirect = section ? mineRedirects[section] : undefined
  if (redirect) return <Navigate to={redirect} replace />
  const setting = mineSettings.find(item => item.path === section)
  if (!setting) return <Navigate to="/me" replace />
  const { label, Content } = setting
  return (
    <SettingsPage title={label} leading={<Link className="upd-mine-back" to="/me"><ArrowLeft size={16} aria-hidden="true" />个人中心</Link>}>
      <div className="page-stack upd-page upd-mine">
        <Content />
      </div>
    </SettingsPage>
  )
}

function ProfileHeader({ overview }: { overview?: PlanOverview }) {
  const { user, refresh } = useSession()
  const { profile, update } = useAccountProfile(user)
  const [editing, setEditing] = useState<'display_name' | 'username' | null>(null)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const profileUsername = profile?.user?.username
  const username = (typeof profileUsername === 'string' && profileUsername.trim()) || overview?.user?.username || '用户名未设置'
  const displayName = profile ? profile.user.display_name : overview?.user?.display_name
  const profileEmail = profile?.user?.email
  const email = (typeof profileEmail === 'string' && profileEmail) || overview?.user?.email || null
  const avatar = overview?.user?.avatarUrl ?? profile?.avatar?.url
  const begin = (field: 'display_name' | 'username') => {
    setValue(field === 'username' ? username : displayName ?? '')
    setError('')
    setEditing(field)
  }
  const save = async () => {
    if (!editing) return
    setBusy(true)
    setError('')
    try {
      await update({ [editing]: value })
      setEditing(null)
      if (editing === 'username') void refresh().catch(() => undefined)
    } catch (cause) {
      setError(cause instanceof ApiClientError ? cause.message : '保存资料失败')
    } finally {
      setBusy(false)
    }
  }
  const label = editing === 'username' ? '用户名' : '显示名称'
  const renameUsername = profile?.canChangeUsername && <Button variant="secondary" onClick={() => begin('username')}>改名</Button>
  return <section className="upd-mine-profile" aria-label="账户信息">
    {avatar
      ? <img className="profile-avatar" src={avatar} alt="" width={48} height={48} />
      : <span className="upd-mine-avatar-fallback" aria-hidden="true" />}
    <div className="upd-mine-profile-text">
      <div className="upd-mine-display-name">
        <strong title={displayName || username}>{displayName || username}</strong>
        {profile && (
          <button className="icon-button upd-mine-edit-name" type="button" aria-label="编辑显示名称"
            onClick={() => begin('display_name')}>
            <Pencil size={16} aria-hidden="true" />
          </button>
        )}
        {!displayName && renameUsername}
      </div>
      {displayName && <div className="upd-mine-username"><span title={username}>{username}</span>{renameUsername}</div>}
      <span title={email ?? undefined}>{email ?? '未绑定邮箱'}</span>
      {profile?.user?.last_login_at && <span>上次登录 {formatProfileDate(profile.user.last_login_at)}</span>}
    </div>
    <Dialog open={editing !== null} title={`编辑${label}`} onClose={() => setEditing(null)} busy={busy} size="s"
      className={editing === 'display_name' ? 'upd-mine-display-dialog' : undefined}
      footer={<Button type="submit" form="mine-profile-form" variant="primary" loading={busy}>保存</Button>}>
      <form id="mine-profile-form" className="page-stack" onSubmit={event => { event.preventDefault(); void save() }}>
        {editing === 'display_name' ? (
          <FormField label={label} error={error}>
            {control => <input {...control} className="sp-input" value={value} maxLength={80}
              onChange={event => setValue(event.target.value)} />}
          </FormField>
        ) : (
          <>
            <label>{label}
              <input value={value} maxLength={32} required onChange={event => setValue(event.target.value)} />
            </label>
            {error && <p role="alert">{error}</p>}
          </>
        )}
      </form>
    </Dialog>
  </section>
}

function PlanOverviewCard({ overview, now, showRedeem }: { overview: PlanOverview; now: number; showRedeem: boolean }) {
  const { plans, nodeCount } = overview
  const heading = plans.accessStatus === 'active'
    ? plans.hasPermanentActivePlan ? '订阅有效期' : '订阅有效期至'
    : '订阅状态'
  const bigValue = plans.accessStatus === 'active'
    ? plans.hasPermanentActivePlan ? '长期有效' : plans.validUntil === null ? '—' : formatPlanDate(plans.validUntil)
    : planStatusLine(plans)
  const soon = expiringSoonText(plans, now)
  const status = accessStatusLabels[plans.accessStatus]
  const tone = plans.accessStatus === 'active' ? 'is-success' : plans.accessStatus === 'expired' ? 'is-muted' : 'is-neutral'
  return <section className="upd-mine-overview" aria-label="套餐概览">
    <div className="upd-mine-overview-top">
      <p className="upd-mine-caption">{heading}</p>
      <p className={`upd-mine-date ${tone}`}><strong>{bigValue}</strong>{plans.total > 0 && <span className={`upd-mine-status ${tone}`}>{status}</span>}</p>
      {soon ? <p className="upd-mine-hint">{soon}</p> : null}
      <p className="upd-mine-hint">{nodeCount} 个可用节点</p>
      {plans.total === 0 && showRedeem && <Link to="/subscriptions">去兑换套餐</Link>}
    </div>
    <MyPlansRow plans={plans} />
  </section>
}

function MyPlansRow({ plans }: { plans?: PlanSummary }) {
  const countLine = plans === undefined ? '套餐数量暂不可用'
    : plans.total === 0 ? ''
      : [plans.active ? `${plans.active} 个有效` : '', plans.expired ? `${plans.expired} 个已过期` : '',
        plans.pending ? `${plans.pending} 个待生效` : '', plans.disabled ? `${plans.disabled} 个已停用` : '']
        .filter(Boolean).join(' · ')
  return <Link className="upd-mine-overview-link" to="/me/plans">
    <div>
      <p className="upd-mine-caption">我的套餐</p>
      <p className="upd-mine-count"><strong>{plans?.total ?? '—'}</strong> 个套餐</p>
      {countLine && <p className="upd-mine-subcount">{countLine}</p>}
    </div>
    <ChevronRight size={18} aria-hidden="true" />
  </Link>
}

function OverviewSkeleton() {
  return <>
    <section className="upd-mine-profile upd-mine-skeleton" aria-busy="true" aria-label="账户信息">
      <Skeleton />
      <div className="upd-mine-profile-text"><Skeleton /><Skeleton /></div>
    </section>
    <section className="upd-mine-overview upd-mine-skeleton" aria-busy="true" aria-label="套餐概览">
      <div className="upd-mine-overview-top">
        <Skeleton />
        <div className="upd-mine-date"><Skeleton /><Skeleton /></div>
      </div>
      <Link className="upd-mine-overview-link" to="/me/plans">
        <div>
          <p className="upd-mine-caption">我的套餐</p>
          <Skeleton />
          <Skeleton />
        </div>
        <ChevronRight size={18} aria-hidden="true" />
      </Link>
    </section>
  </>
}

export function MinePage() {
  const { user } = useSession()
  return <MineContent key={user ? `${user.role}:${user.id}` : 'guest'} />
}

function MineContent() {
  const directory = useUserDirectory()
  const { state, reload } = usePlanOverview()
  const { user } = useSession()
  const { settings } = useUserEffectiveSettings(user?.id)
  // Effective mine settings (plan §2): a missing or failed fetch keeps the
  // default-on presentation; an explicit admin close only hides the entry.
  const showSummary = settings?.mine.showSubscriptionSummary !== false
  const showRedeem = settings?.mine.showRedeemEntry !== false
  const showDownloadsEntry = settings?.mine.showAppDownloadEntry !== false
  const showNotificationEntry = settings?.mine.showNotificationPrefsEntry !== false
  const entries = directory.filter(({ id }) => showDownloadsEntry || id !== 'downloads')
  const settingsNav = mineSettings.filter(({ path }) => showNotificationEntry || path !== 'notifications')
  return <MineFrame title="个人中心">
    {state.kind !== 'loading' && <ProfileHeader overview={state.kind === 'ready' ? state.data : undefined} />}
    {showSummary ? (state.kind === 'ready' ? <PlanOverviewCard overview={state.data} now={Date.now()} showRedeem={showRedeem} />
      : state.kind === 'error' ? (
        <section className="upd-mine-overview" aria-label="套餐概览">
          <div className="upd-mine-overview-top">
            <ErrorState message={state.message} onRetry={reload} />
          </div>
          <MyPlansRow />
        </section>
      ) : <OverviewSkeleton />) : null}
    <ClientDownloads />
    <section aria-labelledby="mine-directory-title">
      <h2 id="mine-directory-title">常用功能</h2>
      <nav className="upd-mine-menu" aria-labelledby="mine-directory-title">
        {entries.map(({ id, to, label, icon: Icon }) => (
          <Link key={id} to={to}>
            <Icon size={19} aria-hidden="true" />
            <span>{label}</span>
            <ChevronRight size={16} aria-hidden="true" />
          </Link>
        ))}
      </nav>
    </section>
    <nav className="upd-mine-menu" aria-label="设置">
      {settingsNav.map(({ path, label, icon: Icon }) => (
        <Link key={path} to={`/me/${path}`}>
          <Icon size={19} aria-hidden="true" />
          <span>{label}</span>
          <ChevronRight size={16} aria-hidden="true" />
        </Link>
      ))}
    </nav>
  </MineFrame>
}
