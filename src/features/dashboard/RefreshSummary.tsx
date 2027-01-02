import { useEffect, useState } from 'react'
import type { AdminOverview, RefreshJob as Job } from '../../../shared/admin-overview'
import { sourcesPath } from '../../app/navigation'
import { api, ApiClientError } from '../../app/api'
import { Button } from '../../ui/Button'
import { Pagination } from '../../ui/Pagination'
import { StatusBadge } from '../../ui/StatusBadge'
import { useToast } from '../../ui/Toast'
import { formatDate } from '../catalog/catalog-utils'
import { Metrics, OverviewCard, OverviewEmpty } from './OverviewCard'
import { useOverviewRead } from './use-overview-read'

export const jobsPath = '/api/admin/catalog/refresh-jobs'
export const jobLabels = {
  queued: '排队', running: '运行中', success: '成功', partial: '部分成功',
  failed: '失败', interrupted: '中断', empty: '无可拉取来源',
}
export const isActive = (job: Job) => job.status === 'queued' || job.status === 'running'
const date = (value?: string | null) => formatDate(value ?? undefined)
const itemLabels = { success: '成功', failed: '失败', skipped: '跳过' }
const attemptLabels = { ...itemLabels, cancelled: '已取消', pending: '进行中', interrupted: '中断' }
const dataLabels = { updated: '节点已提交', retained: '保留旧节点', no_data: '无旧节点' }
const reasonLabels: Record<string, string> = {
  NOT_REMOTE: '本地来源', SOURCE_DISABLED: '已停用', SOURCE_UNCONFIGURED: '远程配置缺失',
  SOURCE_CHANGED: '来源配置或状态已变更', CATALOG_SYNC_BUSY: '来源正在执行其他同步',
  RUNNER_INTERRUPTED: '执行中断', SOURCE_RESULTS_INCOMPLETE: '有来源未成功完成',
}

