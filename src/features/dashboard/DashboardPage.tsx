import { DistributionSummary } from './DistributionSummary'
import { Activity, CircleAlert, RefreshCw, ArrowUpRight, Layers3, Network, Rss, Users } from 'lucide-react'
import { StatusBadge } from '../../ui/StatusBadge'
import type { AdminOverview, NotificationOverviewState, RefreshJob as Job } from '../../../shared/admin-overview'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { api, jsonBody, peekApi, watchApi, ApiClientError } from '../../app/api'
import { Button } from '../../ui/Button'
import { EmptyState } from '../../ui/EmptyState'
import { ErrorState } from '../../ui/ErrorState'
import { ListPage } from '../../ui/patterns/ListPage'
import { Skeleton } from '../../ui/LoadingState'
import { Timeline, type TimelineStep } from '../../ui/Timeline'
import { formatDate } from '../catalog/catalog-utils'
import { HintTip } from '../../ui/HintTip'
import type { SystemStatus } from '../system/api'
import './overview.css'

const overviewPath = '/api/admin/overview'
const jobsPath = '/api/admin/catalog/refresh-jobs'

const jobLabels = {
  queued: '排队', running: '运行中', success: '成功', partial: '部分成功',
  failed: '失败', interrupted: '中断', empty: '无可拉取来源',
}
const systemLabels = { sources: '节点来源', scheduler: '调度任务', database: '数据库', notifications: '通知投递' }
const stateLabels = { normal: '正常', error: '异常', disabled: '未启用', no_data: '暂无数据', stale: '数据过期' }
const notificationLabels: Record<NotificationOverviewState, string> = {
  unconfigured: '未配置', awaiting_delivery: '已配置尚无投递', sent: '最近成功', failed: '存在失败', unavailable: '读取失败',
}
const systemLinks: Partial<Record<keyof typeof systemLabels, string>> = {
  sources: '/catalog/sources', notifications: '/notifications/deliveries',
}
const itemLabels = { success: '成功', failed: '失败', skipped: '跳过' }
const dataLabels = { updated: '节点已提交', retained: '保留旧节点', no_data: '无旧节点' }
const reasonLabels: Record<string, string> = {
  NOT_REMOTE: '本地来源', SOURCE_DISABLED: '已停用', SOURCE_UNCONFIGURED: '远程配置缺失',
  SOURCE_CHANGED: '来源配置或状态已变更', CATALOG_SYNC_BUSY: '来源正在执行其他同步',
  RUNNER_INTERRUPTED: '执行中断', SOURCE_RESULTS_INCOMPLETE: '有来源未成功完成',
}

const metrics = [
  { id: 'enabledNodes', icon: Network, label: '启用节点', tag: '启用', to: '/catalog/nodes?status=enabled' },
  { id: 'enabledSources', icon: Rss, label: '启用来源', tag: '启用', to: '/catalog/sources?status=enabled' },
  { id: 'enabledUsers', icon: Users, label: '有效用户', tag: '有效', to: '/users?status=enabled' },
  { id: 'expiringPlans', icon: Layers3, label: '7 天内到期套餐', tag: '7 天内到期', to: '/users?expiry=plans-7d' },
] as const
type Item = {
  sourceId: string
  name: string
  inScope: number
  outcome: keyof typeof itemLabels | null
  errorCode: string | null
  dataState: keyof typeof dataLabels | null
  durationMs: number | null
  added: number | null
  updated: number | null
  removed: number | null
  canRetry: boolean
  latestRetry: Attempt | null
  retryState: 'pending' | 'interrupted' | null
}
type Attempt = {
  id: string
  sourceId: string
  status: 'success' | 'failed' | 'cancelled'
  startedAt: string
  finishedAt: string
  errorCode: string | null
  retry: number | null
}

const isActive = (job: Job) => job.status === 'queued' || job.status === 'running'
const date = (value: string | null | undefined) => formatDate(value ?? undefined)

type ServiceHealth = {
  ok: boolean
  cron: {
    status: 'idle' | 'success' | 'failed'; ranAt: string; finishedAt: string
    sourceId?: string; errorCode?: string
  } | null
}
export type RuntimeStatus = {
  health: ServiceHealth | null; system: SystemStatus | null; error: boolean; loading: boolean
}

