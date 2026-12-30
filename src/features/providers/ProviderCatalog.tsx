import { useState, type ReactNode } from 'react'
import type { CatalogCountryRegionsResponse, GetPaygRateResponse, TrafficPlanCatalog, WorkspaceListResponse } from '../../../worker/providers/mitce/types'
import { Button } from '../../ui/Button'
import { DetailList } from '../../ui/DetailList'
import { FormField } from '../../ui/FormField'
import { Select } from '../../ui/Select'
import { traffic, useSupply } from './supply'
import { amount, optionLabel, planPrices, useRegionOptions, type CatalogResponse } from './provider-catalog'

const subscription: Record<string, string> = { active: '订阅中', past_due: '已逾期', ended: '已结束' }
const show = (value: number | null | undefined, format: (n: number) => string = String) =>
  value == null ? '—' : format(value)

function Records({ title, headers, rows, empty }: { title: string; headers: string[]; rows: ReactNode[][]; empty: string }) {
  return <section>
    <h3>{title}</h3>
    {rows.length ? <div className="supply-table"><table aria-label={title}>
      <thead><tr>{headers.map(header => <th scope="col" key={header}>{header}</th>)}</tr></thead>
      <tbody>{rows.map(([id, ...cells]) => <tr key={String(id)}>
        {cells.map((cell, index) => <td data-label={headers[index]} key={headers[index]}>{cell}</td>)}
      </tr>)}</tbody>
    </table></div> : <p>{empty}</p>}
  </section>
}

export function ProviderCatalog({ path: url }: { path: string }) {
  const [version, refresh] = useState(0)
  const [country, setCountry] = useState('')
  const [city, setCity] = useState('')
  const catalog = useSupply<CatalogResponse>(url && url + '/catalog', version)
  const rate = useSupply<GetPaygRateResponse>(url && url + '/payg-rate', version)
  const workspaces = useSupply<WorkspaceListResponse>(url && url + '/workspaces', version)
  const plans = useSupply<TrafficPlanCatalog>(url && url + '/traffic-plans', version)
  const countries = catalog.data?.countries ?? []
  const countryCode = countries.some(item => item.code === country) ? country : countries[0]?.code
  const cities = useSupply<CatalogCountryRegionsResponse>(url && countryCode ? url + '/catalog/countries/' + encodeURIComponent(countryCode) : '', version)
  const regions = cities.data?.regions ?? []
  const region = regions.find(item => item.id === city) ?? regions[0]
  const { protocols, speed } = useRegionOptions(url, region ? [region.id] : [], version)
  const errors = [...new Set([catalog.error, rate.error, workspaces.error, plans.error, cities.error, protocols.error, speed.error].filter(Boolean))]
  const loading = !!url && [catalog, rate, workspaces, plans, ...(countryCode ? [cities] : []), ...(region ? [protocols, speed] : [])]
    .some(result => !result.data && !result.error)

  return <div className="content-stack mitce-catalog">
    <div className="supply-actions">
      <Button loading={loading} onClick={() => refresh(v => v + 1)}>刷新目录</Button>
      {rate.data && <span>最低按量单价 {show(rate.data.lowestRatePerGb, value => amount(value) + '/GB')}</span>}
    </div>
    {errors.map(error => <p key={error} role="alert">{error}</p>)}
    {workspaces.data && <Records title="工作区详情" headers={['名称', '当前方案', '计费方式', '订阅状态', '已用 / 额度', '到期时间']}
      rows={(workspaces.data.workspaces ?? []).filter(item => !item.deleted).map(item => {
        const details = plans.data?.workspaces.find(row => row.number === item.number)
        const status = details?.subscriptionStatus ? subscription[details.subscriptionStatus]
          : item.plan_paused ? '已暂停' : item.subscription_active === true ? '订阅中' : item.subscription_active === false ? '无有效订阅' : '—'
        return [item.number, item.name, details?.planName ?? item.plan_name ?? '—', item.billing_mode === 'plan' ? '订阅' : item.billing_mode === 'payg' ? '按量' : '—',
          status, [show(details?.usedBytes, traffic), show(details?.allowanceBytes, traffic)].join(' / '), show(details?.termEnd, date => new Date(date).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }))]
      })} empty="暂无工作区" />}
    {plans.data && <Records title="流量方案" headers={['名称', '价格', '流量', '网络上限', '并发 IP 上限', '速率上限']}
      rows={plans.data.plans.map(plan => [plan.number, plan.name,
        [planPrices(plan), plan.resetPrice == null ? '' : '重置 ' + amount(plan.resetPrice)].filter(Boolean).join(' · ') || '—',
        show(plan.allowanceBytes, traffic), show(plan.networkLimit), show(plan.maxConcurrentIps),
        show(plan.maxSpeedMbps, value => value + ' Mbps')])} empty="暂无流量方案" />}
    {catalog.data && <h3>地区单价与网络选项</h3>}
    {catalog.data && <>
      {countries.length ? <FormField label="国家或地区">{({ id }) =>
        <Select id={id} value={countryCode ?? ''} onChange={code => { setCountry(code); setCity('') }}
          options={countries.map(item => ({ value: item.code, label: item.name }))} />}
      </FormField> : <p>暂无目录地区</p>}
      {cities.data && (regions.length ? <>
        <DetailList items={regions.map(item => ({
          id: item.id, label: item.city,
          value: `${show(item.baseRate, amount)}/GB${item.available ? '' : ' · 暂不可用'}`,
        }))} />
        <FormField label="查看城市">{({ id }) => <Select id={id} value={region?.id ?? ''} onChange={setCity}
          options={regions.map(item => ({ value: item.id, label: item.city }))} />}</FormField>
      </> : <p>此地区暂无城市</p>)}
      <p>并发 IP · {catalog.data.ipOptions?.filter(item => item.enabled).map(item => optionLabel(item, '个')).join('、') || '暂无可用并发 IP 选项'}</p>
    </>}
    {protocols.data && <p>协议 · {protocols.data.protocols.map(item => item.name).join('、') || '此城市暂无协议'}</p>}
    {speed.data && <p>速率 · {speed.data.regions.find(item => item.id === region?.id)?.speedOptions.filter(item => item.enabled)
      .map(item => optionLabel(item, 'Mbps')).join('、') || '此城市暂无速率选项'}</p>}
  </div>
}
