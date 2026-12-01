import { PageContainer } from '../../ui/PageContainer'
import { AdminModuleTabs } from '../admin-resources/AdminModuleTabs'
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import { api, jsonBody } from '../../app/api'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { DateTimeInput, FormSelect, FormStack, Input, Textarea } from '../../ui/Controls'
import { CopyButton } from '../../ui/CopyButton'
import { DataTable, type DataTableColumn } from '../../ui/DataTable'
import { Dialog } from '../../ui/Dialog'
import { DetailList } from '../../ui/DetailList'
import { ErrorState } from '../../ui/ErrorState'
import { SearchInput } from '../../ui/SearchInput'
import { FilterBar } from '../../ui/FilterBar'
import { FormField } from '../../ui/FormField'
import { LoadingState } from '../../ui/LoadingState'
import { DetailTabs, SectionTabs } from '../../ui/SectionTabs'
import { PageHeader } from '../../ui/PageHeader'
import { StatusBadge } from '../../ui/StatusBadge'
import { StatusMessage } from '../../ui/StatusMessage'
import { distinguishTemplateName, durationLabel, entitlementTemplatesPath, nodePolicyLabel, quotaLabel, termLabel, type EntitlementConfig, type EntitlementTemplate, type EntitlementVersion } from '../delivery/entitlement-types'
import { batchesPath, errorText, recordsPath, useRedemptionPage, type RedemptionRecord } from './api'

type Batch = {
  id: string; name: string; templateName: string; templateVersion: number; quantity: number; usedCount: number
  maxUses: number; remaining: number; redeemDeadline: number; status: 'active' | 'disabled' | 'expired'
  durationValue?: number | null; durationUnit?: EntitlementConfig['duration']['unit'] | null
  createdBy: string; createdAt: string; note: string
}
type Code = { id: string; tail: string; usedCount: number; maxUses: number; revoked: number }
type AdminRecord = RedemptionRecord & { userId: string; tail: string; batchName: string }
type Audit = { id: string; actor: string; action: string; createdAt: string; detail: string }
type Release = { id: string; codes: string[] }
type Pending = { title: string; description: string; path: string }

const batchStatuses = { active: '启用', disabled: '已停用', expired: '已截止' }
const auditActions: Record<string, string> = {
  'redemption.batch.create': '生成批次', 'redemption.batch.release': '发放完整码',
  'redemption.batch.disable': '停用批次', 'redemption.code.revoke': '作废单码', 'redemption.confirm': '确认兑换',
}

function date(value: string | number) { return new Date(value).toLocaleString() }

function batchDurationLabel(batch: Batch) {
  return batch.durationValue != null && batch.durationUnit
    ? durationLabel({ value: batch.durationValue, unit: batch.durationUnit })
    : '未记录'
}

