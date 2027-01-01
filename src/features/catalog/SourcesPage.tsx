import { FormRow } from '../../ui/FormField'
import { DEFAULT_FILTER_KEYWORDS } from '../../../shared/catalog-node-filter'
import { NameOrder, orderByName, type ResourceOrder } from '../admin-resources/NameOrder'
import { RelativeTime } from '../admin-resources/RelativeTime'
import { Button } from '../../ui/Button'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { sourcesAnchor } from '../../app/navigation'
import { ResourceRowActions, ResourceSelectAll } from '../admin-resources/ResourceCard'
import { Checkbox, Input, FormSelect, Textarea, FileInput } from '../../ui/Controls'
import { CheckCircle2, FileUp, Plus, Trash2, XCircle, RefreshCw } from 'lucide-react'
import { createRefreshQueue } from './refreshQueue'
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { api, peekApi, watchApi, ApiClientError, jsonBody, type CatalogNode, type CatalogRefreshChanges, type CatalogRefreshStats, type CatalogResponse, type CatalogSource } from '../../app/api'
import { BatchToolbar, type BatchAction } from '../../ui/BatchToolbar'
import { DataTable, type DataTableColumn } from '../../ui/DataTable'
import { EmptyState } from '../../ui/EmptyState'
import { SwitchRow } from '../../ui/Switch'
import { ErrorState } from '../../ui/ErrorState'
import { FilterBar } from '../../ui/FilterBar'
import { SearchInput } from '../../ui/SearchInput'
import { StatusBadge, type StatusBadgeTone } from '../../ui/StatusBadge'
import { StatusMessage } from '../../ui/StatusMessage'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { PasswordInput } from '../../ui/PasswordInput'
import { Dialog } from '../../ui/Dialog'
import { UpstreamNodePreviewDialog } from './UpstreamNodePreviewDialog'
import { useToast } from '../../ui/Toast'
import { formatDate, formatLabel, matchesText, sourceStatus, sourceTypeLabel } from './catalog-utils'
import { FilterSwitch, KeywordEditor, RenameRuleEditor, cleanRenameRule, emptyRenameRule } from './node-rules'
import type { InboundFilter, RenameRule } from '../../app/api'

type PreviewWarning = { code: string; message: string; line?: number }

function ImportWarnings({ warnings }: { warnings: PreviewWarning[] }) {
  if (!warnings.length) return null
  return <details open>
    <summary>{warnings.length} 条解析提示</summary>
    <ul>{warnings.map((warning, index) => <li key={`${warning.code}-${index}`}>
      {warning.line !== undefined && `第 ${warning.line} 行 · `}{warning.message}
    </li>)}</ul>
  </details>
}

type PreviewResult = {
  format: string
  diff?: ImportDiff
  nodes: Array<{ protocol: string; displayName: string; server: string; port: number }>
  warnings: PreviewWarning[]
}

type ImportDiff = Record<'added' | 'updated' | 'missing' | 'duplicates' | 'skipped' | 'parseFailed', number>
const diffLabels = [['added', '新增'], ['updated', '更新'], ['missing', '失效'], ['duplicates', '重复'],
  ['skipped', '跳过'], ['parseFailed', '解析失败']] as const

function DiffCounts({ diff }: { diff: ImportDiff }) {
  return <dl className="catalog-sync-diff">{diffLabels.map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{diff[key]}</dd></div>)}</dl>
}

type SyncRun = { id: string; started_at: string; status: string; details: { added?: number; missing?: number; updated?: number; durationMs?: number; httpStatus?: number } }
const syncFormats = ['uri-list', 'base64-uri-list', 'mihomo', 'sing-box', 'sip008', 'loon', 'surge', 'quantumultx']

type SourceEgress = NonNullable<CatalogSource['egress']>
const EGRESS_MODES: Array<{ value: SourceEgress['mode']; label: string }> = [
  { value: 'direct', label: '直连' },
  { value: 'node', label: '指定节点' },
  { value: 'user', label: '用户访问节点' },
]
const EGRESS_NODE_PROTOCOLS = ['http', 'https', 'socks5']

type InboundDraft = { filter: InboundFilter; rename: RenameRule }

const inboundDraftOf = (source: CatalogSource): InboundDraft => ({
  filter: source.inboundFilter ?? { enabled: true, keywords: [...DEFAULT_FILTER_KEYWORDS] },
  rename: source.inboundRename ?? emptyRenameRule(),
})

type SourceForm = {
  formatOverride: string
  name: string
  type: CatalogSource['type']
  content: string
  url: string
  headers: string
  refreshIntervalMinutes: string
  enabled: boolean
}

const batchEffects = {
  enable: { label: '启用', impact: '来源将重新参与分发' },
  disable: { label: '停用', impact: '仅由这些来源提供的节点可能退出分发' },
  delete: { label: '删除', impact: '失去最后一个来源且未设为保留的节点可能被清理' },
}
type PendingBatch = keyof typeof batchEffects

type SourceStatusFilter = 'all' | 'enabled' | 'disabled' | 'error'

const STATUS_FILTERS: Array<{ value: SourceStatusFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'enabled', label: '正常' },
  { value: 'disabled', label: '已停用' },
  { value: 'error', label: '需处理' },
]

const emptyForm = (): SourceForm => ({
  name: '',
  formatOverride: '',
  type: 'remote',
  content: '',
  url: '',
  headers: '',
  refreshIntervalMinutes: '60',
  enabled: true,
})

