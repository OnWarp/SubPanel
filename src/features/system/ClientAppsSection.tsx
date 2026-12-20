import { ArrowDown, ArrowUp, Pencil, Plus, ToggleLeft, ToggleRight, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  CLIENT_APP_DESCRIPTION_MAX,
  CLIENT_APP_NAME_MAX,
  checkClientAppUrl,
  clientAppPlatforms,
  isClientAppIconUrl,
  platformLabel,
  type ClientAppLink,
  type ClientAppPlatform,
} from '../../../shared/client-apps'
import { api, errorMessage, jsonBody } from '../../app/api'
import { Button } from '../../ui/Button'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { Input, Textarea } from '../../ui/Controls'
import { Dialog } from '../../ui/Dialog'
import { EmptyState } from '../../ui/EmptyState'
import { FormField } from '../../ui/FormField'
import { InlineMessage } from '../../ui/InlineMessage'
import { LoadingState } from '../../ui/LoadingState'
import { SettingsActionBar, SettingsIconButton, SettingsSection } from '../../ui/SettingsActionBar'
import { StatusBadge } from '../../ui/StatusBadge'
import { Switch } from '../../ui/Switch'
import { useToast } from '../../ui/Toast'
import './client-apps.css'

const path = '/api/admin/client-apps'

type AdminClientApp = ClientAppLink & {
  enabled: boolean
  createdAt: string
  updatedAt: string
}

type FormState = {
  name: string
  platform: ClientAppPlatform
  url: string
  description: string
  iconUrl: string
  enabled: boolean
}

type Editor = { mode: 'create' } | { mode: 'edit', app: AdminClientApp }

const emptyForm: FormState = {
  name: '', platform: 'ios', url: '', description: '', iconUrl: '', enabled: true,
}

function formFromApp(app: AdminClientApp): FormState {
  return {
    name: app.name,
    platform: app.platform,
    url: app.url,
    description: app.description,
    iconUrl: app.iconUrl ?? '',
    enabled: app.enabled,
  }
}

/** The URL hint names the accepted shape instead of repeating the API message. */
function urlHint(): string {
  return 'https 安装包链接，或 iOS 安装清单 itms-services://?action=download-manifest&url=https://…'
}

function validate(form: FormState): string {
  if (!form.name.trim()) return '请填写客户端名称'
  const urlCheck = checkClientAppUrl(form.url)
  if (!urlCheck.ok) {
    if (urlCheck.reason === 'insecure') return 'http 链接不安全，请改用 https 或 itms-services 安装清单'
    if (urlCheck.reason === 'scheme') return '仅支持 https 链接和 itms-services 安装清单'
    return '请填写有效的安装链接'
  }
  if (form.iconUrl.trim() && !isClientAppIconUrl(form.iconUrl)) return '图标必须是 https 链接'
  return ''
}

function bodyOf(form: FormState) {
  return {
    name: form.name.trim(),
    platform: form.platform,
    url: form.url.trim(),
    description: form.description.trim(),
    ...(form.iconUrl.trim() ? { iconUrl: form.iconUrl.trim() } : {}),
    enabled: form.enabled,
  }
}

