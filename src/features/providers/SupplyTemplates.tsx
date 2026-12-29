import { useState, type FormEvent } from 'react'
import type { ProviderAccount } from '../../../shared/provider-accounts'
import type { TrafficPlanCatalog } from '../../../worker/providers/mitce/types'
import { accountEndpoint, accountPath, commonSpeeds, optionLabel, planPrices, readCatalogRegions, useRegionOptions,
  type CatalogRegion, type CatalogResponse } from './provider-catalog'
import { api, jsonBody } from '../../app/api'
import { Button } from '../../ui/Button'
import { Input } from '../../ui/Controls'
import { FormField, FormActions } from '../../ui/FormField'
import { Select } from '../../ui/Select'
import { SwitchRow } from '../../ui/Switch'
import { failure, gib, money, root, traffic, useSupply, type Template } from './supply'

export function PlanSupply({ planId, onBusy, onChange }: {
  planId: string; onBusy: (busy: boolean) => void; onChange: () => void
}) {
  const [version, refresh] = useState(0)
  const { data, error } = useSupply<{ templates: Template[] }>('/templates', version)
  const [selected, select] = useState<string>()
  const [editing, setEditing] = useState(false)
  const [accountId, setAccountId] = useState('')
  const { data: accounts, error: accountError } = useSupply<{ accounts: ProviderAccount[] }>(editing ? accountEndpoint : '')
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
        <span>{current.candidateRegions.length + ' 个地区'} · {current.slotTrafficBytes / gib} GiB · {current.slotDeviceLimit} 台设备</span>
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
      status={accounts?.accounts.find(account => account.id === (current?.accountId ?? accountId))?.status}
      item={current} planId={current ? current.planId : planId} onBusy={onBusy}
      close={() => { setEditing(false); select(undefined) }} done={() => { notify('模板已保存'); saved() }} />}
    {accountError && <p role="alert">{accountError}</p>}
    {error && <Button onClick={() => refresh(v => v + 1)}>重新加载供应模板</Button>}
    {(error || notice) && <p role="status">{error || notice}</p>}
  </>
}

