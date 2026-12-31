import { PlanMembers } from './PlanMembers'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, jsonBody } from '../../app/api'
import { pageCountOf, type PageMeta } from '../../../shared/pagination'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { CopyButton } from '../../ui/CopyButton'
import { DataTable, type DataTableColumn } from '../../ui/DataTable'
import { Checkbox, DateTimeInput, FormSelect } from '../../ui/Controls'
import { Dialog } from '../../ui/Dialog'
import { ErrorState } from '../../ui/ErrorState'
import { FilterBar } from '../../ui/FilterBar'
import { FormField } from '../../ui/FormField'
import { RowActions } from '../../ui/RowActions'
import { SearchInput } from '../../ui/SearchInput'
import { StatusBadge } from '../../ui/StatusBadge'
import { useToast } from '../../ui/Toast'
import {
  DAY_SECONDS, errorText, formatInstant, instanceStatus, instanceStatusLabel, sourceLabel,
  type AggregateSubscription, type InstanceStatus, type PlanInstance,
} from './model'

type LinkResult = { token: string; subscriptionUrl: string }
type ExpiryDraft = { instance: PlanInstance; permanent: boolean; local: string }
type BatchRevokeTask = {
  taskId: string
  state: 'queued' | 'running' | 'completed' | 'cancelled'
  counts: { queued: number; success: number; failed: number; cancelled: number }
}
const batchStateLabels: Record<BatchRevokeTask['state'], string> = {
  queued: '排队中', running: '进行中', completed: '已完成', cancelled: '已取消',
}
const PAGE_SIZE = 50

const instanceStatusOptions: Array<{ value: InstanceStatus; label: string }> = [
  { value: 'pending', label: '未生效' },
  { value: 'active', label: '有效' },
  { value: 'paused', label: '已暂停' },
  { value: 'expired', label: '已过期' },
  { value: 'revoked', label: '已撤销' },
  { value: 'plan_disabled', label: '套餐停用' },
]

function tone(status: InstanceStatus) {
  if (status === 'active') return 'success' as const
  if (status === 'pending') return 'info' as const
  if (status === 'paused' || status === 'plan_disabled') return 'warning' as const
  if (status === 'expired') return 'danger' as const
  return 'muted' as const
}

