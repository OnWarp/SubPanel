import { Download, Network } from 'lucide-react'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api, peekApi, peekSessionApi, watchApi, type AdminSubscription, type UserSummary } from '../../app/api'
import { useSession } from '../../app/session'
import { Button } from '../../ui/Button'
import { RedeemPlanDialog } from '../plans/RedeemPlanDialog'
import { ErrorState } from '../../ui/ErrorState'
import { LoadingState } from '../../ui/LoadingState'
import { NoticeCarousel } from '../../ui/NoticeCarousel'
import { PageContainer } from '../../ui/PageContainer'
import { PageHeader } from '../../ui/PageHeader'
import { StatCard } from '../../ui/StatCard'
import { StatusPill } from '../../ui/StatusPill'
import { QuickEntryCard } from '../../ui/QuickEntryCard'
import { useDownloadsEnabled } from '../apps/downloads-visibility'
import { getExpiryState } from '../delivery/expiry'
import { CLIENT_LABELS, orderLinkEntries, pickPrimaryLink, useEnabledPlatforms } from '../delivery/platforms'
import { SubscriptionImports, type SubscriptionImport } from '../delivery/SubscriptionImports'
import { CopyButton } from '../../ui/CopyButton'
import { subscriptionFormatLink } from './client-import'
import { noticesPath, refreshHomeNotices, type NoticesResult, type NoticeSnapshot } from './home-notices'
import { homeTrafficLine } from './home-traffic'
import { subscriptionStatus, useUnifiedSubscription } from '../delivery/unified-subscription'
import { unifiedExpiryReminder, reminderEnabled } from './reminder'

type HomeDashboardProps = {
  reminder: string | null
  subscriptionLabel: string
  subscriptionTone: 'success' | 'danger' | 'neutral'
  subscriptionSub: string
  groupLabel?: string
  groupValue: string
  groupSub: string
  validity?: string | null
  trafficLine?: string | null
  onOpenNodes: () => void
}

export function HomeDashboard({ reminder, subscriptionLabel, subscriptionTone, subscriptionSub, groupLabel = '分组 / 节点', groupValue, groupSub, validity, trafficLine, onOpenNodes }: HomeDashboardProps) {
  const statusLine = [validity, trafficLine].filter((part): part is string => Boolean(part)).join(' · ')
  return <>
    {reminder ? <p role="status">{reminder}</p> : null}
    <div className="user-stat-grid upd-stat-grid">
      <StatCard label="订阅" value={<StatusPill tone={subscriptionTone}>{subscriptionLabel}</StatusPill>} sub={subscriptionSub} />
      <StatCard label={groupLabel} value={groupValue} sub={groupSub} onClick={onOpenNodes} />
    </div>
    {statusLine ? <p className="upd-home-validity">{statusLine}</p> : null}
  </>
}

function HomeNotices({ user }: { user: UserSummary }) {
  const navigate = useNavigate()
  const [{ notices, failed }, setSnapshot] = useState<NoticeSnapshot>(() => ({
    notices: peekSessionApi<NoticesResult>(noticesPath, user)?.notices,
    failed: false,
  }))
  useEffect(() => {
    let controller: AbortController | undefined
    const load = () => {
      controller?.abort()
      controller = new AbortController()
      void refreshHomeNotices(controller.signal, setSnapshot)
    }
    load()
    window.addEventListener('online', load)
    return () => {
      window.removeEventListener('online', load)
      controller?.abort()
    }
  }, [])
  if (!notices && failed) return <Link to="/notices">查看公告列表</Link>
  return <NoticeCarousel
    items={(notices ?? []).map(notice => ({ id: String(notice.id), title: notice.title }))}
    onSelect={id => navigate(`/notices?notice=${encodeURIComponent(id)}`)}
    labels={{ previous: '上一条公告', next: '下一条公告', close: '关闭公告' }}
  />
}

function HomeQuickSubscription({ link, linkLabel, displayLink, entries }: { link: string | null; linkLabel: string; displayLink: string; entries: SubscriptionImport[] }) {
  return <section className="content-section upd-home-quick-subscription" aria-labelledby="home-quick-subscription">
    <h2 id="home-quick-subscription">快捷订阅</h2>
    {link ? <>
      <span>{linkLabel}</span>
      <div className="del-link-line">
        <p className="del-link-text">{displayLink}</p>
        <CopyButton value={link} label="复制订阅链接" />
      </div>
      <SubscriptionImports modal entries={entries} />
    </> : <p>订阅链接暂不可用</p>}
  </section>
}

function LegacyQuickSubscription({ subscription }: { subscription?: AdminSubscription }) {
  const platforms = useEnabledPlatforms()
  const link = subscription ? pickPrimaryLink(subscription.links, subscription.defaultClient, platforms) : ''
  const entries = subscription ? orderLinkEntries(
    Object.entries(subscription.links).filter(([client]) => client !== 'generic' && client !== 'auto'),
    platforms,
  ).map(([client, link]) => ({ client, link, label: platforms.names[client] ?? CLIENT_LABELS[client] ?? client })) : []
  return <HomeQuickSubscription link={link || null} linkLabel="订阅链接" displayLink={link ? `${new URL(link).origin}/sub/••••••••` : ''} entries={entries} />
}

