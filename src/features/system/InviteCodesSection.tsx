import { Dialog } from '../../ui/Dialog'
import { Checkbox, Input, DateTimeInput, FormSelect } from '../../ui/Controls'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { errorMessage, api, jsonBody } from '../../app/api'
import { Trash2 } from 'lucide-react'
import { BatchToolbar } from '../../ui/BatchToolbar'
import { Button } from '../../ui/Button'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { CopyButton } from '../../ui/CopyButton'
import { DataTable, type DataTableColumn } from '../../ui/DataTable'
import { ErrorState } from '../../ui/ErrorState'
import { FilterBar } from '../../ui/FilterBar'
import { SearchInput } from '../../ui/SearchInput'
import { RowActions } from '../../ui/RowActions'
import { RelativeTime } from '../admin-resources/RelativeTime'
import { FilterChip } from '../../ui/FilterChip'
import { FormField } from '../../ui/FormField'
import { Section } from '../../ui/Section'
import { StatusBadge } from '../../ui/StatusBadge'
import { useToast } from '../../ui/Toast'
import { formatDate } from '../catalog/catalog-utils'

type InviteCodeItem = {
  id: string
  prefix: string
  type: 'multi' | 'single'
  maxUses: number | null
  usedCount: number
  remaining: number | null
  expiresAt: string | null
  disabled: boolean
  createdAt: string
}

type CreatedInviteCode = {
  link: string
  id: string
  code: string
  prefix: string
  type: 'multi' | 'single'
  maxUses: number | null
  expiresAt: string | null
  createdAt: string
}


function inviteStatus(item: InviteCodeItem): { tone: 'success' | 'warning' | 'muted'; label: string } {
  if (item.disabled) return { tone: 'muted', label: '已停用' }
  if (item.expiresAt && Date.parse(item.expiresAt) <= Date.now()) return { tone: 'muted', label: '已过期' }
  if (item.remaining === 0) return { tone: 'warning', label: '已用完' }
  return { tone: 'success', label: '可使用' }
}