type HistoryAttempt = Attempt | (Omit<Attempt, 'status' | 'finishedAt'> & {
  status: 'pending' | 'interrupted'
  finishedAt: null
})
type AttemptsPage = { attempts: HistoryAttempt[]; nextCursor: { time: string; id: string } | null }
const attemptLabels = { ...itemLabels, cancelled: '已取消', pending: '进行中', interrupted: '中断' }

function AttemptHistory({ jobId }: { jobId: string }) {
  const [attempts, setAttempts] = useState<HistoryAttempt[]>([])
  const [cursor, setCursor] = useState<AttemptsPage['nextCursor']>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(false)

  async function load() {
    if (loading) return
    setLoading(true)
    setError(false)
    const query = cursor ? '?' + new URLSearchParams({ beforeTime: cursor.time, beforeId: cursor.id }) : ''
    try {
      const page = await api<AttemptsPage>(`${jobsPath}/${jobId}/attempts${query}`)
      setAttempts(previous => [...previous, ...page.attempts])
      setCursor(page.nextCursor)
    } catch {
      setError(true)
    } finally {
      setLoading(false)
    }
  }

  return <>
    {attempts.length > 0 && <ul>{attempts.map(attempt => <li key={attempt.id}>
      {attempt.sourceId} · {attempt.retry ? '重试' : '拉取'} · {date(attempt.finishedAt ?? attempt.startedAt)} · {
        attemptLabels[attempt.status]
      }{attempt.errorCode && ` · ${attempt.errorCode}`}
    </li>)}</ul>}
    {cursor === null && attempts.length === 0 && <p>暂无尝试记录</p>}
    {error && <p role="alert">尝试记录暂不可用</p>}
    {cursor !== null && <Button variant="secondary" type="button" loading={loading}
      onClick={() => void load()}>{cursor ? '加载更多尝试记录' : '查看尝试记录'}</Button>}
  </>
}

