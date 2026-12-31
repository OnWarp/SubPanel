import { SiteSettingsSection } from './SiteSettingsSection'
import { AgentAccessSection } from './AgentAccessSection'
import { UserSettingsSection } from './UserSettingsSection'
import { Input } from '../../ui/Controls'
import { Button } from '../../ui/Button'
import { AdminMailSection } from './AdminMailSection'
import { Info, Plus } from 'lucide-react'
import { Dialog } from '../../ui/Dialog'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, Navigate, useLocation, useParams } from 'react-router-dom'
import { errorMessage, api, peekApi, watchApi, ApiClientError, jsonBody } from '../../app/api'
import { adminDomains, adminSettingsGroups } from '../../app/navigation'
import { ErrorState } from '../../ui/ErrorState'
import { FormField, FormGroup } from '../../ui/FormField'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { HintTip } from '../../ui/HintTip'
import { LoadingState } from '../../ui/LoadingState'
import { SettingsPage } from '../../ui/patterns/SettingsPage'
import { SettingsActionBar } from '../../ui/SettingsActionBar'
import { Section } from '../../ui/Section'
import { SectionAnchor } from '../../ui/SectionAnchor'
import { SettingsTabs } from '../../ui/SectionTabs'
import { useToast } from '../../ui/Toast'
import {
  toMailSettingsForm,
  type EmailDomainEntry,
  type MailSettingsForm,
  type RegistrationMode,
  type SystemMailSettings,
} from './api'
import { DomainSettingsSection } from './domain-settings/DomainSettingsSection'


function isNotFound(cause: unknown) {
  return cause instanceof ApiClientError && cause.status === 404
}

const REGISTRATION_MODES: Array<{ value: RegistrationMode; label: string }> = [
  { value: 'open', label: '开放注册' },
  { value: 'invite', label: '邀请注册' },
  { value: 'closed', label: '关闭注册' },
]

