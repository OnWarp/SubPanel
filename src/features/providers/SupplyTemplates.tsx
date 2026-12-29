import { useImperativeHandle, useState, type Ref } from 'react'
import type { ProviderAccount } from '../../../shared/provider-accounts'
import type { PlanDefinition } from '../plans/model'
import type { TrafficPlanCatalog } from '../../../worker/providers/mitce/types'
import { accountEndpoint, accountPath, commonSpeeds, optionLabel, planPrices, readCatalogRegions, useRegionOptions,
  type CatalogRegion, type CatalogResponse } from './provider-catalog'
import { api, jsonBody } from '../../app/api'
import { Button } from '../../ui/Button'
import { FormField } from '../../ui/FormField'
import { Select } from '../../ui/Select'
import { SwitchRow } from '../../ui/Switch'
import { gib, money, root, slotCost, traffic, useSupply, type Template } from './supply'
import './supply.css'

export type SupplyDraft = { problem?: string; write?: (id: string, name: string) => Promise<void> }
type Props = { ref: Ref<SupplyDraft>; plan: PlanDefinition | null; price?: number; changed: () => void }

export function PlanSupply({ ref, plan, price, changed }: Props) {
  const [version, refresh] = useState(0)
  const templates = useSupply<{ templates: Template[] }>('/templates', version)
  const accounts = useSupply<{ accounts: ProviderAccount[] }>(accountEndpoint, version)
  const [selected, select] = useState<string>()
  const available = templates.data?.templates?.filter(t => !t.planId || t.planId === plan?.id) ?? []
  const bound = available.find(t => t.planId && t.enabled) ?? available.find(t => t.planId)
  const choice = selected ?? bound?.id ?? ''
  const item = available.find(t => t.id === choice)
  const accountId = item?.accountId ?? choice.slice(4)
  const list = accounts.data?.accounts ?? []
  const error = accounts.error || templates.error
  return <>
    <FormField label="供应来源">{c =>
      <Select id={c.id} value={choice} disabled={!templates.data} onChange={value => { select(value); changed() }}
        options={[{ value: '', label: '静态节点' },
          ...available.filter(t => !bound || t.planId).map(t => ({ value: t.id, label: t.name })),
          ...(!bound ? list.map(a => ({ value: 'new:' + a.id, label: a.name + ' · 新配置' })) : [])]} />}
    </FormField>
    {error && <p role="alert">{error} <Button onClick={() => refresh(v => v + 1)}>重试</Button></p>}
    {choice ? <SupplyFields key={choice} ref={ref} plan={plan} price={price} changed={changed}
      item={item} accountId={accountId} status={list.find(a => a.id === accountId)?.status} />
      : <StaticSource ref={ref} bound={bound} />}
  </>
}

function StaticSource({ ref, bound }: { ref: Ref<SupplyDraft>; bound?: Template }) {
  useImperativeHandle(ref, () => bound ? { write: async () => {
    await api(root + '/templates/' + encodeURIComponent(bound.id), { method: 'PUT', body: jsonBody({ planId: null }) })
  } } : {})
  return <FormField label="成本与毛利"><span>{bound ? '保存后解除供应关联' : '预估成本 — · 毛利 —'}</span></FormField>
}