const sourceForm = (source: CatalogSource): SourceForm => ({
  name: source.name,
  formatOverride: source.sync?.formatOverride ?? '',
  type: source.type,
  content: '',
  url: '',
  headers: '',
  refreshIntervalMinutes: String(source.refreshIntervalMinutes ?? 60),
  enabled: source.enabled,
})

const EMPTY_SOURCES: CatalogSource[] = []
const EMPTY_NODES: CatalogNode[] = []
const MAX_FILE_BYTES = 5 * 1024 * 1024
const REFRESH_TOAST = 'remote-source-refresh'
const BATCH_TOAST = 'source-batch-action'
const PREVIEW_TOAST = 'source-preview'
const refreshTime = new Intl.DateTimeFormat('zh-CN', { timeStyle: 'medium' })

type RecentRefresh = { stats: CatalogRefreshStats; completedAt: string }

function changeCounts({ added, removed, updated }: CatalogRefreshChanges) {
  return `新增 ${added} · 删除 ${removed} · 变化 ${updated}`
}

function refreshDetails(stats: CatalogRefreshStats, completedAt: string) {
  return `${changeCounts(stats)} · 过滤 ${stats.filtered} · ${(stats.durationMs / 1000).toFixed(1)} 秒 · ${refreshTime.format(new Date(completedAt))}`
}

function toastMessage(message: string) {
  return message.trimEnd().replace(/[。.]$/u, '')
}

function errorMessage(cause: unknown, fallback: string): string {
  return cause instanceof ApiClientError || cause instanceof Error ? cause.message : fallback
}

function parseHeaders(value: string): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    throw new Error('请求头必须是有效 JSON 对象')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('请求头必须是 JSON 对象')
  }
  return parsed as Record<string, unknown>
}

function statusTone(source: CatalogSource): StatusBadgeTone {
  if (source.lastErrorCode) return 'danger'
  return source.enabled ? 'success' : 'muted'
}

function egressLabel(egress: CatalogSource['egress']): string {
  if (!egress || egress.mode === 'direct') return '直连'
  return egress.mode === 'node' ? '指定节点' : '用户访问节点'
}

const refreshReasons: Record<string, string> = {
  REMOTE_TIMEOUT: '请求超时',
  REMOTE_HTTP_ERROR: '来源返回错误，请检查地址与鉴权',
  REMOTE_TARGET_BLOCKED: '订阅地址不可访问',
  REMOTE_REDIRECT_INVALID: '来源重定向地址无效',
  REMOTE_TOO_MANY_REDIRECTS: '来源重定向次数过多',
  REMOTE_BODY_INVALID: '订阅响应无效',
  REMOTE_URL_INVALID: '订阅地址无效',
  REMOTE_HEADERS_INVALID: '请求头无效',
  REMOTE_EGRESS_UNAVAILABLE: '抓取出口不可用',
  REMOTE_BODY_TOO_LARGE: '订阅内容超出大小限制',
  REMOTE_CANCELLED: '刷新已取消',
  UNSUPPORTED_IMPORT_FORMAT: '订阅格式不受支持',
  REMOTE_FETCH_FAILED: '远程来源请求失败',
  IMPORT_ZERO_NODES: '未检测到可导入节点',
  CATALOG_NODE_LIMIT: '节点数量超出上限',
}

