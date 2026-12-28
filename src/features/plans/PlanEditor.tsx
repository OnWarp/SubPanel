import { PlanSupply } from '../providers/SupplyTemplates'
import { useState } from 'react'
import { api, jsonBody } from '../../app/api'
import { FormSelect, Input, Textarea } from '../../ui/Controls'
import { Dialog } from '../../ui/Dialog'
import { FormField } from '../../ui/FormField'
import { StatusMessage } from '../../ui/StatusMessage'
import { DAY_SECONDS, DURATION_PRESETS, errorText, planDisplayNote, type PlanDefinition } from './model'

type DurationMode = '7' | '30' | '90' | '365' | 'custom' | 'permanent'

function durationState(seconds: number | null): { mode: DurationMode; customDays: string } {
  if (seconds === null) return { mode: 'permanent', customDays: '30' }
  const days = seconds / DAY_SECONDS
  if (Number.isInteger(days) && (DURATION_PRESETS as readonly number[]).includes(days)) {
    return { mode: String(days) as DurationMode, customDays: '30' }
  }
  return { mode: 'custom', customDays: String(Math.max(1, Math.round(days))) }
}

function durationSeconds(mode: DurationMode, customDays: string) {
  if (mode === 'permanent') return null
  const days = mode === 'custom' ? Number(customDays) : Number(mode)
  if (!Number.isInteger(days) || days <= 0) return undefined
  return days * DAY_SECONDS
}

export function PlanEditor({
  plan, onClose, onSaved,
}: {
  plan: PlanDefinition | null
  onClose: () => void
  onSaved: () => void
}) {
  const initialDuration = durationState(plan ? plan.duration_seconds : 30 * DAY_SECONDS)
  const [name, setName] = useState(plan?.name ?? '')
  const [description, setDescription] = useState(plan?.description ?? '')
  const initialNote = plan ? planDisplayNote(plan) : ''
  const [note, setNote] = useState(initialNote)
  const [mode, setMode] = useState<DurationMode>(plan ? initialDuration.mode : '30')
  const [customDays, setCustomDays] = useState(initialDuration.customDays)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [binding, setBinding] = useState(false)
  const baseline = JSON.stringify({
    name: plan?.name ?? '', description: plan?.description ?? '', note: initialNote,
    mode: plan ? initialDuration.mode : '30', customDays: initialDuration.customDays,
  })
  const dirty = baseline !== JSON.stringify({ name, description, note, mode, customDays })

  const save = async () => {
    const seconds = durationSeconds(mode, customDays)
    if (!name.trim()) {
      setError('请填写套餐名称')
      return
    }
    if (seconds === undefined) {
      setError('请填写大于 0 的天数')
      return
    }
    setBusy(true)
    setError('')
    // Nodes are managed on the plan detail page; a new plan starts empty.
    const body = {
      name: name.trim(), description,
      durationSeconds: seconds, remark: note.trim() || null,
    }
    try {
      if (plan) {
        await api(`/api/admin/plan-definitions/${encodeURIComponent(plan.id)}`, { method: 'PATCH', body: jsonBody({ ...body, version: plan.version }) })
      } else {
        await api('/api/admin/plan-definitions', { method: 'POST', body: jsonBody({ ...body, enabled: true }) })
      }
      onSaved()
    } catch (cause) {
      setError(errorText(cause, '保存套餐失败'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      appearance="content"
      open
      size="l"
      busy={busy || binding}
      dirty={dirty}
      title={plan ? '编辑套餐' : '新建套餐'}
      onClose={onClose}
      footer={(cancel) => <>
        <button className="button secondary" type="button" disabled={busy || binding} onClick={cancel}>取消</button>
        <button className="button primary" type="button" disabled={busy || binding} onClick={() => void save()}>{busy ? '保存中' : '保存套餐'}</button>
      </>}
    >
      <div className="form-stack">
        <FormField label="名称" htmlFor="plan-name">
          <Input id="plan-name" aria-label="套餐名称" value={name} maxLength={200} required onChange={(event) => setName(event.currentTarget.value)} />
        </FormField>
        <FormField label="说明" htmlFor="plan-description">
          <Textarea id="plan-description" aria-label="套餐说明" value={description} maxLength={2000} rows={3} onChange={(event) => setDescription(event.currentTarget.value)} />
        </FormField>
        {plan
          ? <p className="dialog-note">包含 {plan.nodeCount} 个节点，在套餐详情的「节点」页管理</p>
          : <p className="dialog-note">创建后在套餐详情的「节点」页选节点</p>}
        <FormField label="默认时长" hintTip="分配和生成兑换码时可沿用这里的时长，也可以单独指定">
          <FormSelect aria-label="默认时长" value={mode} onChange={(event) => setMode(event.currentTarget.value as DurationMode)}>
            <option value="7">7 天</option>
            <option value="30">30 天</option>
            <option value="90">90 天</option>
            <option value="365">365 天</option>
            <option value="custom">自定义天数</option>
            <option value="permanent">永久</option>
          </FormSelect>
          {mode === 'custom' ? <Input aria-label="自定义天数" inputMode="numeric" value={customDays} onChange={(event) => setCustomDays(event.currentTarget.value)} /> : null}
        </FormField>
        <FormField label="备注" htmlFor="plan-note" hintTip="备注只给管理员看，不会出现在用户订阅里">
          <Textarea id="plan-note" aria-label="套餐备注" value={note} maxLength={2000} rows={2} onChange={(event) => setNote(event.currentTarget.value)} />
        </FormField>
        {plan && !busy && <PlanSupply planId={plan.id} onBusy={setBinding} />}
        {error ? <StatusMessage tone="error">{error}</StatusMessage> : null}
      </div>
    </Dialog>
  )
}
