import { Network, Rss } from 'lucide-react'
import { ListPage } from '../../ui/patterns/ListPage'
import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { getHomeShortcutIcon, isHomeShortcutDestinationId, type HomeShortcutItem } from '../../../shared/home-shortcuts'
import { api, peekSessionApi, type UserSummary } from '../../app/api'
import { useSession } from '../../app/session'
import { useMobileViewport } from '../../app/layout'
import { userDestinationMap } from '../../app/user-destinations'
import { Button } from '../../ui/Button'
import { InlineMessage } from '../../ui/InlineMessage'
import { LoadingState } from '../../ui/LoadingState'
import { QuickEntryCard } from '../../ui/QuickEntryCard'
import { StatCard } from '../../ui/StatCard'
import { StatusPill } from '../../ui/StatusPill'
import type { PlanSubscriptionPackage } from '../delivery/unified-subscription'
import { RedeemPlanDialog } from '../plans/RedeemPlanDialog'
import type { PlanOverview } from '../plans/my-plan-model'
import { noticesPath, refreshHomeNotices, type NoticesResult, type NoticeSnapshot } from './home-notices'
import { unifiedExpiryReminder } from './reminder'

type HomeDashboardProps = {
  reminder: string | null
  subscriptionLabel: string
  subscriptionTone: 'success' | 'danger' | 'neutral'
  subscriptionSub: string
  nodeLabel?: string
  nodeValue: string
  nodeSub: string
  validity?: string | null
  trafficLine?: string | null
  onOpenNodes: () => void
}

export function HomeDashboard({ reminder, subscriptionLabel, subscriptionTone, subscriptionSub, nodeLabel = '节点', nodeValue, nodeSub, validity, trafficLine, onOpenNodes }: HomeDashboardProps) {
  const statusLine = [validity, trafficLine].filter((part): part is string => Boolean(part)).join(' · ')
  return <>
    {reminder ? <p role="status">{reminder}</p> : null}
    <div className="user-stat-grid upd-stat-grid">
      <StatCard icon={<Rss size={15} aria-hidden="true" />} label="订阅" value={<StatusPill tone={subscriptionTone}>{subscriptionLabel}</StatusPill>} sub={subscriptionSub} />
      <StatCard icon={<Network size={15} aria-hidden="true" />} label={nodeLabel} value={nodeValue} sub={nodeSub} onClick={onOpenNodes} />
    </div>
    {statusLine ? <p className="upd-home-validity">{statusLine}</p> : null}
  </>
}

function HomeNotices({ user }: { user: UserSummary }) {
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
  const recentNotices = (notices ?? []).slice(0, 3)
  if (recentNotices.length === 0 && !failed) return null
  return (
    <section className="content-section upd-home-notices" aria-labelledby="home-notices">
      <div className="section-header">
        <h2 id="home-notices">公告</h2>
        <Link className="section-link" to="/notices">全部公告</Link>
      </div>
      {recentNotices.length ? <ul className="home-notice-list">
        {recentNotices.map(notice => <li key={notice.id}>
          <Link to={`/notices?notice=${encodeURIComponent(notice.id)}`}>{notice.title}</Link>
        </li>)}
      </ul> : <InlineMessage tone="error">加载公告失败</InlineMessage>}
    </section>
  )
}

function HomeShortcuts({ items }: { items: HomeShortcutItem[] }) {
  if (!items.length) return null
  return <section className="content-section upd-home-shortcuts" aria-labelledby="home-shortcuts">
    <h2 id="home-shortcuts">快捷入口</h2>
    <nav className="user-quick-grid" aria-labelledby="home-shortcuts">
      {items.map(item => {
        if (item.type === 'external') {
          const Icon = getHomeShortcutIcon(item.icon ?? 'external-link')
          return <QuickEntryCard key={item.id} icon={<Icon aria-hidden={true} />} title={item.label} href={item.target} isExternal />
        }
        if (!isHomeShortcutDestinationId(item.target)) return null
        const { icon: Icon, to, label } = userDestinationMap[item.target]
        return <QuickEntryCard key={item.id} icon={<Icon aria-hidden={true} />} title={item.label ?? label} href={to} />
      })}
    </nav>
  </section>
}