function HomeFrame({ children, subscription }: { children: ReactNode; subscription?: ReactNode }) {
  const downloadsEnabled = useDownloadsEnabled()
  const { user } = useSession()
  return (
    <PageContainer width="list">
      <div className="page-stack nav-home upd-page upd-home">
        <PageHeader title="首页" actions={<Link className="button primary" to="/subscriptions">打开订阅</Link>} />
        {subscription}
        {user && <HomeNotices key={`${user.role}:${user.id}`} user={user} />}
        {children}
        <nav className="user-quick-grid" aria-label="快捷入口">
          <QuickEntryCard icon={<Network />} title="节点" href="/nodes" />
          {downloadsEnabled && <QuickEntryCard icon={<Download />} title="下载客户端" href="/apps" />}
        </nav>
      </div>
    </PageContainer>
  )
}

function LegacyHomePage() {
  const navigate = useNavigate()
  const { user } = useSession()
  const [subscriptions, setSubscriptions] = useState<AdminSubscription[]>([])
  const [counts, setCounts] = useState(() => peekApi<{ total: number; groupOptions: { id: string }[] }>('/api/user/nodes?page=1&pageSize=1') ?? { total: 0, groupOptions: [] })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const load = useCallback(async () => {
    setLoading(true); setError('')
    try {
      await Promise.all([
        api<{ subscriptions: AdminSubscription[] }>('/api/account/subscriptions')
          .then((result) => setSubscriptions(result.subscriptions)),
        watchApi<{ total: number; groupOptions: { id: string }[] }>('/api/user/nodes?page=1&pageSize=1', setCounts),
      ])
    } catch (cause) { setError(cause instanceof Error ? cause.message : '加载首页失败') }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { void load() }, [load])
  const active = subscriptions.filter(subscription => subscription.status ? subscription.status === 'active' : subscription.planState === 'active')
  const current = active[0] ?? subscriptions[0]
  const nextExpiry = active.reduce<number | null>((earliest, subscription) => subscription.expiresAt === null
    ? earliest : Math.min(earliest ?? Infinity, subscription.expiresAt), null)
  const remaining = nextExpiry === null ? null : Math.max(0, Math.ceil((nextExpiry - Date.now()) / 86400000))
  const expiry = current ? getExpiryState(current) : null
  const valid = active.length > 0
  const inferredLabel = valid ? '有效' : expiry?.kind === 'expired' ? '已过期' : expiry?.kind === 'pending' ? '待生效' : current?.planState === 'disabled' || current?.planState === 'revoked' ? '已停用' : '未开通'
  const subscriptionLabel = current?.status ? (current.statusLabel ?? inferredLabel) : inferredLabel
  const validity = nextExpiry !== null && remaining !== null ? `有效期剩余 ${remaining} 天` : null
  return <HomeFrame>
    {loading ? <LoadingState label="正在加载首页" /> : error ? <ErrorState message={error} onRetry={() => { void load() }} /> : <>
      <HomeDashboard
        reminder={remaining !== null && remaining <= 7 && reminderEnabled(user?.id) ? `订阅将在 ${remaining} 天内到期，请联系管理员续期` : null}
        subscriptionLabel={subscriptionLabel}
        subscriptionTone={valid ? 'success' : expiry?.kind === 'expired' ? 'danger' : 'neutral'}
        subscriptionSub={current?.planName ?? '未分配计划'}
        groupValue={`${valid ? counts.groupOptions.length : 0} / ${valid ? counts.total : 0}`}
        groupSub={valid ? '可用分组 / 节点总数' : '需要有效订阅才能查看节点'}
        validity={validity}
        trafficLine={homeTrafficLine(current)}
        onOpenNodes={() => navigate('/nodes')}
      />
      <LegacyQuickSubscription subscription={current} />
    </>}
  </HomeFrame>
}

export function HomePage() {
  const { state, reload } = useUnifiedSubscription()
  const navigate = useNavigate()
  const { user } = useSession()
  const [redeeming, setRedeeming] = useState(false)
  if (state.kind === 'legacy') return <LegacyHomePage />
  const summary = state.kind === 'ready' ? state.summary : null
  const link = summary?.subscriptionUrl ?? null
  const entries = link && summary?.hasAvailableNodes ? summary.importPlatforms.map(({ platform, displayName }) => ({
    client: platform,
    label: displayName || CLIENT_LABELS[platform] || platform,
    link: subscriptionFormatLink(link, platform),
  })) : []
  return <HomeFrame subscription={summary && (summary.status === 'active' ? <>
    <HomeQuickSubscription link={link} linkLabel="聚合订阅" displayLink={link ? `${new URL(link).origin}/s/••••••••` : ''} entries={entries} />
    {!summary.hasAvailableNodes && <p role="status">套餐有效，暂无可用节点</p>}
  </> : <Button variant="primary" onClick={() => setRedeeming(true)}>兑换套餐</Button>)}>
    {state.kind === 'ready' ? <>
      <HomeDashboard
        reminder={unifiedExpiryReminder(state.summary, user?.id)}
        subscriptionLabel={subscriptionStatus[state.summary.status]}
        subscriptionTone={state.summary.status === 'active' ? 'success' : state.summary.status === 'expired' ? 'danger' : 'neutral'}
        subscriptionSub={state.summary.permanent ? '长期有效' : ''}
        groupLabel="可用节点"
        groupValue={String(state.summary.nodeCount)}
        groupSub=""
        onOpenNodes={() => navigate('/nodes')}
      />
      <RedeemPlanDialog open={redeeming} onClose={() => setRedeeming(false)} onRedeemed={reload} />
    </> : state.kind === 'loading' ? <LoadingState label="正在加载订阅" /> : <ErrorState message={state.message} onRetry={reload} />}
  </HomeFrame>
}