export function SourcesPage({ active = true }: { active?: boolean }) {
  const [catalog, setCatalog] = useState<CatalogResponse | null>(() => peekApi<CatalogResponse>('/api/admin/catalog') ?? null)
  const [loading, setLoading] = useState(() => catalog === null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const operationInProgress = useRef(false)
  const [refreshQueue] = useState(createRefreshQueue)
  const reserved = useRef(new Set<string>())
  const [refreshing, setRefreshing] = useState(new Set<string>())
  const [refreshFailures, setRefreshFailures] = useState<Record<string, string>>({})
  const [recentRefreshes, setRecentRefreshes] = useState<Record<string, RecentRefresh>>({})
  const searchRef = useRef<HTMLInputElement>(null)
  const [params] = useSearchParams()
  const { hash } = useLocation()
  const navigate = useNavigate()
  const sectionRef = useRef<HTMLElement>(null)
  useEffect(() => {
    if (hash === sourcesAnchor) sectionRef.current?.scrollIntoView({ block: 'start' })
  }, [hash])
  const query = params.get('q') ?? ''
  const statusFilter = STATUS_FILTERS.find(item => item.value === params.get('status'))?.value ?? 'all'
  function updateFilters(values: { q?: string; status?: string }) {
    const next = new URLSearchParams(params)
    for (const [key, value] of Object.entries(values)) {
      if (value) next.set(key, value)
      else next.delete(key)
    }
    void navigate({ search: next.toString(), hash }, { replace: true })
  }
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [nodePreview, setNodePreview] = useState<CatalogSource | null>(null)
  const [editor, setEditor] = useState<'create' | CatalogSource | null>(null)
  const [form, setForm] = useState<SourceForm>(emptyForm)
  const [egress, setEgress] = useState<SourceEgress | null>(null)
  const [inbound, setInbound] = useState<InboundDraft | null>(null)
  const [previewWarnings, setPreviewWarnings] = useState<PreviewWarning[]>([])
  const [previewContent, setPreviewContent] = useState('')
  const [preview, setPreview] = useState<PreviewResult | null>(null)
  const [syncRuns, setSyncRuns] = useState<SyncRun[] | null>(null)
  const [previewBusy, setPreviewBusy] = useState(false)
  const [editorError, setEditorError] = useState('')
  const [pendingBatch, setPendingBatch] = useState<PendingBatch | null>(null)
  const createButton = useRef<HTMLButtonElement>(null)
  const editorTrigger = useRef<HTMLButtonElement | null>(null)
  const toast = useToast()

  const load = useCallback(async (afterMutation = false) => {
    if (!afterMutation) setLoading(peekApi('/api/admin/catalog') === undefined)
    setError('')
    try {
      await watchApi<CatalogResponse>('/api/admin/catalog', (next) => {
        setCatalog(previous => previous && previous.revision > next.revision ? previous : next)
        setSelected((current) => {
          const retained = [...current].filter((id) => next.sources.some((source) => source.id === id))
          return retained.length === current.size ? current : new Set(retained)
        })
      })
    } catch (cause) {
      const message = errorMessage(cause, '加载来源失败')
      if (afterMutation) return toastMessage(message)
      setError(message)
    } finally {
      setLoading(false)
    }
    return ''
  }, [])

  useEffect(() => { load().catch(() => undefined) }, [load])

  const sources = catalog?.sources ?? EMPTY_SOURCES
  const remoteSources = sources.filter(source => source.type === 'remote')
  const nodes = catalog?.nodes ?? EMPTY_NODES
  const sourceNodeCounts = useMemo(() => {
    const counts = new Map(sources.map((source) => [source.id, 0]))
    const remoteIds = new Set(sources.filter(source => source.type === 'remote').map(source => source.id))
    for (const node of nodes) {
      for (const id of node.sourceIds) {
        if (!node.missingSince || !remoteIds.has(id)) counts.set(id, (counts.get(id) ?? 0) + 1)
      }
    }
    return counts
  }, [nodes, sources])
  const filteredSources = useMemo(() => sources.filter((source) => {
    if (!matchesText(`${source.name} ${source.remoteHost ?? ''}`, query)) return false
    if (statusFilter === 'enabled' && !source.enabled) return false
    if (statusFilter === 'disabled' && source.enabled) return false
    if (statusFilter === 'error' && !source.lastErrorCode) return false
    return true
  }), [query, sources, statusFilter])
  const [order, setOrder] = useState<ResourceOrder>('default')

  useEffect(() => {
    const visible = new Set(filteredSources.map((source) => source.id))
    setSelected((current) => new Set([...current].filter((id) => visible.has(id))))
  }, [filteredSources])

  const closeEditor = () => {
    if (busy || previewBusy) return
    setEditor(null)
    setPreview(null)
    setPreviewWarnings([])
    setPreviewContent('')
    setEditorError('')
  }

  const openCreate = (event: React.MouseEvent<HTMLButtonElement>) => {
    editorTrigger.current = event.currentTarget
    setForm(emptyForm())
    setEgress(null)
    setInbound(null)
    setPreview(null)
    setPreviewWarnings([])
    setPreviewContent('')
    setEditorError('')
    setEditor('create')
  }

  const openEdit = (source: CatalogSource, trigger: HTMLButtonElement | null) => {
    editorTrigger.current = trigger ?? createButton.current
    setForm(sourceForm(source))
    setEgress(source.egress ?? null)
    setInbound(inboundDraftOf(source))
    setPreview(null)
    setPreviewWarnings([])
    setPreviewContent('')
    setEditorError('')
    setEditor(source)
    setSyncRuns(null)
  }

  const updateForm = <K extends keyof SourceForm>(key: K, value: SourceForm[K]) => {
    setForm((current) => ({ ...current, [key]: value }))
    if (key === 'content' || key === 'type') {
      setPreview(null)
      setPreviewWarnings([])
    }
  }

  const loadFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget
    const file = input.files?.[0]
    if (!file) return
    setEditorError('')
    setPreview(null)
    setPreviewWarnings([])
    if (file.size > MAX_FILE_BYTES) {
      setEditorError('文件超过 5 MB 大小限制')
      input.value = ''
      return
    }
    try {
      const content = await file.text()
      setForm((current) => ({ ...current, content }))
    } catch {
      setEditorError('读取文件失败')
      input.value = ''
    }
  }

  const previewSource = async () => {
    if (operationInProgress.current || previewBusy) return
    if (!form.content.trim()) {
      setEditorError('请先填写来源内容')
      return
    }
    operationInProgress.current = true
    setPreviewBusy(true)
    setEditorError('')
    toast.start(PREVIEW_TOAST, '检测中')
    try {
      const result = await api<PreviewResult>('/api/admin/catalog/preview', {
        method: 'POST',
        body: jsonBody({ content: form.content, sourceId: editor === 'create' ? undefined : editor?.id }),
      })
      setPreview(result)
      setPreviewContent(form.content)
      toast.dismiss(PREVIEW_TOAST)
    } catch (cause) {
      setPreview(null)
      setPreviewWarnings([])
      if (cause instanceof ApiClientError && cause.code === 'IMPORT_ZERO_NODES' && Array.isArray(cause.details)) {
        setPreviewWarnings(cause.details)
      }
      toast.fail(PREVIEW_TOAST, toastMessage(errorMessage(cause, '预览来源失败')))
    } finally {
      operationInProgress.current = false
      setPreviewBusy(false)
    }
  }

  const saveSource = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!editor || operationInProgress.current) return
    setEditorError('')
    if (!form.name.trim()) {
      setEditorError('请输入来源名称')
      return
    }
    // Editing an existing manual/file source only sends content when it changed,
    // and the server re-imports that content blind, so an edit requires the
    // shown content to have been previewed. Creating a source needs no preview:
    // the create endpoint imports the content and reports the result itself.
    if (editor !== 'create' && form.type !== 'remote' && form.content.trim() && (!preview || previewContent !== form.content)) {
      setEditorError('请先预览来源内容')
      return
    }
    operationInProgress.current = true
    setBusy(true)
    try {
      if (editor === 'create') {
        const payload = form.type === 'remote'
          ? {
              type: 'remote' as const,
              name: form.name,
              url: form.url,
              headers: form.headers.trim() ? parseHeaders(form.headers) : {},
              refreshIntervalMinutes: Number(form.refreshIntervalMinutes),
              formatOverride: form.formatOverride || undefined,
              enabled: form.enabled,
            }
          : { type: form.type, name: form.name, content: form.content, enabled: form.enabled }
        const result = await api<{ success?: boolean; source?: CatalogSource }>('/api/admin/catalog/sources', { method: 'POST', body: jsonBody(payload) })
        const remoteSource = form.type === 'remote' ? result.source : undefined
        const reloadFailure = remoteSource ? null : await load(true)
        setEditor(null)
        setPreview(null)
        setPreviewWarnings([])
        if (remoteSource) void refreshSources([remoteSource])
        else if (reloadFailure) toast.notifyError(`来源已添加 · 列表更新失败：${reloadFailure}`)
        else toast.notify(`来源「${form.name.trim()}」已添加`)
      } else {
        const sourceId = editor?.id
        if (!sourceId) throw new Error('来源编辑状态已失效')
        const payload: Record<string, unknown> = { name: form.name, enabled: form.enabled }
        if (form.type === 'remote') {
          if (form.url.trim()) payload.url = form.url.trim()
          if (form.headers.trim()) payload.headers = parseHeaders(form.headers)
          const refreshIntervalMinutes = Number(form.refreshIntervalMinutes)
          if (!Number.isInteger(refreshIntervalMinutes) || refreshIntervalMinutes < 15 || refreshIntervalMinutes % 15 !== 0) {
            throw new Error('同步超期基准必须是 15 分钟的正整数倍')
          }
          payload.refreshIntervalMinutes = refreshIntervalMinutes
          if (form.formatOverride || editor.sync?.formatOverride) payload.formatOverride = form.formatOverride || null
        } else if (form.content.trim()) payload.content = form.content
        await api(`/api/admin/catalog/sources/${sourceId}`, { method: 'PUT', body: jsonBody(payload) })
        const currentEgress = editor.egress ?? null
        const desiredEgress: SourceEgress | null = !egress || egress.mode === 'direct'
          ? null
          : egress.mode === 'node'
            ? { mode: 'node', ...(egress.nodeId ? { nodeId: egress.nodeId } : {}) }
            : { mode: 'user' }
        if (JSON.stringify(currentEgress ?? null) !== JSON.stringify(desiredEgress)) {
          await api(`/api/admin/catalog/sources/${sourceId}/egress`, { method: 'POST', body: jsonBody({ egress: desiredEgress }) })
        }
        if (inbound && JSON.stringify(inbound) !== JSON.stringify(inboundDraftOf(editor))) {
          await api(`/api/admin/catalog/sources/${sourceId}/inbound`, {
            method: 'PUT',
            body: jsonBody({ filter: inbound.filter, rename: cleanRenameRule(inbound.rename) }),
          })
        }
        const reloadFailure = await load(true)
        setEditor(null)
        setPreview(null)
        setPreviewWarnings([])
        if (reloadFailure) toast.notifyError(`来源已更新 · 列表更新失败：${reloadFailure}`)
        else toast.notify(`来源「${form.name.trim()}」已更新`)
      }
    } catch (cause) {
      const message = errorMessage(cause, '保存来源失败')
      setEditorError(message)
      toast.notifyError(toastMessage(message))
    } finally {
      operationInProgress.current = false
      setBusy(false)
    }
  }

  const toggleSelected = (id: string) => {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const executeBatch = async (action: PendingBatch) => {
    const ids = [...selected]
    if (!ids.length || operationInProgress.current || ids.some(id => reserved.current.has(id))) return
    operationInProgress.current = true
    setPendingBatch(null)
    setBusy(true)
    toast.start(BATCH_TOAST, `正在处理 1/${ids.length}`)
    const failed = new Set<string>()
    const failures: string[] = []
    try {
      for (const [index, id] of ids.entries()) {
        toast.update(BATCH_TOAST, `正在处理 ${index + 1}/${ids.length}`)
        try {
          if (action === 'delete') await api(`/api/admin/catalog/sources/${id}`, { method: 'DELETE' })
          else await api(`/api/admin/catalog/sources/${id}`, { method: 'PUT', body: jsonBody({ enabled: action === 'enable' }) })
        } catch (cause) {
          failed.add(id)
          failures.push(errorMessage(cause, '请求失败'))
        }
      }
      const reloadFailure = await load(true)
      setSelected(failed)
      const summary = failures.length ? toastMessage(`${failures.length} 项未完成：${failures[0]}`)
        : action === 'delete' ? '来源已删除' : '批量操作已完成'
      if (reloadFailure) toast.fail(BATCH_TOAST, `${summary} · 列表更新失败：${reloadFailure}`)
      else if (failures.length) toast.fail(BATCH_TOAST, summary)
      else toast.succeed(BATCH_TOAST, summary)
    } catch (cause) {
      toast.fail(BATCH_TOAST, toastMessage(errorMessage(cause, '批量操作失败')))
    } finally {
      operationInProgress.current = false
      setBusy(false)
    }
  }

  const askBatch = (action: PendingBatch) => setPendingBatch(action)
  const batchActions: BatchAction[] = [
    { key: 'enable', label: '启用', icon: CheckCircle2, onClick: () => askBatch('enable') },
    { key: 'disable', label: '停用', icon: XCircle, tone: 'danger', onClick: () => askBatch('disable') },
    { key: 'delete', label: '删除', icon: Trash2, tone: 'danger', onClick: () => askBatch('delete') },
    { key: 'refresh', label: '刷新', icon: RefreshCw, onClick: () => {
      const remote = sources.filter((source) => selected.has(source.id) && source.type === 'remote')
      void executeRefresh(remote, selected.size)
    } },
  ]

  const columns: Array<DataTableColumn<CatalogSource>> = [
    {
      key: 'select',
      header: '选择',
      headerContent: <ResourceSelectAll label="选择全部来源" ids={filteredSources.map((row) => row.id)} selected={selected} disabled={busy} onChange={(checked) => setSelected(checked ? new Set(filteredSources.map((source) => source.id)) : new Set())} />,
      width: 40,
      render: (source) => <Checkbox type="checkbox" aria-label={`选择来源 ${source.name}`} checked={selected.has(source.id)} disabled={busy} onChange={() => toggleSelected(source.id)} />,
    },
    {
      key: 'name',
      header: '名称',
      render: (source) => {
        const reason = refreshFailures[source.id] || (source.lastErrorCode && refreshReasons[source.lastErrorCode])
        const recent = recentRefreshes[source.id]
        const useRecent = recent && (!source.lastSuccessAt || recent.completedAt >= source.lastSuccessAt)
        const stats = useRecent ? recent.stats : source.sync?.lastRefresh
        const completedAt = useRecent ? recent.completedAt : source.lastSuccessAt
        return <span className="resource-card-name">
          <span className="catalog-source-name">
            <strong>{source.name}</strong>
            <StatusBadge tone={statusTone(source)} size="sm">{sourceStatus(source)}</StatusBadge>
          </span>
          {reason && <span className="cell-note">{reason}</span>}
          {source.remoteHost && <span className="cell-note">{source.remoteHost}</span>}
          {stats && <span className="cell-note">上次更新 {stats.added || stats.removed || stats.updated ? changeCounts(stats) : '无变化'}
            {stats.filtered > 0 && ` · 过滤 ${stats.filtered}`}
            {completedAt && <> · <RelativeTime value={completedAt} past /></>}
          </span>}
        </span>
      },
    },
    { key: 'type', width: '14%', hideBelow: 'tablet', header: '类型', render: (source) => <span>{sourceTypeLabel(source.type)}{source.type === 'remote' && <span className="cell-note">{egressLabel(source.egress)}</span>}</span> },
    { key: 'format', width: '14%', hideBelow: 'desktop', header: '格式', render: (source) => formatLabel(source.detectedFormat) },
    { key: 'nodes', width: '16%', header: '节点', render: (source) => {
      const count = sourceNodeCounts.get(source.id) ?? 0
      return <span>{source.type === 'remote'
        ? <Button aria-label={`预览 ${source.name} 的节点`} onClick={() => setNodePreview(source)}>{count} 个节点</Button>
        : count}
        {!source.sync?.lastRefresh && !recentRefreshes[source.id] && source.lastFilteredCount
          ? <span className="cell-note">已过滤 {source.lastFilteredCount}</span> : null}
      </span>
    } },
    { key: 'lastSync', width: '14%', hideBelow: 'desktop', header: '最近同步', render: (source) => {
      const completedAt = recentRefreshes[source.id]?.completedAt
      return <RelativeTime value={completedAt && (!source.lastSuccessAt || completedAt > source.lastSuccessAt) ? completedAt : source.lastSuccessAt} past />
    } },
    {
      key: 'actions',
      width: 52,
      header: '操作',
      align: 'right',
      render: (source) => (
        <ResourceRowActions actions={[
          { label: '编辑', disabled: busy || refreshing.has(source.id), onClick: (trigger) => openEdit(source, trigger) },
          ...(source.type === 'remote' ? [
            { label: '刷新', disabled: busy || refreshing.has(source.id), onClick: () => executeRefresh([source]) },
          ] : []),
          { label: '删除', danger: true, disabled: busy || refreshing.has(source.id), onClick: () => { setSelected(new Set([source.id])); askBatch('delete') } },
        ]} />
      ),
    },
  ]

  return (
    <div className="page-stack resource-pages phase3-catalog sources-page">
      <section ref={sectionRef} id={sourcesAnchor.slice(1)} className="catalog-data-section" aria-label="远程订阅">
        <FilterBar actions={<>
          <Button variant="secondary" disabled={busy || !remoteSources.length || refreshing.size > 0}
            onClick={() => executeRefresh(remoteSources, remoteSources.length, true)}><RefreshCw aria-hidden="true" size={17} />全部刷新</Button>
          <Button ref={createButton} variant="primary" disabled={busy} onClick={openCreate}><Plus aria-hidden="true" size={17} />添加来源</Button>
        </>} className="catalog-filters sources-toolbar" searchRef={searchRef}
          onReset={query || statusFilter !== 'all' ? () => updateFilters({ q: '', status: '' }) : undefined}>
          <SearchInput placement="inline" inputRef={searchRef} label="搜索来源" placeholder="搜索来源" value={query} onChange={q => updateFilters({ q })} />
          <label className="filter-field"><span>状态</span><FormSelect aria-label="来源状态" value={statusFilter} onChange={(event) => updateFilters({ status: event.currentTarget.value === 'all' ? '' : event.currentTarget.value })}>{STATUS_FILTERS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</FormSelect></label>
          <NameOrder value={order} onChange={setOrder} />
        </FilterBar>
        {error ? <ErrorState message={error} onRetry={() => load()} /> : null}
        <BatchToolbar compact selectedCount={selected.size} totalCount={filteredSources.length} onSelectAll={() => setSelected(new Set(filteredSources.map((source) => source.id)))} onClear={() => { setSelected(new Set()); searchRef.current?.focus() }} actions={batchActions} busy={busy || [...selected].some(id => refreshing.has(id))} />
        {!catalog && error ? null : !loading && sources.length === 0 ? (
          <EmptyState title="暂无来源" />
        ) : (
          <DataTable columns={columns} rows={orderByName(filteredSources, order, source => source.name)} loadingLabel={loading && !catalog ? '正在加载来源' : undefined} rowKey={(source) => source.id} empty="暂无匹配来源"
            summary={catalog && `共 ${filteredSources.length} 个来源${filteredSources.length !== sources.length ? ` · 全部 ${sources.length} 个` : ''}`} />
        )}
      </section>

      {active && nodePreview && <UpstreamNodePreviewDialog name={nodePreview.name}
        endpoint={`/api/admin/catalog/sources/${encodeURIComponent(nodePreview.id)}/nodes`}
        onClose={() => setNodePreview(null)} />}
      <Dialog appearance="content" open={active && editor !== null} title={editor === 'create' ? '添加来源' : '编辑来源'} size="l" busy={busy || previewBusy} onClose={closeEditor} returnFocusRef={editorTrigger}
        dirty={editor !== null && (JSON.stringify(form) !== JSON.stringify(editor === 'create' ? emptyForm() : sourceForm(editor))
          || (editor !== 'create' && inbound !== null && JSON.stringify(inbound) !== JSON.stringify(inboundDraftOf(editor))))}
        footer={(requestClose) => <>
          <button className="button secondary" type="button" onClick={requestClose} disabled={busy || previewBusy}>取消</button>
          <button className="button primary" type="submit" form="source-editor-form" disabled={busy || previewBusy}>{busy ? '保存中' : editor === 'create' ? '保存来源' : '保存修改'}</button>
        </>}
      >
        {editor && <form id="source-editor-form" className="form-stack" onSubmit={saveSource}>
          <FormRow label="来源名称">{control => <Input id={control.id} aria-label="来源名称" value={form.name} maxLength={128} onChange={(event) => updateForm('name', event.currentTarget.value)} required />}</FormRow>
          {editor === 'create' ? <FormRow label="来源类型">{control => <FormSelect id={control.id} aria-label="来源类型" value={form.type} onChange={(event) => updateForm('type', event.currentTarget.value as CatalogSource['type'])}><option value="manual">手动文本</option><option value="file">文件导入</option><option value="remote">远程订阅</option></FormSelect>}</FormRow> : <p className="dialog-note">类型：{sourceTypeLabel(form.type)}</p>}
          {form.type === 'remote' ? <>
            <FormRow label="远程 URL" htmlFor="source-url"><PasswordInput id="source-url" autoComplete="off" value={form.url} onChange={(event) => updateForm('url', event.currentTarget.value)} placeholder={editor === 'create' ? 'https://example.com/source' : '留空保持当前 URL'} required={editor === 'create'} /></FormRow>
            <details className="sources-advanced" onInvalidCapture={(event) => { event.currentTarget.open = true }}>
              <summary>高级设置</summary>
              <FormRow label="导入格式">{control => <FormSelect id={control.id} value={form.formatOverride} onChange={(event) => updateForm('formatOverride', event.currentTarget.value)}><option value="">自动识别</option>{syncFormats.map((format) => <option key={format} value={format}>{formatLabel(format)}</option>)}</FormSelect>}</FormRow>
              <FormRow label="请求头" hintTip={editor === 'create' ? '可选，使用 JSON 对象填写自定义请求头' : '留空保留已保存的请求头，填写空的 JSON 对象可清空'}>{control => <Textarea id={control.id} aria-label="请求头" value={form.headers} onChange={(event) => updateForm('headers', event.currentTarget.value)} placeholder="填写 JSON 对象" rows={3} />}</FormRow>
              <FormRow label="同步超期基准（分钟）" hintTip="同步失败时保留上次成功导入的节点">{control => <Input id={control.id} aria-label="同步超期基准" type="number" min={15} step={15} value={form.refreshIntervalMinutes} onChange={(event) => updateForm('refreshIntervalMinutes', event.currentTarget.value)} required />}</FormRow>
              {editor !== 'create' && <>
                <FormRow label="抓取出口" hintTip="经节点抓取时目标地址仍只来自来源配置，仅支持 http、https、socks5 节点">{control => <FormSelect id={control.id} aria-label="抓取出口" value={egress?.mode ?? 'direct'} onChange={(event) => {
                  const mode = event.currentTarget.value as SourceEgress['mode']
                  setEgress(mode === 'direct' ? null : mode === 'node' ? { mode, nodeId: egress?.nodeId } : { mode })
                }}>{EGRESS_MODES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</FormSelect>}</FormRow>
                {egress?.mode === 'node' && <FormRow label="出口节点">{control => <FormSelect id={control.id} aria-label="出口节点" value={egress.nodeId ?? ''} onChange={(event) => setEgress({ mode: 'node', nodeId: event.currentTarget.value || undefined })}>
                  <option value="">选择节点</option>
                  {nodes.filter((node) => EGRESS_NODE_PROTOCOLS.includes(node.protocol)).map((node) => <option key={node.id} value={node.id}>{node.displayName}</option>)}
                </FormSelect>}</FormRow>}
              </>}
            </details>
          </> : <>
            {form.type === 'file' ? <FormRow label="来源文件">{control => <FileInput id={control.id} aria-label="来源文件" type="file" accept=".txt,.conf,.json,.yaml,.yml,text/plain,application/json,application/yaml,text/yaml" onChange={(event) => { loadFile(event).catch(() => setEditorError('读取文件失败')) }} />}</FormRow> : null}
            <FormRow label="来源内容">{control => <Textarea id={control.id} aria-label="来源内容" value={form.content} onChange={(event) => updateForm('content', event.currentTarget.value)} rows={8} placeholder="粘贴订阅或节点内容" required={editor === 'create'} />}</FormRow>
            <div className="dialog-inline-actions"><button className="button secondary" type="button" onClick={previewSource} disabled={previewBusy || busy}><FileUp aria-hidden="true" size={16} />预览</button></div>
          </>}
          {editor !== 'create' && <details className="sources-advanced">
            <summary onClick={() => {
              if (editor.type === 'remote') void api<{ runs: SyncRun[] }>(`/api/admin/catalog/sources/${editor.id}/sync-runs`)
                .then(({ runs }) => setSyncRuns(runs)).catch((cause) => toast.notifyError(toastMessage(errorMessage(cause, '加载同步记录失败'))))
            }}>同步详情</summary>
            <p className="dialog-note">格式 {formatLabel(editor.detectedFormat)} · 最近同步 {formatDate(editor.lastSuccessAt)}</p>
            {Object.hasOwn(refreshFailures, editor.id) && <p className="dialog-note">{editor.name}：{refreshFailures[editor.id]}</p>}
            <ImportWarnings warnings={editor.warnings} />
            {editor.sync?.firstFailureAt && <p>首次失败 {formatDate(editor.sync.firstFailureAt)} · 连续失败 {editor.sync.consecutiveFailures} 次</p>}
            <ul>{syncRuns?.map((run) => <li key={run.id}><span className="sp-timeline-marker"
              data-kind={run.status === 'success' ? 'done' : run.status === 'failed' ? 'danger' : 'skipped'} aria-hidden="true" />{formatDate(run.started_at)} · {run.status === 'success' ? '成功' : run.status === 'failed' ? '失败' : '已取消'}
              {run.details.httpStatus && ` · HTTP ${run.details.httpStatus}`}{run.details.durationMs !== undefined && ` · ${run.details.durationMs} ms`}
              {run.details.added !== undefined && ` · 新增 ${run.details.added} / 更新 ${run.details.updated} / 失效 ${run.details.missing}`}
            </li>)}</ul>
          </details>}
          {editor !== 'create' && inbound && <details className="sources-advanced" open>
            <summary>入站筛选与重命名</summary>
            <div className="form-stack">
              <FilterSwitch checked={inbound.filter.enabled}
                onChange={(enabled) => setInbound({ ...inbound, filter: { ...inbound.filter, enabled } })} />
              {inbound.filter.enabled && <>
                <FormRow label="过滤关键词" hintTip="匹配的节点将在下次同步时过滤" wide>
                  <KeywordEditor label="过滤关键词" keywords={inbound.filter.keywords}
                    onChange={(keywords) => setInbound({ ...inbound, filter: { ...inbound.filter, keywords } })} />
                </FormRow>
                <button className="button secondary" type="button"
                  onClick={() => setInbound({ ...inbound, filter: { enabled: true, keywords: [...DEFAULT_FILTER_KEYWORDS] } })}>
                  恢复默认关键词
                </button>
              </>}
              {editor.lastFilteredCount !== undefined && <p className="dialog-note" role="status">
                上次同步过滤 {editor.lastFilteredCount} 个{editor.lastFilteredNames?.length ? `：${editor.lastFilteredNames.join('、')}` : ''}
              </p>}
              <section className="form-stack" aria-label="入站重命名">
                <strong>入站重命名</strong>
                <RenameRuleEditor label="入站重命名" rule={inbound.rename}
                  onChange={(rename) => setInbound({ ...inbound, rename })}
                  previewNames={nodes.filter((node) => node.sourceIds.includes(editor.id))
                    .map((node) => node.originalName ?? node.displayName)}
                  context={{ source: form.name || editor.name }}
                  prefixHint="可用 {source} 代表来源名，如 {source} · " />
              </section>
            </div>
          </details>}
          <SwitchRow label="启用来源" checked={form.enabled} onChange={(checked) => updateForm('enabled', checked)} />
          {preview && <section className="form-stack" aria-label="来源预览">
            <strong>{formatLabel(preview.format)} · 已解析 {preview.nodes.length} 个节点</strong>
            {preview.diff && <DiffCounts diff={preview.diff} />}
            <details>
              <summary>查看已解析节点</summary>
              <DataTable columns={[
                { key: 'displayName', header: '名称' }, { key: 'protocol', header: '协议' },
                { key: 'server', header: '服务器' }, { key: 'port', header: '端口', align: 'right' },
              ]} rows={preview.nodes.map((node, index) => ({ ...node, index }))} rowKey={(node) => node.index} empty="暂无可导入节点" />
            </details>
            <ImportWarnings warnings={preview.warnings} />
          </section>}
          <ImportWarnings warnings={previewWarnings} />
          {editorError ? <StatusMessage tone="error">{editorError}</StatusMessage> : null}
        </form>}
      </Dialog>

      <ConfirmDialog appearance="content" open={active && pendingBatch !== null}
        title={pendingBatch ? `${batchEffects[pendingBatch].label}来源` : ''}
        description={pendingBatch ? `将${batchEffects[pendingBatch].label}选中的 ${selected.size} 个来源，${batchEffects[pendingBatch].impact}` : ''}
        confirmLabel={pendingBatch ? batchEffects[pendingBatch].label : '确认'} danger={pendingBatch !== 'enable'}
        busy={busy} onClose={() => setPendingBatch(null)}
        onConfirm={() => { if (pendingBatch) return executeBatch(pendingBatch) }} />
    </div>
  )

  async function executeRefresh(remote: CatalogSource[], selectedCount = remote.length, all = false) {
    if (operationInProgress.current) return
    if (!remote.length) {
      toast.notifyError('请选择远程订阅来源')
      return
    }
    await refreshSources(remote, selectedCount - remote.length, all)
  }

  async function refreshSources(remote: CatalogSource[], skipped = 0, all = false) {
    if (remote.some(source => reserved.current.has(source.id))) return
    const key = `${REFRESH_TOAST}-${remote[0].id}`
    for (const source of remote) reserved.current.add(source.id)
    setRefreshing(new Set(reserved.current))
    toast.start(key, `刷新中 ${!all && remote.length === 1 ? 1 : 0}/${remote.length}`)
    try {
      const started = performance.now()
      const results: RecentRefresh[] = []
      const { failures, succeeded } = await refreshQueue(remote, async source => {
        const result = await api<{
          success: boolean
          source?: CatalogSource
          changes?: CatalogRefreshChanges
          filtered?: number
          durationMs?: number
          lastSuccessAt?: string
          errorCode?: string
        }>(
          `/api/admin/catalog/sources/${source.id}/refresh`, { method: 'POST' },
        )
        if (!result.success) {
          const code = result.errorCode || result.source?.lastErrorCode
          throw new Error((code && refreshReasons[code]) || '未能获取可用节点，请检查来源设置')
        }
        const completedAt = result.lastSuccessAt ?? result.source?.lastSuccessAt
        const { changes, filtered, durationMs } = result
        const stats = changes && filtered !== undefined && durationMs !== undefined
          ? { ...changes, filtered, durationMs } : result.source?.sync?.lastRefresh
        if (completedAt && stats) {
          const recent = { stats, completedAt }
          results.push(recent)
          setRecentRefreshes(previous => ({ ...previous, [source.id]: recent }))
        }
      }, cause => toastMessage(errorMessage(cause, '刷新失败')),
        completed => toast.update(key, `刷新中 ${completed}/${remote.length}`))
      setRefreshFailures(previous => {
        const next = { ...previous }
        for (const source of remote) delete next[source.id]
        return { ...next, ...Object.fromEntries(failures) }
      })
      const single = !all && remote.length === 1 && skipped === 0
      let summary = succeeded ? `刷新完成 · ${succeeded} 成功` : '刷新未完成'
      let details = ''
      if (results.length && results.length === succeeded) {
        if (single) {
          summary = `${remote[0].name} 更新完成`
          details = refreshDetails(results[0].stats, results[0].completedAt)
        } else {
          const total = { added: 0, removed: 0, updated: 0, filtered: 0, durationMs: performance.now() - started }
          let completedAt = results[0].completedAt
          for (const { stats, completedAt: time } of results) {
            total.added += stats.added
            total.removed += stats.removed
            total.updated += stats.updated
            total.filtered += stats.filtered
            if (time > completedAt) completedAt = time
          }
          details = refreshDetails(total, completedAt)
        }
      }
      const failureCount = all || failures.size ? ` · ${failures.size} 失败` : ''
      const skipCount = skipped ? ` · ${skipped} 跳过` : ''
      const reasons = [...new Set(failures.values())].join('、')
      const result = [`${summary}${failureCount}${skipCount}`, details, reasons].filter(Boolean).join(' · ')
      const reloadFailure = await load(true)
      if (reloadFailure) toast.fail(key, `${result} · 列表更新失败：${reloadFailure}`)
      else if (failures.size) toast.fail(key, result)
      else toast.succeed(key, result)
    } finally {
      for (const source of remote) reserved.current.delete(source.id)
      setRefreshing(new Set(reserved.current))
    }
  }
}
