import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, jsonBody, ApiClientError } from '../../app/api'
import { ErrorState } from '../../ui/ErrorState'
import { PageContainer } from '../../ui/PageContainer'
import { PageHeader } from '../../ui/PageHeader'
import { Skeleton } from '../../ui/LoadingState'
import { formatDate } from '../catalog/catalog-utils'
import './overview.css'

const overviewPath = '/api/admin/overview'
const jobsPath = '/api/admin/catalog/refresh-jobs'

const jobLabels = {
  queued: '排队', running: '运行中', success: '成功', partial: '部分成功',
  failed: '失败', interrupted: '中断', empty: '无可拉取来源',
}
type Job = {
  id: string
  status: keyof typeof jobLabels
  trigger: 'manual' | 'scheduled'
  startedAt: string | null
  finishedAt: string | null
  busy: number
  completed: number
  total: number
  succeeded: number
  failed: number
  skipped: number
  errorCode: string | null
}
type NodeRefresh = {
  current: Job | null
  lastCompleted: Job | null
  lastAttempt: Job | null
  lastAllSucceededAt: string | null
}

const systemLabels = { sources: '节点来源', scheduler: '调度任务', database: '数据库', notifications: '通知投递' }
const stateLabels = { normal: '正常', error: '异常', disabled: '未启用', no_data: '暂无数据', stale: '数据过期' }
const systemLinks: Partial<Record<keyof typeof systemLabels, string>> = {
  sources: '/catalog/sources', scheduler: '/system/status',
}
const itemLabels = { success: '成功', failed: '失败', skipped: '跳过' }
const dataLabels = { updated: '节点已提交', retained: '保留旧节点', no_data: '无旧节点' }
const reasonLabels: Record<string, string> = {
  NOT_REMOTE: '本地来源', SOURCE_DISABLED: '已停用', SOURCE_UNCONFIGURED: '远程配置缺失',
  SOURCE_CHANGED: '来源配置或状态已变更', CATALOG_SYNC_BUSY: '来源正在执行其他同步',
  RUNNER_INTERRUPTED: '执行中断', SOURCE_RESULTS_INCOMPLETE: '有来源未成功完成',
}

const metrics = [
  { id: 'enabledNodes', label: '启用节点', to: '/catalog/nodes?status=enabled' },
  { id: 'enabledSources', label: '启用来源', to: '/catalog/sources?status=enabled' },
  { id: 'enabledUsers', label: '有效用户', to: '/users?status=enabled' },
  { id: 'expiringPlans', label: '7 天内到期套餐', to: '/users?expiry=plans-7d' },
] as const
type Overview = {
  availability: 'available' | 'unavailable'
  metrics: Record<(typeof metrics)[number]['id'], number | null>
  nodeRefresh: { data: NodeRefresh | null }
  attentionItems: { sourceFailures: number | null; expiringPlans: number | null }
  systemStatuses: {
    id: keyof typeof systemLabels
    state: keyof typeof stateLabels
    reason?: string
    observedAt?: string
    sourceId?: string
  }[]
  subscriptionAccess: { availability: 'no_data' }
}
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
}
type Attempt = {
  id: string
  sourceId: string
  status: 'success' | 'failed' | 'cancelled'
  finishedAt: string
  errorCode: string | null
  retry: number | null
}

const isActive = (job: Job) => job.status === 'queued' || job.status === 'running'
const date = (value: string | null | undefined) => formatDate(value ?? undefined)

