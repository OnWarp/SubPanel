import { useToast } from '../../ui/Toast'
import { SharedPlans } from './PlanMembers'
import { PlanActivation } from './PlanActivation'
import { ChangeRegionDialog } from './DistributionActions'
import {
  formatGb, isSupplyProduct, productStatusLabel, productStatusTone,
  regionLabel, usagePercent, type DistributionProduct,
} from './distribution-model'
import { ArrowLeft, ChevronRight, Ticket } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, Navigate, useSearchParams } from 'react-router-dom'
import { useSession } from '../../app/session'
import { useDistribution } from './use-distribution'
import { reminderEnabled } from '../user/reminder'
import type { PackagesResponse } from '../delivery/PackageSubscriptions'
import { HintTip } from '../../ui/HintTip'
import { Button } from '../../ui/Button'
import { EmptyState } from '../../ui/EmptyState'
import { ErrorState } from '../../ui/ErrorState'
import { LoadingState } from '../../ui/LoadingState'
import { ListPage } from '../../ui/patterns/ListPage'
import {
  PLAN_PAGE_SIZE, expiringSoonLabel, formatPlanDate, formatPlanTime, isExpiringSoon, planStatusLabel, planStatusTone,
  remainingDaysText,
  type PlanFilter, type PlanListItem, type PlanListResponse, type PlanSummary,
} from '../plans/my-plan-model'
import { usePlanOverview, usePlanResource } from '../plans/use-plan-overview'
import { RedeemPlanDialog } from '../plans/RedeemPlanDialog'

const filters: Array<{ value: PlanFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'active', label: '有效' },
  { value: 'expired', label: '已过期' },
  { value: 'pending', label: '待生效' },
  { value: 'disabled', label: '已停用' },
]

// A filter tab is only offered once the account actually has that bucket, so
// the bar never leads to an empty list it cannot fill.
function visibleFilters(summary: PlanSummary | undefined): Array<{ value: PlanFilter; label: string }> {
  if (!summary) return filters.slice(0, 3)
  return filters.filter(item => item.value === 'all' || item.value === 'active' || item.value === 'expired'
    || (item.value === 'pending' && summary.pending > 0)
    || (item.value === 'disabled' && summary.disabled > 0))
}

function PlanStatsRow({ summary }: { summary: PlanSummary }) {
  return <dl className="upd-plans-stats" aria-label="套餐统计">
    <div><dt>全部套餐</dt><dd>{summary.total}</dd></div>
    <div><dt>有效套餐</dt><dd className="is-success">{summary.active}</dd></div>
    <div><dt>已过期</dt><dd className="is-muted">{summary.expired}</dd></div>
  </dl>
}

type Package = PackagesResponse['packages'][number]

function ProductFacts({ plan, product, subscription }: { plan: PlanListItem; product?: DistributionProduct; subscription?: Package }) {
  const usage = subscription?.providerUsage
  const usedGb = product?.usedGb ?? (usage?.capturedAt != null ? usage.usedBytes / 1024 ** 3 : null)
  const quota = usage?.quotaBytes ?? subscription?.quotaBytes
  const trafficGb = product?.trafficGb ?? (quota != null ? quota / 1024 ** 3 : null)
  if (!isSupplyProduct(product) && usedGb === null && trafficGb === null && subscription?.quotaKind !== 'unlimited') {
    return <div className="upd-plan-value"><strong>{plan.nodeCount}</strong> 个节点</div>
  }
  const percent = usagePercent({ usedGb, trafficGb })
  return <div className="upd-product-facts">
    <dl>
      <div><dt>地区</dt><dd>{regionLabel(product?.region)}</dd></div>
      <div><dt>设备</dt><dd>{product?.deviceLimit == null ? '—' : `${product.deviceLimit} 台同时在线`}</dd></div>
      <div><dt>节点</dt><dd>{plan.nodeCount} 个</dd></div>
    </dl>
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
    {product?.message ? <HintTip text={product.message.trim().replace(/[。．]+$/u, '')} /> : null}
  </div>
}