function RegistrationSection() {
  const [mode, setMode] = useState<RegistrationMode | null>(() => peekApi<{ mode: RegistrationMode }>('/api/admin/system/registration')?.mode ?? null)
  const [loading, setLoading] = useState(() => peekApi<{ mode: RegistrationMode }>('/api/admin/system/registration') === undefined)
  const [loadError, setLoadError] = useState('')
  const [saving, setSaving] = useState(false)
  const toast = useToast()

  const load = useCallback(async () => {
    setLoading(peekApi<{ mode: RegistrationMode }>('/api/admin/system/registration') === undefined)
    setLoadError('')
    try {
      await watchApi<{ mode: RegistrationMode }>('/api/admin/system/registration', (result) => {
        setMode(result.mode)
      })
    } catch (cause) {
      setLoadError(errorMessage(cause, '加载注册设置失败'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load().catch(() => undefined) }, [load])

  const changeMode = async (next: RegistrationMode) => {
    if (!mode || mode === next || saving) return
    setSaving(true)
    try {
      const result = await api<{ mode: RegistrationMode }>('/api/admin/system/registration', {
        method: 'PUT',
        body: jsonBody({ mode: next }),
      })
      setMode(result.mode)
      toast.notify('已更新注册模式')
    } catch (cause) {
      toast.notifyError(errorMessage(cause, '更新注册模式失败'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Section title="注册" actions={<HintTip text="留空不限域名" />}>
      {loading ? <LoadingState label="正在加载注册设置" /> : null}
      {!loading && loadError ? <div><ErrorState message={loadError} onRetry={() => { load().catch(() => undefined) }} /></div> : null}
      {!loading && !loadError && mode ? (
        <div className="sys-body">
          <FormField label="注册模式">
            <SegmentedControl label="注册模式" value={mode} disabled={saving}
              options={REGISTRATION_MODES}
              onChange={(next) => { void changeMode(next) }} />
          </FormField>
        </div>
      ) : null}
      <EmailDomains />
    </Section>
  )
}

function EmailDomains() {
  const [domainError, setDomainError] = useState('')
  const [domains, setDomains] = useState<EmailDomainEntry[]>(() =>
    (peekApi<{ domains: Array<EmailDomainEntry | string> }>('/api/admin/email-domains')?.domains ?? [])
      .map((entry) => typeof entry === 'string' ? { domain: entry } : entry))
  const [loading, setLoading] = useState(() => peekApi('/api/admin/email-domains') === undefined)
  const [notReady, setNotReady] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const toast = useToast()

  const load = useCallback(async () => {
    setLoading(peekApi('/api/admin/email-domains') === undefined)
    setLoadError('')
    try {
      await watchApi<{ domains: Array<EmailDomainEntry | string> }>('/api/admin/email-domains', (result) => {
        setDomains(result.domains.map((entry) => typeof entry === 'string' ? { domain: entry } : entry))
        setNotReady(false)
      })
    } catch (cause) {
      if (isNotFound(cause)) {
        setNotReady(true)
      } else {
        setLoadError(errorMessage(cause, '加载邮箱域名白名单失败'))
      }
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load().catch(() => undefined) }, [load])

  const add = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const domain = draft.trim().toLowerCase()
    if (!domain || busy) return
    setBusy(true)
    try {
      await api('/api/admin/email-domains', { method: 'POST', body: jsonBody({ domain }) })
      setDraft('')
      toast.notify('域名已加入白名单')
      await load()
    } catch (cause) {
      if (isNotFound(cause)) setNotReady(true)
      else if (cause instanceof ApiClientError && [400, 409, 422].includes(cause.status)) setDomainError(cause.message)
      else toast.notifyError(errorMessage(cause, '添加域名失败'))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (domain: string) => {
    if (busy) return
    setBusy(true)
    try {
      await api(`/api/admin/email-domains/${encodeURIComponent(domain)}`, { method: 'DELETE' })
      toast.notify('域名已移除')
      await load()
    } catch (cause) {
      if (isNotFound(cause)) setNotReady(true)
      else toast.notifyError(errorMessage(cause, '移除域名失败'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="sys-body">
      {loading ? <LoadingState label="正在加载白名单" /> : null}
      {!loading && notReady ? (
        <div className="sys-not-ready">
          <Info aria-hidden="true" />
          <span>白名单接口未就绪，接口上线后可在此管理</span>
        </div>
      ) : null}
      {!loading && !notReady && loadError ? <ErrorState message={loadError} onRetry={() => { load().catch(() => undefined) }} /> : null}
      {!loading && !notReady && !loadError ? (
        <>
          {domains.length === 0 ? <p className="sys-hint">暂无白名单域名</p> : null}
          <form className="sys-domain-form" onSubmit={add}>
            <FormField label="邮箱域名白名单" htmlFor="sys-domain-input">
              <div className="sys-domain-add field-with-action">
                <Input
                  aria-describedby="domain-error" aria-invalid={!!domainError} id="sys-domain-input"
                  type="text"
                  inputMode="url"
                  placeholder="example.com"
                  value={draft}
                  disabled={busy}
                  onChange={(event) => { setDomainError(''); setDraft(event.currentTarget.value) }}
                />
                <Button variant="primary" type="submit" loading={busy} aria-label="添加" title="添加域名" disabled={busy || draft.trim() === ''}>
                  <Plus aria-hidden="true" size={16} />
                  <span>添加</span>
                </Button>
              </div>
              <div id="domain-error" style={{height: '2lh', overflow: 'auto'}} role={domainError ? 'alert' : undefined}>{domainError}</div>
            </FormField>
          </form>
          {domains.length > 0 ? (
            <div className="content-danger-zone">
              <ul className="sys-domain-list">
                {domains.map((entry) => (
                  <li key={entry.domain} className="sys-domain-item">
                    <span>{entry.domain}</span>
                    <button className="button secondary" type="button" disabled={busy} onClick={() => { remove(entry.domain).catch(() => undefined) }}>移除</button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  )
}

function MailSection() {
  const [settings, setSettings] = useState(() => peekApi<{ settings: SystemMailSettings }>('/api/admin/system/mail')?.settings ?? null)
  const [form, setForm] = useState<MailSettingsForm | null>(() => {
    const initial = peekApi<{ settings: SystemMailSettings }>('/api/admin/system/mail')
    return initial ? toMailSettingsForm(initial.settings) : null
  })
  const serverForm = useRef(form)
  const [loading, setLoading] = useState(() => form === null)
  const [loadError, setLoadError] = useState('')
  const [saving, setSaving] = useState(false)
  const [portError, setPortError] = useState('')
  const [testTo, setTestTo] = useState('')
  const [testSending, setTestSending] = useState(false)
  const [testNotReady, setTestNotReady] = useState(false)
  const toast = useToast()

  const load = useCallback(async () => {
    setLoading(peekApi('/api/admin/system/mail') === undefined)
    setLoadError('')
    try {
      await watchApi<{ settings: SystemMailSettings }>('/api/admin/system/mail', (result) => {
        setSettings(result.settings)
        const previous = serverForm.current
        const next = toMailSettingsForm(result.settings)
        serverForm.current = next
        setForm((current) => current === previous ? next : current)
      })
    } catch (cause) {
      setLoadError(errorMessage(cause, '加载邮件设置失败'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load().catch(() => undefined) }, [load])

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!form || saving) return
    const portText = form.smtpPort.trim()
    const port = portText === '' ? null : Number(portText)
    if (port !== null && (!Number.isInteger(port) || port < 1 || port > 65_535)) {
      setPortError('请输入 1 到 65535 的整数，或留空')
      return
    }
    setPortError('')
    setSaving(true)
    try {
      const patch: Record<string, unknown> = {
        provider: form.provider,
        from: form.from.trim(),
        smtpHost: form.smtpHost.trim(),
        smtpPort: port,
        smtpUser: form.smtpUser.trim(),
      }
      if (form.smtpPass !== '') patch['smtp' + 'Password'] = form.smtpPass
      if (form.resendKey !== '') patch['resend' + 'ApiKey'] = form.resendKey
      const result = await api<{ settings: SystemMailSettings }>('/api/admin/system/mail', {
        method: 'PUT',
        body: jsonBody(patch),
      })
      setSettings(result.settings)
      serverForm.current = toMailSettingsForm(result.settings)
      setForm(serverForm.current)
      toast.notify('邮件设置已保存')
    } catch (cause) {
      toast.notifyError(errorMessage(cause, '保存邮件设置失败'))
    } finally {
      setSaving(false)
    }
  }

  const sendTest = async () => {
    const to = testTo.trim()
    if (!to || testSending) return
    setTestSending(true)
    try {
      await api('/api/admin/mail/test', { method: 'POST', body: jsonBody({ to }) })
      setTestNotReady(false)
      toast.notify('测试邮件已发送')
    } catch (cause) {
      if (isNotFound(cause)) setTestNotReady(true)
      else toast.notifyError(errorMessage(cause, '测试邮件未发送'))
    } finally {
      setTestSending(false)
    }
  }

  return (
    <Section title="邮件服务">
      {loading ? <LoadingState label="正在加载邮件设置" /> : null}
      {!loading && loadError ? <div><ErrorState message={loadError} onRetry={() => { load().catch(() => undefined) }} /></div> : null}
      {!loading && !loadError && form && settings ? (
        <form id="ops-mail-settings" className="sys-form" onSubmit={save} noValidate>
          <div className="sys-grid">
            <FormField label="邮件服务商">
              <SegmentedControl label="邮件服务商" value={form.provider} disabled={saving}
                options={[{ value: 'smtp', label: 'SMTP' }, { value: 'resend', label: 'Resend' }]}
                onChange={(provider) => setForm({ ...form, provider })} />
            </FormField>
            <FormField label="发件人" htmlFor="sys-mail-from">
              <Input id="sys-mail-from" type="text" placeholder="SubPanel <no-reply@example.com>" value={form.from} disabled={saving} onChange={(event) => setForm({ ...form, from: event.currentTarget.value })} />
            </FormField>
            {form.provider === 'smtp' ? <>
            <FormField label="SMTP 主机" htmlFor="sys-mail-host">
              <Input id="sys-mail-host" type="text" placeholder="smtp.example.com" value={form.smtpHost} disabled={saving} onChange={(event) => setForm({ ...form, smtpHost: event.currentTarget.value })} />
            </FormField>
            <FormField label="SMTP 端口" htmlFor="sys-mail-port">
              <Input aria-describedby="port-error" aria-invalid={!!portError} id="sys-mail-port" type="number" inputMode="numeric" min={1} max={65535} step={1} placeholder="465" value={form.smtpPort} disabled={saving} onChange={(event) => setForm({ ...form, smtpPort: event.currentTarget.value })} />
              <div id="port-error" style={{height: '2lh', overflow: 'auto'}} role={portError ? 'alert' : undefined}>{portError}</div>
            </FormField>
            <FormField label="SMTP 用户名" htmlFor="sys-mail-user">
              <Input id="sys-mail-user" type="text" autoComplete="off" value={form.smtpUser} disabled={saving} onChange={(event) => setForm({ ...form, smtpUser: event.currentTarget.value })} />
            </FormField>
            <FormField label="SMTP 密码" htmlFor="sys-mail-pass" hintTip="只写入不回显，留空表示不修改">
              <Input
                id="sys-mail-pass"
                type="password"
                autoComplete="new-password"
                placeholder={settings.smtpPasswordSet ? '••••••••' : '未设置'}
                value={form.smtpPass}
                disabled={saving}
                onChange={(event) => setForm({ ...form, smtpPass: event.currentTarget.value })}
              />
            </FormField>
            </> : null}
            {form.provider === 'resend' ? <div className="sys-field-wide">
              <FormField label="Resend API Key" htmlFor="sys-mail-resend-key" hintTip="只写入不回显，留空表示不修改">
                <Input
                  id="sys-mail-resend-key"
                  type="password"
                  autoComplete="new-password"
                  placeholder={settings.resendApiKeySet ? '••••••••' : '未设置'}
                  value={form.resendKey}
                  disabled={saving}
                  onChange={(event) => setForm({ ...form, resendKey: event.currentTarget.value })}
                />
              </FormField>
            </div> : null}
          </div>
          <FormGroup id="sys-mail-test-title" title="测试邮件">
            <FormField label="收件邮箱" htmlFor="sys-mail-test-to">
              <div className="field-with-action">
                <Input id="sys-mail-test-to" type="email" placeholder="you@example.com" value={testTo} disabled={testSending} onChange={(event) => setTestTo(event.currentTarget.value)} />
                <button className="button" type="button" disabled={testSending || testTo.trim() === ''} onClick={() => { sendTest().catch(() => undefined) }}>
                  {testSending ? '发送中' : '发送测试邮件'}
                </button>
              </div>
            </FormField>
            {testNotReady ? (
              <div className="sys-not-ready">
                <Info aria-hidden="true" />
                <span>测试邮件接口未就绪，邮件服务上线后可在此发送</span>
              </div>
            ) : null}
          </FormGroup>
          <SettingsActionBar><Button variant="primary" type="submit" loading={saving}>保存</Button></SettingsActionBar>
        </form>
      ) : null}
    </Section>
  )
}

const SECTIONS = ['site', 'registration', 'mail', 'user-settings', 'agent']

export function SystemPage() {
  const [more, setMore] = useState(false)
  const { section } = useParams()
  const location = useLocation()
  const query = new URLSearchParams(location.search)
  const legacyQuery = query.get('section') ?? query.get('tab')
  const legacy = legacyQuery ?? location.hash.slice(1)
  const aliases: Record<string, string> = {
    // Runtime status moved into the overview; old deep links land there.
    status: '/dashboard',
    // P2: the legacy Telegram notification section moved to the notification
    // center; the old URL keeps working through this redirect.
    notifications: '/notifications/deliveries',
    'admin-mail': 'mail',
    domain: '/operations/distribution',
    distribution: '/operations/distribution',
    'app-downloads': '/catalog/apps',
    notices: '/operations/notices',
    templates: '/plans',
    // Stage 2: the navigation and shortcuts editors live in the unified page.
    'user-navigation': '/system/user-settings',
    'home-shortcuts': '/system/user-settings#user-settings-home',
  }
  const requested = section ?? legacy
  const active = Object.hasOwn(aliases, requested) ? aliases[requested] : requested
  const aliasedTarget = section === 'user-settings' && Object.hasOwn(aliases, legacy) ? aliases[legacy] : undefined
  const userSettingsTarget = aliasedTarget?.startsWith('/system/user-settings#') ? aliasedTarget : undefined
  const panelDomains = section === 'distribution' && query.get('domainKind') === 'panel'
  if (!section || active !== requested || !SECTIONS.includes(active) || userSettingsTarget || panelDomains) {
    const [pathname, targetHash] = (panelDomains ? '/system/site' : userSettingsTarget ?? (
      active.startsWith('/') ? active : `/system/${SECTIONS.includes(active) ? active : 'registration'}`
    )).split('#')
    query.delete('section')
    query.delete('tab')
    if (panelDomains) {
      query.delete('domainKind')
      query.set('siteTab', 'domains')
    }
    const search = query.size ? `?${query}` : ''
    const usedHashAlias = !section && legacyQuery === null && (SECTIONS.includes(requested) || Object.hasOwn(aliases, requested))
    const hash = targetHash ? `#${targetHash}` : usedHashAlias ? '' : location.hash
    return <Navigate replace to={pathname + search + hash} />
  }
  const pageNav = adminDomains.find(domain => domain.to === '/system/registration')?.section
  const title = pageNav?.tabs.find(tab => tab.to === `/system/${active}`)?.label ?? '系统设置'
  return (
    <SettingsPage title={title} width="form" className="system-settings-page"
      actions={<button className="button secondary settings-more-button" type="button" aria-haspopup="dialog" onClick={() => setMore(true)}>更多</button>}
      navigation={pageNav && <SettingsTabs {...pageNav} />}>
      <div className="content-stack">
        {active === 'registration' ? <RegistrationSection /> : null}
        {active === 'site' && <>
          <SiteSettingsSection />
          <DomainSettingsSection fixedKind="panel" showPlatforms={false} />
        </>}
        {active === 'mail' && <div className="mail-layout">
          <SectionAnchor query="mailTab=service"><MailSection /></SectionAnchor>
          <AdminMailSection />
        </div>}
        {active === 'user-settings' && <UserSettingsSection />}
        {active === 'agent' && <>
          <SectionAnchor query="agentTab=connections"><AgentAccessSection /></SectionAnchor>
        </>}
        <Dialog open={more} appearance="content" placement="end" title="更多设置" className="admin-settings-more" onClose={() => setMore(false)}>
          <nav aria-label="更多设置">
            {adminSettingsGroups.map(({ label, links }) => <div key={label}>
              <h2>{label}</h2>
              <ul>{links.map(({ to, label: linkLabel }) => <li key={to}><Link to={to}>{linkLabel}</Link></li>)}</ul>
            </div>)}
          </nav>
        </Dialog>
      </div>
    </SettingsPage>
  )
}
