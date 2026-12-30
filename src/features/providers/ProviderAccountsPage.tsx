import { PageHeaderSlots } from '../../ui/page-header-slots'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { sourcesAnchor } from '../../app/navigation'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { SourcesPage } from '../catalog/SourcesPage'
import { providerSelection } from './provider-links'
import { SupplyFocus } from './SupplyFocus'
import { useContext, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { Switch } from '../../ui/Switch'
import { SupplyPanel } from './SupplyPanel'
import { ProviderCatalog } from './ProviderCatalog'
import { accountEndpoint as endpoint, accountPath, amount } from './provider-catalog'
import { root } from './supply'
import './supply.css'
import type { ProviderAccount } from '../../../shared/provider-accounts'
import { api } from '../../app/api'
import { RowActions } from '../../ui/RowActions'
import { Button } from '../../ui/Button'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { Input } from '../../ui/Controls'
import { DetailList } from '../../ui/DetailList'
import { FormActions, FormField } from '../../ui/FormField'
import { SettingsPage, SettingsSection } from '../../ui/patterns/SettingsPage'

const views = [
  { value: 'mitce', label: 'Mitce' },
  { value: 'sources', label: '远程订阅' },
] as const
type UpstreamView = (typeof views)[number]['value']

const statusLabels = { untested: '未测试', connected: '已连接', failed: '连接失败' }
const message = (error: unknown) => error instanceof Error ? error.message : '操作失败，请重试'

export function ProviderAccountsPage() {
  const slots = useContext(PageHeaderSlots)
  const [params] = useSearchParams()
  const { hash } = useLocation()
  const navigate = useNavigate()
  const view = hash === sourcesAnchor || params.get('view') === 'sources' ? 'sources' : 'mitce'
  const panel = useRef<HTMLDivElement>(null)
  const scrollPositions = useRef({ mitce: 0, sources: 0 })
  const switching = useRef(false)
  useLayoutEffect(() => {
    if (!switching.current) return
    switching.current = false
    panel.current?.closest('.workspace-content')?.scrollTo({ top: scrollPositions.current[view], behavior: 'instant' })
  }, [view])

  function selectView(next: UpstreamView) {
    if (next === view) return
    scrollPositions.current[view] = panel.current?.closest('.workspace-content')?.scrollTop ?? 0
    switching.current = true
    const search = new URLSearchParams(params)
    search.set('view', next)
    void navigate({ search: search.toString(), hash: hash === sourcesAnchor ? '' : hash }, { replace: true })
  }
  const { tab, focus } = providerSelection(params)
  const [adding, setAdding] = useState(false)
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

  return <SettingsPage title="上游" width="list"
    actions={view === 'mitce' && <Button variant={adding ? 'secondary' : 'primary'} disabled={!accounts}
      onClick={() => {
        if (accounts?.length) setAdding(!adding)
        else panel.current?.querySelector<HTMLInputElement>('input[name=name]')?.focus()
      }}>{adding ? '取消添加' : '添加账户'}</Button>}
    navigation={
    <SegmentedControl<UpstreamView> label="上游标签页" value={view} options={[...views]} onChange={selectView} />
  }>
    <div ref={panel} hidden={view !== 'mitce'} role="region" aria-label="Mitce">
      <div className="content-stack">
        {error && <SettingsSection error={error} onRetry={() => { setError(''); setAttempt(value => value + 1) }}>{null}</SettingsSection>}
        {!error && accounts === null && <p role="status">正在加载供应账户</p>}
        {tab === '账户' && accounts && focus && !accounts.some(a => a.id === focus) && <p role="status">未找到指定账户</p>}
        <div className="supply-grid">
          {accounts && (!accounts.length || adding) && <AccountCard onChange={next => { update(undefined, next); setAdding(false) }} />}
          {accounts?.map(account => <SupplyFocus key={account.id} active={focus === account.id}>
            <AccountCard account={account} onChange={next => update(account.id, next)} />
          </SupplyFocus>)}
        </div>
        {accounts && <SupplyPanel key={tab + focus} accounts={accounts}
          focus={tab === '供应池' ? focus : undefined} slotId={tab === '槽位' ? focus : undefined} />}
      </div>
    </div>
    <div hidden={view !== 'sources'}>
      <PageHeaderSlots value={view === 'sources' ? slots : null}>
        <SourcesPage active={view === 'sources'} />
      </PageHeaderSlots>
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
  const [editing, setEditing] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [catalogVersion, setCatalogVersion] = useState(0)
  const path = account ? accountPath(account.id) : endpoint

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
      setEditing(false)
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

      {account && <FormField label="自动开通" hintTip="默认关闭，仅记录分配任务，开启后会真实开通并可能产生费用">
        {c => <Switch id={c.id} ariaLabel="自动开通" disabled={!!busy} checked={!!account.autoProvisionEnabled} onChange={setToggle} />}
      </FormField>}
      {account && <div className="supply-actions">
        <Button onClick={testConnection} loading={busy === 'test'} disabled={!!busy}>测试连接</Button>
        <RowActions label="账户操作" actions={[
          { label: editing ? '取消编辑' : '编辑账户', disabled: !!busy, onClick: () => setEditing(!editing) },
          { label: '删除账户', danger: true, disabled: !!busy, onClick: () => setConfirmDelete(true) },
        ]} />
      </div>}
      {(!account || editing) && <form className="sp-form-stack" onSubmit={save}>
      <FormField label="账户名称">{control => <Input {...control} name="name" defaultValue={account?.name} maxLength={80} required />}</FormField>
      <FormField label="Mitce 金钥" hintTip={account ? '留空保留已保存的金钥，填写新金钥可替换' : '在 Mitce 控制台创建 API 金钥后填入此处'}>
        {control => <Input {...control} name="apiKey" type="password" autoComplete="new-password" maxLength={68} required={!account} />}
      </FormField>
      <FormActions>
        <Button type="submit" variant={account ? 'secondary' : 'primary'} loading={busy === 'save'} disabled={!!busy}>保存账户</Button>
      </FormActions>
    </form>}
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
      <details><summary>目录方案</summary><ProviderCatalog key={`${catalogVersion}:${account.lastTestedAt}`} path={path} status={account.status} /></details>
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