function RefreshDetails({ job }: { job: Job }) {
  const [details, setDetails] = useState<{ items: Item[] } | null>(null)
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const path = `${jobsPath}/${job.id}/items`
  useEffect(() => {
    const controller = new AbortController()
    let timer: number | undefined
    async function load() {
      try {
        const result = await api<{ items: Item[] }>(path, { signal: controller.signal })
        if (controller.signal.aborted) return
        setDetails(result)
        if (result.items.some(item => item.retryState === 'pending')) {
          timer = window.setTimeout(() => void load(), 2000)
        }
      } catch {
        if (!controller.signal.aborted) setError('来源结果暂不可用')
      }
    }
    void load()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [path, revision])

  async function retry(sourceId: string) {
    if (pending !== null) return
    setPending(sourceId)
    setError('')
    try {
      const result = await api<{ success: boolean; pending?: boolean; errorCode?: string }>(
        `/api/admin/catalog/sources/${sourceId}/refresh?refreshJobId=${job.id}`, { method: 'POST' },
      )
      if (!result.success && !result.pending) setError(result.errorCode ?? '来源重试失败')
      setRevision(n => n + 1)
    } catch (cause) {
      setError(cause instanceof ApiClientError ? cause.message : '来源重试失败')
    } finally {
      setPending(null)
    }
  }

  return <div className="admin-overview-details">
    {error && <p role="alert">{error}</p>}
    {details ? <ul>{details.items.map(item => {
      const retryResult = item.latestRetry
      return <li key={item.sourceId}>
        <strong>{item.name}</strong>
        <div className="admin-overview-item-meta">
          <span>{item.outcome ? itemLabels[item.outcome] : '未执行'}</span>
          {item.dataState && <span>{dataLabels[item.dataState]}</span>}
          {item.durationMs !== null && <span>{(item.durationMs / 1000).toFixed(1)} 秒</span>}
        </div>
        {item.errorCode && <p>{reasonLabels[item.errorCode] ?? item.errorCode}</p>}
        {item.added !== null && <div className="admin-overview-item-meta">
          <span>新增 {item.added}</span><span>更新 {item.updated}</span><span>移除 {item.removed}</span>
        </div>}
        {item.retryState && <div>{item.retryState === 'pending' ? '重试中' : '重试中断'}</div>}
        {retryResult && <div className="admin-overview-item-meta">
          <span>重试{attemptLabels[retryResult.status]}</span><span>{date(retryResult.finishedAt)}</span>
          {retryResult.errorCode && <span>{retryResult.errorCode}</span>}
        </div>}
        {item.canRetry &&
          <Button variant="secondary" type="button" loading={pending === item.sourceId} disabled={pending !== null} onClick={() => void retry(item.sourceId)}>
            {pending === item.sourceId ? '重试中' : '重试来源'}
          </Button>}
      </li>
    })}</ul> : !error && <p role="status">正在加载来源结果</p>}
    {details?.items.length === 0 && <p>暂无来源</p>}
    {details && <AttemptHistory key={revision} jobId={job.id} />}
  </div>
}

const refreshOutcomes = [
  { key: 'succeeded', label: '成功', kind: 'done', tone: 'success' },
  { key: 'failed', label: '失败', kind: 'danger', tone: 'danger' },
  { key: 'skipped', label: '跳过（含范围外）', kind: 'skipped', tone: 'muted' },
] as const

function RefreshResultTimeline({ job }: { job: Job }) {
  const steps: TimelineStep[] = []
  if (job.startedAt) {
    steps.push({ key: 'read', label: '拉取', kind: 'read', state: 'done' })
  }
  steps.push({
    key: 'result',
    label: jobLabels[job.status],
    kind: job.status === 'failed' || job.status === 'interrupted' ? 'danger' : job.status === 'empty' ? 'skipped' : 'done',
    state: 'done',
    meta: `${job.completed}/${job.total}`,
  })
  for (const { key, label, kind } of refreshOutcomes) {
    const count = job[key]
    if (count > 0) steps.push({ key, label, kind, state: 'done', meta: String(count) })
  }
  return <Timeline aria-label="上次拉取任务状态" steps={steps} />
}

function RefreshCounts({ job }: { job: Job }) {
  const counts = refreshOutcomes.map(({ key, label, tone }) => ({ label, tone, count: job[key] }))
  const max = Math.max(1, ...counts.map(({ count }) => count))
  return <dl className="admin-overview-refresh-counts" aria-label="来源结果计数">
    {counts.map(({ label, count, tone }) => <div key={tone} className={`is-${tone}`}>
      <dt>{label}</dt>
      <dd>{count}<span className="admin-overview-count-track" aria-hidden="true">
        <span style={{ inlineSize: `${count / max * 100}%` }} />
      </span></dd>
    </div>)}
  </dl>
}

function RefreshHistory() {
  const [jobs, setJobs] = useState<Job[] | null>(null)
  const [selected, setSelected] = useState<Job | null>(null)
  const [error, setError] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    api<{ jobs: Job[] }>(jobsPath, { signal: controller.signal }).then(result => setJobs(result.jobs)).catch(() => {
      if (!controller.signal.aborted) setError(true)
    })
    return () => controller.abort()
  }, [])
  if (!jobs) return <p role="status">{error ? '历史任务暂不可用' : '正在加载历史任务'}</p>
  const completed = jobs.filter(job => !isActive(job))
  if (completed.length === 0) return <EmptyState title="暂无已结束的任务" />
  return <>
    <ul>{completed.map(job => <li key={job.id}>
      <Button variant="secondary" type="button" aria-expanded={selected?.id === job.id}
        onClick={() => setSelected(selected?.id === job.id ? null : job)}>
        {date(job.finishedAt)} · {jobLabels[job.status]}
      </Button>
    </li>)}</ul>
    {selected && <RefreshDetails key={selected.id} job={selected} />}
  </>
}

const attentionLinks = [
  { key: 'sourceFailures', label: '来源刷新失败', suffix: '个来源刷新失败', to: '/catalog/sources?status=error' },
  { key: 'expiringPlans', label: '24 小时内到期套餐', suffix: '个套餐将在 24 小时内到期', to: '/users?expiry=plans-24h' },
] as const

function OverviewAttention({ items, refreshing, onRetry }: {
  items: AdminOverview['attentionItems']; refreshing: boolean; onRetry: () => void
}) {
  const hasAttention = items.availability !== 'available' || attentionLinks.some(item => items[item.key] !== 0)
  if (!hasAttention) return null
  return <section aria-labelledby="overview-attention-title" aria-busy={refreshing}>
    <h2 id="overview-attention-title"><CircleAlert size={18} aria-hidden="true" />待处理事项
      {items.availability === 'available' && <span className="metric-tag" aria-hidden="true">{attentionLinks.filter(item => items[item.key]).length}</span>}
    </h2>
    <p>上次读取 · <time dateTime={items.collectedAt}>{date(items.collectedAt)}</time>{refreshing && ' · 正在刷新'}</p>
    <ul>{attentionLinks.map(item => {
      const count = items[item.key]
      if (count === 0) return null
      return <li key={item.key}>{count === null ? <>
        {item.label} · 暂时无法读取{' '}
        <Button variant="secondary" type="button" loading={refreshing} onClick={onRetry}>重试</Button>
      </> : <Link to={item.to}>{count} {item.suffix}</Link>}</li>
    })}</ul>
  </section>
}