function localInput(value: number | null) {
  if (value === null) return ''
  const date = new Date(value)
  const pad = (part: number) => String(part).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function UserPlansPanel({ userId, assignRevision }: { userId: string; assignRevision: number }) {
  const toast = useToast()
  const [aggregate, setAggregate] = useState<AggregateSubscription | null>(null)
  const [instances, setInstances] = useState<PlanInstance[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [query, setQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | InstanceStatus>('all')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [revision, setRevision] = useState(0)
  const [memberInstance, setMemberInstance] = useState<PlanInstance | null>(null)
  const [link, setLink] = useState<LinkResult | null>(null)
  const [renewing, setRenewing] = useState<PlanInstance | null>(null)
  const [renewDays, setRenewDays] = useState('30')
  const [expiry, setExpiry] = useState<ExpiryDraft | null>(null)
  const [confirm, setConfirm] = useState<{ kind: 'pause' | 'revoke' | 'reset' | 'reset-aggregate'; instance?: PlanInstance } | null>(null)
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [batchConfirm, setBatchConfirm] = useState(false)
  const [batchTask, setBatchTask] = useState<BatchRevokeTask | null>(null)
  const [batchTick, setBatchTick] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String((page - 1) * PAGE_SIZE) })
      if (query.trim()) params.set('search', query.trim())
      if (statusFilter !== 'all') params.set('status', statusFilter)
      if (!aggregate) setLoading(true)
      void api<{ aggregate: AggregateSubscription; instances: PlanInstance[] } & PageMeta>(`/api/admin/users/${encodeURIComponent(userId)}/plans?${params}`, { signal: controller.signal })
        .then((result) => {
          if (controller.signal.aborted) return
          setAggregate(result.aggregate)
          setInstances(result.instances)
          setTotal(result.total)
          setError('')
        })
        .catch((cause) => { if (!controller.signal.aborted) (aggregate ? toast.notifyError : setError)(errorText(cause, '加载套餐失败')) })
        .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    }, 200)
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [revision, assignRevision, userId, page, query, statusFilter])

  // Revoking under an active filter can empty the page: step back to the last page.
  useEffect(() => {
    const pageCount = pageCountOf(total, PAGE_SIZE)
    if (page > pageCount) setPage(pageCount)
  }, [total, page])

  const selectableInstances = instances.filter(row => instanceStatus(row) !== 'revoked')

  // Batch revoke tasks finish asynchronously: poll the task until it leaves the
  // queue. The tick keeps polling even when an unchanged response reuses the
  // cached object reference.
  useEffect(() => {
    if (!batchTask || (batchTask.state !== 'queued' && batchTask.state !== 'running')) return
    const timer = window.setTimeout(() => {
      void api<BatchRevokeTask>(`/api/admin/user-plans/batch-revoke/${encodeURIComponent(batchTask.taskId)}?limit=100`)
        .then((result) => {
          setBatchTask(result)
          if (result.state === 'completed' || result.state === 'cancelled') setRevision(value => value + 1)
        })
        .catch(() => { /* keep the last known state; the next poll retries */ })
        .finally(() => setBatchTick(value => value + 1))
    }, 2000)
    return () => window.clearTimeout(timer)
  }, [batchTask, batchTick])

  const startBatchRevoke = async () => {
    if (!selected.size) return
    if (selected.size > 100) {
      toast.notifyError('一次最多撤销 100 个实例')
      return
    }
    setBusy(true)
    try {
      const result = await api<{ taskId: string; state: 'queued'; count: number }>('/api/admin/user-plans/batch-revoke', {
        method: 'POST', body: jsonBody({ instanceIds: [...selected] }),
      })
      setSelected(new Set())
      setBatchConfirm(false)
      setBatchTask({ taskId: result.taskId, state: result.state, counts: { queued: result.count, success: 0, failed: 0, cancelled: 0 } })
      setRevision(value => value + 1)
    } catch (cause) {
      toast.notifyError(errorText(cause, '批量撤销失败'))
    } finally {
      setBusy(false)
    }
  }

  const cancelBatchRevoke = async () => {
    if (!batchTask) return
    setBusy(true)
    try {
      await api(`/api/admin/user-plans/batch-revoke/${encodeURIComponent(batchTask.taskId)}/cancel`, { method: 'POST', body: jsonBody({}) })
      setBatchTask(task => task ? { ...task, state: 'cancelled' } : task)
      setRevision(value => value + 1)
    } catch (cause) {
      toast.notifyError(errorText(cause, '取消批量撤销失败'))
    } finally {
      setBusy(false)
    }
  }

  const reload = () => setRevision((value) => value + 1)

  const reveal = async (path: string) => {
    setBusy(true)
    try {
      const result = await api<LinkResult>(path, { method: 'POST', body: jsonBody({}) })
      setLink(result)
      setConfirm(null)
      reload()
    } catch (cause) {
      toast.notifyError(errorText(cause, '获取链接失败'))
    } finally {
      setBusy(false)
    }
  }

  const mutate = async (instance: PlanInstance, path: string, body?: unknown, method = 'POST') => {
    setBusy(true)
    try {
      await api(`/api/admin/user-plans/${encodeURIComponent(instance.id)}${path}`, {
        method, body: body === undefined ? undefined : jsonBody(body),
      })
      toast.notify('已更新')
      setRenewing(null)
      setExpiry(null)
      setConfirm(null)
      reload()
    } catch (cause) {
      toast.notifyError(errorText(cause, '操作失败'))
    } finally {
      setBusy(false)
    }
  }

  const columns: Array<DataTableColumn<PlanInstance>> = [
    { key: 'select', header: <Checkbox aria-label="选择本页实例" checked={selectableInstances.length > 0 && selectableInstances.every(row => selected.has(row.id))}
      onChange={() => setSelected(current => {
        const next = new Set(current)
        if (selectableInstances.every(row => next.has(row.id))) selectableInstances.forEach(row => next.delete(row.id))
        else selectableInstances.forEach(row => next.add(row.id))
        return next
      })} />, width: '0.1%', render: row => {
      const current = instanceStatus(row)
      return <Checkbox aria-label={`选择 ${row.name}`} disabled={busy || current === 'revoked'} checked={selected.has(row.id)}
        onChange={() => setSelected(current => {
          const next = new Set(current)
          if (next.has(row.id)) next.delete(row.id)
          else next.add(row.id)
          return next
        })} />
    } },
    { key: 'name', header: '套餐', render: row => <div>
      <Link to={`/admin/plans/${encodeURIComponent(row.plan_id)}`}>{row.name}</Link>
      <div><small>{sourceLabel(row.source)} · {row.nodeCount} 个节点</small></div>
    </div> },
    { key: 'status', header: '生效状态', render: row => {
      const current = instanceStatus(row)
      return <div>
        <StatusBadge tone={tone(current)} size="sm">{instanceStatusLabel(current)}</StatusBadge>
        {row.activationStatus && <div>
          <small>{row.activationStatus === 'pending' ? '待激活' : row.activationStatus === 'activationExpired' ? '激活超时' : '已激活'} · {formatInstant(row.activatedAt ?? row.activationDeadline ?? null)}</small>
          {row.activation_redemption_id && <div><small>收据 {row.activation_redemption_id}</small></div>}
        </div>}
      </div>
    } },
    { key: 'window', header: '有效期', render: row => <div>开始 {formatInstant(row.starts_at)}<br />到期 {formatInstant(row.expires_at)}</div> },
  ]

  return (
    <div className="form-stack">
      {error ? <ErrorState message={error} onRetry={reload} /> : loading || !aggregate ? <p role="status">正在加载套餐</p> : <>
        <div className="content-toolbar-actions" aria-label="聚合订阅">
          <StatusBadge tone={aggregate.issued ? 'success' : 'muted'} size="sm">{aggregate.issued ? '已签发' : '未签发'}</StatusBadge>
          <span>节点 {aggregate.nodeCount}</span>
          <span className="del-link-text">{aggregate.subscriptionUrl ?? '未配置订阅域名'}</span>
          <RowActions label="聚合订阅操作" actions={[
            { label: '复制链接', disabled: busy, onClick: () => void reveal(`/api/admin/users/${encodeURIComponent(userId)}/aggregate-subscription-link`) },
            { label: '重置链接', disabled: busy, onClick: () => setConfirm({ kind: 'reset-aggregate' }) },
          ]} />
        </div>
        <FilterBar className="user-plans-filter" onReset={query || statusFilter !== 'all' ? () => { setQuery(''); setStatusFilter('all'); setPage(1) } : undefined}>
          <SearchInput label="搜索套餐" placeholder="搜索套餐" value={query} onChange={(value) => { setQuery(value); setPage(1) }} />
          <label className="filter-field">
            <span>状态</span>
            <FormSelect aria-label="实例状态" value={statusFilter} onChange={(event) => { setStatusFilter(event.currentTarget.value as typeof statusFilter); setPage(1) }}>
              <option value="all">全部状态</option>
              {instanceStatusOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </FormSelect>
          </label>
        </FilterBar>
        <div className="content-toolbar-actions" aria-label="批量操作">
          <span>已选 {selected.size} 个</span>
          <button className="button danger" type="button" disabled={busy || !selectableInstances.length || !selected.size} onClick={() => setBatchConfirm(true)}>批量撤销</button>
        </div>
        <DataTable
          className="user-plan-table"
          columns={columns}
          rows={instances}
          rowKey={(row) => row.id}
          empty="暂无套餐"
          summary={`共 ${total} 个实例`}
          pagination={{ compact: true, page, pageCount: pageCountOf(total, PAGE_SIZE), onPageChange: setPage }}
          rowActions={(row) => {
            const current = instanceStatus(row)
            return (
              <div className="content-toolbar-actions user-plan-row-actions">
                <RowActions label={`${row.name} 的操作`} actions={[
                  { label: '复制链接', disabled: busy || row.activationStatus === 'pending' || row.activationStatus === 'activationExpired', onClick: () => void reveal(`/api/admin/user-plans/${encodeURIComponent(row.id)}/subscription-link`) },
                  { label: '查看', accessibleLabel: `查看 ${row.name}`, onClick: () => setMemberInstance(row) },
                  { label: '续期', disabled: busy || row.expires_at === null || current === 'revoked', onClick: () => { setRenewing(row); setRenewDays('30') } },
                  current === 'paused'
                    ? { label: '恢复', disabled: busy, onClick: () => void mutate(row, '/resume') }
                    : { label: '暂停', disabled: busy || current === 'revoked', onClick: () => setConfirm({ kind: 'pause', instance: row }) },
                  { label: '改到期时间', disabled: busy || current === 'revoked', onClick: () => setExpiry({ instance: row, permanent: row.expires_at === null, local: localInput(row.expires_at) }) },
                  { label: '重置链接', disabled: busy || row.activationStatus === 'pending' || row.activationStatus === 'activationExpired', onClick: () => setConfirm({ kind: 'reset', instance: row }) },
                  { label: '撤销', danger: true, disabled: busy || current === 'revoked', onClick: () => setConfirm({ kind: 'revoke', instance: row }) },
                ]} />
              </div>
            )
          }}
        />
      </>}
      <Dialog open={memberInstance !== null} title="成员与审计" appearance="content" size="m" onClose={() => setMemberInstance(null)}>
        {memberInstance && <PlanMembers key={memberInstance.id} admin instanceId={memberInstance.id} />}
      </Dialog>
      <Dialog open={link !== null} title="订阅链接" appearance="content" size="m" onClose={() => setLink(null)} footer={(close) => <>
        {link && <CopyButton value={link.subscriptionUrl} label="复制链接" />}
        <button className="button primary" type="button" onClick={close}>完成</button>
      </>}>
        {link ? <div className="form-stack"><p>链接只在这里完整显示</p><p className="del-link-text">{link.subscriptionUrl}</p></div> : null}
      </Dialog>
      <Dialog open={renewing !== null} title="续期" appearance="content" size="s" busy={busy} onClose={() => { if (!busy) setRenewing(null) }} footer={(close) => <>
        <button className="button secondary" type="button" disabled={busy} onClick={close}>取消</button>
        <button className="button primary" type="button" disabled={busy} onClick={() => {
          const days = Number(renewDays)
          if (!renewing || !Number.isInteger(days) || days <= 0) { toast.notifyError('请填写大于 0 的天数'); return }
          void mutate(renewing, '/renew', { durationSeconds: days * DAY_SECONDS, version: renewing.version })
        }}>续期</button>
      </>}>
        <FormField label="天数" htmlFor="renew-days"><FormSelect id="renew-days" aria-label="续期天数" value={renewDays} onChange={event => setRenewDays(event.currentTarget.value)}>{[1, 3, 7, 14, 15, 30, 45, 60, 90, 180, 365, 730].map(n => <option key={n} value={n}>{n}</option>)}</FormSelect></FormField>
      </Dialog>
      <Dialog open={expiry !== null} title="改到期时间" appearance="content" size="s" busy={busy} onClose={() => { if (!busy) setExpiry(null) }} footer={(close) => <>
        <button className="button secondary" type="button" disabled={busy} onClick={close}>取消</button>
        <button className="button primary" type="button" disabled={busy} onClick={() => {
          if (!expiry) return
          const expiresAt = expiry.permanent ? null : new Date(expiry.local).getTime()
          if (!expiry.permanent && !Number.isFinite(expiresAt)) { toast.notifyError('请选择到期时间'); return }
          void mutate(expiry.instance, '', { version: expiry.instance.version, expiresAt }, 'PATCH')
        }}>保存</button>
      </>}>
        {expiry ? <div className="form-stack">
          <label className="choice-row"><input type="checkbox" checked={expiry.permanent} onChange={(event) => setExpiry({ ...expiry, permanent: event.currentTarget.checked })} />永久</label>
          {expiry.permanent ? null : <DateTimeInput aria-label="到期时间" value={expiry.local} onChange={(event) => setExpiry({ ...expiry, local: event.currentTarget.value })} />}
        </div> : null}
      </Dialog>
      <ConfirmDialog
        appearance="content"
        open={batchConfirm}
        danger
        busy={busy}
        title="批量撤销套餐"
        description={`将撤销选中的 ${selected.size} 个套餐实例，撤销后不能再恢复`}
        confirmLabel="批量撤销"
        onClose={() => { if (!busy) setBatchConfirm(false) }}
        onConfirm={() => void startBatchRevoke()}
      />
      <Dialog open={batchTask !== null} appearance="content" size="s" title="批量撤销" busy={busy} onClose={() => { if (!busy) setBatchTask(null) }} footer={(close) => batchTask && (batchTask.state === 'queued' || batchTask.state === 'running')
        ? <button className="button danger" type="button" disabled={busy} onClick={() => void cancelBatchRevoke()}>取消剩余撤销</button>
        : <button className="button primary" type="button" onClick={close}>知道了</button>}>
        {batchTask ? <div className="form-stack">
          <p><StatusBadge tone={batchTask.state === 'completed' ? 'success' : batchTask.state === 'cancelled' ? 'muted' : 'info'} size="sm">{batchStateLabels[batchTask.state]}</StatusBadge></p>
          <p>{`已撤销 ${batchTask.counts.success} 个`}
            {batchTask.counts.failed ? ` · 失败 ${batchTask.counts.failed} 个` : ''}
            {batchTask.counts.queued ? ` · 待处理 ${batchTask.counts.queued} 个` : ''}</p>
        </div> : null}
      </Dialog>
      <ConfirmDialog
        appearance="content"
        open={confirm !== null}
        danger={confirm?.kind !== 'reset-aggregate'}
        busy={busy}
        title={confirm?.kind === 'pause' ? '暂停套餐' : confirm?.kind === 'revoke' ? '撤销套餐' : '重置链接'}
        description={confirm?.kind === 'pause' ? `暂停后，套餐「${confirm.instance?.name}」（${confirm.instance?.id}）停止下发，恢复后可继续使用`
          : confirm?.kind === 'revoke' ? `撤销后，套餐「${confirm.instance?.name}」（${confirm.instance?.id}）停止下发，且不能恢复`
            : confirm?.kind === 'reset' ? `套餐「${confirm.instance?.name}」（${confirm.instance?.id}）的旧链接立即失效`
              : '该账号的聚合订阅旧链接立即失效'}
        confirmLabel={confirm?.kind === 'pause' ? '暂停' : confirm?.kind === 'revoke' ? '撤销' : '重置链接'}
        onClose={() => { if (!busy) setConfirm(null) }}
        onConfirm={() => {
          if (!confirm) return
          if (confirm.kind === 'pause' && confirm.instance) void mutate(confirm.instance, '/pause')
          else if (confirm.kind === 'revoke' && confirm.instance) void mutate(confirm.instance, '', undefined, 'DELETE')
          else if (confirm.kind === 'reset' && confirm.instance) void reveal(`/api/admin/user-plans/${encodeURIComponent(confirm.instance.id)}/reset-token`)
          else void reveal(`/api/admin/users/${encodeURIComponent(userId)}/reset-aggregate-token`)
        }}
      />
    </div>
  )
}
