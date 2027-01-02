import { RefreshCw } from 'lucide-react'
import type { AdminOverview, RefreshJob as Job } from '../../../shared/admin-overview'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, jsonBody, ApiClientError } from '../../app/api'
import { useToast } from '../../ui/Toast'
import { Button } from '../../ui/Button'
import { ListPage } from '../../ui/patterns/ListPage'
import { DistributionSummary } from './DistributionSummary'
import { RuntimeSummary } from './RuntimeSummary'
import { RefreshSummary, isActive, jobLabels, jobsPath } from './RefreshSummary'
import './overview.css'

const overviewPath = '/api/admin/overview'

export function DashboardPage() {
  const toast = useToast()
  const [readRevision, setReadRevision] = useState(0)
  const [unreadable, setUnreadable] = useState(false)
  const tracking = useRef<string | null>(null)
  const [overview, setOverview] = useState<AdminOverview | null>()
  const [current, setCurrent] = useState<Job | null>(null)
  const [loadError, setLoadError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [revision, setRevision] = useState(0)
  const [settledRevision, setSettledRevision] = useState(-1)
  const refreshing = settledRevision !== revision
  const [visible, setVisible] = useState(() => !document.hidden)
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
      if (data.availability === 'unavailable') throw new Error()
      setLoadError('')
      setOverview(data)
      // A late overview response must never interrupt a job already being polled.
      setCurrent(previous => previous && isActive(previous) ? previous : data.nodeRefresh.data?.current ?? null)
    }).catch(() => {
      if (controller.signal.aborted) return
      toast.notifyError('概览状态读取失败')
      setOverview(previous => previous ?? null)
      setLoadError('状态服务暂不可用')
    }).finally(() => {
      if (!controller.signal.aborted) setSettledRevision(revision)
    })
    return () => controller.abort()
  }, [revision, toast])

  const activeId = current && isActive(current) ? current.id : null
  const reread = useCallback((job: Job) => {
    setCurrent(job)
    setUnreadable(false)
    setReadRevision(n => n + 1)
  }, [])

  useEffect(() => () => {
    if (tracking.current) toast.dismiss(tracking.current)
    tracking.current = null
  }, [toast])

  useEffect(() => {
    if (!current) return
    const id = 'overview:' + current.id
    const fail = (message: string) => toast.fail(id, message, { retry: () => reread(current) })
    if (unreadable) {
      fail('无法读取拉取进度')
      return
    }
    if (!isActive(current)) {
      tracking.current = null
      const message = '拉取' + jobLabels[current.status] + ' · 成功 ' + current.succeeded + ' / 失败 ' + current.failed + ' / 跳过 ' + current.skipped
      if (current.status !== 'success' && current.status !== 'empty') fail(message)
      else toast.succeed(id, message)
      return
    }
    const message = '拉取中 ' + current.completed + '/' + current.total
    if (tracking.current !== id) {
      tracking.current = id
      toast.start(id, message)
    } else toast.update(id, message)
  }, [current, unreadable, toast, reread])

  useEffect(() => {
    // Retry always reads the existing job, even after a terminal failure.
    if (!visible || unreadable || !current || (!isActive(current) && !readRevision)) return
    const controller = new AbortController()
    const timer = window.setTimeout(async () => {
      try {
        const { job } = await api<{ job: Job }>(jobsPath + '/' + current.id, { signal: controller.signal })
        if (controller.signal.aborted) return
        setReadRevision(0)
        setCurrent(job)
        if (!isActive(job)) setRevision(n => n + 1)
      } catch {
        if (!controller.signal.aborted) setUnreadable(true)
      }
    }, readRevision ? 0 : 1500)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [current, visible, unreadable, readRevision])

  async function start() {
    if (submitting || activeId || !overview || loadError) return
    setSubmitting(true)
    setUnreadable(false)
    requestId.current ??= crypto.randomUUID()
    const submission = 'overview-submit:' + requestId.current
    toast.start(submission, '正在提交节点拉取')
    try {
      const { job } = await api<{ job: Job }>(jobsPath, { method: 'POST', body: jsonBody({ requestId: requestId.current }) })
      requestId.current = null
      setCurrent(job)
      if (!isActive(job)) setRevision(n => n + 1)
    } catch (cause) {
      toast.notifyError(cause instanceof ApiClientError && cause.status < 500 && cause.status > 0
        ? cause.message : '暂时无法启动拉取，请重试')
    } finally {
      toast.dismiss(submission)
      setSubmitting(false)
    }
  }

  return <ListPage title="运营概览" className="overview-page" header={{ actions: <>
    <Button variant="primary" type="button" disabled={submitting || !!activeId || !overview || !!loadError}
      onClick={() => void start()}>立即拉取节点</Button>
    <Button variant="secondary" type="button" aria-label="刷新概览" disabled={refreshing} onClick={() => setRevision(n => n + 1)}>
      <RefreshCw size={15} aria-hidden="true" />刷新
    </Button>
  </> }}>
    <div className="admin-overview" aria-busy={refreshing}>
      <DistributionSummary overview={overview} revision={revision} />
      <RuntimeSummary overview={overview} revision={revision} />
      <RefreshSummary overview={overview} revision={revision} />
    </div>
  </ListPage>
}
