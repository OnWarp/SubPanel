import { adminUserTabs } from '../../app/navigation'
import { SettingsTabs } from '../../ui/SectionTabs'
import { Button } from '../../ui/Button'
import { formatQuotaBytes } from './traffic-model'
import { Plus } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, jsonBody } from '../../app/api'
import { copyToClipboard } from '../../app/clipboard'
import { pageCountOf, type PageMeta } from '../../../shared/pagination'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { CopyButton } from '../../ui/CopyButton'
import { DataTable, type DataTableColumn } from '../../ui/DataTable'
import { Dialog } from '../../ui/Dialog'
import { ErrorState } from '../../ui/ErrorState'
import { FilterBar } from '../../ui/FilterBar'
import { FormField } from '../../ui/FormField'
import { FormSelect, Input, Textarea } from '../../ui/Controls'
import { ListPage } from '../../ui/patterns/ListPage'
import { RowActions } from '../../ui/RowActions'
import { SearchInput } from '../../ui/SearchInput'
import { StatusBadge } from '../../ui/StatusBadge'
import { StatusMessage } from '../../ui/StatusMessage'
import { useToast } from '../../ui/Toast'
import {
  DAY_SECONDS, errorText, formatInstant, formatStamp, redeemDuration, redeemGenerateBody, redeemStatus, redeemStatusLabel,
  type CodeRedemption, type PlanDefinition, type RedeemCode, type RedeemPurpose, type RedeemStatus,
} from './model'

const PAGE_SIZE = 50
type DurationMode = 'snapshot' | 'fixed' | 'permanent'
const purposeLabels: Record<RedeemPurpose, string> = { create: '新建', renew: '续期', traffic: '流量' }
type IssuedCode = { id: string; code: string; tail: string }

function tone(status: RedeemStatus) {
  if (status === 'active') return 'success' as const
  if (status === 'exhausted') return 'warning' as const
  if (status === 'expired') return 'danger' as const
  return 'muted' as const
}