function useHomeResource<T>(path: string, revision = 0) {
  const { user } = useSession()
  // Show the last fetched value at once when this identity has one (in
  // memory, or restored from the previous load), then revalidate in the
  // background exactly as before. A failed refresh keeps the shown value
  // and only reports failure when there is nothing to show.
  const [result, setResult] = useState<{ data?: T; failed?: boolean }>(() => {
    const data = user ? peekSessionApi<T>(path, user, { cache: 'no-store' }) : undefined
    return data !== undefined ? { data } : {}
  })
  useEffect(() => {
    const controller = new AbortController()
    void api<T>(path, { signal: controller.signal, cache: 'no-store' })
      .then(data => { if (!controller.signal.aborted) setResult({ data }) })
      .catch(() => {
        if (!controller.signal.aborted) {
          setResult(previous => (previous.data !== undefined ? { ...previous, failed: true } : { failed: true }))
        }
      })
    return () => controller.abort()
  }, [path, revision])
  return result
}

function ServiceSummary({ overview, failed, onRedeem }: {
  overview?: PlanOverview; failed?: boolean; onRedeem: () => void
}) {
  const navigate = useNavigate()
  return <section className="content-section upd-home-identity" aria-labelledby="home-identity">
    <h2 id="home-identity">服务摘要</h2>
    {overview ? <div className="identity-stats">
      <StatCard icon={<Rss size={15} aria-hidden="true" />} label="有效订阅" value={String(overview.plans.active)} onClick={() => navigate('/subscriptions')} />
      <StatCard icon={<Network size={15} aria-hidden="true" />} label="可用节点" value={String(overview.nodeCount)} onClick={() => navigate('/nodes')} />
    </div> : failed ? <InlineMessage tone="error">加载摘要失败</InlineMessage> : <LoadingState label="正在加载摘要" />}
    {overview?.plans.active === 0 && <Button className="identity-redeem" onClick={onRedeem}>兑换套餐</Button>}
  </section>
}

function HomeReminders({ userId }: { userId: string }) {
  const { data, failed } = useHomeResource<{ packages: PlanSubscriptionPackage[] }>('/api/me/subscriptions?view=account')
  const reminders = (data?.packages ?? []).flatMap(item => {
    const text = item.activationStatus === 'activationExpired' ? '激活期限已过'
      : item.activationStatus === 'pending' && item.status === 'pending' ? '待激活'
      : unifiedExpiryReminder({
        status: item.status,
        expiresAt: item.expiresAt === null ? null : new Date(item.expiresAt).toISOString(),
      }, userId)
    return text ? [{ item, text }] : []
  })
  const packagesWithTrafficRecords = data?.packages.filter(item => item.quotaKind === 'finite' || item.quotaKind === 'unlimited'
    || !!item.trafficGrants?.length).length ?? 0
  if (!failed && !reminders.length && packagesWithTrafficRecords < 2) return null
  return <section className="content-section upd-home-reminder" aria-labelledby="home-reminder">
    <h2 id="home-reminder">需要处理的事</h2>
    {failed && <InlineMessage tone="error">加载提醒失败</InlineMessage>}
    {reminders.length > 0 && <ul className="upd-home-reminder-list">
      {reminders.map(({ item, text }) => <li key={item.instanceId}>
        <Link to={`/me/plans/${encodeURIComponent(item.instanceId)}`}>{item.name}</Link>
        <span>{text}</span>
      </li>)}
    </ul>}
    {packagesWithTrafficRecords >= 2 && <Link to="/subscriptions">查看各套餐用量</Link>}
  </section>
}

function AccountHome({ user }: { user: UserSummary }) {
  const [redeem, setRedeem] = useState(false)
  const [overviewRevision, setOverviewRevision] = useState(0)
  const overview = useHomeResource<PlanOverview>('/api/me/overview', overviewRevision)
  const shortcuts = useHomeResource<{ items: HomeShortcutItem[] }>('/api/me/home-shortcuts')
  return <>
    <HomeNotices user={user} />
    <ServiceSummary overview={overview.data} failed={overview.failed} onRedeem={() => setRedeem(true)} />
    <RedeemPlanDialog open={redeem} onClose={() => setRedeem(false)}
      onRedeemed={() => setOverviewRevision(value => value + 1)} />
    <HomeReminders userId={user.id} />
    {shortcuts.failed ? <InlineMessage tone="error">加载快捷入口失败</InlineMessage> : <HomeShortcuts items={shortcuts.data?.items ?? []} />}
  </>
}

export function HomePage() {
  const { user } = useSession()
  const isMobile = useMobileViewport()
  // 首页订阅摘要大卡已是订阅入口：顶栏「打开订阅」只在桌面端渲染。
  return <ListPage title="首页" header={{ showDescription: true, description: '订阅与可用资源', actions: isMobile ? undefined : <Button as="link" variant="primary" to="/subscriptions">打开订阅</Button> }}>
    <div className="page-stack nav-home upd-page upd-home">
      {user ? <AccountHome key={`${user.role}:${user.id}`} user={user} /> : <LoadingState label="正在加载摘要" />}
    </div>
  </ListPage>
}