function PlanCard({ plan, product, subscription, now, onChanged }: {
  plan: PlanListItem; product?: DistributionProduct; subscription?: Package; now: number; onChanged: () => void
}) {
  const [regionOpen, setRegionOpen] = useState(false)
  const soon = plan.status === 'active' && isExpiringSoon(plan.expiresAt, now)
  const remaining = plan.status === 'active' ? remainingDaysText(plan.expiresAt, now) : null
  const expiry = plan.expiresAt === null ? '长期有效'
    : plan.activationStatus === 'pending' ? `激活截止 ${formatPlanTime(plan.activationDeadline ?? null)}`
    : plan.status === 'pending' ? `生效 ${formatPlanTime(plan.startsAt)}`
      : `到期 ${formatPlanDate(plan.expiresAt)}${remaining && remaining !== '已过期' ? ` · 剩余 ${remaining}` : ''}`
  const muted = plan.bucket === 'expired' || plan.bucket === 'disabled'
  const supply = isSupplyProduct(product)
  const status = supply && plan.activationStatus !== 'pending' && plan.activationStatus !== 'activationExpired'
    ? { label: productStatusLabel(product.status), tone: productStatusTone(product.status) }
    : { label: plan.activationStatus === 'pending' ? '待激活' : plan.activationStatus === 'activationExpired' ? '激活期限已过' : planStatusLabel(plan.status), tone: planStatusTone(plan.status) }
  const canChangeRegion = supply && product.status === 'active'
    && (product.regions ?? []).some(region => region !== product.region)
  return <article aria-label={plan.name} className={`upd-plan-card${muted ? ' is-muted' : ''}`}>
    <Link className="upd-plan-card-main" to={`/me/plans/${encodeURIComponent(plan.instanceId)}`}
      aria-label={`${plan.name} ${status.label}`}>
      <div className="upd-plan-card-head">
        <span>订阅套餐</span>
        <span className={`upd-plan-status is-${status.tone}`}>{status.label}</span>
      </div>
      <strong>{plan.name}</strong>
      <ProductFacts plan={plan} product={product} subscription={subscription} />
      <div className="upd-plan-card-foot">
        <p className={`upd-plan-expiry${soon ? ' is-warning' : ''}`}>{expiry}</p>
        <span className="upd-plan-detail-link">查看详情<ChevronRight size={15} aria-hidden="true" /></span>
      </div>
    </Link>
    {plan.status === 'active' && plan.activationStatus !== 'pending' && plan.activationStatus !== 'activationExpired' && <div className="upd-product-actions">
      <Button as="link" to={`/subscriptions?subscription=${encodeURIComponent(plan.instanceId)}`}>订阅链接</Button>
      <Button as="link" to="/downloads">下载客户端</Button>
      {canChangeRegion && <Button type="button" onClick={() => setRegionOpen(true)}>换地区</Button>}
    </div>}
    {supply && <ChangeRegionDialog product={product} open={regionOpen}
      onClose={() => setRegionOpen(false)} onSubmitted={onChanged} />}
  </article>
}

function PlansFrame({ children, actions, navigation }: { children: ReactNode; actions?: ReactNode; navigation?: ReactNode }) {
  return <ListPage title="我的套餐" navigation={navigation}
    header={{
      leading: <Link className="upd-mine-back" to="/me"><ArrowLeft size={16} aria-hidden="true" />个人中心</Link>,
      actions,
    }}>
    <div className="page-stack upd-page upd-plans">
      {children}
    </div>
  </ListPage>
}