export function RedeemCodes() {
  const toast = useToast()
  const [query, setQuery] = useState('')
  const [purposeFilter, setPurposeFilter] = useState<'all' | RedeemPurpose>('all')
  const [purpose, setPurpose] = useState<RedeemPurpose>('create')
  const [trafficGB, setTrafficGB] = useState('1')
  const [activationHours, setActivationHours] = useState('')
  const [reissueReceipt, setReissueReceipt] = useState('')
  const [revocation, setRevocation] = useState<{ grantId: string; key: string } | null>(null)
  const [revokeReason, setRevokeReason] = useState('')
  const [renewMonths, setRenewMonths] = useState('1')
  const [status, setStatus] = useState<'all' | RedeemStatus>('all')
  const [page, setPage] = useState(1)
  const [codes, setCodes] = useState<RedeemCode[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const [generating, setGenerating] = useState(false)
  const [issued, setIssued] = useState<IssuedCode[] | null>(null)
  const [plans, setPlans] = useState<PlanDefinition[]>([])
  const [planId, setPlanId] = useState('')
  const [quantity, setQuantity] = useState('1')
  const [maxUses, setMaxUses] = useState('1')
  const [durationMode, setDurationMode] = useState<DurationMode>('snapshot')
  const [days, setDays] = useState('30')
  const [note, setNote] = useState('')
  const [formError, setFormError] = useState('')
  const [busy, setBusy] = useState(false)
  const [detail, setDetail] = useState<RedeemCode | null>(null)
  const [redemptions, setRedemptions] = useState<CodeRedemption[]>([])
  const [redemptionPage, setRedemptionPage] = useState(1)
  const [redemptionTotal, setRedemptionTotal] = useState(0)
  const [disablingBatch, setDisablingBatch] = useState<string | null>(null)
  const [removing, setRemoving] = useState<RedeemCode | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String((page - 1) * PAGE_SIZE) })
      if (query.trim()) params.set('search', query.trim())
      if (purposeFilter !== 'all') params.set('purpose', purposeFilter)
      if (status !== 'all') params.set('status', status)
      if (!codes.length) setLoading(true)
      void api<{ codes: RedeemCode[] } & PageMeta>(`/api/admin/redeem-codes?${params}`, { signal: controller.signal })
        .then((result) => { if (!controller.signal.aborted) { setCodes(result.codes); setTotal(result.total); setError('') } })
        .catch((cause) => { if (!controller.signal.aborted) (codes.length ? toast.notifyError : setError)(errorText(cause, '加载兑换码失败')) })
        .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    }, 200)
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [page, purposeFilter, query, revision, status])

  const reload = () => setRevision((value) => value + 1)

  const openGenerate = () => {
    setReissueReceipt('')
    setGenerating(true)
    setIssued(null)
    setFormError('')
    void api<{ plans: PlanDefinition[] }>('/api/admin/plan-definitions?limit=200&status=enabled')
      .then((result) => setPlans(result.plans))
      .catch((cause) => toast.notifyError(errorText(cause, '加载套餐失败')))
  }

  const generate = async () => {
    const count = Number(quantity)
    const uses = Number(maxUses)
    const customDays = Number(days)
    if (!planId) { setFormError('请选择套餐'); return }
    if (!Number.isInteger(count) || count < 1 || count > 100) { setFormError('数量为 1 到 100'); return }
    if (!Number.isInteger(uses) || uses < 1) { setFormError('请填写可用次数'); return }
    const bytes = Number(trafficGB) * 1024 ** 3
    if (purpose === 'traffic' && (!Number.isSafeInteger(bytes) || bytes <= 0)) { setFormError('请输入可精确换算为整数且不超上限的 GB 数'); return }
    const windowSeconds = Number(activationHours) * 3600
    if (purpose === 'create' && activationHours.trim() && (!Number.isInteger(windowSeconds) || windowSeconds < 3600 || windowSeconds > 2592000)) {
      setFormError('首次激活窗口为 1 到 720 小时'); return
    }
    const months = Number(renewMonths)
    if (purpose === 'renew' && (!Number.isInteger(months) || months < 1 || months > 36)) { setFormError('自然月数为 1 到 36'); return }
    if (purpose === 'create' && durationMode === 'fixed' && (!Number.isInteger(customDays) || customDays <= 0)) { setFormError('请填写大于 0 的天数'); return }
    setBusy(true)
    setFormError('')
    const body = redeemGenerateBody({
      planId, purpose, quantity: count, maxUses: uses, remark: note.trim() || null,
      durationMode,
      durationSeconds: durationMode === 'fixed' ? customDays * DAY_SECONDS : undefined,
      renewMonths: purpose === 'renew' ? months : undefined,
      trafficBytes: purpose === 'traffic' ? bytes : undefined,
      activationWindowSeconds: purpose === 'create' && windowSeconds > 0 ? windowSeconds : undefined,
      originalRedemptionId: purpose !== 'renew' ? reissueReceipt.trim() || undefined : undefined,
    })
    try {
      const result = await api<{ codes: IssuedCode[] }>('/api/admin/redeem-codes', { method: 'POST', body: jsonBody(body) })
      setIssued(result.codes)
      toast.notify('兑换码已生成')
      reload()
    } catch (cause) {
      toast.notifyError(errorText(cause, '生成失败'))
    } finally {
      setBusy(false)
    }
  }

  const exportCodes = () => {
    if (!issued?.length) return
    const blob = new Blob([`${issued.map((code) => code.code).join('\n')}\n`], { type: 'text/plain' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = 'redeem-codes.txt'
    anchor.click()
    URL.revokeObjectURL(url)
  }

  const toggle = async (code: RedeemCode) => {
    setBusy(true)
    try {
      await api(`/api/admin/redeem-codes/${encodeURIComponent(code.id)}`, { method: 'PATCH', body: jsonBody({ enabled: !code.enabled }) })
      toast.notify(code.enabled ? '兑换码已停用' : '兑换码已启用')
      reload()
    } catch (cause) {
      toast.notifyError(errorText(cause, '更新兑换码失败'))
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    if (!removing) return
    setBusy(true)
    try {
      const response = await api<{ archived?: boolean } | null>(`/api/admin/redeem-codes/${encodeURIComponent(removing.id)}`, { method: 'DELETE' })
      toast.notify(response && typeof response === 'object' && response.archived ? '已停用并保留记录' : '兑换码已删除')
      setRemoving(null)
      if (codes.length === 1 && page > 1) setPage(page - 1)
      else reload()
    } catch (cause) {
      toast.notifyError(errorText(cause, '删除兑换码失败'))
    } finally {
      setBusy(false)
    }
  }

  const disableBatch = async () => {
    if (!disablingBatch) return
    setBusy(true)
    try {
      await api(`/api/admin/redeem-code-batches/${encodeURIComponent(disablingBatch)}/disable`, { method: 'POST', body: jsonBody({}) })
      setDisablingBatch(null)
      toast.notify('兑换批次已停用')
      reload()
    } catch (cause) {
      toast.notifyError(errorText(cause, '停用兑换批次失败'))
    } finally {
      setBusy(false)
    }
  }

  const openDetail = (code: RedeemCode) => {
    setDetail(code)
    setRedemptions([])
    setRedemptionPage(1)
    setRedemptionTotal(0)
  }

  useEffect(() => {
    if (!detail) return
    const controller = new AbortController()
    const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String((redemptionPage - 1) * PAGE_SIZE) })
    void api<{ redemptions: CodeRedemption[] } & PageMeta>(`/api/admin/redeem-codes/${encodeURIComponent(detail.id)}/redemptions?${params}`, { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) { setRedemptions(result.redemptions); setRedemptionTotal(result.total) } })
      .catch((cause) => { if (!controller.signal.aborted) toast.notifyError(errorText(cause, '加载兑换记录失败')) })
    return () => controller.abort()
  }, [detail, redemptionPage, toast])

  const revokeGrant = async () => {
    if (!revocation || !revokeReason.trim()) return
    setBusy(true)
    try {
      const result = await api<{ revokedAt: number }>(`/api/admin/traffic-grants/${encodeURIComponent(revocation.grantId)}/revoke`, {
        method: 'POST', body: jsonBody({ reason: revokeReason.trim(), idempotencyKey: revocation.key }),
      })
      setRedemptions(rows => rows.map(row => row.grantId === revocation.grantId ? { ...row, revokedAt: result.revokedAt } : row))
      setRevocation(null)
      toast.notify('加额已撤销')
    } catch (cause) {
      toast.notifyError(errorText(cause, '撤销加额失败'))
    } finally {
      setBusy(false)
    }
  }

  const columns: Array<DataTableColumn<RedeemCode>> = [
    { key: 'code', header: '兑换码', render: (code) => code.masked },
    { key: 'plan', header: '套餐', render: (code) => code.planName ? <Link to={`/admin/plans/${encodeURIComponent(code.planId)}`}>{code.planName}</Link> : code.planId },
    { key: 'purpose', header: '用途', render: (code) => code.reconciliationPending ? `${purposeLabels[code.purpose]} · 待对账` : purposeLabels[code.purpose] },
    { key: 'duration', header: '时长 / 额度', render: (code) => code.purpose === 'renew' ? `${code.renewMonths} 个自然月` : code.purpose === 'traffic' ? formatQuotaBytes(code.trafficBytes ?? 0) : redeemDuration(code) },
    { key: 'uses', header: '已用 / 总数', render: (code) => `${code.usedCount} / ${code.maxUses}` },
    { key: 'until', header: '兑换截止', render: (code) => code.validUntil === null ? '不限' : formatInstant(code.validUntil) },
    { key: 'status', header: '状态', render: (code) => { const current = redeemStatus(code); return <StatusBadge tone={tone(current)} size="sm">{redeemStatusLabel(current)}</StatusBadge> } },
  ]

  return (
    <ListPage title="兑换码" navigation={<SettingsTabs {...adminUserTabs} />} header={{ leading: <Link to="/admin/users">返回用户</Link> }}>
      <FilterBar actions={<Button variant="primary" onClick={openGenerate}><Plus aria-hidden="true" size={17} />生成</Button>} onReset={query || status !== 'all' || purposeFilter !== 'all' ? () => { setQuery(''); setStatus('all'); setPurposeFilter('all'); setPage(1) } : undefined}>
        <SearchInput label="搜索兑换码" placeholder="搜索兑换码" value={query} onChange={(value) => { setQuery(value); setPage(1) }} />
        <label className="filter-field">
          <span>用途</span>
          <FormSelect aria-label="兑换码用途" value={purposeFilter} onChange={(event) => { setPurposeFilter(event.currentTarget.value as typeof purposeFilter); setPage(1) }}>
            <option value="all">全部用途</option>
            <option value="create">新建</option>
            <option value="renew">续期</option>
            <option value="traffic">流量</option>
          </FormSelect>
        </label>
        <label className="filter-field">
          <span>状态</span>
          <FormSelect aria-label="兑换码状态" value={status} onChange={(event) => { setStatus(event.currentTarget.value as typeof status); setPage(1) }}>
            <option value="all">全部状态</option>
            <option value="active">有效</option>
            <option value="disabled">停用</option>
            <option value="expired">已过期</option>
            <option value="exhausted">已用完</option>
          </FormSelect>
        </label>
      </FilterBar>
      {error ? <ErrorState message={error} onRetry={reload} /> : (
        <DataTable
          columns={columns}
          rows={loading ? [] : codes}
          rowKey={(code) => code.id}
          loadingLabel={loading ? '正在加载兑换码' : undefined}
          empty="暂无兑换码"
          summary={!loading ? `共 ${total} 个兑换码` : undefined}
          pagination={!loading ? { compact: true, page, pageCount: pageCountOf(total, PAGE_SIZE), onPageChange: setPage } : undefined}
          rowActions={(code) => (
            <RowActions label={`${code.masked} 的操作`} actions={[
              { label: '兑换记录', disabled: busy, onClick: () => openDetail(code) },
              { label: code.enabled ? '停用' : '启用', disabled: busy || code.batchDisabled, onClick: () => void toggle(code) },
              ...(code.batchId && !code.reconciliationPending && !code.batchDisabled
                ? [{ label: '停用批次', disabled: busy, onClick: () => setDisablingBatch(code.batchId) }] : []),
              { label: '删除', danger: true, disabled: busy, onClick: () => setRemoving(code) },
            ]} />
          )}
        />
      )}
      <Dialog
        appearance="content"
        open={generating}
        size="l"
        busy={busy}
        title={issued ? '兑换码已生成' : '生成'}
        onClose={() => { if (!busy) setGenerating(false) }}
        footer={(close) => issued ? <button className="button primary" type="button" onClick={close}>完成</button> : <>
          <button className="button secondary" type="button" disabled={busy} onClick={close}>取消</button>
          <button className="button primary" type="button" disabled={busy} onClick={() => void generate()}>生成</button>
        </>}
      >
        {issued ? (
          <div className="form-stack">
            <StatusMessage tone="warning">仅此处显示，请先复制</StatusMessage>
            <div className="content-toolbar-actions">
              <button className="button secondary" type="button" onClick={() => { void copyToClipboard(issued.map((code) => code.code).join('\n')).then(() => toast.notify('兑换码已复制')).catch(() => toast.notifyError('复制失败')) }}>复制全部</button>
              <button className="button secondary" type="button" onClick={exportCodes}>导出</button>
            </div>
            <ul aria-label="明文兑换码">{issued.map((code) => <li className="del-link-line" key={code.id}><code translate="no" className="del-link-text">{code.code}</code><CopyButton value={code.code} label="复制" /></li>)}</ul>
          </div>
        ) : (
          <div className="form-stack">
            <FormField label="套餐">
              <FormSelect aria-describedby="issue-error" aria-invalid={formError.includes('套餐')} aria-label="兑换套餐" value={planId} onChange={(event) => setPlanId(event.currentTarget.value)}>
                <option value="">选择套餐</option>
                {plans.map((plan) => <option key={plan.id} value={plan.id}>{plan.name}</option>)}
              </FormSelect>
            </FormField>
            <FormField label="数量" htmlFor="redeem-quantity"><FormSelect id="redeem-quantity" aria-label="生成数量" value={quantity} onChange={event => setQuantity(event.currentTarget.value)}>{Array.from({ length: 100 }, (_, i) => i + 1).map(n => <option key={n} value={n}>{n}</option>)}</FormSelect></FormField>
            <FormField label="可用次数" htmlFor="redeem-uses" hintTip="同一用户默认仅兑换一次"><FormSelect id="redeem-uses" aria-label="可用次数" value={maxUses} onChange={event => setMaxUses(event.currentTarget.value)}>{[1, 2, 3, 5, 10, 20, 50, 100, 500, 1000].map(n => <option key={n} value={n}>{n}</option>)}</FormSelect></FormField>
            <FormField label="用途" htmlFor="issue-purpose">
              <FormSelect id="issue-purpose" value={purpose} onChange={(event) => setPurpose(event.currentTarget.value as typeof purpose)}>
                <option value="create">新建</option>
                <option value="renew">续期</option>
                <option value="traffic">流量</option>
              </FormSelect>
            </FormField>
            {purpose === 'renew' ? <FormField label="续期自然月数" htmlFor="renew-months">
              <FormSelect id="renew-months" value={renewMonths} onChange={event => setRenewMonths(event.currentTarget.value)}>{Array.from({ length: 36 }, (_, i) => i + 1).map(n => <option key={n} value={n}>{n}</option>)}</FormSelect>
            </FormField> : purpose === 'traffic'
              ? <FormField label="流量额度 (GB)" htmlFor="traffic-gb" hintTip="1 GB = 1,073,741,824 字节">
                <FormSelect id="traffic-gb" value={trafficGB} onChange={event => setTrafficGB(event.currentTarget.value)}>{[0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].map(n => <option key={n} value={n}>{n}</option>)}</FormSelect>
              </FormField>
              : <FormField label="时长" hintTip="默认时长在发码时固定">

              <FormSelect aria-label="兑换时长" value={durationMode} onChange={(event) => setDurationMode(event.currentTarget.value as DurationMode)}>
                <option value="snapshot">按当前默认时长</option>
                <option value="fixed">指定天数</option>
                <option value="permanent">永久</option>
              </FormSelect>
              {durationMode === 'fixed' ? <FormSelect aria-label="指定天数" value={days} onChange={event => setDays(event.currentTarget.value)}>{[1, 3, 7, 14, 15, 30, 45, 60, 90, 180, 365, 730].map(n => <option key={n} value={n}>{n}</option>)}</FormSelect> : null}
            </FormField>}
            {purpose === 'create' && <FormField label="首次激活窗口（小时，可选）" htmlFor="activation-hours" hintTip="须在窗口内且套餐到期前激活">
              <FormSelect id="activation-hours" value={activationHours} onChange={event => setActivationHours(event.currentTarget.value)}><option value="">默认</option>{[1, 6, 12, 24, 48, 72, 168, 336, 720].map(n => <option key={n} value={n}>{n}</option>)}</FormSelect>
            </FormField>}
            {purpose !== 'renew' && <FormField label="补发关联原收据（可选）" htmlFor="reissue-receipt">
              <Input id="reissue-receipt" value={reissueReceipt} onChange={event => setReissueReceipt(event.currentTarget.value)} />
            </FormField>}
            <FormField label="备注" htmlFor="redeem-note"><Textarea id="redeem-note" aria-label="兑换码备注" value={note} maxLength={2000} rows={2} onChange={(event) => setNote(event.currentTarget.value)} /></FormField>
            <div id="issue-error" style={{height: '2lh', overflow: 'auto'}} role={formError ? 'alert' : undefined}>{formError}</div>
          </div>
        )}
      </Dialog>
      <Dialog appearance="content" open={detail !== null} title="兑换记录" size="l" onClose={() => setDetail(null)}>
        {detail ? <p>{detail.planName || detail.planId} · {detail.masked}</p> : null}
        <DataTable
          rows={redemptions}
          rowKey={(row) => row.id}
          empty="暂无兑换记录"
          summary={`共 ${redemptionTotal} 条记录`}
          pagination={{ compact: true, page: redemptionPage, pageCount: pageCountOf(redemptionTotal, PAGE_SIZE), onPageChange: setRedemptionPage }}
          columns={[
            { key: 'user', header: '用户', render: (row) => row.username ? <Link to={`/admin/users/${encodeURIComponent(row.userId)}?tab=subscription`}>{row.username}</Link> : row.userId },
            { key: 'plan', header: '套餐', render: (row) => row.planName || '—' },
            { key: 'status', header: '实例状态', render: (row) => row.instanceStatus || '—' },
            { key: 'before', header: '原到期', render: (row) => formatInstant(row.beforeExpiry) },
            { key: 'expires', header: '兑换后到期', render: (row) => formatInstant(row.afterExpiry ?? row.expiresAt) },
            ...(detail?.purpose === 'traffic' ? [
              { key: 'bytes', header: '加额', render: (row: CodeRedemption) => row.addedBytes == null ? '—' : formatQuotaBytes(row.addedBytes) },
              { key: 'revoke', header: '撤销', render: (row: CodeRedemption) => row.revokedAt != null ? formatInstant(row.revokedAt)
                : row.grantId && <button className="button danger" type="button" onClick={() => {
                  setRevocation({ grantId: row.grantId!, key: crypto.randomUUID() })
                  setRevokeReason('')
                }}>撤销加额</button> },
            ] : []),
            { key: 'at', header: '兑换时间', render: (row) => formatStamp(row.redeemedAt) },
          ]}
        />
      </Dialog>
      <Dialog appearance="content" open={revocation !== null} title="确认撤销加额"
        description="撤销后此笔加额不再计入总额度，原兑换次数保留" busy={busy}
        onClose={() => { if (!busy) setRevocation(null) }}
        footer={<button type="button" className="button danger" disabled={busy || !revokeReason.trim()} onClick={() => void revokeGrant()}>确认撤销</button>}>
        <FormField label="撤销原因" htmlFor="revoke-reason">
          <Textarea id="revoke-reason" maxLength={2000} value={revokeReason} onChange={event => setRevokeReason(event.currentTarget.value)} />
        </FormField>
      </Dialog>
      <ConfirmDialog appearance="content" open={disablingBatch !== null} danger busy={busy}
        title="停用兑换批次" description="此批次的兑换码将停止使用。已完成的兑换保留"
        confirmLabel="停用批次" onClose={() => { if (!busy) setDisablingBatch(null) }} onConfirm={() => void disableBatch()} />
      <ConfirmDialog
        appearance="content"
        open={removing !== null}
        danger
        busy={busy}
        title="删除兑换码"
        description="有兑换记录时仅停用，已发套餐不受影响"
        confirmLabel="删除兑换码"
        onClose={() => { if (!busy) setRemoving(null) }}
        onConfirm={() => void remove()}
      />
    </ListPage>
  )
}