function RefreshDetails({ job }: { job: Job }) {
  const [details, setDetails] = useState<{ items: Item[]; attempts: Attempt[] } | null>(null)
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const path = `${jobsPath}/${job.id}/items`
  useEffect(() => {
    const controller = new AbortController()
    api<{ items: Item[]; attempts: Attempt[] }>(path, { signal: controller.signal }).then(setDetails).catch(() => {
      if (!controller.signal.aborted) setError('来源结果暂不可用')
    })
    return () => controller.abort()
  }, [path, revision])

  async function retry(sourceId: string) {
    setPending(sourceId)
    setError('')
    try {
      const result = await api<{ success: boolean; errorCode?: string }>(
        `/api/admin/catalog/sources/${sourceId}/refresh?refreshJobId=${job.id}`, { method: 'POST' },
      )
      if (!result.success) setError(result.errorCode ?? '来源重试失败')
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
      const retries = details.attempts.filter(attempt => attempt.retry && attempt.sourceId === item.sourceId)
      return <li key={item.sourceId}>
        <strong>{item.name}</strong>{' · '}{item.outcome ? itemLabels[item.outcome] : '未执行'}
        {item.errorCode && ` · ${reasonLabels[item.errorCode] ?? item.errorCode}`}
        {item.dataState && ` · ${dataLabels[item.dataState]}`}
        {item.durationMs !== null && ` · ${(item.durationMs / 1000).toFixed(1)} 秒`}
        {item.added !== null && <span> · 新增 {item.added} · 更新 {item.updated} · 移除 {item.removed}</span>}
        {!!item.inScope && item.outcome !== 'success' && retries[0]?.status !== 'success' &&
          <button className="button ghost" type="button" disabled={pending !== null} onClick={() => void retry(item.sourceId)}>
            {pending === item.sourceId ? '重试中' : '重试来源'}
          </button>}
        {retries.map(attempt => <div key={attempt.id}>重试 · {date(attempt.finishedAt)} · {
          attempt.status === 'cancelled' ? '已取消' : itemLabels[attempt.status]
        }{attempt.errorCode && ` · ${attempt.errorCode}`}</div>)}
      </li>
    })}</ul> : !error && <p role="status">正在加载来源结果</p>}
    {details?.items.length === 0 && <p>暂无来源</p>}
  </div>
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
  return <>
    <ul>{jobs.filter(job => !isActive(job)).map(job => <li key={job.id}>
      <button className="button ghost" type="button" aria-expanded={selected?.id === job.id}
        onClick={() => setSelected(selected?.id === job.id ? null : job)}>
        {date(job.finishedAt)} · {jobLabels[job.status]}
      </button>
    </li>)}</ul>
    {selected && <RefreshDetails key={selected.id} job={selected} />}
  </>
}

