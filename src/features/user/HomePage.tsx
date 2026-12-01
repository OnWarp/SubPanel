import { Download, Network, ExternalLink, Bell, AlertCircle, Clock, UserRound } from 'lucide-react'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api, peekApi, peekSessionApi, watchApi, type AdminSubscription, type UserSummary } from '../../app/api'
import { useSession } from '../../app/session'
import { ErrorState } from '../../ui/ErrorState'
import { LoadingState } from '../../ui/LoadingState'
import { NoticeCarousel } from '../../ui/NoticeCarousel'
import { PageContainer } from '../../ui/PageContainer'
import { PageHeader } from '../../ui/PageHeader'
import { StatCard } from '../../ui/StatCard'
import { StatusPill } from '../../ui/StatusPill'
import { QuickEntryCard } from '../../ui/QuickEntryCard'
import { InlineMessage } from '../../ui/InlineMessage'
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
  const recentNotices = (notices ?? []).slice(0, 3)
  if (recentNotices.length === 0) return null
  return (
    <section className="content-section upd-home-notices" aria-labelledby="home-notices">
      <div className="section-header">
        <h2 id="home-notices">公告</h2>
        <Link className="section-link" to="/notices">全部公告</Link>
      </div>
      <NoticeCarousel
        items={recentNotices.map(notice => ({ id: String(notice.id), title: notice.title }))}
        onSelect={id => navigate(`/notices?notice=${encodeURIComponent(id)}`)}
        labels={{ previous: '上一条公告', next: '下一条公告', close: '关闭公告' }}
      />
    </section>
  )
}