function OverviewMetrics({ data }: { data?: AdminOverview['metrics'] }) {
  return <nav className="admin-overview-metrics" aria-label="资源概览" aria-busy={!data}>
    {metrics.map(({ id, icon: Icon, label, tag, to }) => {
      const value = data?.[id]
      const content = <>
        <span className="admin-overview-metric-icon"><Icon size={18} aria-hidden="true" /></span>
        <span>{label.slice(tag.length)}</span>
        <span className="metric-tag">{value === null ? '暂无数据' : tag}</span>
        <strong>{data ? value ?? '—' : <Skeleton />}</strong>
        <ArrowUpRight className="admin-overview-metric-arrow" size={16} aria-hidden="true" />
      </>
      return data
        ? <Link key={id} to={to} aria-label={label + ' ' + (value ?? '—')} className="admin-overview-metric">{content}</Link>
        : <div key={id} className="admin-overview-metric" aria-hidden="true">{content}</div>
    })}
  </nav>
}

export function OverviewSummary({ overview, refreshing, onRetry, active = false, refreshSummary, runtime, onRefreshRuntime }: {
  overview: AdminOverview; refreshing: boolean; onRetry: () => void
  active?: boolean; refreshSummary?: ReactNode
  runtime?: RuntimeStatus; onRefreshRuntime?: () => void
}) {
  const attention = <OverviewAttention items={overview.attentionItems} refreshing={refreshing} onRetry={onRetry} />
  return <>
    {active && attention}
    <OverviewMetrics data={overview.metrics} />

    {!active && attention}
    <div className="admin-overview-operations">
    <section aria-labelledby="overview-system-title">
      <div className="admin-overview-runtime-head">
        <h2 id="overview-system-title"><Activity size={18} aria-hidden="true" />运行状态</h2>
        {runtime?.health && <StatusBadge tone={runtime.health.ok ? 'success' : 'danger'}>
          服务健康{runtime.health.ok ? '正常' : '异常'}
        </StatusBadge>}
        {onRefreshRuntime && <Button variant="secondary" type="button" loading={runtime?.loading}
          onClick={onRefreshRuntime}>刷新</Button>}
      </div>
      <table className="admin-overview-status"><thead><tr><th scope="col">项目</th><th scope="col">状态</th><th scope="col">最近结果</th></tr></thead>
        <tbody role="rowgroup">{overview.systemStatuses.map(item => {
          const cron = item.id === 'scheduler' ? runtime?.health?.cron : undefined
          const system = item.id === 'database' ? runtime?.system : undefined
          return <tr key={item.id} role="row">
          <th scope="row">{systemLinks[item.id] ? <Link to={systemLinks[item.id]!}>{systemLabels[item.id]}</Link> : systemLabels[item.id]}
            {item.id === 'scheduler' && <HintTip text="每 15 分钟检查需要刷新的来源" />}</th>
          <td><StatusBadge tone={item.readAvailability === 'unavailable' || item.state === 'error' ? 'danger'
            : item.state === 'normal' ? 'success' : item.state === 'stale' ? 'warning' : 'muted'}>
            {item.notificationState ? notificationLabels[item.notificationState]
              : item.readAvailability === 'unavailable' ? '读取失败' : stateLabels[item.state]}
          </StatusBadge></td>
          <td className="admin-overview-recent" role="cell"><span className="admin-overview-recent-label">最近结果：</span>
            {system ? `${system.databaseName} · 已应用迁移 ${system.migrations.length} 条`
              : item.reason ?? (item.id === 'scheduler' && runtime?.health && !cron ? '暂无任务运行记录' : '—')}
            {item.sourceId && ` · ${item.sourceId}`}
            {cron?.ranAt && <div>开始 {date(cron.ranAt)}</div>}
            {item.observedAt && <div>{item.id === 'scheduler' ? '完成 ' : ''}{date(item.observedAt)}</div>}
            {cron?.errorCode && <div><code>{cron.errorCode}</code></div>}
          </td>
        </tr>})}</tbody>
      </table>
      {runtime?.system && <div className="admin-overview-modules">
        <p className="admin-overview-modules-title"><span className="sp-hint-row">存储模块<HintTip text="存储后端由迁移流程统一切换，此处仅供查看" /></span></p>
        <ul>{runtime.system.modules.map(module => <li key={module.module}>
          <span className="admin-overview-module-label">{module.label}</span>
          <StatusBadge tone={module.backend === 'd1' ? 'success' : 'muted'}>{module.backend === 'd1' ? 'D1' : 'KV'}</StatusBadge>
          <span className="admin-overview-module-meta">
            {module.schemaVersion !== null ? `结构版本 ${module.schemaVersion}` : '暂无版本记录'}
            {module.updatedAt ? ` · 更新于 ${date(module.updatedAt)}` : ''}
          </span>
        </li>)}</ul>
      </div>}
      {runtime?.loading && (!runtime.health || !runtime.system) && <p role="status">正在加载运行状态</p>}
      {runtime?.error && <p role="alert">运行状态读取失败{' '}
        {onRefreshRuntime && <Button variant="secondary" type="button" loading={runtime.loading}
          onClick={onRefreshRuntime}>重试</Button>}</p>}
    </section>
    {refreshSummary}
    </div>
  </>
}