type Attempt = {
  id: string
  sourceId: string
  status: keyof typeof attemptLabels
  startedAt: string
  finishedAt: string | null
  errorCode: string | null
  retry: number | null
}
type Item = {
  sourceId: string
  name: string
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
type AttemptsPage = { attempts: Attempt[]; nextCursor: { time: string; id: string } | null }

function jobTone(status: Job['status']) {
  if (status === 'success') return 'success'
  if (status === 'failed' || status === 'interrupted') return 'danger'
  return status === 'partial' ? 'warning' : 'muted'
}

function RefreshDetails({ jobId, revision }: { jobId: string | undefined; revision: number }) {
  const toast = useToast()
  const [retryRevision, setRetryRevision] = useState(0)
  const [pending, setPending] = useState<string | null>(null)
  const [older, setOlder] = useState<AttemptsPage | null>(null)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const path = jobId ? jobsPath + '/' + encodeURIComponent(jobId) : undefined
  const details = useOverviewRead<{ items: Item[] }>(path && path + '/items', revision + retryRevision, '来源结果读取失败')
  const first = useOverviewRead<AttemptsPage>(path && path + '/attempts', revision + retryRevision, '尝试记录读取失败')
  const waiting = details?.items.some(item => item.retryState === 'pending')

  useEffect(() => {
    if (!waiting) return
    const timer = window.setTimeout(() => setRetryRevision(n => n + 1), 2000)
    return () => window.clearTimeout(timer)
  }, [waiting, retryRevision])

  async function retry(sourceId: string) {
    if (pending || !jobId) return
    setPending(sourceId)
    const toastId = 'source-retry:' + jobId + ':' + sourceId
    toast.start(toastId, '正在重试来源')
    try {
      const result = await api<{ success: boolean; pending?: boolean; errorCode?: string }>(
        '/api/admin/catalog/sources/' + encodeURIComponent(sourceId) + '/refresh?' + new URLSearchParams({ refreshJobId: jobId }),
        { method: 'POST' },
      )
      if (result.success) toast.succeed(toastId, '来源重试成功')
      else if (result.pending) toast.succeed(toastId, '来源重试已提交')
      else toast.fail(toastId, result.errorCode ?? '来源重试失败')
    } catch (cause) {
      toast.fail(toastId, cause instanceof ApiClientError ? cause.message : '来源重试失败')
    } finally {
      setPending(null)
      setOlder(null)
      setRetryRevision(n => n + 1)
    }
  }

  const cursor = (older ?? first)?.nextCursor
  async function loadOlder() {
    if (!cursor || loadingOlder) return
    setLoadingOlder(true)
    try {
      const next = await api<AttemptsPage>(path + '/attempts?' + new URLSearchParams({ beforeTime: cursor.time, beforeId: cursor.id }))
      setOlder(previous => ({ attempts: [...(previous?.attempts ?? []), ...next.attempts], nextCursor: next.nextCursor }))
    } catch {
      toast.notifyError('更早的尝试记录读取失败')
    } finally {
      setLoadingOlder(false)
    }
  }

  const attempts = [...(first?.attempts ?? []), ...(older?.attempts ?? [])]
  const names = new Map(details?.items.map(item => [item.sourceId, item.name]))
  return <>
    <OverviewCard title="来源结果" to={sourcesPath}>
      {details?.items.length ? <ul className="overview-list">{details.items.map(item => <li key={item.sourceId}>
        <strong>{item.name}</strong>
        <span>{[item.dataState && dataLabels[item.dataState], item.durationMs != null && (item.durationMs / 1000).toFixed(1) + ' 秒',
          item.added != null && `新增 ${item.added} / 更新 ${item.updated} / 移除 ${item.removed}`,
          item.errorCode && (reasonLabels[item.errorCode] ?? item.errorCode),
          item.retryState === 'interrupted' && '重试中断',
          item.latestRetry && ['重试' + attemptLabels[item.latestRetry.status],
            item.latestRetry.finishedAt && date(item.latestRetry.finishedAt), item.latestRetry.errorCode].filter(Boolean).join(' · ')].filter(Boolean).join(' · ')}</span>
        <StatusBadge tone={item.outcome === 'success' ? 'success' : item.outcome === 'failed' ? 'danger' : 'muted'}>
          {item.outcome ? itemLabels[item.outcome] : '未执行'}
        </StatusBadge>
        {item.canRetry && <Button variant="secondary" type="button" disabled={pending !== null}
          onClick={() => void retry(item.sourceId)}>重试来源</Button>}
      </li>)}</ul> : <OverviewEmpty data={jobId ? details : false} title="暂无来源结果" />}
    </OverviewCard>
    <OverviewCard title="刷新尝试" to={sourcesPath}>
      {attempts.length ? <ul className="overview-list">{attempts.map(attempt => <li key={attempt.id}>
        <strong>{names.get(attempt.sourceId) ?? attempt.sourceId}</strong>
        <span>{attempt.retry ? '重试' : '拉取'}{attempt.errorCode && ' · ' + attempt.errorCode}</span>
        <time>{date(attempt.finishedAt ?? attempt.startedAt)}</time>
        <StatusBadge tone={attempt.status === 'success' ? 'success' : attempt.status === 'failed' ? 'danger' : 'muted'}>
          {attemptLabels[attempt.status]}
        </StatusBadge>
      </li>)}</ul> : <OverviewEmpty data={jobId ? first : false} title="暂无尝试记录" />}
      {cursor && <div><Button variant="secondary" disabled={loadingOlder} onClick={() => void loadOlder()}>加载更多尝试记录</Button></div>}
    </OverviewCard>
  </>
}

export function RefreshSummary({ overview, revision }: { overview: AdminOverview | null | undefined; revision: number }) {
  const history = useOverviewRead<{ jobs: Job[] }>(jobsPath, revision, '历史任务读取失败')
  const [selectedId, setSelectedId] = useState<string>()
  const [historyPage, setHistoryPage] = useState(1)
  const refresh = overview?.nodeRefresh?.data
  const last = refresh?.lastAttempt ?? refresh?.lastCompleted
  const jobs = history?.jobs?.filter(job => !isActive(job)) ?? []
  const pageSize = 6
  const pageCount = Math.ceil(jobs.length / pageSize)
  const page = Math.min(historyPage, Math.max(pageCount, 1))
  const visibleJobs = jobs.slice((page - 1) * pageSize, page * pageSize)
  const selected = jobs.find(job => job.id === selectedId) ?? last
  return <>
    <div className="overview-grid">
      <OverviewCard title="全局节点拉取" to={sourcesPath}>
        {selected ? <>
          <Metrics entries={[['拉取结果', <StatusBadge tone={jobTone(selected.status)}>{jobLabels[selected.status]}</StatusBadge>],
            ['成功', selected.succeeded], ['失败', selected.failed], ['跳过', selected.skipped]]} />
          <ul className="overview-list">
            <li><strong>{selected.trigger === 'manual' ? '手动触发' : '定时触发'}</strong>
              <span>{selected.completed}/{selected.total} 个来源</span><time>{date(selected.finishedAt)}</time>
              {selected.startedAt && selected.finishedAt && <span>{Math.round((Date.parse(selected.finishedAt) - Date.parse(selected.startedAt)) / 1000)} 秒</span>}
              {selected.errorCode && <span>{reasonLabels[selected.errorCode] ?? selected.errorCode}</span>}
            </li>
            {refresh?.lastCompleted && refresh.lastCompleted.id !== last?.id && <li><strong>上次实际执行</strong>
              <time>{date(refresh.lastCompleted.finishedAt)}</time><span>{jobLabels[refresh.lastCompleted.status]}</span></li>}
            <li><strong>上次全部成功</strong><time>{date(refresh?.lastAllSucceededAt)}</time></li>
          </ul>
        </> : <OverviewEmpty data={overview === undefined ? undefined : refresh ?? null} title="尚未执行" />}
      </OverviewCard>
      <OverviewCard title="历史任务" to={sourcesPath}>
        {jobs.length ? <ul className="overview-list">{visibleJobs.map(job => <li key={job.id}>
          <time>{date(job.finishedAt)}</time><StatusBadge tone={jobTone(job.status)}>{jobLabels[job.status]}</StatusBadge>
          <Button variant="secondary" type="button" aria-pressed={job.id === selected?.id}
            onClick={() => setSelectedId(job.id)}>查看结果</Button>
        </li>)}</ul> : <OverviewEmpty data={history} title="暂无已结束的任务" />}
        {pageCount > 1 && <Pagination compact page={page} pageCount={pageCount} onPageChange={setHistoryPage} />}
      </OverviewCard>
    </div>
    <div className="overview-grid">
      <RefreshDetails key={selected?.id ?? 'empty'} jobId={selected?.id} revision={revision} />
    </div>
  </>
}
