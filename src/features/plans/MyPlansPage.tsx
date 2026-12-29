import { Ticket } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Button } from '../../ui/Button'
import { useSession } from '../../app/session'
import { Dialog } from '../../ui/Dialog'
import { EmptyState } from '../../ui/EmptyState'
import { ErrorState } from '../../ui/ErrorState'
import { HintTip } from '../../ui/HintTip'
import { useRetainedResult } from '../../ui/use-retained-result'
import { LoadingState, Skeleton } from '../../ui/LoadingState'
import { ListPage } from '../../ui/patterns/ListPage'
import { RowActions, type RowAction } from '../../ui/RowActions'
import { AppsPage } from '../apps/AppsPage'
import { SubscriptionManagement } from '../delivery/MySubscriptionsPage'
import { LegacySubscriptionsPage } from '../delivery/LegacySubscriptionsPage'
import { LinkActions, type PackagesResponse } from '../delivery/PackageSubscriptions'
import { useSubscriptionPresentation, useUnifiedSubscription, type SubscriptionPresentation } from '../delivery/unified-subscription'
import { refreshHomeNotices, type NoticeSnapshot } from '../user/home-notices'
import { reminderEnabled } from '../user/reminder'
import { ChangeRegionDialog } from './DistributionActions'
import { PlanMembers, SharedPlans } from './PlanMembers'
import { PlanActivation } from './PlanActivation'
import { RedeemPlanDialog } from './RedeemPlanDialog'
import { TrafficLedger } from './TrafficLedger'
import {
  formatGb, isSupplyProduct, normalizeDistribution, productStatusLabel, productStatusTone,
  regionLabel, usagePercent, type DistributionProduct,
} from './distribution-model'
import {
  PLAN_PAGE_SIZE, expiringSoonLabel, formatPlanDate, formatPlanTime, isExpiringSoon, planStatusLabel, planStatusTone,
  remainingDaysText, type PlanDetail, type PlanListItem, type PlanListResponse,
} from './my-plan-model'
import { usePlanResource } from './use-plan-overview'

type Package = PackagesResponse['packages'][number]
type Platforms = SubscriptionPresentation['importPlatforms']
type CardDialog = 'activate' | 'region' | 'apps' | 'members' | 'traffic'

function ProductFacts({ product, subscription }: { product?: DistributionProduct; subscription?: Package }) {
  const providerUsage = subscription?.providerUsage
  const usedGb = product?.usedGb ?? (providerUsage?.capturedAt != null ? providerUsage.usedBytes / 1024 ** 3 : null)
  const quotaBytes = providerUsage?.quotaBytes ?? subscription?.quotaBytes
  const trafficGb = product?.trafficGb ?? (quotaBytes != null ? quotaBytes / 1024 ** 3 : null)
  const percent = usagePercent({ usedGb, trafficGb })
  return <>
    <div className="upd-product-facts">
      <dl><div><dt>地区</dt><dd>{regionLabel(product?.region)}</dd></div></dl>
      <div className="upd-usage">
        <div className="upd-usage-head">
          <span>流量</span>
          <span>{formatGb(usedGb)} / {subscription?.quotaKind === 'unlimited' && trafficGb === null ? '不限量' : formatGb(trafficGb)}</span>
        </div>
        {percent !== null && <div className="upd-usage-bar" role="progressbar" aria-label="流量用量"
          aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
          <i className={percent >= 85 ? 'is-warning' : undefined} style={{ width: `${percent}%` }} />
        </div>}
      </div>
    </div>
    {product?.message && <HintTip text={product.message.trim().replace(/[。．]+$/u, '')} />}
  </>
}

function useCopyFeedback() {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1500)
    return () => window.clearTimeout(timer)
  }, [copied])
  return { copied, onCopySuccess: () => setCopied(true), onCopyStart: () => setCopied(false) }
}