function BatchEditor({ onClose, onRelease }: { onClose: () => void; onRelease: (result: Release) => void }) {
  const [release, setRelease] = useState<Release>()
  const [resultFeedback, setResultFeedback] = useState('')
  const resultIntro = useRef<HTMLParagraphElement>(null)
  useLayoutEffect(() => {
    if (release) resultIntro.current?.focus({ preventScroll: true })
  }, [release])

  function download(result: Release) {
    const blob = new Blob([`code\r\n${result.codes.join('\r\n')}\r\n`], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `redemption-${result.id}.csv`
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    setResultFeedback('已发起 CSV 下载')
  }

  const copyError = () => setResultFeedback('复制失败，请手动选择兑换码')
  const [templates, setTemplates] = useState<EntitlementTemplate[]>()
  const [templateId, setTemplateId] = useState('')
  const [selection, setSelection] = useState<{ templateId: string; versions: EntitlementVersion[] }>()
  const [versionId, setVersionId] = useState('')
  const [name, setName] = useState('')
  const [note, setNote] = useState('')
  const [quantity, setQuantity] = useState('1')
  const [uses, setUses] = useState('1')
  const [deadline, setDeadline] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [requestKey] = useState(() => crypto.randomUUID())
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    const abort = new AbortController()
    void api<{ templates: EntitlementTemplate[] }>(`${entitlementTemplatesPath}?status=enabled`, { signal: abort.signal })
      .then((result) => { if (!abort.signal.aborted) setTemplates(result.templates.filter((item) => item.allowRedemption)) })
      .catch((cause) => { if (!abort.signal.aborted) setError(errorText(cause)) })
    return () => abort.abort()
  }, [retry])

  useEffect(() => {
    if (!templateId) return
    const abort = new AbortController()
    void api<{ versions: EntitlementVersion[] }>(`${entitlementTemplatesPath}/${templateId}/versions`, { signal: abort.signal })
      .then((result) => {
        if (abort.signal.aborted) return
        setSelection({ templateId, versions: result.versions })
        setVersionId(result.versions[0]?.id ?? '')
      })
      .catch((cause) => { if (!abort.signal.aborted) setError(errorText(cause)) })
    return () => abort.abort()
  }, [templateId, retry])

  const versions = selection?.templateId === templateId ? selection.versions : []
  const config = versions.find((item) => item.id === versionId)?.config

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || !config) return
    setBusy(true)
    setError('')
    try {
      const result = await api<Release>(batchesPath, { method: 'POST', body: jsonBody({
        name, note, templateVersionId: versionId, quantity: Number(quantity), maxUses: Number(uses),
        redeemDeadline: Date.parse(deadline), idempotencyKey: requestKey,
      }) })
      setRelease(result)
      onRelease(result)
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setBusy(false)
    }
  }

  return <Dialog appearance="content" open title={release ? '兑换码已生成' : '生成兑换码'} size={release ? 'm' : 'l'} busy={busy}
    dirty={!!(release || name || note || deadline || templateId || quantity !== '1' || uses !== '1')}
    sensitive={!!release}
    discardCopy={release ? { message: '关闭后仅显示尾码，请确认已保存完整码', stay: '返回结果', confirm: '确认关闭' } : undefined}
    onClose={() => { setRelease(undefined); onClose() }}
    footer={(requestClose) => release ? <>
      {release.codes.length > 1 && <CopyButton value={release.codes.join('\n')} label="复制全部" variant="secondary" onError={copyError} onCopied={() => setResultFeedback('已复制全部兑换码')} />}
      <button className="button secondary" type="button" onClick={() => download(release)}>导出 CSV</button>
      <button className="button primary" type="button" onClick={requestClose}>完成</button>
    </> : <>
      <button className="button secondary" type="button" disabled={busy} onClick={requestClose}>取消</button>
      <button className="button primary" type="submit" form="redemption-batch-form" disabled={busy || !config}>生成</button>
    </>}>
    {release ? <div className="form-stack redemption-result">
      <p ref={resultIntro} tabIndex={-1}>关闭后仅显示尾码，请先保存完整码</p>
      <ul className="redemption-code-list" aria-label="完整兑换码" tabIndex={release.codes.length > 1 ? 0 : undefined}>
        {release.codes.map((code, index) => <li key={code}>
          <code>{code}</code>
          <CopyButton value={code} label={release.codes.length === 1 ? '复制' : `复制第 ${index + 1} 个兑换码`}
            onError={copyError} onCopied={() => setResultFeedback('已复制兑换码')} />
        </li>)}
      </ul>
      {resultFeedback && <p role="status">{resultFeedback}</p>}
    </div> : <form id="redemption-batch-form" onSubmit={(event) => { void submit(event) }}>
      <fieldset disabled={busy}>
        <FormStack>
          {error && <ErrorState message={error} onRetry={() => { setError(''); setRetry((value) => value + 1) }} />}
          {!templates && !error && <LoadingState label="正在加载订阅模板" />}
          {templates?.length === 0 && <StatusMessage tone="warning">请先启用允许兑换发放的订阅模板</StatusMessage>}
          <FormField label="批次名称" htmlFor="batch-name">
            <Input id="batch-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={128} required />
          </FormField>
          <FormField label="订阅模板" htmlFor="batch-template">
            <FormSelect id="batch-template" aria-label="订阅模板" value={templateId} required disabled={busy || !templates?.length}
              onChange={(event) => { setTemplateId(event.target.value); setVersionId(''); setSelection(undefined); setError('') }}>
              <option value="">选择模板</option>
              {templates?.map((item) => <option key={item.id} value={item.id}>{distinguishTemplateName(item, templates)}</option>)}
            </FormSelect>
          </FormField>
          {templateId && <FormField label="固定版本" htmlFor="batch-version"
            hint={config ? `兑换后授权时长 ${termLabel(config)}，从兑换时起算 · ${quotaLabel(config)} · ${nodePolicyLabel(config)}` : undefined}>
            <FormSelect id="batch-version" aria-label="固定版本" value={versionId} disabled={busy || !versions.length}
              onChange={(event) => setVersionId(event.target.value)}>
              {versions.length === 0 && <option value="">正在加载版本</option>}
              {versions.map((item) => <option key={item.id} value={item.id}>{`v${item.number}`}</option>)}
            </FormSelect>
          </FormField>}
          <FormField label="生成数量" htmlFor="batch-quantity" hint="每批最多 500 个兑换码">
            <Input id="batch-quantity" type="number" min={1} max={500} required value={quantity} onChange={(event) => setQuantity(event.target.value)} />
          </FormField>
          <FormField label="每码使用次数" htmlFor="batch-uses" hint="每个账户对同一码最多兑换一次">
            <Input id="batch-uses" type="number" min={1} max={100} required value={uses} onChange={(event) => setUses(event.target.value)} />
          </FormField>
          <FormField label="可兑截止时间" htmlFor="batch-deadline">
            <DateTimeInput id="batch-deadline" required value={deadline} onChange={(event) => setDeadline(event.target.value)} />
          </FormField>
          <FormField label="备注" htmlFor="batch-note">
            <Textarea id="batch-note" maxLength={1000} rows={3} value={note} onChange={(event) => setNote(event.target.value)} />
          </FormField>
          <p className="sp-form-hint">最多发放 {Number(quantity) * Number(uses)} 份订阅 · 完整码仅在本次生成后显示</p>
        </FormStack>
      </fieldset>
    </form>}
  </Dialog>
}

