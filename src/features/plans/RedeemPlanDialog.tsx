import { useToast } from '../../ui/Toast'
import { HintTip } from '../../ui/HintTip'
import { GrantRegionField } from './GrantRegionField'
import { formatQuotaBytes } from './traffic-model'
import type { ActivationState } from './my-plan-model'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { formatCode } from '../../../shared/redemption-code'
import { api, ApiClientError, jsonBody } from '../../app/api'
import { Dialog } from '../../ui/Dialog'
import { FormSelect, Input } from '../../ui/Controls'
import { FormActions, FormField } from '../../ui/FormField'
import { StatusMessage } from '../../ui/StatusMessage'
import { formatPlanDate, formatPlanTime } from './my-plan-model'

type RedeemedInstance = ActivationState & { id: string; planId: string; name: string; status: string; startsAt: number; expiresAt: number | null; nodeCount: number }
type RenewalDates = { beforeExpiry: number; afterExpiry: number }
type TrafficEstimate = { addedBytes: number; beforeQuotaBytes: number; quotaBytes: number }
type RedeemResponse = { status?: 'active' | 'provisioning' | 'failed'; message?: string; purpose?: 'create' | 'renew' | 'traffic'; instance: RedeemedInstance; effect?: RenewalDates | Omit<TrafficEstimate, 'beforeQuotaBytes'> }
type Preview = {
  purpose: 'create' | 'renew' | 'traffic'
  summary: { name: string }
  regions?: string[]
  renewMonths?: number
  trafficBytes?: number
  activationWindowSeconds?: number
  candidates: Array<{ id: string; name: string } & (RenewalDates | TrafficEstimate)>
}

// One user-facing sentence per backend code. Codes are stable; anything else
// falls back to the server message so a new code is still readable.
const redeemErrors: Record<string, string> = {
  CODE_INVALID: '兑换码无效或不可用',
  CODE_EXHAUSTED: '该兑换码已用完',
  CODE_USER_LIMIT: '你已达到该兑换码的使用次数上限',
  PLAN_NOT_ASSIGNABLE: '该套餐当前不可兑换',
  CONFLICT: '这次请求与之前的兑换冲突，请刷新后重试',
  REDEMPTION_RATE_LIMITED: '操作过于频繁，请稍后再试',
  INVALID_INPUT: '请输入有效的兑换码',
  FORBIDDEN: '无法为其他账号兑换',
}

function redeemMessage(cause: unknown): string {
  if (cause instanceof ApiClientError) {
    if (cause.code === 'NETWORK_ERROR' || cause.status === 0) return '网络异常，请在此重试同一笔兑换'
    return redeemErrors[cause.code] ?? cause.message
  }
  return '兑换失败，请稍后重试'
}