function PlanCard({ plan, product, subscription, platforms, domainConfigured, focused, onChanged }: {
  plan: PlanListItem
  product?: DistributionProduct
  subscription?: Package
  platforms: Platforms
  domainConfigured?: boolean
  focused: boolean
  onChanged: () => void
}) {
  const [dialog, setDialog] = useState<CardDialog>()
  const trigger = useRef<HTMLElement | null>(null)
  const card = useRef<HTMLElement>(null)
  useEffect(() => {
    if (focused) card.current?.scrollIntoView({ block: 'nearest' })
  }, [focused])
  const copyFeedback = useCopyFeedback()
  const close = () => setDialog(undefined)
  const open = (name: CardDialog, button: HTMLButtonElement | null) => {
    trigger.current = button
    setDialog(name)
  }
  const supply = isSupplyProduct(product)
  const pending = plan.activationStatus === 'pending'
  const activationExpired = plan.activationStatus === 'activationExpired'
  const active = plan.status === 'active' && !pending && !activationExpired
  const status = supply && !pending && !activationExpired
    ? { label: productStatusLabel(product.status), tone: productStatusTone(product.status) }
    : { label: pending ? '待激活' : activationExpired ? '激活期限已过' : planStatusLabel(plan.status), tone: planStatusTone(plan.status) }
  const remaining = remainingDaysText(plan.expiresAt)
  const expiry = plan.expiresAt === null ? '长期有效'
    : `到期 ${formatPlanDate(plan.expiresAt)}${remaining === '已过期' ? '' : ` · 剩余 ${remaining}`}`
  const canChangeRegion = active && supply && product.status === 'active'
    && product.regions?.some(region => region !== product.region)
  const actions: RowAction[] = []
  if (pending) actions.push({ label: '激活套餐', onClick: button => open('activate', button) })
  if (canChangeRegion) actions.push({ label: '换地区', onClick: button => open('region', button) })
  actions.push({ label: '下载客户端', onClick: button => open('apps', button) })
  actions.push({ label: '成员', onClick: button => open('members', button) })
  if (subscription?.quotaKind && subscription.quotaKind !== 'unknown') actions.push({ label: '额度记录', onClick: button => open('traffic', button) })

  return <article className={`upd-plan-card${focused ? ' is-focused' : ''}`} aria-label={plan.name}
    ref={card}>
    <div className="upd-plan-card-head">
      <strong>{plan.name}</strong>
      <span className={`upd-plan-status is-${status.tone}`}>{status.label}</span>
    </div>
    <ProductFacts product={product} subscription={subscription} />
    <p className={`upd-plan-expiry${isExpiringSoon(plan.expiresAt) && active ? ' is-warning' : ''}`}>{expiry}</p>
    {pending && plan.activationDeadline != null && <span>激活截止 {formatPlanTime(plan.activationDeadline)}</span>}
    {plan.status === 'pending' && !pending && <span>生效 {formatPlanTime(plan.startsAt)}</span>}
    <LinkActions instanceId={plan.instanceId} canImport={active && (subscription?.nodeCount ?? plan.nodeCount) > 0}
      platforms={platforms} disabled={!active || domainConfigured === false || subscription?.copyable === false}
      copyLabel="复制订阅链接" menuActions={actions} {...copyFeedback} />
    {active && domainConfigured === false && <HintTip text="暂无订阅域名，请联系管理员" />}
    {active && domainConfigured !== false && subscription?.copyable === false && <HintTip text="订阅链接无法恢复，请联系管理员" />}
    <Dialog open={dialog === 'activate'} title="激活套餐" onClose={close} returnFocusRef={trigger}>
      {dialog === 'activate' && <PlanActivation instanceId={plan.instanceId} activation={plan}
        regions={product?.regions} onActivated={() => { close(); onChanged() }} />}
    </Dialog>
    {supply && <ChangeRegionDialog product={product} open={dialog === 'region'} onClose={close} onSubmitted={onChanged} />}
    <Dialog open={dialog === 'apps'} title="客户端下载" onClose={close} returnFocusRef={trigger}>
      {dialog === 'apps' && <AppsPage embedded />}
    </Dialog>
    <Dialog open={dialog === 'members'} title="成员" onClose={close} returnFocusRef={trigger}>
      {dialog === 'members' && <PlanMembers embedded instanceId={plan.instanceId} />}
    </Dialog>
    <Dialog open={dialog === 'traffic'} title="额度记录" onClose={close} returnFocusRef={trigger}>
      {dialog === 'traffic' && subscription && <TrafficLedger compact {...subscription} />}
    </Dialog>
  </article>
}

