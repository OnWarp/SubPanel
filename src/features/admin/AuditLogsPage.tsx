import { ListPage } from '../../ui/patterns/ListPage'
import { useEffect, useId, useRef, useState } from 'react'
import { api, peekApi } from '../../app/api'
import { adminDomains } from '../../app/navigation'
import { DateTimeInput, Input } from '../../ui/Controls'
import { DataTable } from '../../ui/DataTable'
import { FilterBar } from '../../ui/FilterBar'
import { ErrorState } from '../../ui/ErrorState'
import { useContractToast } from '../layout-feedback/toast-contract-c1'
import './audit-logs.css'
import { SettingsTabs } from '../../ui/SectionTabs'

type Log = {
  id: string
  actor_user_id: string
  action: string
  target_type: string
  target_id: string | null
  created_at: string
  detail: string
}

type AuditResult = { logs: Log[]; pagination: { pageCount: number; total: number } }
const initialPath = '/api/admin/audit-logs?page=1&pageSize=20&action=&actor='

export function AuditLogsPage() {
  const [result, setResult] = useState(() => {
    const data = peekApi<AuditResult>(initialPath)
    return data ? { data, page: 1 } : undefined
  })
  const hasData = useRef(!!result)
  const [page, setPage] = useState(1)
  const [action, setAction] = useState('')
  const [actor, setActor] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [error, setError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const toast = useContractToast()
  const rangeErrorId = useId()
  const invalidRange = !!from && !!to && new Date(from) > new Date(to)

  useEffect(() => {
    if (invalidRange) return
    const controller = new AbortController()
    setError(false)
    const query = new URLSearchParams({
      page: String(page), pageSize: '20', action, actor,
      ...(from ? { from: new Date(from).toISOString() } : {}),
      ...(to ? { to: new Date(to).toISOString() } : {}),
    })
    void api<AuditResult>(`/api/admin/audit-logs?${query}`, { signal: controller.signal }).then(data => {
      if (controller.signal.aborted) return
      hasData.current = true
      setResult({ data, page })
    }).catch(() => {
      if (controller.signal.aborted) return
      if (hasData.current) toast.notifyError('无法加载日志')
      else setError(true)
    })
    return () => controller.abort()
  }, [page, action, actor, from, to, attempt, toast, invalidRange])

  const pagination = result?.data.pagination
  const settingsNav = adminDomains.find((domain) => domain.to === '/system/registration')?.section
  return (
    <ListPage title="审计日志" className="system-settings-page" navigation={settingsNav && <SettingsTabs {...settingsNav} />}>
      <FilterBar className="audit-filters" moreActive={Boolean(from || to)}
        onReset={action || actor || from || to ? () => { setAction(''); setActor(''); setFrom(''); setTo(''); setPage(1) } : undefined}
        more={<>
          <label className="filter-field"><span>开始时间</span><DateTimeInput value={from} onChange={(event) => { setFrom(event.target.value); setPage(1) }} /></label>
          <label className="filter-field"><span>结束时间</span><DateTimeInput value={to}
            aria-invalid={invalidRange || undefined} aria-describedby={rangeErrorId}
            onChange={(event) => { setTo(event.target.value); setPage(1) }} />
            <small className="audit-range-error" id={rangeErrorId} aria-live="polite">{invalidRange && '结束时间须晚于或等于开始时间'}</small>
          </label>
        </>}>
        <label className="filter-field"><span>操作</span><Input value={action} onChange={(event) => { setAction(event.target.value); setPage(1) }} /></label>
        <label className="filter-field"><span>管理员 ID</span><Input value={actor} onChange={(event) => { setActor(event.target.value); setPage(1) }} /></label>
      </FilterBar>
      <div className="audit-log-slot">
      {error ? <ErrorState message="无法加载日志" onRetry={() => setAttempt(value => value + 1)} /> :
      <DataTable rows={result?.data.logs ?? []} rowKey={(log) => log.id} empty="暂无审计日志"
        loadingLabel={result ? undefined : '加载审计日志'} summary={pagination && `共 ${pagination.total} 条`}
        pagination={result && pagination ? { compact: true, page: result.page, pageCount: pagination.pageCount, onPageChange: next => { setPage(next); setAttempt(value => value + 1) } } : undefined} columns={[
        { key: 'action', header: '操作', render: (log) => <strong className="ops-main"><span><span className="sp-timeline-marker" data-kind="edit" aria-hidden="true" />{log.action}</span><span className="ops-meta">{log.created_at}</span></strong> },
        { key: 'actor_user_id', header: '管理员', render: log => <code translate="no">{log.actor_user_id}</code> },
        { key: 'target_type', header: '目标', render: (log) => <>{log.target_type} / <code translate="no">{log.target_id}</code></> },
        { key: 'detail', header: '详情' },
      ]} />}
      </div>
    </ListPage>
  )
}