export function DashboardPage() {
  const [overview, setOverview] = useState<AdminOverview | null>(null)
  const [current, setCurrent] = useState<Job | null>(null)
  const [detailsId, setDetailsId] = useState<string | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [actionError, setActionError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [revision, setRevision] = useState(0)
  const [settledRevision, setSettledRevision] = useState(-1)
  const refreshing = settledRevision !== revision
  const [visible, setVisible] = useState(() => !document.hidden)
  const [runtime, setRuntime] = useState<RuntimeStatus>(() => ({
    health: peekApi<ServiceHealth>('/api/admin/operations/status') ?? null,
    system: peekApi<{ status: SystemStatus }>('/api/admin/system/status')?.status ?? null,
    error: false, loading: false,
  }))
  const loadRuntime = useCallback(async () => {
    setRuntime(previous => ({ ...previous, loading: true, error: false }))
    const results = await Promise.allSettled([
      watchApi<ServiceHealth>('/api/admin/operations/status',
        health => setRuntime(previous => ({ ...previous, health }))),
      watchApi<{ status: SystemStatus }>('/api/admin/system/status',
        result => setRuntime(previous => ({ ...previous, system: result.status }))),
    ])
    setRuntime(previous => ({
      ...previous, loading: false, error: results.some(result => result.status === 'rejected'),
    }))
  }, [])
  useEffect(() => { void loadRuntime() }, [loadRuntime])
  const requestId = useRef<string | null>(null)

  useEffect(() => {
    const update = () => setVisible(!document.hidden)
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    api<AdminOverview>(overviewPath, { signal: controller.signal }).then(data => {
      if (controller.signal.aborted) return
      setLoadError(data.availability === 'unavailable' ? '状态服务暂不可用' : '')
      setOverview(data)
      setCurrent(data.nodeRefresh.data?.current ?? null)
    }).catch(() => {
      if (!controller.signal.aborted) setLoadError('状态服务暂不可用')
    }).finally(() => {
      if (!controller.signal.aborted) setSettledRevision(revision)
    })
    return () => controller.abort()
  }, [revision])

  const activeId = current && isActive(current) ? current.id : null
  useEffect(() => {
    if (!visible || !activeId) return
    const controller = new AbortController()
    let timer: number | undefined
    let failures = 0
    async function poll(id: string) {
      const path = `${jobsPath}/${id}`
      try {
        const { job } = await api<{ job: Job }>(path, { signal: controller.signal })
        if (controller.signal.aborted) return
        setCurrent(job)
        failures = 0
        setActionError('')
        if (!isActive(job)) {
          setRevision(n => n + 1)
          return
        }
      } catch {
        failures += 1
        if (!controller.signal.aborted) setActionError('暂时无法读取拉取进度')
      }
      if (!controller.signal.aborted && failures < 4) {
        timer = window.setTimeout(() => void poll(id), 1500 * 2 ** failures)
      }
    }
    timer = window.setTimeout(() => void poll(activeId), 800)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [activeId, visible, revision])

  async function start() {
    if (submitting || activeId || !overview || loadError) return
    setSubmitting(true)
    setActionError('')
    requestId.current ??= crypto.randomUUID()
    try {
      const { job } = await api<{ job: Job }>(jobsPath, { method: 'POST', body: jsonBody({ requestId: requestId.current }) })
      requestId.current = null
      setCurrent(job)
      if (!isActive(job)) setRevision(n => n + 1)
    } catch (cause) {
      setActionError(cause instanceof ApiClientError && cause.status < 500 && cause.status > 0
        ? cause.message : '暂时无法启动拉取，请重试')
    } finally {
      setSubmitting(false)
    }
  }

  const refresh = overview?.nodeRefresh.data
  const last = refresh?.lastAttempt
  const retryOverview = () => {
    if (!refreshing) setRevision(n => n + 1)
  }
  return <ListPage title="管理员总览" header={{ showDescription: true, description: '资源与运行状态', actions:
      <Button variant="primary" type="button" loading={submitting} disabled={!!activeId || !overview || !!loadError}
        onClick={() => void start()}>{submitting ? '正在启动' : '立即拉取节点'}</Button>
    }}>
    <div className="admin-overview">
      <DistributionSummary />
      {loadError && <ErrorState message={loadError} onRetry={retryOverview} />}
      {current && isActive(current) && <section aria-labelledby="overview-progress-title">
        <h2 id="overview-progress-title">当前拉取进度</h2>
        <div role="status" className="admin-overview-progress">
          {current.trigger === 'manual' ? '手动触发' : '定时触发'}
          {current.startedAt && ` · 开始于 ${date(current.startedAt)}`} · {current.completed}/{current.total} 个来源
          {current.total > 0 && <progress aria-label="来源拉取进度" value={current.completed} max={current.total} />}
          <Timeline aria-label="拉取任务状态" steps={[{
            key: current.status,
            label: jobLabels[current.status],
            kind: current.status === 'queued' ? 'thinking' : 'read',
            state: current.status === 'queued' ? 'pending' : 'active',
          }]} />
        </div>
      </section>}
      {actionError && <p role="alert">{actionError}{activeId && <Button variant="secondary" type="button"
        loading={refreshing} onClick={retryOverview}>重新读取进度</Button>}</p>}
      {!overview && !loadError && <OverviewMetrics />}
      {overview && <OverviewSummary overview={overview} refreshing={refreshing} onRetry={retryOverview} active={!!activeId}
        runtime={runtime} onRefreshRuntime={() => { void loadRuntime() }} refreshSummary={
        <section className="admin-overview-refresh" aria-labelledby="overview-refresh-title">
          <h2 id="overview-refresh-title"><RefreshCw size={17} aria-hidden="true" />上次全局节点拉取</h2>
          {!last && <p><strong>{refresh ? '尚未执行' : '状态服务暂不可用'}</strong></p>}
          {last && <div className="admin-overview-item-meta">
            {last.finishedAt && <span>{date(last.finishedAt)}</span>}
            {last.startedAt && <span>{last.trigger === 'manual' ? '手动触发' : '定时触发'}</span>}
          </div>}
          {last && <>
            <div className="admin-overview-item-meta">
              <span>{last.total} 个应拉取来源</span>
              {last.startedAt && last.finishedAt && <span>耗时 {Math.round((Date.parse(last.finishedAt) - Date.parse(last.startedAt)) / 1000)} 秒</span>}
            </div>
            <RefreshResultTimeline job={last} />
            <RefreshCounts job={last} />
            {last.errorCode && <p>{reasonLabels[last.errorCode] ?? last.errorCode}</p>}
            <Button variant="secondary" type="button" aria-expanded={detailsId === last.id}
              onClick={() => setDetailsId(detailsId === last.id ? null : last.id)}>来源结果</Button>
          </>}
          {refresh?.lastCompleted && refresh.lastCompleted.id !== last?.id && <p>上次实际执行 · {date(refresh.lastCompleted.finishedAt)} · {jobLabels[refresh.lastCompleted.status]}</p>}
          <p>上次全部成功 · {refresh ? refresh.lastAllSucceededAt ? date(refresh.lastAllSucceededAt) : '暂无' : '—'}</p>
          {last && detailsId === last.id && <RefreshDetails key={last.id} job={last} />}
          {last && <Button variant="secondary" type="button" aria-expanded={historyOpen}
            onClick={() => setHistoryOpen(open => !open)}>历史任务</Button>}
          {historyOpen && <RefreshHistory key={overview.nodeRefresh.data?.lastAttempt?.id} />}
        </section>} />}
    </div>
  </ListPage>
}
