import { useSearchParams } from 'react-router-dom'
import { tabs, providerSelection } from './provider-links'
import { SupplyFocus } from './SupplyFocus'
import { useEffect, useState, type FormEvent } from 'react'
import { Switch } from '../../ui/Switch'
import { SupplyPanel } from './SupplyPanel'
import { root } from './supply'
import './supply.css'
import type { ProviderAccount } from '../../../shared/provider-accounts'
import type { CatalogCountryRegionsResponse, CatalogResponse, GetPaygRateResponse } from '../../../worker/providers/mitce/types'
import { api } from '../../app/api'
import { adminDomains } from '../../app/navigation'
import { Button } from '../../ui/Button'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { Input } from '../../ui/Controls'
import { DetailList } from '../../ui/DetailList'
import { FormActions, FormField } from '../../ui/FormField'
import { ModuleTabs } from '../../ui/SectionTabs'
import { Select } from '../../ui/Select'
import { SettingsPage, SettingsSection } from '../../ui/patterns/SettingsPage'

const opsNav = adminDomains.find(domain => domain.to === '/delivery/tickets')?.section
const endpoint = '/api/admin/provider-accounts'
const statusLabels = { untested: '未测试', connected: '已连接', failed: '连接失败' }
const dollars = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'USD', maximumFractionDigits: 6 })
const amount = (microUsd: number) => dollars.format(microUsd / 1_000_000)
const message = (error: unknown) => error instanceof Error ? error.message : '操作失败，请重试'

export function ProviderAccountsPage() {
  const [params, setParams] = useSearchParams()
  const { tab, focus } = providerSelection(params)
  const [accounts, setAccounts] = useState<ProviderAccount[] | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    api<{ accounts: ProviderAccount[] }>(endpoint, { signal: controller.signal }).then(
      data => setAccounts(data.accounts),
      cause => { if (!controller.signal.aborted) setError(message(cause)) },
    )
    return () => controller.abort()
  }, [attempt])

  function update(id: string | undefined, account: ProviderAccount | null) {
    setAccounts(current => {
      const remaining = (current ?? []).filter(item => item.id !== id)
      if (account) remaining.push(account)
      return remaining.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    })
  }

  return <SettingsPage title="上游供应" width="list" navigation={opsNav && <ModuleTabs {...opsNav} />}>
    <div className="content-stack">
      {error && <SettingsSection error={error} onRetry={() => { setError(''); setAttempt(value => value + 1) }}>{null}</SettingsSection>}
      {!error && accounts === null && <p role="status">正在加载供应账户</p>}
      {accounts && <div className="supply-actions">
        {Object.entries(tabs).map(([key, label]) =>
          <Button key={label} aria-pressed={tab === label} variant={tab === label ? 'primary' : 'secondary'} onClick={() => setParams({ tab: key })}>{label}</Button>)}
      </div>}
      {accounts && tab !== '账户' && <SupplyPanel key={tab + ':' + focus} tab={tab} focus={focus} accounts={accounts} />}
      {tab === '账户' && accounts && focus && !accounts.some(a => a.id === focus) && <p role="status">未找到指定账户</p>}
      {tab === '账户' && <div className="supply-grid">
        {accounts?.map(account => <SupplyFocus key={account.id} active={focus === account.id}>
          <AccountCard account={account} onChange={next => update(account.id, next)} />
        </SupplyFocus>)}
        {accounts !== null && <AccountCard onChange={next => update(undefined, next)} />}
      </div>}
    </div>
  </SettingsPage>
}