function HomeQuickSubscription({ link, linkLabel, displayLink, entries }: { link: string | null; linkLabel: string; displayLink: string; entries: SubscriptionImport[] }) {
  return <section className="content-section upd-home-quick-subscription" aria-labelledby="home-quick-subscription">
    <h2 id="home-quick-subscription">快捷订阅</h2>
    {link ? <>
      <span>{linkLabel}</span>
      <div className="del-link-line">
        <p className="del-link-text">{displayLink}</p>
        <CopyButton value={link} label="复制聚合链接" />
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

interface HomeShortcutItem {
  id: string
  type: 'internal' | 'external'
  enabled: boolean
  target: string
  label?: string
  icon?: string
}

function HomeShortcuts({ items }: { items: HomeShortcutItem[] }) {
  const navigate = useNavigate()
  const visible = items.filter(item => item.enabled)
  if (visible.length === 0) return null
  return (
    <nav className="user-quick-grid" aria-label="快捷入口">
      {visible.map(item => {
        let href: string
        let onClick: (() => void) | undefined
        let isExternal = false
        if (item.type === 'internal') {
          const internalMap: Record<string, string> = {
            subscriptions: '/subscriptions',
            nodes: '/nodes',
            notices: '/notices',
            tickets: '/tickets',
            knowledge: '/kb',
            downloads: '/apps',
          }
          href = internalMap[item.target] ?? '/'
          onClick = () => navigate(href)
        } else {
          href = item.target
          isExternal = true
        }
        let IconComponent: React.ComponentType<{ size?: number; 'aria-hidden'?: boolean }>
        switch (item.icon) {
          case 'network': IconComponent = Network; break
          case 'download': IconComponent = Download; break
          case 'bell': IconComponent = Bell; break
          case 'life-buoy': IconComponent = AlertCircle; break
          case 'book-open': IconComponent = UserRound; break
          case 'rss': IconComponent = Network; break
          case 'external-link': IconComponent = ExternalLink; break
          default: IconComponent = Network
        }
        return (
          <QuickEntryCard
            key={item.id}
            icon={<IconComponent aria-hidden="true" />}
            title={item.label ?? item.target}
            href={href}
            onClick={onClick}
            isExternal={isExternal}
          />
        )
      })}
    </nav>
  )
}

function HomeFrame({ children }: { children: ReactNode }) {
  const { user } = useSession()
  return (
    <PageContainer width="list">
      <div className="page-stack nav-home upd-page upd-home">
        <PageHeader title="首页" actions={<Link className="button primary" to="/subscriptions">打开订阅</Link>} />
        {user && <HomeNotices key={`${user.role}:${user.id}`} user={user} />}
        {children}
      </div>
    </PageContainer>
  )
}

function IdentitySummary({ activeCount, nodeCount, onOpenSubscriptions, onOpenNodes }: {
  activeCount: number
  nodeCount: number
  onOpenSubscriptions: () => void
  onOpenNodes: () => void
}) {
  return (
    <section className="content-section upd-home-identity" aria-labelledby="home-identity">
      <h2 id="home-identity">身份与服务摘要</h2>
      <div className="identity-grid">
        <div className="identity-avatar">
          <UserRound aria-hidden="true" size={48} />
        </div>
        <div className="identity-stats">
          <StatCard label="有效订阅" value={String(activeCount)} sub="点击查看订阅列表" onClick={onOpenSubscriptions} />
          <StatCard label="可用节点" value={String(nodeCount)} sub="点击查看全部节点" onClick={onOpenNodes} />
        </div>
      </div>
    </section>
  )
}

function ActionableReminder({ reminder, onAction }: { reminder: string | null; onAction?: () => void }) {
  if (!reminder) return null
  return (
    <section className="content-section upd-home-reminder" aria-labelledby="home-reminder">
      <h2 id="home-reminder">需要处理的事</h2>
      <InlineMessage tone="warning">
        <span>{reminder}</span>
        {onAction && <Button size="sm" onClick={onAction}>前往处理</Button>}
      </InlineMessage>
    </section>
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
  const reminder = remaining !== null && remaining <= 7 && reminderEnabled(user?.id) ? `订阅将在 ${remaining} 天内到期，请联系管理员续期` : null
  return <HomeFrame>
    {loading ? <LoadingState label="正在加载首页" /> : error ? <ErrorState message={error} onRetry={() => { void load() }} /> : <>
      <HomeDashboard
        reminder={reminder}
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

import { Button } from '../../ui/Button'

export function HomePage() {
  const { state, reload } = useUnifiedSubscription()
  const navigate = useNavigate()
  const { user } = useSession()
  if (state.kind === 'legacy') return <LegacyHomePage />

  const [aggregate, setAggregate] = useState<{ activeCount: number; nodeCount: number } | null>(null)
  const [aggregateError, setAggregateError] = useState<string | null>(null)
  const [shortcuts, setShortcuts] = useState<HomeShortcutItem[]>([])
  const [shortcutsError, setShortcutsError] = useState<string | null>(null)

  useEffect(() => {
    if (state.kind !== 'ready') return
    let cancelled = false
    const controller = new AbortController()
    const loadAggregate = async () => {
      try {
        const result = await api<{ aggregate: { activeCount: number; nodeCount: number } }>(
          '/api/me/subscriptions?view=account',
          { signal: controller.signal, cache: 'no-store' }
        )
        if (!cancelled) setAggregate({ activeCount: result.aggregate.activeCount, nodeCount: result.aggregate.nodeCount })
      } catch (cause) {
        if (!cancelled) setAggregateError(cause instanceof Error ? cause.message : '加载摘要失败')
      }
    }
    const loadShortcuts = async () => {
      try {
        const result = await api<{ items: HomeShortcutItem[] }>('/api/me/home-shortcuts', { signal: controller.signal, cache: 'no-store' })
        if (!cancelled) setShortcuts(result.items ?? [])
      } catch (cause) {
        if (!cancelled) setShortcutsError(cause instanceof Error ? cause.message : '加载快捷入口失败')
      }
    }
    loadAggregate()
    loadShortcuts()
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [state])

  const summary = state.kind === 'ready' ? state.summary : null
  const link = summary?.subscriptionUrl ?? null
  const entries = link && summary?.hasAvailableNodes ? summary.importPlatforms.map(({ platform, displayName }) => ({
    client: platform,
    label: displayName || CLIENT_LABELS[platform] || platform,
    link: subscriptionFormatLink(link, platform),
  })) : []

  const reminder = state.kind === 'ready' ? unifiedExpiryReminder(state.summary, user?.id) : null
  const activeCount = aggregate?.activeCount ?? summary?.expiringSoonCount ?? 0
  const nodeCount = aggregate?.nodeCount ?? summary?.nodeCount ?? 0

  return <HomeFrame>
    {state.kind === 'ready' ? <>
      {aggregateError ? (
        <section className="content-section upd-home-identity" aria-labelledby="home-identity">
          <h2 id="home-identity">身份与服务摘要</h2>
          <InlineMessage tone="error">加载摘要失败：{aggregateError}</InlineMessage>
        </section>
      ) : (
        <IdentitySummary
          activeCount={activeCount}
          nodeCount={nodeCount}
          onOpenSubscriptions={() => navigate('/subscriptions')}
          onOpenNodes={() => navigate('/nodes')}
        />
      )}
      <ActionableReminder reminder={reminder} onAction={() => navigate('/subscriptions')} />
      <HomeQuickSubscription link={link} linkLabel="聚合订阅" displayLink={link ? `${new URL(link).origin}/s/••••••••` : ''} entries={entries} />
      {shortcutsError ? (
        <section className="content-section upd-home-shortcuts" aria-labelledby="home-shortcuts">
          <h2 id="home-shortcuts">快捷入口</h2>
          <InlineMessage tone="error">加载快捷入口失败：{shortcutsError}</InlineMessage>
        </section>
      ) : (
        <HomeShortcuts items={shortcuts} />
      )}
    </> : state.kind === 'loading' ? <LoadingState label="正在加载订阅" /> : <ErrorState message={state.message} onRetry={reload} />}
  </HomeFrame>
}