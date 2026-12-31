import { PageHeaderSlots } from '../../ui/page-header-slots'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { sourcesAnchor } from '../../app/navigation'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { UpstreamNodePreviewDialog } from '../catalog/UpstreamNodePreviewDialog'
import { SourcesPage } from '../catalog/SourcesPage'
import { providerSelection } from './provider-links'
import { SupplyFocus } from './SupplyFocus'
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { Switch } from '../../ui/Switch'
import { SupplyPanel } from './SupplyPanel'
import { ProviderCatalog } from './ProviderCatalog'
import { accountEndpoint as endpoint, accountPath, amount } from './provider-catalog'
import { root } from './supply'
import './supply.css'
import type { ProviderAccount } from '../../../shared/provider-accounts'
import { api } from '../../app/api'
import { MITCE_API_BASE, MITCE_API_KEY_PATTERN } from '../../../shared/provider-accounts'
import { Button } from '../../ui/Button'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { Input } from '../../ui/Controls'
import { Dialog } from '../../ui/Dialog'
import { Skeleton } from '../../ui/LoadingState'
import { EmptyState } from '../../ui/EmptyState'
import { useContractToast } from '../layout-feedback/toast-contract-c1'
import { Section } from '../../ui/Section'
import { HintTip } from '../../ui/HintTip'
import { DetailList } from '../../ui/DetailList'
import { FormField } from '../../ui/FormField'
import { SettingsPage, SettingsSection } from '../../ui/patterns/SettingsPage'

const views = [
  { value: 'mitce', label: 'Mitce' },
  { value: 'sources', label: '远程订阅' },
] as const
type UpstreamView = (typeof views)[number]['value']

const statusLabels = { untested: '未测试', connected: '已连接', failed: '连接失败' }
const message = (error: unknown) => error instanceof Error ? error.message.trim().replace(/[。.]$/, '') : '操作失败，请重试'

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

  return <SettingsPage title="上游供应" width="list"
    navigation={
    <SegmentedControl<UpstreamView> label="上游标签页" value={view} options={[...views]} onChange={selectView} />
  }>
    <div ref={panel} hidden={view !== 'mitce'} role="region" aria-label="Mitce">
      <div className="content-stack">
        <div className="supply-actions">
          <Button variant="primary" disabled={!accounts} onClick={() => setAdding(true)}>添加</Button>
        </div>
        {tab === '账户' && accounts && focus && <div className="supply-focus-result">
          {!accounts.some(a => a.id === focus) && <EmptyState title="未找到指定账户" />}
        </div>}
        <div className="supply-grid supply-account-slot">
          {error && <SettingsSection error={error} onRetry={() => { setError(''); setAttempt(value => value + 1) }}>{null}</SettingsSection>}
          {!error && accounts === null && <div className="supply-skeleton" role="status" aria-label="加载账户">
            <Skeleton /><Skeleton /><Skeleton />
          </div>}
          {accounts?.length === 0 && <EmptyState title="暂无供应账户" />}
          {accounts?.map(account => <SupplyFocus key={account.id} active={focus === account.id}>
            <AccountCard active={view === 'mitce'} account={account} onChange={next => update(account.id, next)} />
          </SupplyFocus>)}
        </div>
        {adding && <AccountEditor open={view === 'mitce'} onClose={() => setAdding(false)} onSaved={next => {
          update(undefined, next)
          setAdding(false)
        }} />}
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

