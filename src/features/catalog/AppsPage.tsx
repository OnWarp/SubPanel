import { adminContentTabs } from '../../app/navigation'
import { SettingsTabs } from '../../ui/SectionTabs'
import { RelativeTime } from '../admin-resources/RelativeTime'
import { ListPage } from '../../ui/patterns/ListPage'
import { RowActions } from '../../ui/RowActions'
import { Input, Textarea, FormSelect } from '../../ui/Controls'
import { FilterBar } from '../../ui/FilterBar'
import { SearchInput } from '../../ui/SearchInput'
import { Plus, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { errorMessage, api, peekApi, jsonBody } from '../../app/api'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { DataTable, type DataTableColumn } from '../../ui/DataTable'
import { Dialog } from '../../ui/Dialog'
import { ErrorState } from '../../ui/ErrorState'
import { FormField } from '../../ui/FormField'
import { HintTip } from '../../ui/HintTip'
import { LoadingState } from '../../ui/LoadingState'
import { Button } from '../../ui/Button'
import { SwitchRow } from '../../ui/Switch'
import { StatusBadge } from '../../ui/StatusBadge'
import { useToast } from '../../ui/Toast'

type PlatformName = 'windows' | 'macos' | 'android' | 'ios' | 'linux'
type EnabledFilter = 'all' | 'yes' | 'no'

type AdminPlatform = {
  id: string
  appId: string
  platform: PlatformName
  downloadUrl: string
  documentationUrl: string | null
  sortOrder: number
}

type AdminApp = {
  id: string
  name: string
  description: string
  enabled: boolean
  sortOrder: number
  createdAt: string
  updatedAt: string
  platforms: AdminPlatform[]
}

type AppsResponse = {
  schemaVersion: number
  revision: number
  updatedAt: string | null
  apps: AdminApp[]
}

type PlatformFormRow = {
  platform: PlatformName
  downloadUrl: string
  documentationUrl: string
  sortOrder: string
}

type AppForm = {
  name: string
  description: string
  enabled: boolean
  sortOrder: string
  platforms: PlatformFormRow[]
}

type EditorState = { mode: 'create' } | { mode: 'edit'; app: AdminApp }

const PAGE_SIZE = 10

const PLATFORM_OPTIONS: Array<{ value: PlatformName; label: string }> = [
  { value: 'windows', label: 'Windows' },
  { value: 'macos', label: 'macOS' },
  { value: 'android', label: 'Android' },
  { value: 'ios', label: 'iOS' },
  { value: 'linux', label: 'Linux' },
]

const PLATFORM_LABEL = new Map(PLATFORM_OPTIONS.map((item) => [item.value, item.label]))
const PLATFORM_RANK = new Map(PLATFORM_OPTIONS.map((item, index) => [item.value, index]))


function isHttpsUrl(value: string) {
  return value.startsWith('https://') && value.length <= 2048 && !/[\s\\]/.test(value)
}

const ITMS_PREFIX = 'itms-services://?'

/** Mirrors worker/apps/schema.ts `installUrlScheme`: https packages or an iOS manifest. */
function isInstallUrl(value: string): boolean {
  if (!value || value.length > 2048 || /[\s\\]/u.test(value)) return false
  if (value.startsWith('https://')) return isHttpsUrl(value)
  if (!value.startsWith(ITMS_PREFIX)) return false
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  if (url.searchParams.get('action') !== 'download-manifest') return false
  const manifest = url.searchParams.get('url')
  return manifest !== null && manifest.startsWith('https://') && isHttpsUrl(manifest)
}

function emptyPlatformRow(platform: PlatformName = 'windows'): PlatformFormRow {
  return { platform, downloadUrl: '', documentationUrl: '', sortOrder: '' }
}

function emptyForm(): AppForm {
  return { name: '', description: '', enabled: true, sortOrder: '0', platforms: [emptyPlatformRow()] }
}

function formFromApp(app: AdminApp): AppForm {
  return {
    name: app.name,
    description: app.description,
    enabled: app.enabled,
    sortOrder: String(app.sortOrder),
    platforms: [...app.platforms]
      .sort((left, right) => (PLATFORM_RANK.get(left.platform) ?? 99) - (PLATFORM_RANK.get(right.platform) ?? 99))
      .map((platform) => ({
        platform: platform.platform,
        downloadUrl: platform.downloadUrl,
        documentationUrl: platform.documentationUrl ?? '',
        sortOrder: String(platform.sortOrder),
      })),
  }
}

function validateForm(form: AppForm) {
  if (!form.name.trim()) return { id: 'app-name', message: '请填写 APP 名称' }
  const appSort = Number(form.sortOrder)
  if (form.sortOrder.trim() === '' || !Number.isInteger(appSort) || appSort < 0 || appSort > 1_000_000) return { id: 'app-sort', message: '排序必须是 0 到 1000000 的整数' }
  if (form.platforms.length === 0) return { id: 'app-add-platform', message: '至少配置一个平台' }
  const seen = new Set<PlatformName>()
  for (const [index, row] of form.platforms.entries()) {
    if (seen.has(row.platform)) return { id: `app-platform-${index}`, message: '同一 APP 不能重复配置相同平台' }
    seen.add(row.platform)
    if (!isInstallUrl(row.downloadUrl.trim())) return { id: `app-download-${index}`, message: `${PLATFORM_LABEL.get(row.platform)} 的下载链接必须是 https 安装包，或 iOS 安装清单 itms-services 链接` }
    const doc = row.documentationUrl.trim()
    if (doc && !isHttpsUrl(doc)) return { id: `app-doc-${index}`, message: `${PLATFORM_LABEL.get(row.platform)} 的文档链接必须是 https 链接` }
    if (row.sortOrder.trim() !== '') {
      const value = Number(row.sortOrder)
      if (!Number.isInteger(value) || value < 0 || value > 1_000_000) return { id: `app-platform-sort-${index}`, message: '平台排序必须是 0 到 1000000 的整数' }
    }
  }
  return null
}

export function AppsPage() {
  const [catalog, setCatalog] = useState<AppsResponse | null>(() => peekApi<AppsResponse>('/api/admin/apps') ?? null)
  const [loading, setLoading] = useState(() => catalog === null)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [enabledFilter, setEnabledFilter] = useState<EnabledFilter>('all')
  const [page, setPage] = useState(1)
  const [editor, setEditor] = useState<EditorState | null>(null)
  const [form, setForm] = useState<AppForm>(emptyForm)
  const [baseline, setBaseline] = useState(form)
  const [editorError, setEditorError] = useState<ReturnType<typeof validateForm>>(null)
  const field = (id: string) => ({ id, 'aria-invalid': editorError?.id === id, 'aria-describedby': 'app-editor-error' })
  const [pendingDelete, setPendingDelete] = useState<AdminApp | null>(null)
  const [busy, setBusy] = useState(false)
  const createButton = useRef<HTMLButtonElement>(null)
  const toast = useToast()

  const loadedPath = useRef(catalog ? '/api/admin/apps' : '')
  const load = useCallback(async () => {
    setError('')
    try {
      const next = await api<AppsResponse>('/api/admin/apps')
      loadedPath.current = '/api/admin/apps'
      setCatalog(next)
    } catch (cause) {
      if (loadedPath.current === '/api/admin/apps') toast.notifyError(errorMessage(cause, '加载客户端失败'))
      else setError(errorMessage(cause, '加载客户端失败'))
    } finally {
      setLoading(false)
    }
  }, [toast])

  useEffect(() => { load().catch(() => undefined) }, [load])

  const apps = useMemo(() => [...(catalog?.apps ?? [])].sort((left, right) => left.sortOrder - right.sortOrder
    || left.name.localeCompare(right.name, 'zh-CN')
    || left.id.localeCompare(right.id)), [catalog])

  const filtered = useMemo(() => apps.filter((app) => {
    const text = `${app.name} ${app.description}`.toLowerCase()
    if (query.trim() && !text.includes(query.trim().toLowerCase())) return false
    if (enabledFilter === 'yes' && !app.enabled) return false
    if (enabledFilter === 'no' && app.enabled) return false
    return true
  }), [apps, enabledFilter, query])

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const visible = useMemo(() => filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), [filtered, page])

  useEffect(() => { setPage(1) }, [enabledFilter, query])
  useEffect(() => { setPage((current) => Math.min(current, pageCount)) }, [pageCount])

  const openCreate = () => {
    const draft = emptyForm()
    setBaseline(draft)
    setForm(draft)
    setEditorError(null)
    setEditor({ mode: 'create' })
  }

  const openEdit = (app: AdminApp) => {
    const draft = formFromApp(app)
    setBaseline(draft)
    setForm(draft)
    setEditorError(null)
    setEditor({ mode: 'edit', app })
  }

  const closeEditor = () => {
    if (busy) return
    setEditor(null)
    setEditorError(null)
  }

  const updateRow = (index: number, patch: Partial<PlatformFormRow>) => {
    setForm((current) => ({
      ...current,
      platforms: current.platforms.map((row, rowIndex) => (rowIndex === index ? { ...row, ...patch } : row)),
    }))
  }

  const addRow = () => {
    setForm((current) => {
      if (current.platforms.length >= PLATFORM_OPTIONS.length) return current
      const used = new Set(current.platforms.map((row) => row.platform))
      const next = PLATFORM_OPTIONS.find((item) => !used.has(item.value))?.value ?? 'windows'
      return { ...current, platforms: [...current.platforms, emptyPlatformRow(next)] }
    })
  }

  const removeRow = (index: number) => {
    setForm((current) => ({ ...current, platforms: current.platforms.filter((_, rowIndex) => rowIndex !== index) }))
  }

  const saveApp = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || !editor) return
    const problem = validateForm(form)
    if (problem) {
      setEditorError(problem)
      document.getElementById(problem.id)?.focus()
      return
    }
    const body = {
      name: form.name.trim(),
      description: form.description.trim(),
      enabled: form.enabled,
      sortOrder: Number(form.sortOrder),
      platforms: form.platforms.map((row) => ({
        platform: row.platform,
        downloadUrl: row.downloadUrl.trim(),
        ...(row.documentationUrl.trim() ? { documentationUrl: row.documentationUrl.trim() } : {}),
        ...(row.sortOrder.trim() !== '' ? { sortOrder: Number(row.sortOrder) } : {}),
      })),
    }
    setBusy(true)
    setEditorError(null)
    try {
      if (editor?.mode === 'edit') {
        await api(`/api/admin/apps/${editor.app.id}`, { method: 'PUT', body: jsonBody(body) })
        toast.notify(`客户端「${body.name}」已保存`)
      } else {
        await api('/api/admin/apps', { method: 'POST', body: jsonBody(body) })
        toast.notify(`客户端「${body.name}」已添加`)
      }
      setEditor(null)
      await load()
    } catch (cause) {
      const message = errorMessage(cause, '保存客户端失败')
      toast.notifyError(message)
    } finally {
      setBusy(false)
    }
  }

  const toggleEnabled = async (app: AdminApp) => {
    setBusy(true)
    try {
      await api(`/api/admin/apps/${app.id}/enabled`, { method: 'POST', body: jsonBody({ enabled: !app.enabled }) })
      toast.notify(`客户端「${app.name}」${app.enabled ? '已停用' : '已启用'}`)
      await load()
    } catch (cause) {
      toast.notifyError(errorMessage(cause, '无法更新状态'))
    } finally {
      setBusy(false)
    }
  }

  const removeApp = async () => {
    if (!pendingDelete) return
    setBusy(true)
    try {
      await api(`/api/admin/apps/${pendingDelete.id}`, { method: 'DELETE' })
      toast.notify(`客户端「${pendingDelete.name}」已删除`)
      if (editor?.mode === 'edit' && editor.app.id === pendingDelete.id) setEditor(null)
      setPendingDelete(null)
      await load()
    } catch (cause) {
      toast.notifyError(errorMessage(cause, '删除客户端失败'))
    } finally {
      setBusy(false)
    }
  }

  const columns: Array<DataTableColumn<AdminApp>> = [
    {
      key: 'name',
      header: '名称',
      render: (app) => (
        <span className="app-identity">
          <strong>{app.name}</strong>
          {app.description ? <span className="app-desc" title={app.description}>{app.description}</span> : null}
        </span>
      ),
    },
    {
      key: 'platforms',
      header: '平台',
      render: (app) => (
        <span className="app-badges">
          {[...app.platforms]
            .sort((left, right) => (PLATFORM_RANK.get(left.platform) ?? 99) - (PLATFORM_RANK.get(right.platform) ?? 99))
            .map((platform) => <StatusBadge key={platform.id} tone="info" size="sm">{PLATFORM_LABEL.get(platform.platform)}</StatusBadge>)}
          {app.platforms.length === 0 ? <span className="app-desc">未配置</span> : null}
        </span>
      ),
    },
    {
      key: 'enabled',
      header: '状态',
      render: (app) => <StatusBadge tone={app.enabled ? 'success' : 'muted'} size="sm">{app.enabled ? '启用' : '停用'}</StatusBadge>,
    },
    { key: 'sortOrder', header: '排序', align: 'right', render: (app) => app.sortOrder },
    { key: 'updatedAt', header: '更新时间', render: (app) => <RelativeTime value={app.updatedAt} /> },
    {
      key: 'actions',
      header: '操作',
      align: 'right',
      render: (app) => <RowActions label={`管理客户端 ${app.name}`} actions={[
        { label: '编辑', accessibleLabel: `编辑 ${app.name}`, disabled: busy, onClick: () => openEdit(app) },
        { label: app.enabled ? '停用' : '启用', accessibleLabel: `${app.enabled ? '停用' : '启用'} ${app.name}`, disabled: busy, onClick: () => { void toggleEnabled(app) } },
        { label: '删除', accessibleLabel: `删除 ${app.name}`, danger: true, disabled: busy, onClick: () => setPendingDelete(app) },
      ]} />,
    },
  ]


  return (
    <ListPage title="客户端下载" navigation={<SettingsTabs {...adminContentTabs} />}>
      <div className="page-stack app-page ops-page phase3-catalog">
      <section className="page-stack" aria-label="客户端列表">
        <FilterBar className="app-filters" actions={<>
          <Button as="link" variant="secondary" to="/downloads">查看用户端</Button>
          <Button ref={createButton} variant="primary" type="button" onClick={openCreate}>添加客户端</Button>
        </>}>
          <SearchInput className="app-search" label="搜索客户端" placeholder="搜索客户端" value={query} onChange={setQuery} />
          <label className="filter-field">
            <span>状态</span>
            <FormSelect aria-label="按启用筛选" value={enabledFilter} onChange={(event) => setEnabledFilter(event.currentTarget.value as EnabledFilter)}>
              <option value="all">全部状态</option>
              <option value="yes">启用</option>
              <option value="no">停用</option>
            </FormSelect>
          </label>
        </FilterBar>
        {loading ? <LoadingState label="正在加载客户端" /> : null}
        {!loading && error ? <ErrorState message={error} onRetry={() => { load().catch(() => undefined) }} /> : null}
        {!loading && !error ? (
          <DataTable
            columns={columns}
            rows={visible}
            rowKey={(app) => app.id}
            empty={catalog?.apps.length ? '暂无匹配客户端' : '暂无客户端'}
            summary={`共 ${filtered.length} 个客户端`}
            pagination={{ page, pageCount, onPageChange: setPage, compact: true }}
          />
        ) : null}
      </section>


      <Dialog open={editor !== null} title={editor?.mode === 'create' ? '添加客户端' : '编辑客户端'} busy={busy} size="l" appearance="content" onClose={closeEditor}
        dirty={JSON.stringify(form) !== JSON.stringify(baseline)}
        footer={(cancel) => <>
          <button className="button secondary" type="button" disabled={busy} onClick={cancel}>取消</button>
          <button className="button primary" form="app-editor" type="submit" disabled={busy}>保存</button>
        </>}
      >
        <form id="app-editor" className="app-form" autoComplete="off" onSubmit={saveApp}>
          <div id="app-editor-error" role={editorError?.message ? 'alert' : undefined} style={{ height: '2lh', overflow: 'auto', color: 'var(--color-danger)' }}>{editorError?.message}</div>
          <div className="app-form-grid">
            <FormField label="名称" htmlFor="app-name">
              <Input {...field("app-name")} value={form.name} maxLength={128} disabled={busy} onChange={(event) => setForm({ ...form, name: event.currentTarget.value })} />
            </FormField>
            <FormField label="排序" htmlFor="app-sort">
              <Input {...field("app-sort")} inputMode="numeric" value={form.sortOrder} disabled={busy} onChange={(event) => setForm({ ...form, sortOrder: event.currentTarget.value })} />
            </FormField>
            <FormField label="简介" htmlFor="app-description">
              <Textarea id="app-description" rows={3} maxLength={8000} value={form.description} disabled={busy} onChange={(event) => setForm({ ...form, description: event.currentTarget.value })} />
            </FormField>
            <SwitchRow label="启用" checked={form.enabled} disabled={busy} onChange={(checked) => setForm({ ...form, enabled: checked })} />
          </div>

          <div className="app-platforms">
            <div className="app-platforms-heading">
              <div className="sp-hint-row"><h3>平台配置</h3><HintTip text="每个平台配置一个下载链接：https 安装包，或 iOS 安装清单 itms-services 链接；文档链接可选，必须是 https 链接" /></div>
              <button {...field("app-add-platform")} className="button secondary" type="button" disabled={busy || form.platforms.length >= PLATFORM_OPTIONS.length} onClick={addRow}><Plus aria-hidden="true" size={15} />添加平台</button>
            </div>
            <div className="app-platform-list">
              {form.platforms.map((row, index) => (
                <div className="app-platform-card app-platform-fields" key={index}>
                  <FormField label="平台" htmlFor={`app-platform-${index}`}>
                    <FormSelect {...field(`app-platform-${index}`)} value={row.platform} disabled={busy} onChange={(event) => updateRow(index, { platform: event.currentTarget.value as PlatformName })}>
                      {PLATFORM_OPTIONS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                    </FormSelect>
                  </FormField>
                  <FormField label="下载链接" htmlFor={`app-download-${index}`}>
                    <Input {...field(`app-download-${index}`)} className="app-url-input" value={row.downloadUrl} placeholder="https://… 或 itms-services://?action=download-manifest&url=https://…" disabled={busy} onChange={(event) => updateRow(index, { downloadUrl: event.currentTarget.value })} />
                  </FormField>
                  <FormField label="文档链接（可选）" htmlFor={`app-doc-${index}`}>
                    <Input {...field(`app-doc-${index}`)} value={row.documentationUrl} placeholder="https://…" disabled={busy} onChange={(event) => updateRow(index, { documentationUrl: event.currentTarget.value })} />
                  </FormField>
                  <FormField label="排序" htmlFor={`app-platform-sort-${index}`}>
                    <Input {...field(`app-platform-sort-${index}`)} inputMode="numeric" value={row.sortOrder} disabled={busy} onChange={(event) => updateRow(index, { sortOrder: event.currentTarget.value })} />
                  </FormField>
                  <button className="icon-button danger" type="button" aria-label="移除平台配置" title="移除" disabled={busy} onClick={() => removeRow(index)}><Trash2 aria-hidden="true" size={16} /></button>
                </div>
              ))}
              {form.platforms.length === 0 ? <p className="app-note">尚未配置平台，保存前至少添加一个平台</p> : null}
            </div>
          </div>
        </form>
      </Dialog>

      <ConfirmDialog appearance="content"
        open={pendingDelete !== null}
        title="删除 APP"
        description={pendingDelete ? `将删除「${pendingDelete.name}」及其全部平台配置，此操作无法撤销` : '将删除该 APP 及其全部平台配置'}
        confirmLabel="确认删除"
        danger
        busy={busy}
        onClose={() => { if (!busy) setPendingDelete(null) }}
        onConfirm={() => { removeApp().catch(() => undefined) }}
        returnFocusRef={createButton}
      />
    </div>
    </ListPage>
  )
}
