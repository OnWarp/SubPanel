import { SharedPlans } from './PlanMembers'
import { PlanActivation } from './PlanActivation'
import { ArrowLeft, ChevronRight, Ticket } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Button } from '../../ui/Button'
import { EmptyState } from '../../ui/EmptyState'
import { ErrorState } from '../../ui/ErrorState'
import { LoadingState } from '../../ui/LoadingState'
import { PageContainer } from '../../ui/PageContainer'
import { PageHeader } from '../../ui/PageHeader'
import {
  PLAN_PAGE_SIZE, formatPlanDate, formatPlanTime, isExpiringSoon, planStatusLabel, planStatusTone,
  type PlanFilter, type PlanListItem, type PlanListResponse, type PlanSummary,
} from '../plans/my-plan-model'
import { usePlanOverview, usePlanResource } from '../plans/use-plan-overview'
import { RedeemPlanDialog } from '../plans/RedeemPlanDialog'
import { useSession } from '../../app/session'
import { useRedeemAllowed } from '../../app/user-effective-settings'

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

function PlanCard({ plan, now }: { plan: PlanListItem; now: number }) {
  const soon = plan.status === 'active' && isExpiringSoon(plan.expiresAt, now)
  const expiry = plan.expiresAt === null ? '长期有效'
    : plan.activationStatus === 'pending' ? `激活截止 ${formatPlanTime(plan.activationDeadline ?? null)}`
    : plan.status === 'pending' ? `生效 ${formatPlanTime(plan.startsAt)}`
      : `到期 ${formatPlanDate(plan.expiresAt)}`
  const muted = plan.bucket === 'expired' || plan.bucket === 'disabled'
  return <Link className={`upd-plan-card${muted ? ' is-muted' : ''}`} to={`/me/plans/${encodeURIComponent(plan.instanceId)}`}
    aria-label={`${plan.name} ${planStatusLabel(plan.status)}`}>
    <div className="upd-plan-card-head">
      <strong>{plan.name}</strong>
      <span className={`upd-plan-status is-${planStatusTone(plan.status)}`}>{plan.activationStatus === 'pending' ? '待激活' : plan.activationStatus === 'activationExpired' ? '激活期限已过' : planStatusLabel(plan.status)}</span>
    </div>
    <p className={`upd-plan-expiry${soon ? ' is-warning' : ''}`}>{expiry}</p>
    <div className="upd-plan-card-foot">
      <span>{plan.nodeGroupCount} 个节点组</span>
      <span className="upd-plan-detail-link">查看详情<ChevronRight size={15} aria-hidden="true" /></span>
    </div>
  </Link>
}

function PlansFrame({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return <PageContainer width="list">
    <div className="page-stack upd-page upd-plans">
      <PageHeader title="我的套餐" placement="inline"
        leading={<Link className="upd-mine-back" to="/me"><ArrowLeft size={16} aria-hidden="true" />个人中心</Link>}
        actions={actions} />
      {children}
    </div>
  </PageContainer>
}

export function MyPlansPage() {
  const [params, setParams] = useSearchParams()
  const queryStatus = params.get('status')
  const status: PlanFilter = filters.some(item => item.value === queryStatus) ? queryStatus as PlanFilter : 'all'
  const [cursors, setCursors] = useState<Array<string | null>>([null])
  const [pageIndex, setPageIndex] = useState(0)
  const [redeemOpen, setRedeemOpen] = useState(false)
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
  }

  const now = Date.now()
  const stats = summary ?? (overview.state.kind === 'ready' ? overview.state.data.plans : undefined)
  const tabs = visibleFilters(stats)
  const { user } = useSession()
  const redeemAllowed = useRedeemAllowed(user?.id)
  const redeemAction = redeemAllowed
    ? <Button variant="primary" onClick={() => setRedeemOpen(true)}><Ticket size={16} aria-hidden="true" />兑换套餐</Button>
    : null

  return <PlansFrame actions={redeemAction}>
    <div ref={listRef} />
    {stats ? <PlanStatsRow summary={stats} /> : null}
    <nav className="upd-plan-filters" aria-label="套餐筛选">
      {tabs.map(item => <button key={item.value} type="button" aria-pressed={status === item.value}
        className={status === item.value ? 'active' : undefined} onClick={() => changeStatus(item.value)}>{item.label}</button>)}
    </nav>
    {state.kind === 'error' ? <ErrorState message={state.message} onRetry={reload} />
      : state.kind === 'loading' ? <PlansSkeleton />
        : items.length === 0 ? (status !== 'all'
          ? <EmptyState title="当前筛选下没有套餐" description="可以返回全部查看">
            <Button variant="secondary" onClick={() => changeStatus('all')}>返回全部</Button>
          </EmptyState>
          : <EmptyState title="暂无套餐" description="兑换套餐后可在这里查看有效期和节点组">
            {redeemAllowed ? <Button variant="secondary" onClick={() => setRedeemOpen(true)}>兑换套餐</Button> : null}
          </EmptyState>)
          : <>
            <div className="upd-plan-list">
              {items.map(plan => <div key={plan.instanceId}>
                <PlanCard plan={plan} now={now} />
                {plan.activationStatus === 'pending' && <PlanActivation instanceId={plan.instanceId} activation={plan} onActivated={refresh} />}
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