export function MyPlansPage() {
  const [params, setParams] = useSearchParams()
  const queryStatus = params.get('status')
  const status: PlanFilter = filters.some(item => item.value === queryStatus) ? queryStatus as PlanFilter : 'all'
  const [cursors, setCursors] = useState<Array<string | null>>([null])
  const [pageIndex, setPageIndex] = useState(0)
  const [redeemOpen, setRedeemOpen] = useState(false)
  const { user } = useSession()
  const { products, reload: reloadProducts } = useDistribution()
  const subscriptions = usePlanResource<PackagesResponse>('/api/me/subscriptions?view=account', '加载订阅失败')
  const packages = new Map(subscriptions.state.kind === 'ready'
    ? subscriptions.state.data.packages?.map(item => [item.instanceId, item]) : [])
  const overview = usePlanOverview()
  const listRef = useRef<HTMLDivElement>(null)

  const cursor = cursors[pageIndex] ?? null
  const path = `/api/me/plans?limit=${PLAN_PAGE_SIZE}&status=${status}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`

  const { state, reload } = usePlanResource<PlanListResponse>(path, '加载套餐失败')
  const { items = [], summary, nextCursor } = state.kind === 'ready' ? state.data : {}

  const changeStatus = (next: PlanFilter) => {
    setPageIndex(0)
    setCursors([null])
    setParams(next === 'all' ? {} : { status: next }, { replace: true })
  }

  const nextPage = () => {
    if (!nextCursor) return
    setCursors(prev => { const copy = prev.slice(0, pageIndex + 1); copy.push(nextCursor); return copy })
    setPageIndex(index => index + 1)
    listRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }

  const previousPage = () => setPageIndex(index => Math.max(0, index - 1))

  const refresh = () => {
    reload()
    overview.reload()
    reloadProducts()
    subscriptions.reload()
  }

  const now = Date.now()
  const stats = summary ?? (overview.state.kind === 'ready' ? overview.state.data.plans : undefined)
  const reminder = stats && reminderEnabled(user?.id) ? expiringSoonLabel(stats) : null
  const toast = useToast()
  useEffect(() => { if (reminder) toast.notify(reminder) }, [reminder, toast])
  const tabs = visibleFilters(stats)
  const redeemAction = <Button variant="primary" onClick={() => setRedeemOpen(true)}><Ticket size={16} aria-hidden="true" />兑换套餐</Button>

  const focused = params.get('subscription')
  if (focused) return <Navigate replace to={`/me/plans/${encodeURIComponent(focused)}`} />
  return <PlansFrame actions={redeemAction} navigation={
    <nav className="upd-plan-filters" aria-label="套餐筛选">
      {tabs.map(item => <button key={item.value} type="button" aria-pressed={status === item.value}
        className={status === item.value ? 'active' : undefined} onClick={() => changeStatus(item.value)}>{item.label}</button>)}
    </nav>}>
    <div ref={listRef} />
    {stats ? <PlanStatsRow summary={stats} /> : null}
    {state.kind === 'error' ? <ErrorState message={state.message} onRetry={reload} />
      : state.kind === 'loading' ? <PlansSkeleton />
        : items.length === 0 ? (status !== 'all'
          ? <EmptyState title="当前筛选下没有套餐" description="可以返回全部查看">
            <Button variant="secondary" onClick={() => changeStatus('all')}>返回全部</Button>
          </EmptyState>
          : <EmptyState title="暂无套餐" description="兑换套餐后可在这里查看有效期和节点">
            <Button variant="secondary" onClick={() => setRedeemOpen(true)}>兑换套餐</Button>
          </EmptyState>)
          : <>
            <div className="upd-plan-list">
              {items.map(plan => <div key={plan.instanceId}>
                <PlanCard plan={plan} subscription={packages.get(plan.instanceId)} product={products.get(plan.instanceId)} now={now} onChanged={refresh} />
                {plan.activationStatus === 'pending' && <PlanActivation instanceId={plan.instanceId} activation={plan}
                  regions={products.get(plan.instanceId)?.regions} onActivated={refresh} />}
              </div>)}
            </div>
            {(pageIndex > 0 || nextCursor) ? <nav className="upd-plan-pager" aria-label="套餐分页">
              <button type="button" disabled={pageIndex === 0} onClick={previousPage}>上一页</button>
              <span>第 {pageIndex + 1} 页</span>
              <button type="button" disabled={!nextCursor} onClick={nextPage}>下一页</button>
            </nav> : null}
          </>}
    <SharedPlans />
    <RedeemPlanDialog open={redeemOpen} onClose={() => setRedeemOpen(false)} onRedeemed={() => { refresh() }} />
  </PlansFrame>
}

function PlansSkeleton() {
  return <div className="upd-plan-list upd-plan-skeleton" aria-busy="true" aria-label="正在加载套餐">
    {[0, 1].map(index => <div key={index} className="upd-plan-card is-skeleton"><LoadingState label={index === 0 ? '正在加载套餐' : ''} /></div>)}
  </div>
}