export function ClientAppsSection() {
  const [apps, setApps] = useState<AdminClientApp[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [busy, setBusy] = useState(false)
  const [editor, setEditor] = useState<Editor | null>(null)
  const [form, setForm] = useState<FormState>(emptyForm)
  const [formError, setFormError] = useState('')
  const [pendingDelete, setPendingDelete] = useState<AdminClientApp | null>(null)
  const createButton = useRef<HTMLButtonElement>(null)
  const toast = useToast()

  async function reload() {
    try {
      const result = await api<{ apps: AdminClientApp[] }>(path, { cache: 'no-store' })
      setApps(result.apps)
      setLoadError('')
    } catch (cause) {
      setLoadError(errorMessage(cause, '加载客户端失败'))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { reload().catch(() => undefined) }, [])

  function openCreate() {
    setForm(emptyForm)
    setFormError('')
    setEditor({ mode: 'create' })
  }

  function openEdit(app: AdminClientApp) {
    setForm(formFromApp(app))
    setFormError('')
    setEditor({ mode: 'edit', app })
  }

  async function save(event: FormEvent) {
    event.preventDefault()
    if (!editor || busy) return
    const problem = validate(form)
    if (problem) {
      setFormError(problem)
      return
    }
    setBusy(true)
    setFormError('')
    try {
      if (editor.mode === 'edit') {
        await api(`${path}/${editor.app.id}`, { method: 'PUT', body: jsonBody(bodyOf(form)) })
        toast.notify(`客户端「${form.name.trim()}」已保存`)
      } else {
        await api(path, { method: 'POST', body: jsonBody(bodyOf(form)) })
        toast.notify(`客户端「${form.name.trim()}」已添加`)
      }
      setEditor(null)
      await reload()
    } catch (cause) {
      const message = errorMessage(cause, '保存客户端失败')
      setFormError(message)
      toast.notifyError(message)
    } finally {
      setBusy(false)
    }
  }

  async function reorder(index: number, offset: number) {
    if (busy) return
    const next = [...apps]
    const target = index + offset
    if (target < 0 || target >= next.length) return
    ;[next[index], next[target]] = [next[target]!, next[index]!]
    setApps(next)
    setBusy(true)
    try {
      const result = await api<{ apps: AdminClientApp[] }>(`${path}/order`, {
        method: 'PUT', body: jsonBody({ ids: next.map(app => app.id) }),
      })
      setApps(result.apps)
      toast.notify('客户端顺序已保存')
    } catch (cause) {
      toast.notifyError(errorMessage(cause, '保存顺序失败'))
      await reload()
    } finally {
      setBusy(false)
    }
  }

  async function toggle(app: AdminClientApp) {
    if (busy) return
    setBusy(true)
    try {
      await api(`${path}/${app.id}/enabled`, { method: 'POST', body: jsonBody({ enabled: !app.enabled }) })
      toast.notify(`客户端「${app.name}」${app.enabled ? '已停用' : '已启用'}`)
      await reload()
    } catch (cause) {
      toast.notifyError(errorMessage(cause, '切换启用状态失败'))
    } finally {
      setBusy(false)
    }
  }

  async function remove() {
    if (!pendingDelete || busy) return
    setBusy(true)
    try {
      await api(`${path}/${pendingDelete.id}`, { method: 'DELETE' })
      toast.notify(`客户端「${pendingDelete.name}」已删除`)
      setPendingDelete(null)
      await reload()
    } catch (cause) {
      toast.notifyError(errorMessage(cause, '删除客户端失败'))
    } finally {
      setBusy(false)
    }
  }

  return <SettingsSection title="客户端安装"
    error={loadError || undefined}
    onRetry={loadError ? () => { reload().catch(() => undefined) } : undefined}>
    <p className="client-apps-lead">用户个人中心的下载区按这里的顺序展示已启用的安装链接</p>
    <SettingsActionBar>
      <Button ref={createButton} variant="primary" type="button" disabled={busy} onClick={openCreate}>
        <Plus aria-hidden="true" size={16} />添加客户端
      </Button>
    </SettingsActionBar>
    {loading ? <LoadingState label="正在加载客户端" /> : null}
    {!loading && !loadError && apps.length === 0 ? (
      <EmptyState title="暂未添加客户端" description="添加后，已登录用户可在个人中心直接安装" />
    ) : null}
    {!loading && !loadError && apps.length > 0 ? (
      <ol className="client-apps-list" aria-label="客户端列表">
        {apps.map((app, index) => (
          <li key={app.id} className="client-apps-row">
            <span className="client-apps-mark" aria-hidden="true">
              {app.iconUrl ? <img src={app.iconUrl} alt="" loading="lazy" referrerPolicy="no-referrer" /> : app.platform.slice(0, 2).toUpperCase()}
            </span>
            <div className="client-apps-id">
              <strong>{app.name}</strong>
              <span className="client-apps-meta">
                <StatusBadge tone="info" size="sm">{platformLabel(app.platform)}</StatusBadge>
                <StatusBadge tone={app.enabled ? 'success' : 'muted'} size="sm">{app.enabled ? '启用' : '停用'}</StatusBadge>
              </span>
              {app.description ? <small>{app.description}</small> : null}
              <small className="client-apps-url" title={app.url}>{app.url}</small>
            </div>
            <SettingsActionBar>
              <SettingsIconButton aria-label={`上移 ${app.name}`} disabled={busy || index === 0} onClick={() => { void reorder(index, -1) }}>
                <ArrowUp aria-hidden="true" size={16} />
              </SettingsIconButton>
              <SettingsIconButton aria-label={`下移 ${app.name}`} disabled={busy || index === apps.length - 1} onClick={() => { void reorder(index, 1) }}>
                <ArrowDown aria-hidden="true" size={16} />
              </SettingsIconButton>
              <SettingsIconButton aria-label={`${app.enabled ? '停用' : '启用'} ${app.name}`} disabled={busy} onClick={() => { void toggle(app) }}>
                {app.enabled ? <ToggleRight aria-hidden="true" size={16} /> : <ToggleLeft aria-hidden="true" size={16} />}
              </SettingsIconButton>
              <SettingsIconButton aria-label={`编辑 ${app.name}`} disabled={busy} onClick={() => openEdit(app)}>
                <Pencil aria-hidden="true" size={16} />
              </SettingsIconButton>
              <SettingsIconButton aria-label={`删除 ${app.name}`} disabled={busy} onClick={() => setPendingDelete(app)}>
                <Trash2 aria-hidden="true" size={16} />
              </SettingsIconButton>
            </SettingsActionBar>
          </li>
        ))}
      </ol>
    ) : null}

    <Dialog open={editor !== null} title={editor?.mode === 'create' ? '添加客户端' : '编辑客户端'}
      busy={busy} size="m" appearance="content" onClose={() => { if (!busy) setEditor(null) }}
      footer={(cancel) => <>
        <Button type="button" disabled={busy} onClick={cancel}>取消</Button>
        <Button variant="primary" type="submit" form="client-app-editor" loading={busy}>
          {editor?.mode === 'create' ? '保存客户端' : '保存修改'}
        </Button>
      </>}>
      <form id="client-app-editor" className="client-apps-form" autoComplete="off" onSubmit={save}>
        {formError ? <InlineMessage tone="error">{formError}</InlineMessage> : null}
        <FormField label="名称" htmlFor="client-app-name">
          <Input id="client-app-name" value={form.name} maxLength={CLIENT_APP_NAME_MAX} disabled={busy}
            onChange={event => setForm({ ...form, name: event.currentTarget.value })} />
        </FormField>
        <FormField label="平台" htmlFor="client-app-platform">
          <select id="client-app-platform" value={form.platform} disabled={busy}
            onChange={event => setForm({ ...form, platform: event.currentTarget.value as ClientAppPlatform })}>
            {clientAppPlatforms.map(platform => <option key={platform} value={platform}>{platformLabel(platform)}</option>)}
          </select>
        </FormField>
        <FormField label="安装链接" htmlFor="client-app-url" hintTip={urlHint()}>
          <Input id="client-app-url" value={form.url} maxLength={2048} disabled={busy}
            placeholder="https://… 或 itms-services://?action=download-manifest&url=https://…"
            onChange={event => setForm({ ...form, url: event.currentTarget.value })} />
        </FormField>
        <FormField label="图标链接（可选）" htmlFor="client-app-icon">
          <Input id="client-app-icon" value={form.iconUrl} maxLength={2048} disabled={busy}
            placeholder="https://…"
            onChange={event => setForm({ ...form, iconUrl: event.currentTarget.value })} />
        </FormField>
        <FormField label="说明（可选）" htmlFor="client-app-description">
          <Textarea id="client-app-description" rows={3} maxLength={CLIENT_APP_DESCRIPTION_MAX} value={form.description}
            disabled={busy} onChange={event => setForm({ ...form, description: event.currentTarget.value })} />
        </FormField>
        <Switch label="启用" checked={form.enabled} disabled={busy}
          onChange={checked => setForm({ ...form, enabled: checked })} />
      </form>
    </Dialog>

    <ConfirmDialog appearance="content"
      open={pendingDelete !== null}
      title="删除客户端"
      description={pendingDelete ? `将删除「${pendingDelete.name}」的安装链接，用户端随即不再展示，此操作无法撤销` : '将删除该安装链接'}
      confirmLabel="确认删除"
      danger
      busy={busy}
      onClose={() => { if (!busy) setPendingDelete(null) }}
      onConfirm={() => { void remove() }}
      returnFocusRef={createButton}
    />
  </SettingsSection>
}