export function DashboardPage() {
  const [overview, setOverview] = useState<Overview | null>(null)
  const [current, setCurrent] = useState<Job | null>(null)
  const [detailsId, setDetailsId] = useState<string | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [actionError, setActionError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [revision, setRevision] = useState(0)
  const [visible, setVisible] = useState(() => !document.hidden)
  const requestId = useRef<string | null>(null)

  useEffect(() => {
    const update = () => setVisible(!document.hidden)
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    api<Overview>(overviewPath, { signal: controller.signal }).then(data => {
      if (controller.signal.aborted) return
      if (data.availability === 'unavailable') {
        setLoadError('状态服务暂不可用')
        return
      }
      setOverview(data)
      setCurrent(data.nodeRefresh.data?.current ?? null)
      setLoadError('')
    }).catch(() => {
      if (!controller.signal.aborted) setLoadError('状态服务暂不可用')
    })
    return () => controller.abort()
  }, [revision])

  const activeId = current && isActive(current) ? current.id : null
  useEffect(() => {
    if (!visible || !activeId) return
    const controller = new AbortController()
    let timer: number | undefined
    async function poll(id: string) {
      const path = `${jobsPath}/${id}`
      try {
        const { job } = await api<{ job: Job }>(path, { signal: controller.signal })
        if (controller.signal.aborted) return
        setCurrent(job)
        setActionError('')
        if (!isActive(job)) {
          setRevision(n => n + 1)
          return
        }
        if (!job.busy) {
          const result = await api<{ job: Job }>(`${path}/run`, { method: 'POST', signal: controller.signal })
          if (controller.signal.aborted) return
          setCurrent(result.job)
          if (!isActive(result.job)) {
            setRevision(n => n + 1)
            return
          }
        }
      } catch {
        if (!controller.signal.aborted) setActionError('暂时无法读取拉取进度')
      }
      if (!controller.signal.aborted) timer = window.setTimeout(() => void poll(id), 1500)
    }
    timer = window.setTimeout(() => void poll(activeId), 800)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [activeId, visible])

  async function start() {
    if (submitting || activeId) return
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
  const hasAttention = Boolean(overview?.attentionItems.sourceFailures || overview?.attentionItems.expiringPlans)
  return <PageContainer width="list">
    <PageHeader title="管理员总览" actions={
      <button className="button primary" type="button" disabled={submitting || !!activeId || !overview || !!loadError}
        onClick={() => void start()}>{submitting ? '正在启动' : '立即拉取节点'}</button>
    } />
    <div className="admin-overview">
      {loadError && <ErrorState message={loadError} onRetry={() => setRevision(n => n + 1)} />}
      {actionError && <p role="alert">{actionError}</p>}
      {!overview && !loadError && <Skeleton />}
      {overview && <>
        <section className="admin-overview-refresh" aria-labelledby="overview-refresh-title">
          <h2 id="overview-refresh-title">上次全局节点拉取</h2>
          {current && isActive(current) && <div role="status" className="admin-overview-progress">
            <strong>{jobLabels[current.status]}</strong> · {current.trigger === 'manual' ? '手动触发' : '定时触发'}
            {current.startedAt && ` · 开始于 ${date(current.startedAt)}`} · {current.completed}/{current.total} 个来源
            {current.total > 0 && <progress aria-label="来源拉取进度" value={current.completed} max={current.total} />}
          </div>}
          <p><strong>{refresh ? last ? jobLabels[last.status] : '尚未执行' : '状态服务暂不可用'}</strong>
            {last?.finishedAt && ` · ${date(last.finishedAt)}`}
            {last?.startedAt && ` · ${last.trigger === 'manual' ? '手动触发' : '定时触发'}`}
          </p>
          {last && <p>{last.total} 个应拉取来源 · {last.succeeded} 成功 · {last.failed} 失败 · {last.skipped} 跳过（含范围外）
            {last.errorCode && ` · ${reasonLabels[last.errorCode] ?? last.errorCode}`}
            {last.startedAt && last.finishedAt && ` · 耗时 ${Math.round((Date.parse(last.finishedAt) - Date.parse(last.startedAt)) / 1000)} 秒`}
            {' '}<button className="button ghost" type="button" aria-expanded={detailsId === last.id}
              onClick={() => setDetailsId(detailsId === last.id ? null : last.id)}>来源结果</button>
          </p>}
          {refresh?.lastCompleted && refresh.lastCompleted.id !== last?.id && <p>上次实际执行 · {date(refresh.lastCompleted.finishedAt)} · {jobLabels[refresh.lastCompleted.status]}</p>}
          <p>上次全部成功 · {refresh ? refresh.lastAllSucceededAt ? date(refresh.lastAllSucceededAt) : '暂无' : '—'}</p>
          {last && detailsId === last.id && <RefreshDetails key={last.id} job={last} />}
          {last && <button className="button ghost" type="button" aria-expanded={historyOpen}
            onClick={() => setHistoryOpen(open => !open)}>历史任务</button>}
          {historyOpen && <RefreshHistory key={overview.nodeRefresh.data?.lastAttempt?.id} />}
        </section>

        <dl className="admin-overview-metrics" aria-label="关键指标">{metrics.map(metric =>
          <div key={metric.id}><dt>{metric.label}</dt><dd><Link to={metric.to}>{overview.metrics[metric.id] ?? '—'}</Link></dd></div>
        )}</dl>

        {hasAttention && <section aria-labelledby="overview-attention-title">
          <h2 id="overview-attention-title">待处理事项</h2>
          <ul>
            {!!overview.attentionItems.sourceFailures && <li><Link to="/catalog/sources?status=error">{overview.attentionItems.sourceFailures} 个来源刷新失败</Link></li>}
            {!!overview.attentionItems.expiringPlans && <li><Link to="/users?expiry=plans-24h">{overview.attentionItems.expiringPlans} 个套餐将在 24 小时内到期</Link></li>}
          </ul>
        </section>}

        <section aria-labelledby="overview-system-title">
          <h2 id="overview-system-title">系统状态</h2>
          <table className="admin-overview-status"><thead><tr><th scope="col">项目</th><th scope="col">状态</th><th scope="col">最近结果</th></tr></thead>
            <tbody>{overview.systemStatuses.map(item => <tr key={item.id}>
              <th scope="row">{systemLinks[item.id] ? <Link to={systemLinks[item.id]!}>{systemLabels[item.id]}</Link> : systemLabels[item.id]}</th>
              <td>{stateLabels[item.state]}</td>
              <td>{item.reason ?? '—'}{item.sourceId && ` · ${item.sourceId}`}{item.observedAt && <div>{date(item.observedAt)}</div>}</td>
            </tr>)}</tbody>
          </table>
        </section>

        <section aria-labelledby="overview-access-title"><h2 id="overview-access-title">最近订阅访问</h2>
          <p>{overview.subscriptionAccess.availability === 'no_data' && '暂无数据'}</p>
        </section>
      </>}
    </div>
  </PageContainer>
}