function AccountEditor({ account, open = true, onClose, onSaved }: {
  account?: ProviderAccount
  open?: boolean
  onClose: () => void
  onSaved: (account: ProviderAccount, keyChanged: boolean) => void
}) {
  const formId = useId()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState({ name: '', key: '' })
  const toast = useContractToast()

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    const form = event.currentTarget
    const fields = new FormData(form)
    const name = String(fields.get('name')).trim()
    const apiKey = String(fields.get('apiKey')).trim()
    const nameError = name ? '' : '请输入账户名称'
    const keyError = (!account || apiKey) && !MITCE_API_KEY_PATTERN.test(apiKey) ? '请输入有效的 Mitce 金钥' : ''
    setError({ name: nameError, key: keyError })
    if (nameError || keyError) {
      form.querySelector<HTMLElement>(nameError ? '[name=name]' : '[name=apiKey]')?.focus()
      return
    }
    const operation = `mitce-save-${account?.id ?? 'new'}`
    setSaving(true)
    toast.start(operation, '保存中')
    try {
      const result = await api<{ account: ProviderAccount }>(account ? accountPath(account.id) : endpoint, {
        method: account ? 'PATCH' : 'POST',
        body: JSON.stringify({ name, ...(apiKey && { apiKey }) }),
      })
      toast.succeed(operation, '账户已保存')
      onSaved(result.account, !!apiKey)
    } catch (cause) {
      toast.fail(operation, message(cause))
    } finally {
      setSaving(false)
    }
  }

  return <Dialog open={open} appearance="content" title={account ? '编辑 Mitce 账户' : '添加 Mitce 账户'} busy={saving} onClose={onClose}
    footer={<Button type="submit" form={formId} variant="primary" loading={saving}>保存</Button>}>
    <form className="sp-form-stack" id={formId} noValidate onSubmit={save}>
      <FormField label="账户名称">{control => <>
        <Input {...control} name="name" defaultValue={account?.name} maxLength={80} required
          aria-invalid={!!error.name || undefined} aria-describedby={`${control.id}-validation`}
          onChange={() => setError(current => ({ ...current, name: '' }))} />
        <p className="supply-field-error" aria-live="polite" id={`${control.id}-validation`}>{error.name}</p>
      </>}</FormField>
      <FormField label="Mitce 金钥" hintTip={account ? '留空保留已保存的金钥，填写新金钥可替换' : '在 Mitce 控制台创建 API 金钥后填入此处'}>
        {control => <>
          <Input {...control} name="apiKey" type="password" autoComplete="new-password" maxLength={68} required={!account}
            aria-invalid={!!error.key || undefined} aria-describedby={`${control.id}-validation`}
            onChange={() => setError(current => ({ ...current, key: '' }))} />
          <p className="supply-field-error" aria-live="polite" id={`${control.id}-validation`}>{error.key}</p>
        </>}
      </FormField>
    </form>
  </Dialog>
}