function LatestNotice() {
  const [snapshot, setSnapshot] = useState<NoticeSnapshot>({ failed: false })
  useEffect(() => {
    const controller = new AbortController()
    void refreshHomeNotices(controller.signal, setSnapshot)
    return () => controller.abort()
  }, [])
  const latest = [...(snapshot.notices ?? [])].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))[0]
  return latest && <aside className="content-section upd-plans-notice" aria-label="最新公告">
    <strong>{latest.title}</strong>
    {latest.body && <HintTip text={latest.body.trim().replace(/[。．]+$/u, '')} />}
  </aside>
}

function AggregateLink({ aggregate, platforms, reload }: {
  aggregate: PackagesResponse['aggregate']; platforms: Platforms; reload: () => void
}) {
  const feedback = useCopyFeedback()
  return <section className="upd-plans-notice content-section" aria-label="聚合订阅">
    <strong>聚合订阅</strong>
    <HintTip text="包含所有有效套餐的节点" />
    <SubscriptionManagement canReset={aggregate.issued} onReset={reload} renderActions={actions =>
      <LinkActions instanceId={null} canImport={aggregate.nodeCount > 0} platforms={platforms} copyInMenu
        copyLabel="复制订阅链接" menuActions={actions} onCopied={aggregate.issued ? undefined : reload}
        disabled={!aggregate.domainConfigured || !aggregate.copyable} {...feedback} />} />
  </section>
}

function PreviousSubscription() {
  const { state, reload } = useUnifiedSubscription()
  const [legacyOpen, setLegacyOpen] = useState(false)
  const feedback = useCopyFeedback()
  if (state.kind === 'legacy') return <section className="upd-plans-notice content-section" aria-label="旧订阅">
    <strong>旧订阅</strong>
    <RowActions actions={[{ label: '管理订阅', onClick: () => setLegacyOpen(true) }]} />
    <Dialog open={legacyOpen} title="旧订阅" onClose={() => setLegacyOpen(false)}>
      {legacyOpen && <LegacySubscriptionsPage />}
    </Dialog>
  </section>
  if (state.kind !== 'ready' || !state.summary.subscriptionUrl || state.summary.source === 'plans') return null
  const { summary } = state
  return <section className="upd-plans-notice content-section" aria-label="订阅">
    <strong>订阅</strong>
    <SubscriptionManagement canReset onReset={reload} renderActions={actions =>
      <LinkActions instanceId={null} canImport={summary.hasAvailableNodes} platforms={summary.importPlatforms} copyInMenu
        copyLabel="复制订阅链接" menuActions={actions} disabled={false}
        requestUrl={async () => ({ subscriptionUrl: summary.subscriptionUrl })} {...feedback} />} />
  </section>
}

function FocusedPlan({ instanceId, render }: {
  instanceId: string; render: (plan: PlanListItem, refreshDetail: () => void) => React.ReactNode
}) {
  const { state, reload } = usePlanResource<{ plan: PlanDetail }>(`/api/me/plans/${encodeURIComponent(instanceId)}`, '套餐不可用')
  if (state.kind === 'loading') return <LoadingState label="正在加载套餐" />
  if (state.kind === 'error') return <p role="status">所选套餐不可用</p>
  return render(state.data.plan, reload)
}