function PagedTable<T extends { id: string }>({ path, page, onPageChange, columns, empty, refresh }:
  { path: string; page: number; onPageChange: (page: number) => void; columns: DataTableColumn<T>[]; empty: string; refresh: number }) {
  const list = useRedemptionPage<T>(path, page, refresh)
  if (list.error) return <ErrorState message={list.error} onRetry={list.reload} />
  return <DataTable columns={columns} rows={list.data?.items ?? []} rowKey={(row) => row.id} empty={empty}
    loadingLabel={list.loading ? '正在加载' : undefined}
    summary={list.data ? `共 ${list.data.total} 条` : undefined}
    pagination={list.data && list.data.total > list.data.pageSize ? {
      page, pageCount: Math.ceil(list.data.total / list.data.pageSize), onPageChange, compact: true,
    } : undefined} />
}

export function AdminRedemptionsPage() {
  const [search, setSearch] = useSearchParams()
  const batchId = search.get('batch') ?? ''
  const view = search.get('view') ?? (batchId ? 'codes' : 'batches')
  const page = Math.max(1, Math.trunc(Number(search.get('page')) || 1))
  const status = search.get('status') ?? ''
  const q = search.get('q') ?? ''
  const userId = search.get('user') ?? ''
  const searchRef = useRef<HTMLInputElement>(null)
  const [editing, setEditing] = useState(false)
  const [pending, setPending] = useState<Pending>()
  const [busy, setBusy] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [error, setError] = useState('')
  const [detail, setDetail] = useState<{ id: string; batch?: Batch; error?: string }>()

  function nextSearch(values: Record<string, string>) {
    const next = new URLSearchParams(search)
    if (!('page' in values)) next.delete('page')
    for (const [key, value] of Object.entries(values)) {
      if (value) next.set(key, value)
      else next.delete(key)
    }
    return next
  }

  function update(values: Record<string, string>, replace = false) {
    setSearch(nextSearch(values), { replace })
  }

  useEffect(() => {
    if (!batchId) return
    const abort = new AbortController()
    void api<{ batch: Batch }>(`${batchesPath}/${encodeURIComponent(batchId)}`, { signal: abort.signal })
      .then(({ batch }) => { if (!abort.signal.aborted) setDetail({ id: batchId, batch }) })
      .catch((cause) => { if (!abort.signal.aborted) setDetail({ id: batchId, error: errorText(cause) }) })
    return () => abort.abort()
  }, [batchId, refresh])

  async function confirm() {
    if (!pending || busy) return
    setBusy(true)
    setError('')
    try {
      await api(pending.path, { method: 'POST' })
      setPending(undefined)
      setRefresh((value) => value + 1)
    } catch (cause) {
      setError(errorText(cause))
      setPending(undefined)
    } finally {
      setBusy(false)
    }
  }

  const tableProps = { page, onPageChange: (value: number) => update({ page: String(value) }), refresh }
  const current = detail?.id === batchId ? detail : undefined
  const batch = current?.batch
  const disable = (item: Batch) => setPending({
    title: '停用兑换批次', description: '停用后，此批次停止接受兑换，已发放订阅继续有效',
    path: `${batchesPath}/${item.id}/disable`,
  })

  const views = batchId ? [['codes', '兑换码'], ['records', '兑换记录'], ['audit', '操作日志']]
    : [['batches', '批次'], ['records', '兑换记录']]
  const ViewTabs = batchId ? DetailTabs : SectionTabs
  const viewUrl = (key: string) => `/delivery/redemptions?${nextSearch({ view: key })}`

  return <PageContainer width={batchId ? "detail" : "list"}>
    <div className="page-stack redemption-admin">
    <PageHeader placement="inline" title={batch?.name ?? "兑换码管理"}
      leading={batchId ? <button type="button" className="button ghost" onClick={() => update({ batch: '', view: '', page: search.get('batchPage') ?? '', batchPage: '' })}>← 返回批次</button> : undefined}
      actions={!batchId ? <button className="button primary" type="button"
      onClick={() => setEditing(true)}>生成兑换码</button> : undefined} />
    {!batchId && <AdminModuleTabs />}
    {error && <StatusMessage tone="error">{error}</StatusMessage>}
    {batchId && (current?.error ? <ErrorState message={current.error} onRetry={() => setRefresh((value) => value + 1)} />
      : !batch ? <LoadingState label="正在加载批次" /> : <section className="page-stack">
        <DetailList items={[
          { id: 'template', label: '模板版本', value: `${batch.templateName} · v${batch.templateVersion}` },
          { id: 'status', label: '状态', value: batchStatuses[batch.status] },
          { id: 'usage', label: '兑换情况', value: `${batch.quantity} 码 · 已兑 ${batch.usedCount} 次 · 可兑 ${batch.remaining} 次` },
          { id: 'deadline', label: '可兑截止', value: date(batch.redeemDeadline) },
          { id: 'duration', label: '兑换后授权时长', value: batchDurationLabel(batch) },
          ...(batch.note ? [{ id: 'note', label: '备注', value: batch.note }] : []),
        ]} />
        <div className="redemption-actions">
          {batch.status === 'active' && <button type="button" className="button danger" onClick={() => disable(batch)}>停用批次</button>}
        </div>
      </section>)}
    <section className="page-stack">
      <ViewTabs label={batchId ? '批次详情' : '兑换管理视图'} activeTo={viewUrl(view)}
        tabs={views.map(([key, label]) => ({ to: viewUrl(key), label }))} />
      {view === 'batches' && <>
        <FilterBar searchRef={searchRef} onReset={q || status ? () => update({ q: '', status: '' }, true) : undefined}>
          <SearchInput inputRef={searchRef} label="搜索批次" placeholder="搜索批次" value={q} maxLength={100} onChange={q => update({ q }, true)} />
          <FormSelect aria-label="批次状态" value={status} onChange={(event) => update({ status: event.target.value })}>
            <option value="">全部状态</option><option value="active">启用</option><option value="disabled">已停用</option><option value="expired">已截止</option>
          </FormSelect>
        </FilterBar>
        <PagedTable<Batch> {...tableProps} path={`${batchesPath}?${new URLSearchParams({ q, ...(status ? { status } : {}) })}`} empty="没有匹配的批次"
          columns={[
            { key: 'name', header: '批次', render: (item) => <button type="button" className="button ghost" onClick={() => update({ batch: item.id, view: 'codes', batchPage: page > 1 ? String(page) : '' })}>{item.name}</button> },
            { key: 'version', header: '模板版本', render: (item) => `${item.templateName} · v${item.templateVersion}` },
            { key: 'quantity', header: '码数' }, { key: 'usedCount', header: '已兑次数' }, { key: 'remaining', header: '可兑次数' },
            { key: 'deadline', header: '可兑截止', render: (item) => date(item.redeemDeadline) },
            { key: 'duration', header: '兑换后授权时长', render: batchDurationLabel },
            { key: 'status', header: '状态', render: (item) => <StatusBadge tone={item.status === 'active' ? 'success' : 'muted'}>{batchStatuses[item.status]}</StatusBadge> },
            { key: 'createdBy', header: '创建人' },
          ]} />
      </>}
      {view === 'codes' && batch && <PagedTable<Code> {...tableProps} path={`${batchesPath}/${batch.id}/codes`} empty="暂无兑换码" columns={[
        { key: 'tail', header: '尾码', render: (item) => <code>••••-{item.tail}</code> },
        { key: 'used', header: '使用次数', render: (item) => `${item.usedCount} / ${item.maxUses}` },
        { key: 'status', header: '状态', render: (item) => item.revoked ? '已作废' : item.usedCount >= item.maxUses ? '已用尽' : batchStatuses[batch.status] },
        { key: 'actions', header: '操作', render: (item) => !item.revoked && item.usedCount < item.maxUses && batch.status === 'active'
          ? <button type="button" className="button secondary" onClick={() => setPending({
            title: `作废尾码 ${item.tail}`, description: '作废后，此码停止接受兑换，已发放订阅继续有效',
            path: `/api/admin/redemption-codes/${item.id}/revoke`,
          })}>作废</button> : null },
      ]} />}
      {view === 'records' && <>
        <FilterBar searchRef={searchRef} onReset={userId ? () => update({ user: '' }, true) : undefined}>
          <SearchInput inputRef={searchRef} label="兑换用户 ID" placeholder="按用户 ID 筛选" value={userId} maxLength={100}
            onChange={user => update({ user }, true)} />
        </FilterBar>
        <PagedTable<AdminRecord> {...tableProps} path={`${recordsPath}?${new URLSearchParams({
          ...(batchId ? { batchId } : {}), ...(userId.trim() ? { userId: userId.trim() } : {}),
        })}`} empty="暂无兑换记录" columns={[
          { key: 'batchName', header: '批次' }, { key: 'tail', header: '尾码' }, { key: 'userId', header: '用户' },
          { key: 'subscriptionName', header: '订阅' }, { key: 'subscriptionId', header: '订阅 ID' },
          { key: 'expiresAt', header: '授权到期', render: (item) => item.expiresAt === null ? '永久' : date(item.expiresAt) },
          { key: 'redeemedAt', header: '兑换时间', render: (item) => date(item.redeemedAt) },
        ]} />
      </>}
      {view === 'audit' && batch && <PagedTable<Audit> {...tableProps} path={`${batchesPath}/${batch.id}/audit`} empty="暂无审计记录" columns={[
        { key: 'action', header: '动作', render: (item) => auditActions[item.action] ?? item.action },
        { key: 'actor', header: '操作人' }, { key: 'createdAt', header: '操作时间', render: (item) => date(item.createdAt) },
        { key: 'detail', header: '详情', render: (item) => <details><summary>查看</summary><code>{item.detail}</code></details> },
      ]} />}
    </section>
    {editing && <BatchEditor onClose={() => setEditing(false)} onRelease={(result) => {
      setRefresh((value) => value + 1)
      update({ batch: result.id, view: 'codes' })
    }} />}
    <ConfirmDialog appearance="content" open={!!pending} title={pending?.title ?? ''} description={pending?.description ?? ''}
      confirmLabel="确认" danger busy={busy} onClose={() => setPending(undefined)} onConfirm={confirm} />
  </div>
    </PageContainer>
}