export function InviteCodesSection() {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('all')
  const [items, setItems] = useState<InviteCodeItem[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(false)
  const [createError, setCreateError] = useState('')
  const [kind, setKind] = useState<'multi' | 'batch'>('multi')
  const [maxUses, setMaxUses] = useState('')
  const [count, setCount] = useState('10')
  const [expiresAt, setExpiresAt] = useState('')
  const [created, setCreated] = useState<CreatedInviteCode[] | null>(null)
  const [pendingDelete, setPendingDelete] = useState<InviteCodeItem | null>(null)
  const [pendingDisable, setPendingDisable] = useState<InviteCodeItem[] | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const toast = useToast()

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError('')
    try {
      const result = await api<{ invitations: InviteCodeItem[] }>('/api/admin/invitations')
      setItems(result.invitations)
      setSelected((current) => new Set([...current].filter((id) => result.invitations.some((item) => item.id === id && !item.disabled))))
    } catch (cause) {
      setLoadError(errorMessage(cause, '加载邀请码失败'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load().catch(() => undefined) }, [load])

  const create = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy) return
    const body: { type: 'multi' | 'batch'; maxUses?: number | null; count?: number; expiresAt: string | null } = {
      type: kind,
      expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null,
    }
    if (kind === 'multi') {
      const parsed = Number.parseInt(maxUses, 10)
      body.maxUses = maxUses.trim() === '' || Number.isNaN(parsed) ? null : parsed
    } else {
      const parsed = Number.parseInt(count, 10)
      body.count = Number.isNaN(parsed) ? 1 : Math.min(Math.max(parsed, 1), 200)
    }
    setBusy(true)
    try {
      const result = await api<{ invitations: CreatedInviteCode[] }>('/api/admin/invitations', {
        method: 'POST',
        body: jsonBody(body),
      })
      setCreated(result.invitations)
      toast.notify(kind === 'multi' ? '邀请码已生成' : `已生成 ${result.invitations.length} 个`)
      await load()
    } catch (cause) {
      (cause instanceof Error && /数量|次数|过期时间/.test(cause.message) ? setCreateError : toast.notifyError)(errorMessage(cause, '生成邀请码失败'))
    } finally {
      setBusy(false)
    }
  }

  const disable = async () => {
    if (!pendingDisable || busy) return
    setBusy(true)
    const failed = new Set<string>()
    const taskId = crypto.randomUUID()
    const initial = `正在停用 0/${pendingDisable.length}`
    if (toast.start) toast.start(taskId, initial)
    else toast.notify(initial)
    let failure = ''
    try {
      for (const [index, item] of pendingDisable.entries()) {
        toast.update?.(taskId, `正在处理 ${index + 1}/${pendingDisable.length}`)
        try { await api(`/api/admin/invitations/${item.id}`, { method: 'DELETE' }) }
        catch (cause) { failed.add(item.id); failure ||= errorMessage(cause, '停用邀请码失败') }
      }
      setSelected(failed)
      setPendingDisable(null)
      const message = failure ? `${failed.size} 项未完成：${failure}` : '已停用'
      if (failure) {
        if (toast.fail) toast.fail(taskId, message)
        else toast.notifyError(message)
      } else if (toast.succeed) toast.succeed(taskId, message)
      else toast.notify(message)
      await load()
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    if (!pendingDelete || busy) return
    setBusy(true)
    try {
      await api(`/api/admin/invitations/${pendingDelete.id}/delete`, { method: 'POST', body: '{}' })
      setPendingDelete(null)
      toast.notify('邀请码已删除')
      await load()
    } catch (cause) {
      toast.notifyError(errorMessage(cause, '无法删除邀请码'))
    } finally {
      setBusy(false)
    }
  }

  const needle = query.trim().toLocaleLowerCase()
  const results = items.filter(item => item.prefix.toLocaleLowerCase().includes(needle)
    && (filter === 'all' || item.disabled === (filter === 'disabled')))
  const selectable = results.filter((item) => !item.disabled)
  const allSelected = selectable.length > 0 && selectable.every((item) => selected.has(item.id))
  const columns: Array<DataTableColumn<InviteCodeItem>> = [
    {
      key: 'select',
      header: (
        <Checkbox
          type="checkbox"
          aria-label="选择全部邀请码"
          checked={allSelected}
          disabled={busy || selectable.length === 0}
          onChange={() => setSelected(allSelected ? new Set() : new Set(selectable.map((item) => item.id)))}
        />
      ),
      label: '选择',
      width: 52,
      render: (item) => (
        <Checkbox
          type="checkbox"
          aria-label={`选择邀请码 ${item.prefix}`}
          checked={selected.has(item.id)}
          disabled={busy || item.disabled}
          onChange={() => setSelected((current) => {
            const next = new Set(current)
            if (next.has(item.id)) next.delete(item.id)
            else next.add(item.id)
            return next
          })}
        />
      ),
    },
    { key: 'prefix', header: '邀请码', render: (item) => <span className="sys-invite-code">{item.prefix}…</span> },
    { key: 'type', header: '类型', render: (item) => item.type === 'multi' ? '多次使用' : '单次使用' },
    {
      key: 'usage',
      header: '使用',
      render: (item) => item.maxUses === null ? `已用 ${item.usedCount} 次（不限次数）` : `已用 ${item.usedCount} / ${item.maxUses} 次`,
    },
    { key: 'expires', header: '到期', render: (item) => item.expiresAt ? `${formatDate(item.expiresAt)} 过期` : '不过期' },
    { key: 'created', header: '创建时间', render: (item) => <RelativeTime value={item.createdAt} /> },
    {
      key: 'status',
      header: '状态',
      render: (item) => {
        const status = inviteStatus(item)
        return <StatusBadge tone={status.tone} size="sm">{status.label}</StatusBadge>
      },
    },
    {
      key: 'actions',
      header: '操作',
      align: 'right',
      render: (item) => item.disabled && item.usedCount > 0 ? null
        : <RowActions label={`邀请码 ${item.prefix} 的操作`} actions={[
          item.disabled ? { label: '删除', danger: true, disabled: busy, onClick: () => setPendingDelete(item) }
            : { label: '停用', disabled: busy, onClick: () => setPendingDisable([item]) },
        ]} />,
    },
  ]

  return (
    <Section title="注册邀请码">
      <FilterBar actions={<Button variant="primary" disabled={busy || loading || !!loadError} onClick={() => {
          setCreated(null)
          setCreateError('')
          setKind('multi')
          setMaxUses('')
          setCount('10')
          setExpiresAt('')
          setOpen(true)
        }}>创建邀请码</Button>}>
        <SearchInput label="搜索邀请码" placeholder="搜索邀请码" value={query} onChange={value => {
          setQuery(value)
          setSelected(new Set())
        }} />
        <label className="filter-field">
          <span>停用状态</span>
          <FormSelect value={filter} onChange={event => {
            setFilter(event.currentTarget.value)
            setSelected(new Set())
          }}>
            <option value="all">全部</option>
            <option value="enabled">未停用</option>
            <option value="disabled">已停用</option>
          </FormSelect>
        </label>
      </FilterBar>
      {loadError ? <ErrorState message={loadError} onRetry={() => { load().catch(() => undefined) }} /> : (
        <>
          {selected.size > 0 && <div style={{ position: 'relative', height: 0, zIndex: 5 }}><div style={{ position: 'absolute', right: 0, maxWidth: '100%', background: 'var(--color-surface-sunken)' }}><BatchToolbar selectedCount={selected.size} totalCount={selectable.length}
            onSelectAll={() => setSelected(new Set(selectable.map((item) => item.id)))}
            onClear={() => setSelected(new Set())}
            actions={[{ key: 'disable', label: '停用', icon: Trash2, tone: 'danger', onClick: () => setPendingDisable(items.filter((item) => selected.has(item.id))) }]}
            busy={busy} /></div></div>}
          {!loading && selectable.length > 0 ? (
            <div className="usr-select-all-narrow">
              <Checkbox
                type="checkbox"
                aria-label="选择全部邀请码"
                checked={allSelected}
                disabled={busy}
                onChange={() => setSelected(allSelected ? new Set() : new Set(selectable.map((item) => item.id)))}
              />
              <span>全选</span>
            </div>
          ) : null}
          <DataTable
            className="usr-table"
            columns={columns}
            rows={loading ? [] : results}
            rowKey={(item) => item.id}
            empty={needle || filter !== "all" ? "暂无匹配邀请码" : "暂无邀请码"}
            loadingLabel={loading ? '正在加载邀请码' : undefined}
            summary={loading ? undefined : `共 ${results.length} 个`}
          />
        </>
      )}
      <Dialog open={open} title={created ? '邀请码已生成' : '创建邀请码'} size="m" appearance="content" busy={busy} focusStep={created ? 'result' : 'form'}
        dirty={!created && (kind !== 'multi' || maxUses !== '' || count !== '10' || expiresAt !== '')}
        sensitive={created !== null} onClose={() => { setOpen(false); setCreated(null) }}
        footer={(cancel) => created ? <button className="button primary" type="button" data-dialog-initial-focus onClick={cancel}>完成</button> : <>
          <button className="button secondary" type="button" disabled={busy} onClick={cancel}>取消</button>
          <button className="button primary" form="invite-editor" type="submit" disabled={busy}>生成邀请码</button>
        </>}>
          {created ? (
            <div className="sys-invite-created">
              <p className="sys-hint">新邀请码明文只显示这一次，请立即保存</p>
              <ul className="sys-domain-list">
                {created.map((entry) => (
                  <li key={entry.id} className="sys-domain-item">
                    <span className="sys-invite-code">{entry.code}</span>
                    <CopyButton value={entry.code} />
                    <CopyButton label="复制链接" value={entry.link} />
                  </li>
                ))}
              </ul>
              {created.length > 1 ? (
                <div className="sys-actions">
                  <CopyButton variant="secondary" label="复制全部" value={created.map((entry) => entry.code).join('\n')} />
                </div>
              ) : null}
            </div>
          ) : <form id="invite-editor" className="form-stack" onSubmit={create}>
            <div role="group" aria-label="邀请码类型">
              <FilterChip active={kind === 'multi'} onClick={() => setKind('multi')}>多次使用</FilterChip>
              <FilterChip active={kind === 'batch'} onClick={() => setKind('batch')}>批量单次</FilterChip>
            </div>
            <div className="sys-invite-fields">
              {kind === 'multi' ? (
                <FormField label="可用次数（留空不限）" htmlFor="sys-invite-max-uses">
                  <Input
                    id="sys-invite-max-uses"
                    type="number"
                    min={1}
                    max={100000}
                    step={1}
                    inputMode="numeric"
                    aria-describedby="invite-error" aria-invalid={createError.includes('次数')} value={maxUses}
                    disabled={busy}
                    onChange={(event) => setMaxUses(event.currentTarget.value)}
                  />
                </FormField>
              ) : (
                <FormField label="生成数量" htmlFor="sys-invite-count">
                  <Input
                    id="sys-invite-count"
                    type="number"
                    min={1}
                    max={200}
                    step={1}
                    inputMode="numeric"
                    aria-describedby="invite-error" aria-invalid={createError.includes('数量')} value={count}
                    disabled={busy}
                    onChange={(event) => setCount(event.currentTarget.value)}
                  />
                </FormField>
              )}
              <FormField label="过期时间（可空）" htmlFor="sys-invite-expires">
                <DateTimeInput
                  id="sys-invite-expires"
                  type="datetime-local"
                  aria-describedby="invite-error" aria-invalid={createError.includes('过期时间')} value={expiresAt}
                  disabled={busy}
                  onChange={(event) => setExpiresAt(event.currentTarget.value)}
                />
              </FormField>
            </div>
            <div id="invite-error" style={{height: '2lh', overflow: 'auto'}} role={createError ? 'alert' : undefined}>{createError}</div>
          </form>}
      </Dialog>
      <ConfirmDialog
        open={pendingDelete !== null}
        title="删除邀请码"
        description="删除后邀请码无法恢复，已使用的邀请码保留消费记录"
        confirmLabel="删除"
        danger
        busy={busy}
        appearance="content"
        onClose={() => setPendingDelete(null)}
        onConfirm={() => { remove().catch(() => undefined) }}
      />
      <ConfirmDialog
        open={pendingDisable !== null}
        title="停用邀请码"
        description={`将停用 ${pendingDisable?.length ?? 0} 个邀请码，已注册的用户不受影响`}
        confirmLabel="停用"
        danger
        busy={busy}
        appearance="content"
        onClose={() => setPendingDisable(null)}
        onConfirm={() => { disable().catch(() => undefined) }}
      />
    </Section>
  )
}