function SupplyFields({ ref, plan, price, changed, item, accountId, status }: Props & {
  item?: Template; accountId: string; status?: ProviderAccount['status']
}) {
  const [dirty, setDirty] = useState(false)
  const [slots, setSlots] = useState(item?.slotsPerPool ?? 1)
  const [quota, setQuota] = useState(item ? item.slotTrafficBytes / gib : 1)
  const [devices, setDevices] = useState(item?.slotDeviceLimit ?? 1)
  const [cap, setCap] = useState(item?.billingMode === 'payg' ? item.estimatedMonthlyCostCents : 0)
  function touch() { changed(); setDirty(true) }
  const [mode, setMode] = useState<string>(item?.billingMode ?? 'plan')
  const [enabled, setEnabled] = useState(item?.enabled ?? true)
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

  const monthly = plans.data?.plans.find(p => p.number === trafficPlanNumber)?.monthlyPrice
  const quoted = monthly == null ? undefined : Math.ceil(monthly / 10000)
  const prior = item?.billingMode === mode && (item.trafficPlanNumber ?? '') === trafficPlanNumber ? item.estimatedMonthlyCostCents : undefined
  const budget = mode === 'payg' ? cap : item && !dirty ? prior : quoted ?? prior
  const cost = mode === 'plan' && enabled ? slotCost(budget, slots, plan?.duration_seconds) : null
  const ranges = [
    { label: '每槽流量', value: quota, change: setQuota, unit: ' GiB', options: [0.5, 1, 2, 5, 10, 20, 30, 50, 100, 200, 300, 500, 1000, 1024, 2048] },
    { label: '设备上限', value: devices, change: setDevices, unit: ' 台', options: [1, 2, 3, 4, 5, 6, 8, 10, 15, 20, 30, 50, 100] },
    { label: '切分槽数', value: slots, change: setSlots, unit: ' 槽', options: [1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 50, 100] },
  ]
  useImperativeHandle(ref, (): SupplyDraft => {
    if (item && !dirty) return item.planId ? {} : { write: async planId => {
      await api(root + '/templates/' + encodeURIComponent(item.id), { method: 'PUT', body: jsonBody({ planId }) })
    } }
    if (!ready || budget == null || (mode === 'payg' && !budget)) return { problem: '请检查地区、供应选项与报价' }
    return { write: async (planId, name) => {
      await api(root + '/templates' + (item ? '/' + encodeURIComponent(item.id) : ''), {
        method: item ? 'PUT' : 'POST',
        body: jsonBody({ accountId, planId, name: item?.name ?? name, billingMode: mode,
          slotsPerPool: slots, slotTrafficBytes: Math.round(quota * gib), slotDeviceLimit: devices,
          candidateRegions, poolBudgetCents: budget, enabled, protocolId, speedOptionId, ipOptionId,
          trafficPlanNumber: mode === 'plan' ? trafficPlanNumber || null : null }),
      })
    } }
  })
  return <>
    <FormField label="地区">
      <div className="content-stack">
        {candidateRegions.map((id, index) => {
          const region = selectableRegions.find(region => region.id === id)
          return <div key={id} className="supply-actions">
            <span>{region ? region.country + ' · ' + region.city : '已保存地区 ' + (index + 1)}</span>
            <Button onClick={() => { touch(); setRegions(list => list.filter(value => value !== id)) }}>移除</Button>
          </div>
        })}
        {candidateRegions.length < 20 && <Select label="添加地区" value="" onChange={id => { if (id) { touch(); setRegions(list => [...list, id]) } }}
          disabled={!selectableRegions.some(region => !candidateRegions.includes(region.id))}
          options={[{ value: '', label: loading ? '正在读取目录' : selectableRegions.length ? '添加地区' : '暂无可选地区' },
            ...selectableRegions.filter(region => !candidateRegions.includes(region.id))
              .map(region => ({ value: region.id, label: region.country + ' · ' + region.city }))]} />}
      </div>
    </FormField>
    {ranges.map(field => <FormField key={field.label} label={field.label}>{c =>
      <Select id={c.id} value={String(field.value)} onChange={v => { touch(); field.change(Number(v)) }}
        options={[...new Set([...field.options, field.value])].sort((a, b) => a - b).map(n => ({ value: String(n), label: n + field.unit }))} />}
    </FormField>)}
    <details open={!item} className="supply-options">
      <summary>供应选项</summary>
      <SwitchRow label="启用供应" checked={enabled} onChange={v => { touch(); setEnabled(v) }} />
      <FormField label="计费方式">{c => <Select id={c.id} value={mode} onChange={v => { touch(); setMode(v) }}
        options={[{ value: 'plan', label: '订阅' }, { value: 'payg', label: '按量' }]} />}</FormField>
      {mode === 'payg' && <FormField label="月支出上限">{c => <Select id={c.id} value={String(cap)} onChange={v => { touch(); setCap(Number(v)) }}
        options={[...new Set([0, 100, 200, 500, 1000, 2000, 5000, 10000, cap])].map(n => ({ value: String(n), label: n ? money(n) : '请选择' }))} />}</FormField>}
    {choices.map(field => {
      const placeholder = !candidateRegions.length && field.placeholder ? field.placeholder : '暂无可选项'
      const current = field.value && !field.options.some(option => option.value === field.value)
      return <FormField key={field.label} label={field.label}>{c =>
        <Select id={c.id} value={field.value} onChange={v => { touch(); field.change(v) }} disabled={!field.options.length}
          options={[{ value: '', label: loading ? '正在读取目录' : field.options.length ? '请选择' : placeholder, disabled: true },
            ...field.options, ...(current ? [{ value: field.value, label: '已保存选项', disabled: true }] : [])]} />}
      </FormField>
    })}
    {status !== 'connected' && <p>请在上游供应账户页测试连接</p>}
    {problems.map(problem => <p role="alert" key={problem}>{problem}</p>)}
    {problems.length > 0 && <Button onClick={() => reload(v => v + 1)}>重新读取目录</Button>}
    </details>
    <FormField label="成本与毛利" hintTip="按供应月价、槽数和套餐时长分摊，永久套餐按 30 天估算">
      <span>预估成本 {cost == null ? '—' : money(cost)} · 毛利 {cost == null || price == null || !Number.isSafeInteger(price) || price < 0 ? '—' : money(price - cost)}</span>
    </FormField>
  </>
}
