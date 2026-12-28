import { useState, type FormEvent } from 'react'
import { api, jsonBody } from '../../app/api'
import { Button } from '../../ui/Button'
import { Input } from '../../ui/Controls'
import { FormField, FormActions } from '../../ui/FormField'
import { Select } from '../../ui/Select'
import { SwitchRow } from '../../ui/Switch'
import { failure, gib, money, root, templateBody, useSupply, type Template } from './supply'

export function PlanSupply({ planId, onBusy }: { planId: string; onBusy: (busy: boolean) => void }) {
  const [version, refresh] = useState(0)
  const { data, error } = useSupply<{ templates: Template[] }>('/templates', version)
  const [selected, select] = useState('')
  const [saving, save] = useState(false)
  const [notice, notify] = useState('')
  const available = data?.templates.filter(t => !t.planId || t.planId === planId) ?? []
  const current = available.find(t => t.id === selected)
  async function bind(t: Template) {
    save(true)
    onBusy(true)
    notify('')
    try {
      await api(root + '/templates/' + encodeURIComponent(t.id), {
        method: 'PUT', body: jsonBody({ ...templateBody(t), planId: t.planId ? null : planId }),
      })
      notify(t.planId ? '已解除关联' : '已关联模板')
      refresh(v => v + 1)
    } catch (e) {
      notify(failure(e))
    } finally {
      save(false)
      onBusy(false)
    }
  }
  return <>
    <FormField label="供应模板" hintTip="关联或解除后立即生效，可选择未关联的模板或当前套餐的模板">{({ id }) =>
      <Select id={id} disabled={saving || !available.length} value={current?.id ?? ''} onChange={v => { select(v); notify('') }}
        options={[{ value: '', label: !data ? '等待加载' : available.length ? '选择模板' : '暂无可用模板' },
          ...available.map(t => ({ value: t.id, label: t.name + (t.planId ? ' · 已关联' : '') }))]} />}
    </FormField>
    {available.filter(t => t.planId || t === current).map(t =>
      <p key={t.id}>{t.name} · 预估月成本 {money(t.estimatedMonthlyCostCents)}</p>)}
    {current && <Button disabled={saving} onClick={() => void bind(current)}>{current.planId ? '解除关联' : '关联模板'}</Button>}
    {error && <Button onClick={() => refresh(v => v + 1)}>重新加载供应模板</Button>}
    {(error || notice) && <p role="status">{error || notice}</p>}
  </>
}

export function TemplateForm({ accountId, item, close, done }: {
  accountId: string; item?: Template; close: () => void; done: () => void
}) {
  const [mode, setMode] = useState<string>(item?.billingMode ?? 'plan')
  const [enabled, setEnabled] = useState(item?.enabled ?? true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const name = String(fields.get('name')).trim()
    const candidateRegions = Array.from(new Set(String(fields.get('regions')).split(/[,，、\s]+/).filter(Boolean)))
    const slotTrafficBytes = Math.round(Number(fields.get('quota')) * gib)
    if (!name || !candidateRegions.length || !Number.isSafeInteger(slotTrafficBytes) || slotTrafficBytes < 1) {
      setError('请检查名称、候选地区和流量额度')
      return
    }
    setBusy(true)
    try {
      await api(root + '/templates' + (item ? '/' + encodeURIComponent(item.id) : ''), {
        method: item ? 'PUT' : 'POST',
        body: jsonBody({ accountId, planId: item?.planId ?? null, name, billingMode: mode,
          slotsPerPool: Number(fields.get('slots')), slotTrafficBytes, slotDeviceLimit: Number(fields.get('devices')),
          candidateRegions, enabled }),
      })
      done()
    } catch (cause) {
      setError(failure(cause))
    } finally {
      setBusy(false)
    }
  }
  return <form className="sp-form-stack" onSubmit={submit}>
    <FormField label="模板名称">{c => <Input {...c} name="name" required defaultValue={item?.name} />}</FormField>
    <FormField label="计费方式">{c => <Select id={c.id} value={mode} onChange={setMode}
      options={[{ value: 'plan', label: '订阅' }, { value: 'payg', label: '按量' }]} />}</FormField>
    <FormField label="每池槽位">{c => <Input {...c} name="slots" type="number" min="1" defaultValue={item?.slotsPerPool} required />}</FormField>
    <FormField label="每槽流量" hintTip="单位为 GiB，所有槽位子额度之和不能超过池额度的 95%">{c =>
      <Input {...c} name="quota" placeholder="GiB" type="number" min="0" step="any" defaultValue={item && item.slotTrafficBytes / gib} required />}</FormField>
    <FormField label="设备上限">{c => <Input {...c} name="devices" type="number" min="1" defaultValue={item?.slotDeviceLimit} required />}</FormField>
    <FormField label="候选地区" hintTip="多个地区用逗号分隔">{c =>
      <Input {...c} name="regions" defaultValue={item?.candidateRegions.join(', ')} required />}</FormField>
    <SwitchRow label="启用模板" checked={enabled} onChange={setEnabled} />
    {error && <p role="alert">{error}</p>}
    <FormActions><Button disabled={busy} onClick={close}>取消</Button>
      <Button type="submit" variant="primary" loading={busy}>保存模板</Button></FormActions>
  </form>
}