function AccountCard({ account, onChange }: {
  account?: ProviderAccount
  onChange: (account: ProviderAccount | null) => void
}) {
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [toggle, setToggle] = useState<boolean | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [catalogVersion, setCatalogVersion] = useState(0)
  const path = account ? `${endpoint}/${account.id}` : endpoint

  async function run(action: string, work: () => Promise<void>) {
    setBusy(action)
    setError('')
    setNotice('')
    try {
      await work()
    } catch (cause) {
      setError(message(cause))
    } finally {
      setBusy('')
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const fields = new FormData(form)
    const name = String(fields.get('name')).trim()
    const apiKey = String(fields.get('apiKey')).trim()
    void run('save', async () => {
      const result = await api<{ account: ProviderAccount }>(path, {
        method: account ? 'PATCH' : 'POST',
        body: JSON.stringify({ name, ...(apiKey && { apiKey }) }),
      })
      form.reset()
      if (apiKey) setCatalogVersion(version => version + 1)
      onChange(result.account)
      setNotice('已保存')
    })
  }

  function testConnection() {
    void run('test', async () => {
      try {
        const result = await api<{ account: ProviderAccount }>(`${path}/test`, { method: 'POST' })
        onChange(result.account)
      } catch (cause) {
        const data = await api<{ accounts: ProviderAccount[] }>(endpoint).catch(() => null)
        const current = data?.accounts.find(item => item.id === account?.id)
        if (current) onChange(current)
        throw cause
      }
    })
  }

  return <SettingsSection title={account?.name ?? '添加 Mitce 账户'}>
    {account && <DetailList variant="summary" items={[
      { id: 'key', label: '金钥', value: account.apiKeyConfigured ? `已配置 ${account.apiKeyMasked}` : '未配置' },
      { id: 'status', label: '状态', value: statusLabels[account.status] },
      { id: 'balance', label: '余额', value: account.balanceMicroUsd === null ? '—' : amount(account.balanceMicroUsd) },
      { id: 'workspaces', label: '工作区', value: account.workspaceCount ?? '—' },
      { id: 'last-test', label: '最近测试', value: account.lastTestedAt ? new Date(account.lastTestedAt).toLocaleString('zh-CN') : '—' },
    ]} />}
    <form className="sp-form-stack" onSubmit={save}>
      {account && <FormField label="自动开通" hintTip="默认关闭，仅记录分配任务，开启后会真实开通并可能产生费用">
        {c => <Switch id={c.id} ariaLabel="自动开通" disabled={!!busy} checked={!!account.autoProvisionEnabled} onChange={setToggle} />}
      </FormField>}
      <FormField label="账户名称">{control => <Input {...control} name="name" defaultValue={account?.name} maxLength={80} required />}</FormField>
      <FormField label="Mitce 金钥" hintTip={account ? '留空保留已保存的金钥，填写新金钥可替换' : '在 Mitce 控制台创建 API 金钥后填入此处'}>
        {control => <Input {...control} name="apiKey" type="password" autoComplete="new-password" maxLength={68} required={!account} />}
      </FormField>
      <FormActions>
        <Button type="submit" variant="primary" loading={busy === 'save'} disabled={!!busy}>保存账户</Button>
        {account && <>
          <Button onClick={testConnection} loading={busy === 'test'} disabled={!!busy}>测试连接</Button>
          <Button onClick={() => setConfirmDelete(true)} disabled={!!busy}>删除账户</Button>
        </>}
      </FormActions>
    </form>
    {error ? <p role="alert">{error}</p> : (notice || account?.lastTestMessage) && <p role="status">{notice || account?.lastTestMessage}</p>}
    {account && <>
      <ConfirmDialog open={toggle !== null} title={toggle ? '开启自动开通' : '关闭自动开通'}
        description={toggle ? '开启后会真实开通上游服务，可能产生费用' : '关闭后新分配仅记录任务'}
        confirmLabel={toggle ? '确认开启' : '确认关闭'} danger={!!toggle} busy={busy === 'toggle'}
        onClose={() => setToggle(null)} onConfirm={() => void run('toggle', async () => {
          const enabled = !!toggle
          try {
            await api(root + '/' + encodeURIComponent(account.id) + '/auto-provision', { method: 'PUT', body: JSON.stringify({ enabled }) })
            onChange({ ...account, autoProvisionEnabled: enabled })
            setNotice(enabled ? '已开启自动开通' : '已关闭自动开通')
          } finally {
            setToggle(null)
          }
        })} />
      <ProviderCatalog key={catalogVersion} path={path} />
      <ConfirmDialog open={confirmDelete} title="删除供应账户" description="删除后将移除此账户及其保存的金钥"
        confirmLabel="确认删除" danger busy={busy === 'delete'} onClose={() => setConfirmDelete(false)}
        onConfirm={() => void run('delete', async () => {
          try {
            await api(path, { method: 'DELETE' })
            onChange(null)
          } finally {
            setConfirmDelete(false)
          }
        })} />
    </>}
  </SettingsSection>
}

function ProviderCatalog({ path }: { path: string }) {
  const [catalog, setCatalog] = useState<CatalogResponse | null>(null)
  const [rate, setRate] = useState<number | null>(null)
  const [country, setCountry] = useState('')
  const [regions, setRegions] = useState<CatalogCountryRegionsResponse['regions']>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function load(countryCode?: string) {
    setBusy(true)
    setError('')
    try {
      if (countryCode === undefined) {
        const [data, price] = await Promise.all([
          api<CatalogResponse>(`${path}/catalog`),
          api<GetPaygRateResponse>(`${path}/payg-rate`),
        ])
        setCatalog(data)
        setRate(price.lowestRatePerGb)
        countryCode = data.countries.some(item => item.code === country) ? country : data.countries[0]?.code ?? ''
      }
      setCountry(countryCode)
      setRegions([])
      if (countryCode) {
        const data = await api<CatalogCountryRegionsResponse>(`${path}/catalog/countries/${encodeURIComponent(countryCode)}`)
        setRegions(data.regions)
      }
    } catch (cause) {
      setError(message(cause))
    } finally {
      setBusy(false)
    }
  }

  return <div className="content-stack">
    <Button loading={busy} onClick={() => void load()}>{catalog ? '刷新目录' : '查看目录'}</Button>
    {error && <p role="alert">{error}</p>}
    {catalog && <>
      <p>最低按量单价 {rate === null ? '—' : `${amount(rate)}/GB`}</p>
      {catalog.countries.length ? <FormField label="国家或地区">{({ id }) =>
        <Select id={id} value={country} disabled={busy} onChange={code => void load(code)}
          options={catalog.countries.map(item => ({ value: item.code, label: item.name }))} />}
      </FormField> : <p className="supply-empty">暂无目录地区</p>}
      {!busy && !error && country && (regions.length ? <DetailList items={regions.map(region => ({
        id: region.id, label: region.city,
        value: `${amount(region.baseRate)}/GB${region.available ? '' : ' · 暂不可用'}`,
      }))} /> : <p className="supply-empty">此地区暂无可查看的城市</p>)}
    </>}
  </div>
}