export function RedeemPlanDialog({ open, onClose, onRedeemed }: {
  open: boolean
  onClose: () => void
  onRedeemed: (instance: RedeemedInstance) => void
}) {
  const navigate = useNavigate()
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const [message, setMessage] = useState('')
  const [result, setResult] = useState<RedeemResponse>()
  const [preview, setPreview] = useState<Preview>()
  const [target, setTarget] = useState('')
  const [region, setRegion] = useState('')
  const candidate = preview?.candidates.find(item => item.id === target)
  const canSubmit = Boolean(code.trim()) && (!preview || preview.purpose === 'create' || Boolean(candidate))
  // The key is generated once per attempt so a network retry of the same
  // submission cannot create a second instance.
  const idempotencyKey = useRef<string>(crypto.randomUUID())

  useEffect(() => {
    if (!open) return
    setMessage('')
    setResult(undefined)
  }, [open])

  const close = () => {
    if (busy) return
    setCode('')
    setPreview(undefined)
    setTarget('')
    setRegion('')
    setMessage('')
    setResult(undefined)
    idempotencyKey.current = crypto.randomUUID()
    onClose()
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || !canSubmit) return
    setBusy(true)
    setMessage('')
    const id = 'redeem-' + idempotencyKey.current
    if (preview) {
      if (toast.start) toast.start(id, '兑换中')
      else toast.notify('兑换中')
    }
    try {
      if (!preview) {
        const response = await api<Preview>('/api/me/plans/redeem/preview', {
          method: 'POST', body: jsonBody({ code: code.trim() }),
        })
        setPreview(response)
        setTarget(response.candidates.length === 1 ? response.candidates[0].id : '')
        return
      }
      const response = await api<RedeemResponse>('/api/me/plans/redeem', {
        method: 'POST',
        // Trim only; the server normalizes case and separators itself.
        body: jsonBody({ code: code.trim(), idempotencyKey: idempotencyKey.current, targetInstanceId: target || undefined, regionPreference: region || undefined }),
      })
      if (response.status === 'failed') {
        const reason = response.message ?? '套餐开通失败'
        if (toast.fail) toast.fail(id, reason)
        else toast.notifyError(reason)
        return
      }
      const resultText = response.status === 'provisioning' ? '兑换成功，开通中' : '兑换成功'
      if (toast.succeed) toast.succeed(id, resultText)
      else toast.notify(resultText)
      setResult(response)
      onRedeemed(response.instance)
    } catch (cause) {
      const reason = redeemMessage(cause)
      if (cause instanceof ApiClientError && /^(CODE_|INVALID_INPUT|VALIDATION_FAILED)/.test(cause.code)) {
        if (preview) {
          if (toast.start) toast.dismiss(id)
          else toast.dismiss()
        }
        setMessage(reason)
        requestAnimationFrame(() => document.getElementById('redeem-plan-code')?.focus())
      } else if (preview && toast.fail) toast.fail(id, reason)
      else toast.notifyError(reason)
    } finally {
      setBusy(false)
    }
  }

  return <Dialog open={open} onClose={close} title="兑换套餐" appearance="content" size="m" busy={busy}>
    {result ? <div className="upd-redeem-result">
      <dl className="upd-redeem-detail">
        <div><dt>套餐</dt><dd>{result.instance.name}</dd></div>
        {result.effect && 'beforeExpiry' in result.effect && <div><dt>原到期时间</dt><dd>{formatPlanDate(result.effect.beforeExpiry)}</dd></div>}
        {result.effect && 'quotaBytes' in result.effect && <div><dt>加额后额度</dt><dd>{formatQuotaBytes(result.effect.quotaBytes)}</dd></div>}
        {result.status !== 'provisioning' && (!result.purpose || result.purpose === 'create') && <div><dt>生效方式</dt><dd>{result.instance.activationStatus
          ? '手动激活，有效期自兑换起算' : '兑换后立即生效'}</dd></div>}
        {result.instance.activationStatus === 'pending' && <div><dt>待激活</dt><dd>截止 {formatPlanTime(result.instance.activationDeadline ?? null)}</dd></div>}
        {result.instance.activationStatus === 'activationExpired' && <div><dt>激活期限已过</dt><dd>请联系管理员</dd></div>}
        <div><dt>有效期至</dt><dd>{result.instance.activationStatus
          ? formatPlanTime(result.instance.expiresAt)
          : result.instance.expiresAt === null ? '长期有效'
          : formatPlanDate(result.effect && 'afterExpiry' in result.effect ? result.effect.afterExpiry : result.instance.expiresAt)}</dd></div>
      </dl>
      <FormActions>
        <button className="button primary" type="button" onClick={() => { close(); navigate({ pathname: '/me/plans', search: new URLSearchParams({ subscription: result.instance.id }).toString() }) }}>查看套餐</button>
        <button className="button secondary" type="button" onClick={close}>完成</button>
      </FormActions>
    </div> : <form className="sp-form-stack" onSubmit={event => { void submit(event) }}>
      <FormField label="兑换码" htmlFor="redeem-plan-code">
        <Input aria-invalid={!!message} aria-describedby="redeem-code-error" id="redeem-plan-code" required autoComplete="off" spellCheck={false} maxLength={100}
          value={code} disabled={busy} data-dialog-initial-focus
          onChange={event => {
            setMessage('')
            setCode(event.target.value)
            setPreview(undefined)
            setTarget('')
            setRegion('')
            idempotencyKey.current = crypto.randomUUID()
          }}
          onBlur={() => {
            // Cosmetic only; the request sends the trimmed raw value.
            const trimmed = code.trim()
            const formatted = formatCode(trimmed.replaceAll('-', '').toUpperCase())
            if (trimmed.length > 0 && /^[0-9A-Za-z]{12}$/u.test(trimmed)) setCode(formatted)
          }} />
        <span id="redeem-code-error" role={message ? 'alert' : undefined} style={{ height: '2lh', overflow: 'auto' }}>{message}</span>
      </FormField>
      {preview && <p>{preview.summary.name} · {preview.purpose === 'renew' ? `续期 ${preview.renewMonths} 个自然月` : preview.purpose === 'traffic' ? `加额 ${formatQuotaBytes(preview.trafficBytes ?? 0)}` : '新建套餐'}</p>}
      <GrantRegionField regions={preview?.regions ?? []} value={region} disabled={busy} onChange={value => {
        setRegion(value)
        idempotencyKey.current = crypto.randomUUID()
      }} />
      {preview?.activationWindowSeconds && <HintTip text={`兑换后须在 ${preview.activationWindowSeconds / 3600} 小时内且在套餐到期前激活。有效期从兑换时起算`} />}
      {preview && preview.purpose !== 'create' && (preview.candidates.length ? <>
        <FormField label={preview.purpose === 'traffic' ? '加额套餐' : '续期套餐'} htmlFor="redeem-plan-target">
          <FormSelect id="redeem-plan-target" value={target} disabled={busy} onChange={event => {
            setTarget(event.target.value)
            idempotencyKey.current = crypto.randomUUID()
          }}>
            <option value="">选择套餐</option>
            {preview.candidates.map(item => <option key={item.id} value={item.id}>
              {item.name} · {'beforeExpiry' in item ? formatPlanDate(item.beforeExpiry) : formatQuotaBytes(item.beforeQuotaBytes)}
            </option>)}
          </FormSelect>
        </FormField>
        {candidate && 'beforeExpiry' in candidate && <dl className="upd-redeem-detail">
          <div><dt>原到期时间</dt><dd>{formatPlanDate(candidate.beforeExpiry)}</dd></div>
          <div><dt>预计到期时间</dt><dd>{formatPlanDate(candidate.afterExpiry)}</dd></div>
        </dl>}
        {candidate && 'quotaBytes' in candidate && <p>额度记录 · {formatQuotaBytes(candidate.beforeQuotaBytes)} → {formatQuotaBytes(candidate.quotaBytes)} · 该实例有效期内</p>}
      </> : <StatusMessage tone="warning">没有符合兑换条件的套餐</StatusMessage>)}
      <FormActions>
        <button className="button primary" type="submit" disabled={busy || !canSubmit}>{preview ? '确认兑换' : '预览兑换'}</button>
        <button className="button secondary" type="button" disabled={busy} onClick={close}>取消</button>
      </FormActions>
    </form>}
  </Dialog>
}
