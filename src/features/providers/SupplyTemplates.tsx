import { useState, type FormEvent } from 'react'
import type { ProviderAccount } from '../../../shared/provider-accounts'
import { api, jsonBody } from '../../app/api'
import { Button } from '../../ui/Button'
import { Input } from '../../ui/Controls'
import { FormField, FormActions } from '../../ui/FormField'
import { Select } from '../../ui/Select'
import { SwitchRow } from '../../ui/Switch'
import { failure, gib, money, root, useSupply, type Template } from './supply'

const provisioningOptions = [
  ['protocolId', '协议'], ['speedOptionId', '速率选项'], ['ipOptionId', 'IP 选项'],
] as const

export function PlanSupply({ planId, onBusy, onChange }: {
  planId: string; onBusy: (busy: boolean) => void; onChange: () => void
}) {
  const [version, refresh] = useState(0)
  const { data, error } = useSupply<{ templates: Template[] }>('/templates', version)
  const [selected, select] = useState<string>()
  const [editing, setEditing] = useState(false)
  const [accountId, setAccountId] = useState('')
  const { data: accounts, error: accountError } = useSupply<{ accounts: ProviderAccount[] }>(editing && selected === 'new' ? '-accounts' : '')
  const [saving, save] = useState(false)
  const [notice, notify] = useState('')
  const available = data?.templates.filter(t => !t.planId || t.planId === planId) ?? []
  const choice = selected ?? available.find(t => t.planId === planId && t.enabled)?.id ?? available.find(t => t.planId === planId)?.id ?? ''
  const current = available.find(t => t.id === choice)
  function saved() {
    setEditing(false)
    select(undefined)
    refresh(v => v + 1)
    onChange()
  }
  async function bind(t: Template) {
    save(true)
    onBusy(true)
    notify('')
    try {
      await api(root + '/templates/' + encodeURIComponent(t.id), {
        method: 'PUT', body: jsonBody({ planId: t.planId ? null : planId }),
      })
      notify(t.planId ? '已解除关联' : '已关联模板')
      saved()
    } catch (e) {
      notify(failure(e))
    } finally {
      save(false)
      onBusy(false)
    }
  }
  return <>
    <FormField label="供应模板" hintTip="发放优先使用已启用的关联模板，选择静态套餐可保留原有节点流程">{({ id }) =>
      <Select id={id} disabled={saving || !data || editing} value={choice} onChange={v => { select(v); notify(''); setEditing(v === 'new') }}
        options={[{ value: '', label: '选择模板' }, { value: 'new', label: '新建供应模板' },
          ...available.map(t => ({ value: t.id, label: t.name + (t.planId ? ' · 已关联' : '') }))]} />}
    </FormField>
    {!editing && current && <>
      <FormField label="槽位规格">
        <span>{current.candidateRegions.join('、')} · {current.slotTrafficBytes / gib} GiB · {current.slotDeviceLimit} 台设备</span>
      </FormField>
      <FormField label="资源池">
        <span>每池 {current.slotsPerPool} 槽 · 月预算 {money(current.estimatedMonthlyCostCents)}</span>
      </FormField>
      <FormActions>
        <Button disabled={saving} onClick={() => void bind(current)}>{current.planId ? '解除关联' : '关联模板'}</Button>
        <Button disabled={saving} onClick={() => setEditing(true)}>编辑模板</Button>
      </FormActions>
    </>}
    {editing && !current && <FormField label="供应账户">{({ id }) =>
      <Select id={id} value={accountId} onChange={setAccountId} options={[
        { value: '', label: '选择供应账户' }, ...(accounts?.accounts ?? []).map(a => ({ value: a.id, label: a.name })),
      ]} />}
    </FormField>}
    {editing && !current && !accountId && <Button onClick={() => { setEditing(false); select(undefined) }}>取消新建模板</Button>}
    {editing && (current || accountId) && <TemplateForm key={current?.id ?? accountId} accountId={current?.accountId ?? accountId}
      item={current} planId={current ? current.planId : planId} onBusy={onBusy}
      close={() => { setEditing(false); select(undefined) }} done={() => { notify('模板已保存'); saved() }} />}
    {accountError && <p role="alert">{accountError}</p>}
    {error && <Button onClick={() => refresh(v => v + 1)}>重新加载供应模板</Button>}
    {(error || notice) && <p role="status">{error || notice}</p>}
  </>
}

export function TemplateForm({ accountId, item, close, done, planId = item?.planId ?? null, onBusy }: {
  accountId: string; item?: Template; close: () => void; done: () => void; planId?: string | null; onBusy?: (busy: boolean) => void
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
    const poolBudgetCents = Number(fields.get('poolBudgetCents'))
    const options = Object.fromEntries(provisioningOptions.flatMap(([key]) => {
      const value = String(fields.get(key) ?? '').trim()
      return value ? [[key, value]] : []
    }))
    if (!name || !candidateRegions.length || !Number.isSafeInteger(slotTrafficBytes) || slotTrafficBytes < 1) {
      setError('请检查名称、候选地区和流量额度')
      return
    }
    if ((!item && Object.keys(options).length !== provisioningOptions.length) ||
      !Number.isSafeInteger(poolBudgetCents) || poolBudgetCents < (mode === 'payg' ? 1 : 0)) {
      setError('请检查开通选项和资源池月预算')
      return
    }
    setBusy(true)
    onBusy?.(true)
    try {
      await api(root + '/templates' + (item ? '/' + encodeURIComponent(item.id) : ''), {
        method: item ? 'PUT' : 'POST',
        body: jsonBody({ accountId, planId, name, billingMode: mode,
          slotsPerPool: Number(fields.get('slots')), slotTrafficBytes, slotDeviceLimit: Number(fields.get('devices')),
          candidateRegions, poolBudgetCents, enabled, ...options }),
      })
      done()
    } catch (cause) {
      setError(failure(cause))
    } finally {
      setBusy(false)
      onBusy?.(false)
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
    {provisioningOptions.map(([key, label]) => <FormField key={key} label={label}>{c =>
      <Input {...c} name={key} maxLength={512} required={!item} placeholder={item ? '留空保留当前设置' : undefined} />}</FormField>)}
    <FormField label="资源池月预算（美分）">{c =>
      <Input {...c} name="poolBudgetCents" type="number" min={mode === 'payg' ? 1 : 0}
        defaultValue={item?.estimatedMonthlyCostCents ?? 0} required />}</FormField>
    <SwitchRow label="启用模板" checked={enabled} onChange={setEnabled} />
    {error && <p role="alert">{error}</p>}
    <FormActions><Button disabled={busy} onClick={close}>取消</Button>
      <Button type="submit" variant="primary" loading={busy}>保存模板</Button></FormActions>
  </form>
}