export function MyPlansPage() {
  const { user } = useSession()
  const [params, setParams] = useSearchParams()
  const focusedId = params.get('subscription')
  const [cursors, setCursors] = useState<Array<string | null>>([null])
  const [pageIndex, setPageIndex] = useState(0)
  const [redeemOpen, setRedeemOpen] = useState(false)
  const cursor = cursors[pageIndex]
  const path = `/api/me/plans?limit=${PLAN_PAGE_SIZE}&status=all${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
  const { state, reload } = usePlanResource<PlanListResponse>(path, '加载套餐失败')
  const distribution = usePlanResource<unknown>('/api/me/distribution', '加载地区失败')
  const subscriptions = usePlanResource<PackagesResponse>('/api/me/subscriptions?view=account', '加载订阅失败')
  const presentation = useSubscriptionPresentation()
  const platforms = presentation.state.kind === 'ready' ? presentation.state.presentation.importPlatforms : []
  const products = new Map(normalizeDistribution(distribution.state.kind === 'ready' ? distribution.state.data : null)
    .map(product => [product.instanceId, product]))
  const metadata = subscriptions.state.kind === 'ready' ? subscriptions.state.data : undefined
  const packages = new Map(metadata?.packages?.map(item => [item.instanceId, item]))
  const pending = state.kind === 'loading'
  const result = useRetainedResult(state.kind === 'ready' ? state.data : undefined, pending)
  const { items = [], nextCursor, summary } = result ?? {}
  const empty = state.kind === 'ready' && summary?.total === 0
  const reminder = summary && reminderEnabled(user?.id) ? expiringSoonLabel(summary) : null
  const redeemAction = <Button variant="primary" onClick={() => setRedeemOpen(true)}><Ticket size={16} aria-hidden="true" />兑换套餐</Button>
  const refresh = () => { reload(); distribution.reload(); subscriptions.reload(); presentation.reload() }
  const renderCard = (plan: PlanListItem, refreshDetail?: () => void) => <PlanCard key={plan.instanceId} plan={plan}
    focused={focusedId === plan.instanceId} product={products.get(plan.instanceId)} onChanged={() => { refresh(); refreshDetail?.() }}
    subscription={packages.get(plan.instanceId)} platforms={platforms} domainConfigured={metadata?.aggregate?.domainConfigured} />

  return <ListPage title="我的套餐" header={{ actions: empty ? undefined : redeemAction }}>
    <div className="page-stack upd-page upd-plans">
      <LatestNotice />
      {reminder && <p role="status">{reminder}</p>}
      {state.kind === 'error' ? <ErrorState message={state.message} onRetry={reload} />
        : pending && !result ? <div className="upd-plan-list upd-plan-skeleton" role="status" aria-label="正在加载套餐">
          <div className="upd-plan-card"><Skeleton /></div>
        </div>
        : <>
          {empty && <EmptyState title="暂无套餐">{redeemAction}</EmptyState>}
          <div className="upd-plan-list">
            {focusedId && !items.some(item => item.instanceId === focusedId) &&
              <FocusedPlan key={focusedId} instanceId={focusedId} render={renderCard} />}
            {items.map(plan => renderCard(plan))}
          </div>
          {(pageIndex > 0 || nextCursor) && <nav className="upd-plan-pager" aria-label="套餐分页">
            <button type="button" disabled={pending || pageIndex === 0} onClick={() => setPageIndex(pageIndex - 1)}>上一页</button>
            <span>第 {pageIndex + 1} 页</span>
            <button type="button" disabled={pending || !nextCursor} onClick={() => {
              if (!nextCursor) return
              setCursors([...cursors.slice(0, pageIndex + 1), nextCursor])
              setPageIndex(pageIndex + 1)
              if (focusedId) {
                const next = new URLSearchParams(params)
                next.delete('subscription')
                setParams(next, { replace: true })
              }
            }}>下一页</button>
          </nav>}
        </>}
      {metadata?.aggregate?.domainConfigured && !metadata.aggregate.activationRequired && (metadata.plans?.total ?? 0) > 0 &&
        <AggregateLink aggregate={metadata.aggregate} platforms={platforms} reload={subscriptions.reload} />}
      {empty && (presentation.state.kind === 'legacy' ||
        presentation.state.kind === 'ready' && !presentation.state.presentation.ownsInstances) && <PreviousSubscription />}
      <SharedPlans />
      <RedeemPlanDialog open={redeemOpen} onClose={() => setRedeemOpen(false)} onRedeemed={refresh} />
    </div>
  </ListPage>
}
