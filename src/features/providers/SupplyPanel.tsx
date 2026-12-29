import { SupplyFocus } from './SupplyFocus'
import type { ProviderAccount } from '../../../shared/provider-accounts'
import { useState } from 'react'
import { api, jsonBody } from '../../app/api'
import { useAssignmentUserSearch } from '../plans/use-assignment-user-search'
import { Button } from '../../ui/Button'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { Input } from '../../ui/Controls'
import { FormField } from '../../ui/FormField'
import { Select } from '../../ui/Select'
import { SettingsSection } from '../../ui/patterns/SettingsPage'
import { RowActions } from '../../ui/RowActions'
import './supply.css'
import { failure, money, rate, root, traffic, useSupply, type Pool, type Slot, type Summary, type Template } from './supply'

const statuses: Record<string, string> = {
  pending: '待开通', provisioning: '开通中', active: '使用中', paused: '已暂停', exhausted: '已耗尽',
  closed: '已关闭', failed: '失败', expired: '已过期', released: '已释放',
}
const labels = { pause: '暂停', resume: '恢复', close: '关闭', release: '释放', rotate: '轮替', migrate: '换地区' }
const renew = { auto: '自动续费', manual: '手动续费', cancelled: '已取消续费' }
const mode = (value: string) => value === 'plan' ? '订阅' : '按量'
const enc = encodeURIComponent
type Request = { title: string; description: string; path: string; body?: object; danger?: boolean; regions?: string[]; remove?: boolean }
type Ask = (request: Request) => void
type Account = { id: string; name: string }

function Allocation({ templates, accounts, ask }: { templates: Template[]; accounts: Account[]; ask: Ask }) {
  const [query, search] = useState('')
  const users = useAssignmentUserSearch(query)
  const [user, pick] = useState('')
  const [id, choose] = useState('')
  const [region, change] = useState('')
  const t = templates.find(item => item.id === id) ?? templates[0]
  const label = (item: Template) => [item.name, accounts.find(a => a.id === item.accountId)?.name].filter(Boolean).join(' · ')
  const target = users.find(u => u.id === user)
  if (!t) return <p className="supply-empty">请先启用供应来源</p>
  return <SettingsSection title="手动分配">
    <div className="sp-form-stack">
      <FormField label="供应来源">{c => <Select id={c.id} value={t.id} onChange={v => { choose(v); change('') }}
        options={templates.map(item => ({ value: item.id, label: label(item) }))} />}</FormField>
      <FormField label="搜索用户">{c => <Input {...c} value={query} onChange={e => { search(e.target.value); pick('') }} />}</FormField>
      <FormField label="目标用户">{c => <Select id={c.id} value={user} onChange={pick}
        options={[{ value: '', label: users.length ? '选择用户' : '暂无用户' }, ...users.map(u => ({ value: u.id, label: u.username }))]} />}</FormField>
      <FormField label="地区">{c => <Select id={c.id} value={region} onChange={change}
        options={[{ value: '', label: '自动选择' }, ...t.candidateRegions.map(value => ({ value, label: value }))]} />}</FormField>
      <Button disabled={!target} onClick={() => target && ask({ title: '分配槽位',
        description: [target.username, label(t), region || '自动选择地区', '启用自动开通后可能产生费用'].join(' · '),
        path: '/slots/allocate', body: { templateId: t.id, userId: user, region: region || undefined } })}>分配槽位</Button>
    </div>
  </SettingsSection>
}

function SlotCard({ slot: s, template, ask }: { slot: Slot; template?: Template; ask: Ask }) {
  const actions: (keyof typeof labels)[] = []
  if (s.status === 'active') actions.push('pause', 'migrate', 'rotate')
  if (s.status === 'paused') actions.push('resume')
  if (['pending', 'active', 'paused', 'expired', 'failed'].includes(s.status)) actions.push('release')
  return <SettingsSection title={s.userLabel || '未知用户'}>
    <p>{s.region} · {statuses[s.status]} · {template?.name}</p>
    <p>已用 {traffic(s.usedBytes)} / {traffic(s.trafficQuotaBytes)} · 设备上限 {s.deviceLimit}</p>
    <p>成本 {money(s.costCents)} · 到期 {s.expiresAt ? new Date(s.expiresAt).toLocaleDateString('zh-CN') : '—'}</p>
    {!!actions.length && <RowActions label="槽位操作" actions={actions.map(action => ({
      label: labels[action], danger: action === 'release', onClick: () => ask({
        title: labels[action] + '槽位', description: s.userLabel + ' · ' + s.region,
        path: '/slots/' + enc(s.id) + '/' + action, danger: action === 'release' || action === 'rotate',
        regions: action === 'migrate' ? template?.candidateRegions.filter(r => r !== s.region) ?? [] : undefined,
      }),
    }))} />}
  </SettingsSection>
}

