import { ListPage } from '../../ui/patterns/ListPage'
import { useCallback, useEffect, useState } from 'react'
import { peekApi, watchApi } from '../../app/api'
import { adminDomains } from '../../app/navigation'
import { DateTimeInput, Input } from '../../ui/Controls'
import { DataTable } from '../../ui/DataTable'
import { FilterBar } from '../../ui/FilterBar'
import { ErrorState } from '../../ui/ErrorState'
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
  const [logs, setLogs] = useState<Log[]>(() => peekApi<AuditResult>(initialPath)?.logs ?? [])
  const [page, setPage] = useState(1)
  const [pagination, setPagination] = useState(() => peekApi<AuditResult>(initialPath)?.pagination ?? { pageCount: 1, total: 0 })
  const [action, setAction] = useState('')
  const [actor, setActor] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    setError('')
    try {
      const query = new URLSearchParams({
        page: String(page), pageSize: '20', action, actor,
        ...(from ? { from: new Date(from).toISOString() } : {}),
        ...(to ? { to: new Date(to).toISOString() } : {}),
      })
      await watchApi<AuditResult>(`/api/admin/audit-logs?${query}`, (result) => {
        setLogs(result.logs)
        setPagination(result.pagination)
      })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '加载失败')
    }
  }, [page, action, actor, from, to])

  useEffect(() => { void load() }, [load])

  const settingsNav = adminDomains.find((domain) => domain.to === '/system/registration')?.section
  return (
    <ListPage title="审计日志" className="system-settings-page" header={{ hideTitle: true }} navigation={settingsNav && <SettingsTabs {...settingsNav} />}>
      <FilterBar className="audit-filters" moreActive={Boolean(from || to)}
        onReset={action || actor || from || to ? () => { setAction(''); setActor(''); setFrom(''); setTo(''); setPage(1) } : undefined}
        more={<>
          <label className="filter-field"><span>开始时间</span><DateTimeInput value={from} onChange={(event) => { setFrom(event.target.value); setPage(1) }} /></label>
          <label className="filter-field"><span>结束时间</span><DateTimeInput value={to} onChange={(event) => { setTo(event.target.value); setPage(1) }} /></label>
        </>}>
        <label className="filter-field"><span>操作</span><Input value={action} onChange={(event) => { setAction(event.target.value); setPage(1) }} /></label>
        <label className="filter-field"><span>管理员 ID</span><Input value={actor} onChange={(event) => { setActor(event.target.value); setPage(1) }} /></label>
      </FilterBar>
      {error && <ErrorState message={error} onRetry={() => void load()} />}
      <DataTable rows={logs} rowKey={(log) => log.id} empty="暂无日志" summary={`共 ${pagination.total} 条`} pagination={{ compact: true, page, pageCount: pagination.pageCount, onPageChange: setPage }} columns={[
        { key: 'action', header: '操作', render: (log) => <strong className="ops-main"><span><span className="sp-timeline-marker" data-kind="edit" aria-hidden="true" />{log.action}</span><span className="ops-meta">{log.created_at}</span></strong> },
        { key: 'actor_user_id', header: '管理员', render: log => <code>{log.actor_user_id}</code> },
        { key: 'target_type', header: '目标', render: (log) => <>{log.target_type} / <code>{log.target_id}</code></> },
        { key: 'detail', header: '详情' },
      ]} />
    </ListPage>
  )
}