export function AccountCard({ active, account, onChange }: {
  active: boolean
  account: ProviderAccount
  onChange: (account: ProviderAccount | null) => void
}) {
  const [busy, setBusy] = useState('')
  const [toggle, setToggle] = useState<boolean | null>(null)
  const [editing, setEditing] = useState(false)
  const [showNodes, setShowNodes] = useState(false)
  const [settings, setSettings] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [catalogVersion, setCatalogVersion] = useState(0)
  const toast = useContractToast()
  const path = accountPath(account.id)

  async function run(action: string, progress: string, work: () => Promise<string>, retry?: () => void) {
    if (busy) return
    const operation = `mitce-${action}-${account.id}`
    setBusy(action)
    toast.start(operation, progress)
    try {
      toast.succeed(operation, await work())
    } catch (cause) {
      toast.fail(operation, message(cause), retry && { retry })
    } finally {
      setBusy('')
    }
  }

  function testConnection() {
    void run('test', '测试连接中', async () => {
      try {
        const result = await api<{ account: ProviderAccount }>(`${path}/test`, { method: 'POST' })
        onChange(result.account)
        return '连接成功'
      } catch (cause) {
        const data = await api<{ accounts: ProviderAccount[] }>(endpoint).catch(() => null)
        const current = data?.accounts.find(item => item.id === account.id)
        if (current) onChange(current)
        throw cause
      }
    }, testConnection)
  }

  return <Section title={account.name} actions={<>
    <Button onClick={() => setShowNodes(true)} aria-label={`预览 ${account.name} 的节点`}>节点</Button>
    <Button onClick={() => setSettings(true)}>连接设置</Button>
  </>}>
    {account.status !== 'connected' && <strong role="alert" className="mitce-warning">
      {account.status === 'failed' ? '连接失败' : '未连接'} · 请在连接设置中测试连接
    </strong>}
    {account.balanceMicroUsd != null && account.balanceMicroUsd <= 0 &&
      <div className="supply-actions">
        <strong className="mitce-warning" role="alert">余额不足 · 充值后请重新测试连接</strong>
        <Button as="anchor" href={new URL(MITCE_API_BASE).origin} target="_blank" rel="noreferrer">前往 Mitce 控制台</Button>
      </div>}

    <DetailList variant="summary" items={[
      { id: 'balance', label: '余额（最近测试）', value: account.balanceMicroUsd == null ? '—' : amount(account.balanceMicroUsd) },
      { id: 'workspaces', label: '工作区（最近测试）', value: account.workspaceCount ?? '—' },
    ]} />
    {active && account.status === 'connected' && <ProviderCatalog key={`${catalogVersion}:${account.lastTestedAt}`} path={path} />}
    {showNodes && <UpstreamNodePreviewDialog name={account.name} endpoint={`${path}/nodes`}
      onClose={() => setShowNodes(false)} />}
    {settings && <Dialog open title="连接设置" className="mitce-settings" appearance="content" busy={!!busy} onClose={() => setSettings(false)}>
      <div className="content-stack">
        <DetailList items={[
          { id: 'endpoint', label: '端点', value: MITCE_API_BASE },
          { id: 'permissions', label: '权限范围', value: <>测试概览与账单读取 <HintTip text="上游未返回金钥的完整授权范围，请在 Mitce 控制台查看" /></> },
          { id: 'key', label: '金钥', value: account.apiKeyConfigured ? `已配置 ${account.apiKeyMasked}` : '未配置' },
          { id: 'status', label: '状态', value: statusLabels[account.status] },
          { id: 'last-test', label: '最近测试', value: account.lastTestedAt ? new Date(account.lastTestedAt).toLocaleString('zh-CN') : '—' },
          { id: 'last-test-result', label: '测试结果', value: <span className="supply-test-result">{account.lastTestMessage?.replace(/[。.]$/, '') || '—'}</span> },
        ]} />

        <FormField label="自动开通" hintTip="默认关闭，仅记录分配任务，开启后会真实开通并可能产生费用">
          {c => <Switch id={c.id} ariaLabel="自动开通" disabled={!!busy} checked={!!account.autoProvisionEnabled} onChange={setToggle} />}
        </FormField>
        <div className="supply-actions">
          <Button onClick={testConnection} loading={busy === 'test'} disabled={!!busy}>测试连接</Button>
          <Button disabled={!!busy} onClick={() => setEditing(true)}>重新配置</Button>
          <Button disabled={!!busy} onClick={() => setConfirmDelete(true)}>删除账户</Button>
        </div>
      </div>
    </Dialog>}
    {editing && <AccountEditor account={account} onClose={() => setEditing(false)} onSaved={(next, keyChanged) => {
      if (keyChanged) setCatalogVersion(version => version + 1)
      onChange(next)
      setEditing(false)
    }} />}
    <ConfirmDialog open={toggle !== null} title={toggle ? '开启自动开通' : '关闭自动开通'}
      description={toggle ? '开启后会真实开通上游服务，可能产生费用' : '关闭后新分配仅记录任务'}
      confirmLabel={toggle ? '确认开启' : '确认关闭'} danger={!!toggle} busy={busy === 'toggle'}
      onClose={() => setToggle(null)} onConfirm={() => void run('toggle', '更新自动开通中', async () => {
        const enabled = !!toggle
        try {
          await api(root + '/' + encodeURIComponent(account.id) + '/auto-provision', { method: 'PUT', body: JSON.stringify({ enabled }) })
          onChange({ ...account, autoProvisionEnabled: enabled })
          return enabled ? '已开启自动开通' : '已关闭自动开通'
        } finally {
          setToggle(null)
        }
      })} />
    <ConfirmDialog open={confirmDelete} title="删除供应账户" description="删除后将移除此账户及其保存的金钥"
      confirmLabel="删除账户" danger busy={busy === 'delete'} onClose={() => setConfirmDelete(false)}
      onConfirm={() => void run('delete', '删除账户中', async () => {
        try {
          await api(path, { method: 'DELETE' })
          onChange(null)
          return '账户已删除'
        } finally {
          setConfirmDelete(false)
        }
      })} />
  </Section>
}