export function TemplateForm({ accountId, status, item, close, done, planId = item?.planId ?? null, onBusy }: {
  accountId: string; status?: ProviderAccount['status']; item?: Template; close: () => void; done: () => void; planId?: string | null; onBusy?: (busy: boolean) => void
}) {
  const [mode, setMode] = useState<string>(item?.billingMode ?? 'plan')
  const [enabled, setEnabled] = useState(item?.enabled ?? true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [candidateRegions, setRegions] = useState(item?.candidateRegions ?? [])
  const [trafficPlanNumber, setPlan] = useState(item?.trafficPlanNumber ?? '')
  const [protocolId, setProtocol] = useState(item?.protocolId ?? '')
  const [speedOptionId, setSpeed] = useState(item?.speedOptionId ?? '')
  const [ipOptionId, setIp] = useState(item?.ipOptionId ?? '')
  const [version, reload] = useState(0)
  const path = status === 'connected' ? accountPath(accountId) : ''
  const catalog = useSupply<CatalogResponse>(path && path + '/catalog', version)
  const regions = useSupply<CatalogRegion[]>(path, version, readCatalogRegions)
  const plans = useSupply<TrafficPlanCatalog>(mode === 'plan' && path ? path + '/traffic-plans' : '', version)
  const { protocols, speed } = useRegionOptions(path, candidateRegions, version)
  const regionsChanged = JSON.stringify(candidateRegions) !== JSON.stringify(item?.candidateRegions)
  const selectableRegions = regions.data?.filter(region => region.available) ?? []
  const choices = [
    { label: '流量方案', value: trafficPlanNumber, change: setPlan, prior: item?.trafficPlanNumber, required: !item || item.billingMode !== mode,
      options: plans.data?.plans.filter(plan => plan.listed !== false).map(plan => ({
        value: plan.number, label: [plan.name, plan.allowanceBytes == null ? '' : traffic(plan.allowanceBytes),
          planPrices(plan)].filter(Boolean).join(' · '),
      })) ?? [] },
    { label: '协议', placeholder: '请先添加地区', value: protocolId, change: setProtocol, prior: item?.protocolId, required: !item || regionsChanged,
      options: protocols.data?.protocols.map(option => ({ value: option.id, label: option.name })) ?? [] },
    { label: '速率选项', placeholder: '请先添加地区', value: speedOptionId, change: setSpeed, prior: item?.speedOptionId, required: !item || regionsChanged,
      options: commonSpeeds(speed.data, candidateRegions).map(option => ({
        value: option.id, label: candidateRegions.length === 1 ? optionLabel(option, 'Mbps') : option.value + ' Mbps',
      })) },
    { label: '并发 IP 选项', value: ipOptionId, change: setIp, prior: item?.ipOptionId, required: !item,
      options: catalog.data?.ipOptions.filter(option => option.enabled).map(option => ({ value: option.id, label: optionLabel(option, '个') })) ?? [] },
  ].filter(field => mode === 'plan' || field.label !== '流量方案')
  const problems = [...new Set([catalog.error, regions.error, plans.error, protocols.error, speed.error].filter(Boolean))]
  const loading = !!path && [catalog, regions, ...(mode === 'plan' ? [plans] : []), ...(candidateRegions.length ? [protocols, speed] : [])]
    .some(result => !result.data && !result.error)
  const ready = candidateRegions.length > 0 && choices.every(field =>
    field.options.some(option => option.value === field.value) || (!field.required && field.value === (field.prior ?? '')))

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const name = String(fields.get('name')).trim()
    const slotTrafficBytes = Math.round(Number(fields.get('quota')) * gib)
    const poolBudgetCents = Number(fields.get('poolBudgetCents'))
    if (!name || !candidateRegions.length || !Number.isSafeInteger(slotTrafficBytes) || slotTrafficBytes < 1) {
      setError('请检查名称、候选地区和流量额度')
      return
    }
    if (!ready ||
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
          candidateRegions, poolBudgetCents, enabled, protocolId, speedOptionId, ipOptionId,
          trafficPlanNumber: mode === 'plan' ? trafficPlanNumber || null : null }),
      })
      done()
    } catch (cause) {
      setError(failure(cause))
    } finally {
      setBusy(false)
      onBusy?.(false)
    }
  }
  return <form className="sp-form-stack supply-fields" onSubmit={submit}>
    <FormField label="模板名称">{c => <Input {...c} name="name" required defaultValue={item?.name} />}</FormField>
    <FormField label="计费方式">{c => <Select id={c.id} value={mode} onChange={setMode}
      options={[{ value: 'plan', label: '订阅' }, { value: 'payg', label: '按量' }]} />}</FormField>
    <FormField label="每池槽位">{c => <Input {...c} name="slots" type="number" min="1" defaultValue={item?.slotsPerPool} required />}</FormField>
    <FormField label="每槽流量" hintTip="单位为 GiB，所有槽位子额度之和不能超过池额度的 95%">{c =>
      <Input {...c} name="quota" placeholder="GiB" type="number" min="0" step="any" defaultValue={item && item.slotTrafficBytes / gib} required />}</FormField>
    <FormField label="设备上限">{c => <Input {...c} name="devices" type="number" min="1" defaultValue={item?.slotDeviceLimit} required />}</FormField>
    <FormField label="候选地区">
      <div className="content-stack">
        {candidateRegions.map((id, index) => {
          const region = selectableRegions.find(region => region.id === id)
          return <div key={id} className="supply-actions">
            <span>{region ? region.country + ' · ' + region.city : '已保存地区 ' + (index + 1)}</span>
            <Button disabled={busy} onClick={() => setRegions(list => list.filter(value => value !== id))}>移除</Button>
          </div>
        })}
        {candidateRegions.length < 20 && <Select label="添加地区" value="" onChange={id => id && setRegions(list => [...list, id])}
          disabled={busy || !selectableRegions.some(region => !candidateRegions.includes(region.id))}
          options={[{ value: '', label: loading ? '正在读取目录' : selectableRegions.length ? '添加地区' : '暂无可选地区' },
            ...selectableRegions.filter(region => !candidateRegions.includes(region.id))
              .map(region => ({ value: region.id, label: region.country + ' · ' + region.city }))]} />}
      </div>
    </FormField>
    {choices.map(field => {
      const placeholder = !candidateRegions.length && field.placeholder ? field.placeholder : '暂无可选项'
      const current = field.value && !field.options.some(option => option.value === field.value)
      return <FormField key={field.label} label={field.label}>{c =>
        <Select id={c.id} value={field.value} onChange={field.change} disabled={busy || !field.options.length}
          options={[{ value: '', label: loading ? '正在读取目录' : field.options.length ? '请选择' : placeholder, disabled: true },
            ...field.options, ...(current ? [{ value: field.value, label: '已保存选项', disabled: true }] : [])]} />}
      </FormField>
    })}
    {status !== 'connected' && <p>请在上游供应账户页测试连接</p>}
    {problems.map(problem => <p role="alert" key={problem}>{problem}</p>)}
    {problems.length > 0 && <Button disabled={busy} onClick={() => reload(v => v + 1)}>重新读取目录</Button>}
    <FormField label="资源池月预算（美分）">{c =>
      <Input {...c} name="poolBudgetCents" type="number" min={mode === 'payg' ? 1 : 0}
        defaultValue={item?.estimatedMonthlyCostCents ?? 0} required />}</FormField>
    <SwitchRow label="启用模板" checked={enabled} onChange={setEnabled} />
    {error && <p role="alert">{error}</p>}
    <FormActions><Button disabled={busy} onClick={close}>取消</Button>
      <Button type="submit" variant="primary" loading={busy} disabled={!ready}>保存模板</Button></FormActions>
  </form>
}