export function SupplyPanel({ accounts, focus, slotId, userId, onChanged }: {
  accounts: ProviderAccount[]; focus?: string; slotId?: string; userId?: string; onChanged?: () => void
}) {
  const [selected, setAccount] = useState('')
  const accountId = accounts.find(a => a.id === selected)?.id ?? accounts[0]?.id
  const [selectedPool, selectPool] = useState<{ id: string; number?: number } | undefined>(focus ? { id: focus } : undefined)
  const [back, setBack] = useState(false)
  const [version, refresh] = useState(0)
  const [request, confirm] = useState<Request>()
  const [region, setRegion] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, notify] = useState('')
  const [allocate, showAllocation] = useState(false)
  const [creating, setCreating] = useState(false)
  const templates = useSupply<{ templates: Template[] }>('/templates', version)
  const slots = useSupply<{ slots: Slot[] }>(userId || (slotId && !back) ? '/slots' : '', version)
  const target = slots.data?.slots?.find(s => s.id === slotId)
  const pool = selectedPool?.id ?? target?.poolId
  const path = '/' + enc(accountId) + '/pools'
  const list = useSupply<{ pools: Pool[] }>(!userId && accountId && !pool ? path : '', version)
  const detail = useSupply<{ pool: Pool; slots: Slot[] }>(pool ? '/pools/' + enc(pool) : '', version)
  const usage = useSupply<Summary>(pool ? '/usage' : '', version)
  const all = templates.data?.templates ?? []
  const items = all.filter(t => t.accountId === accountId)
  const pools = detail.data ? [detail.data.pool] : list.data?.pools ?? []
  const rows = detail.data?.slots ?? slots.data?.slots?.filter(s => s.userId === userId) ?? []
  const problem = list.error || detail.error || slots.error
  const ready = userId ? slots.data : pool ? detail.data : list.data
  function done(message: string) {
    notify(message)
    setCreating(false)
    if (message) onChanged?.()
    showAllocation(false)
    confirm(undefined)
    refresh(v => v + 1)
  }
  function ask(next: Request) {
    setError('')
    setRegion(next.regions?.[0] ?? '')
    confirm(next)
  }
  async function submit(r: Request) {
    setBusy(true)
    setError('')
    try {
      await api(root + r.path, { method: r.remove ? 'DELETE' : 'POST',
        body: r.regions ? jsonBody({ region: region.trim() }) : r.body ? jsonBody(r.body) : undefined })
      done(r.title + '已提交')
    } catch (e) {
      setError(failure(e))
    } finally {
      setBusy(false)
    }
  }
  if (!userId && !accounts.length) return null
  return <div className="content-stack supply-fields">
    <div className="supply-actions">
      <h2>{userId ? '槽位' : pool ? '供应池详情' : '供应池'}</h2>
      {!userId && !pool && accounts.length > 1 && <FormField label="供应账户">{c => <Select id={c.id} value={accountId}
        onChange={v => { setAccount(v); done('') }} options={accounts.map(a => ({ value: a.id, label: a.name }))} />}</FormField>}
      {pool && <Button onClick={() => { setBack(true); selectPool(undefined); notify('') }}>返回池列表</Button>}
      <RowActions label={userId ? '刷新槽位' : '供应池管理'} actions={[
        { label: '刷新', onClick: () => done('') },
        ...(!userId && !pool ? [
          { label: '管理供应来源', onClick: () => { setCreating(!creating); showAllocation(false) } },
          { label: '手动分配', onClick: () => { showAllocation(!allocate); setCreating(false) } },
        ] : []),
      ]} />
    </div>
    {notice && <p role="status">{notice}</p>}
    {(templates.error || usage.error) && <p role="alert">{templates.error || usage.error}</p>}
    {slotId && slots.data && !target && <p role="status">未找到指定槽位</p>}
    {problem ? <p role="alert">{problem}</p> : !ready ? <p role="status">正在加载</p> : <>
      {allocate && <Allocation accounts={accounts} templates={all.filter(t => t.enabled)} ask={ask} />}
      {creating && (!items.length ? <p>暂无供应来源</p> : items.map(t =>
        <div className="supply-actions" key={t.id}>
          <span>{t.name} · 每池 {t.slotsPerPool} 槽 · {t.planId ? '已关联套餐' : '未关联套餐'}</span>
          <RowActions label={t.name + ' 的操作'} actions={[
            { label: '创建供应池', disabled: !t.enabled, onClick: () => ask({ title: '创建供应池', description: t.name + ' · 开启自动开通后可能产生费用',
              path, body: { templateId: t.id } }) },
            { label: '删除来源', danger: true, onClick: () => ask({ title: '删除来源', description: t.name, path: '/templates/' + enc(t.id), remove: true, danger: true }) },
          ]} />
        </div>))}
      {!userId && (!pools.length ? <p className="supply-empty">暂无供应池</p> :
        <div className="supply-grid">{pools.map((p, index) => {
          const name = (all.find(t => t.id === p.templateId)?.name ?? mode(p.billingMode)) + (p.workspaceNumber == null ? pool && !selectedPool?.number ? ' · 供应池' : ' · 供应池 ' + (selectedPool?.number ?? index + 1) : ' · 工作区 ' + p.workspaceNumber)
          const actions: (keyof typeof labels)[] = []
          if (p.status === 'active') actions.push('pause')
          if (p.status === 'paused') actions.push('resume')
          if (p.status !== 'closed') actions.push('close')
          return <SupplyFocus key={p.id} active={focus === p.id}><SettingsSection title={name}>
            <p>{statuses[p.status]} · {mode(p.billingMode)} · {renew[p.renewStatus]}</p>
            <p>槽位 {p.slotsUsed} / {p.slotCapacity} · 填充率 {rate(p.fillRate)}</p>
            <p>已用 {traffic(p.usedBytes)} / {traffic(p.allowanceBytes)}</p>
            <p>月成本 {money(p.monthlyCostCents)}{p.cycleEndAt && ' · 周期截至 ' + new Date(p.cycleEndAt).toLocaleDateString('zh-CN')}</p>
            <div className="supply-actions">
              {!pool && <Button onClick={() => { selectPool({ id: p.id, number: index + 1 }); notify('') }}>查看详情</Button>}
              {!!actions.length && <RowActions label="供应池操作" actions={actions.map(action => ({
                label: labels[action], danger: action === 'close', onClick: () => ask({ title: labels[action] + '供应池',
                  description: name, path: '/pools/' + enc(p.id) + '/' + action, danger: action === 'close' }),
              }))} />}
            </div>
          </SettingsSection></SupplyFocus>
        })}</div>)}
      {(pool || userId) && (rows.length ? <div className="supply-grid">{rows.map(s =>
        <SupplyFocus key={s.id} active={slotId === s.id}>
          <SlotCard slot={s} template={all.find(t => t.id === s.templateId)} ask={ask} />
        </SupplyFocus>)}</div> : <p className="supply-empty">暂无槽位</p>)}
      {usage.data && <><h3>用量与成本</h3><Usage data={{
        pools: usage.data.pools.filter(p => p.poolId === pool),
        slots: usage.data.slots.filter(s => rows.some(row => row.id === s.slotId)),
      }} slots={rows} /></>}
    </>}
    {request && <ConfirmDialog open title={request.title} description={request.description} confirmLabel="确认操作"
      busy={busy} danger={request.danger} confirmDisabled={!!request.regions && !region.trim()}
      onClose={() => confirm(undefined)} onConfirm={() => void submit(request)}>
      {request.regions && <FormField label="目标地区">{c => request.regions?.length ?
        <Select id={c.id} value={region} onChange={setRegion} options={request.regions.map(value => ({ value, label: value }))} /> :
        <span>暂无其他地区</span>}</FormField>}
      {error && <p role="alert">{error}</p>}
    </ConfirmDialog>}
  </div>
}

function Usage({ data, slots }: { data: Summary; slots: Slot[] }) {
  if (!data.pools.length && !data.slots.length) return <p className="supply-empty">暂无用量记录</p>
  const poolNames = new Map(data.pools.map((p, i) => [p.poolId, '供应池 ' + (i + 1)]))
  const bySlot = new Map(slots.map(s => [s.id, s]))
  return <div className="supply-grid">
    {data.pools.map(p => <SettingsSection key={p.poolId} title={poolNames.get(p.poolId)}>
      <p>填充率 {rate(p.fillRate)} · 已用 {traffic(p.usedBytes)} · 成本 {money(p.costCents)}</p>
    </SettingsSection>)}
    {data.slots.map((s, i) => {
      const row = bySlot.get(s.slotId)
      return <SettingsSection key={s.slotId} title={row ? [row.userLabel, row.region, poolNames.get(row.poolId)].filter(Boolean).join(' · ') : '槽位 ' + (i + 1)}>
        <p>已用 {traffic(s.usedBytes)} · 成本 {money(s.costCents)}</p>
      </SettingsSection>
    })}
  </div>
}
