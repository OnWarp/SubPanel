import { sourcesPath } from '../../app/navigation'
import { useNavigationCount } from '../../app/navigation-counts'
import { FormRow } from '../../ui/FormField'
import { NameOrder, orderByName, type ResourceOrder } from '../admin-resources/NameOrder'
import { RelativeTime } from '../admin-resources/RelativeTime'
import { useSearchParams } from 'react-router-dom'
import { PageContainer } from '../../ui/PageContainer'
import { AdminModuleTabs } from '../admin-resources/AdminModuleTabs'
import { Button } from '../../ui/Button'
import { ResourceRowActions, ResourceSelectAll } from '../admin-resources/ResourceCard'
import { Checkbox, FormSelect, Input, Textarea } from '../../ui/Controls'
import { CheckCircle2, Plus, ShieldCheck, ShieldOff, XCircle } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { errorMessage, api, peekApi, jsonBody, type CatalogNode, type CatalogResponse, type CatalogSource } from '../../app/api'
import { BatchToolbar, type BatchAction } from '../../ui/BatchToolbar'
import { DataTable, type DataTableColumn } from '../../ui/DataTable'
import { EmptyState } from '../../ui/EmptyState'
import { SwitchRow } from '../../ui/Switch'
import { ErrorState } from '../../ui/ErrorState'
import { ListPage } from '../../ui/patterns/ListPage'
import { FilterBar } from '../../ui/FilterBar'
import { SearchInput } from '../../ui/SearchInput'
import { StatusBadge } from '../../ui/StatusBadge'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { DetailList } from '../../ui/DetailList'
import { PasswordInput } from '../../ui/PasswordInput'
import { Dialog } from '../../ui/Dialog'
import { HintTip } from '../../ui/HintTip'
import { Link } from 'react-router-dom'
import { useToast } from '../../ui/Toast'
import { REGION_OPTIONS, regionLabelText } from './node-rules'
import type { RegionLabel } from '../../app/api'
import { catalogPreview, formatDate, matchesText } from './catalog-utils'

const protocolsSupported = ['shadowsocks', 'ss2022', 'ssr', 'vmess', 'vless', 'trojan', 'hysteria', 'hysteria2',
  'tuic', 'wireguard', 'anytls', 'naive', 'snell', 'shadowtls', 'http', 'https', 'socks5']
const credentialKeys: Record<string, string[]> = {
  shadowsocks: ['method', 'password'], ss2022: ['method', 'password'], ssr: ['method', 'password', 'protocol', 'obfs'],
  vmess: ['uuid'], vless: ['uuid'], trojan: ['password'], hysteria: ['auth'], hysteria2: ['password'], anytls: ['password'],
  tuic: ['uuid', 'password'], wireguard: ['privateKey', 'publicKey'],
  naive: ['username', 'password'], snell: ['psk', 'version'], shadowtls: ['password'],
  http: ['username', 'password'], https: ['username', 'password'], socks5: ['username', 'password'],
}
type NodeDetails = { credentials: Record<string, unknown>; tls?: unknown; transport?: unknown; plugin?: unknown; extensions: unknown; rawVariants: unknown[] }
type NodeForm = {
  protocol: string
  server: string
  port: string
  tags: string
  region: string
  displayName: string
  enabled: boolean
  retained: boolean
}

const batchActions = {
  enable: { label: '启用', impact: '重新参与订阅分发，仍受来源和套餐节点限制' },
  disable: { label: '停用', impact: '从后续订阅交付中移除' },
  retain: { label: '保留', impact: '失去最后一个来源后仍保留' },
  unretain: { label: '取消保留', impact: '失去最后一个来源后可被清理' },
}
type BatchMutation = keyof typeof batchActions
type NodeRow = CatalogNode & { sequence: number }
type NodeStatusFilter = 'all' | 'enabled' | 'disabled'

const NODE_STATUS_FILTERS: Array<{ value: NodeStatusFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'enabled', label: '启用' },
  { value: 'disabled', label: '已停用' },
]

const EMPTY_NODES: CatalogNode[] = []
const EMPTY_SOURCES: CatalogSource[] = []


function nodeStatus(node: CatalogNode): string {
  return node.enabled ? node.missingSince ? '待失效' : '启用' : '已停用'
}

export function NodesPage() {
  const reportCount = useNavigationCount()
  const [catalog, setCatalog] = useState<CatalogResponse | null>(() => peekApi<CatalogResponse>('/api/admin/catalog') ?? null)
  const [loading, setLoading] = useState(() => catalog === null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const editorTrigger = useRef<HTMLButtonElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const [params, setParams] = useSearchParams()
  const query = params.get('q') ?? ''
  const protocol = params.get('protocol') ?? 'all'
  const sourceId = params.get('source') ?? 'all'
  const regionLabel = params.get('region') ?? 'all'
  const status = NODE_STATUS_FILTERS.find(item => item.value === params.get('status'))?.value ?? 'all'
  const pageSizeParam = Number(params.get('pageSize'))
  const pageSize = [50, 100, 200].includes(pageSizeParam) ? pageSizeParam : 20
  const requestedPage = Math.max(1, Math.trunc(Number(params.get('page')) || 1))

  function updateFilters(values: Record<string, string>) {
    const next = new URLSearchParams(params)
    next.delete('page')
    for (const [key, value] of Object.entries(values)) {
      if (value) next.set(key, value)
      else next.delete(key)
    }
    setParams(next, { replace: true })
  }

  function setPage(page: number) {
    const next = new URLSearchParams(params)
    if (page > 1) next.set('page', String(page))
    else next.delete('page')
    setParams(next)
  }

  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [editing, setEditing] = useState<CatalogNode | null>(null)
  const [nodeForm, setNodeForm] = useState<NodeForm>({ displayName: '', enabled: true, retained: false, protocol: '', server: '', port: '', tags: '', region: '' })
  const [nodeBaseline, setNodeBaseline] = useState<NodeForm>(nodeForm)
  const [adding, setAdding] = useState(false)
  const [connection, setConnection] = useState<NodeDetails | null>(null)
  const [invalidFields, setInvalidFields] = useState<string[]>([])
  const [connectionDirty, setConnectionDirty] = useState(false)
  const [testClient, setTestClient] = useState('mihomo')
  const [testResult, setTestResult] = useState<{ outputNodes: number; body: string; diagnostics: Array<{ code: string; message: string }> } | null>(null)
  const [invalidId, setInvalidId] = useState('')
  const fieldProps = (id: string) => ({ id, 'aria-invalid': Boolean(editorError && invalidId === id), 'aria-describedby': 'node-editor-error' })
  const [editorError, setEditorError] = useState('')
  const [detail, setDetail] = useState<CatalogNode | null>(null)
  const [regionDraft, setRegionDraft] = useState<string>('auto')
  const [pending, setPending] = useState<BatchMutation | null>(null)
  const toast = useToast()

  const loadedPath = useRef(catalog ? '/api/admin/catalog' : '')
  const load = useCallback(async () => {
    setLoading(loadedPath.current !== '/api/admin/catalog')
    setError('')
    try {
      const next = await api<CatalogResponse>('/api/admin/catalog')
      loadedPath.current = '/api/admin/catalog'
      setCatalog(next)
      reportCount('/catalog/nodes', next.nodes.length)
      setSelected(current => new Set([...current].filter(id => next.nodes.some(node => node.id === id))))
    } catch (cause) {
      if (loadedPath.current === '/api/admin/catalog') toast.notifyError(errorMessage(cause, '加载节点失败'))
      else setError(errorMessage(cause, '加载节点失败'))
    } finally {
      setLoading(false)
    }
  }, [reportCount, toast])

  useEffect(() => { load().catch(() => undefined) }, [load])

  const nodes = catalog?.nodes ?? EMPTY_NODES
  const sources = catalog?.sources ?? EMPTY_SOURCES
  const sourceNames = useMemo(() => new Map(sources.map((source) => [source.id, source.name])), [sources])
  const protocols = useMemo(() => [...new Set(nodes.map((node) => node.protocol))].sort(), [nodes])
  const filteredNodes = useMemo(() => nodes.filter((node) => {
    if (!matchesText(`${node.displayName} ${node.server} ${node.protocol}`, query)) return false
    if (protocol !== 'all' && node.protocol !== protocol) return false
    if (sourceId !== 'all' && !node.sourceIds.includes(sourceId)) return false
    if (regionLabel !== 'all' && node.regionLabel !== regionLabel) return false
    if (status === 'enabled' && !node.enabled) return false
    if (status === 'disabled' && node.enabled) return false
    return true
  }), [regionLabel, nodes, protocol, query, sourceId, status])
  const [order, setOrder] = useState<ResourceOrder>('default')
  const pageCount = Math.max(1, Math.ceil(filteredNodes.length / pageSize))
  const page = Math.min(requestedPage, pageCount)
  const visibleNodes = useMemo(() => orderByName(filteredNodes, order, node => node.displayName)
    .slice((page - 1) * pageSize, page * pageSize), [filteredNodes, order, page, pageSize])
  const visibleRows = useMemo<NodeRow[]>(() => visibleNodes.map((node, index) => ({ ...node, sequence: (page - 1) * pageSize + index + 1 })), [page, pageSize, visibleNodes])

  useEffect(() => {
    const visible = new Set(filteredNodes.map((node) => node.id))
    setSelected((current) => new Set([...current].filter((id) => visible.has(id))))
  }, [filteredNodes])

  const openEdit = (node: CatalogNode, trigger: HTMLButtonElement | null) => {
    editorTrigger.current = trigger
    setDetail(null)
    setEditing(node)
    setAdding(false)
    setTestResult(null)
    setConnection(null)
    setConnectionDirty(false)
    setInvalidFields([])
    const baseline = { displayName: node.displayName, enabled: node.enabled, retained: node.retained,
      protocol: node.protocol, server: node.server, port: String(node.port), tags: node.tags?.join(', ') ?? '', region: node.region ?? '' }
    setNodeBaseline(baseline)
    setNodeForm(baseline)
    setEditorError('')
  }

  useEffect(() => {
    if (!editing) return
    let active = true
    void catalogPreview<NodeDetails>(`/api/admin/catalog/nodes/${editing.id}/details`, {})
      .then((details) => { if (active) setConnection(details) }).catch(() => { if (active) toast.notifyError('加载连接参数失败，请关闭后重新打开') })
    return () => { active = false }
  }, [editing, toast])

  function openCreate(trigger: HTMLButtonElement) {
    editorTrigger.current = trigger
    setEditing(null)
    setAdding(true)
    setEditorError('')
    setTestResult(null)
    setConnectionDirty(true)
    setInvalidFields([])
    setConnection({ credentials: {}, extensions: {}, rawVariants: [] })
    const baseline = { displayName: '', enabled: true, retained: true, protocol: '', server: '', port: '', tags: '', region: '' }
    setNodeBaseline(baseline)
    setNodeForm(baseline)
  }

  const closeEdit = () => {
    if (!busy) {
      setEditing(null)
      setAdding(false)
      setConnection(null)
      setTestResult(null)
      setEditorError('')
    }
  }

  const saveNode = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy || invalidFields.length || (!editing && !adding)) return
    setEditorError('')
    const invalid = Array.from(event.currentTarget.querySelectorAll('input')).find(input =>
      !input.disabled && (!input.validity.valid || (input.required && !input.value.trim())))
    if (invalid) {
      const field = invalid.closest('.sp-form-field')?.querySelector<HTMLElement>('button[role="combobox"]') ?? invalid
      setInvalidId(field.id)
      setEditorError(invalid.validationMessage || '请填写此项')
      field.focus()
      return
    }
    setBusy(true)
    const task = 'node-save'
    if (toast.start) toast.start(task, '正在保存节点')
    else toast.notify('正在保存节点')
    try {
      const { displayName, enabled, retained, protocol, server, port, tags, region } = nodeForm
      await api(editing ? `/api/admin/catalog/nodes/${editing.id}` : '/api/admin/catalog/nodes', {
        method: editing ? 'PATCH' : 'POST',
        body: jsonBody({ displayName, enabled, retained, tags: tags.split(',').map((tag) => tag.trim()).filter(Boolean), region,
          ...(connectionDirty ? { protocol, server, port: Number(port), credentials: connection?.credentials,
            tls: connection?.tls, transport: connection?.transport, plugin: connection?.plugin, extensions: connection?.extensions } : {}) }),
      })
      setEditing(null)
      setAdding(false)
      setConnection(null)
      setTestResult(null)
      await load()
      if (toast.succeed) toast.succeed(task, '节点已更新')
      else toast.notify('节点已更新')
    } catch (cause) {
      const reason = errorMessage(cause, '保存节点失败')
      if (toast.fail) toast.fail(task, reason)
      else toast.notifyError(reason)
    } finally {
      setBusy(false)
    }
  }

  async function copyNode() {
    if (!editing) return
    setBusy(true)
    try {
      await api('/api/admin/catalog/nodes', { method: 'POST', body: jsonBody({ originNodeId: editing.id, displayName: `${editing.displayName} 副本` }) })
      setEditing(null)
      setConnection(null)
      setTestResult(null)
      await load()
      toast.notify('节点副本已添加')
    } catch (cause) {
      toast.notifyError(errorMessage(cause, '复制节点失败'))
    } finally {
      setBusy(false)
    }
  }

  async function testOutput() {
    if (!editing) return
    setEditorError('')
    try {
      setTestResult(await catalogPreview(`/api/admin/catalog/nodes/${editing.id}/test-output`, { client: testClient }))
    } catch (cause) {
      toast.notifyError(errorMessage(cause, '转换测试失败'))
    }
  }

  function updateJsonField(key: 'tls' | 'transport' | 'extensions' | 'plugin', input: HTMLTextAreaElement) {
    try {
      const value: unknown = JSON.parse(input.value || '{}')
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('INVALID_JSON_OBJECT')
      setConnection((current) => current && { ...current, [key]: value })
      setInvalidFields((current) => current.filter((field) => field !== key))
      setConnectionDirty(true)
    } catch {
      setInvalidFields((current) => current.includes(key) ? current : [...current, key])
    }
  }

  const saveRegion = async () => {
    if (!detail || busy) return
    setBusy(true)
    const task = 'node-region'
    if (toast.start) toast.start(task, '正在保存地区标注')
    else toast.notify('正在保存地区标注')
    try {
      const result = await api<{ regionLabel: RegionLabel | null; regionLabelManual: boolean }>(
        `/api/admin/catalog/nodes/${detail.id}/region`,
        { method: 'PUT', body: jsonBody({ regionLabel: regionDraft === 'auto' ? null : regionDraft }) },
      )
      setDetail({ ...detail, regionLabel: result.regionLabel ?? undefined, regionLabelManual: result.regionLabelManual })
      await load()
      if (toast.succeed) toast.succeed(task, '地区标注已保存')
      else toast.notify('地区标注已保存')
    } catch (cause) {
      const reason = errorMessage(cause, '地区标注保存失败')
      if (toast.fail) toast.fail(task, reason)
      else toast.notifyError(reason)
    } finally {
      setBusy(false)
    }
  }

  const executeBatch = async (action: BatchMutation) => {
    const ids = [...selected]
    if (!ids.length) return
    setPending(null)
    setBusy(true)
    const task = 'node-batch'
    if (toast.start) toast.start(task, `正在处理 0/${ids.length}`)
    else toast.notify(`正在处理 0/${ids.length}`)
    const failed = new Set<string>()
    let firstFailure = ''
    try {
      for (const [index, id] of ids.entries()) {
        toast.update?.(task, `正在处理 ${index + 1}/${ids.length}`)
        try {
          const patch = action === 'enable'
            ? { enabled: true }
            : action === 'disable'
              ? { enabled: false }
              : action === 'retain'
                ? { retained: true }
                : { retained: false }
          await api(`/api/admin/catalog/nodes/${id}`, { method: 'PATCH', body: jsonBody(patch) })
        } catch (cause) {
          failed.add(id)
          if (!firstFailure) firstFailure = errorMessage(cause, '请求失败')
        }
      }
      await load()
      setSelected(failed)
      if (firstFailure) {
        const reason = `已完成 ${ids.length - failed.size}/${ids.length}，已选中 ${failed.size} 项未完成节点：${firstFailure}`
        if (toast.fail) toast.fail(task, reason, { persistent: true })
        else toast.notifyError(reason)
      } else if (toast.succeed) toast.succeed(task, `批量操作已完成 ${ids.length}/${ids.length}`)
      else toast.notify('批量操作已完成')
    } catch (cause) {
      const reason = errorMessage(cause, '批量操作失败')
      if (toast.fail) toast.fail(task, reason)
      else toast.notifyError(reason)
    } finally {
      setBusy(false)
    }
  }

  const actions: BatchAction[] = [
    { key: 'enable', label: '启用', icon: CheckCircle2, onClick: () => setPending('enable') },
    { key: 'disable', label: '停用', icon: XCircle, tone: 'danger', onClick: () => setPending('disable') },
    { key: 'retain', label: '保留', icon: ShieldCheck, onClick: () => setPending('retain') },
    { key: 'unretain', label: '取消保留', icon: ShieldOff, onClick: () => setPending('unretain') },
  ]

  const selectCurrentPage = (checked: boolean) => {
    setSelected((current) => {
      const next = new Set(current)
      for (const node of visibleNodes) {
        if (checked) next.add(node.id)
        else next.delete(node.id)
      }
      return next
    })
  }

  const columns: Array<DataTableColumn<NodeRow>> = [
    {
      key: 'select',
      header: '选择',
      headerContent: <ResourceSelectAll label="选择当前页节点" ids={visibleNodes.map((row) => row.id)} selected={selected} disabled={busy} onChange={(checked) => selectCurrentPage(checked)} />,
      width: 40,
      render: (node) => <Checkbox type="checkbox" aria-label={`选择节点 ${node.displayName}`} checked={selected.has(node.id)} disabled={busy} onChange={() => setSelected((current) => { const next = new Set(current); if (next.has(node.id)) next.delete(node.id); else next.add(node.id); return next })} />,
    },
    { key: 'sequence', hideBelow: 'tablet', header: '序号', width: 60, render: (node) => node.sequence },
    { key: 'name', header: '名称', render: (node) => <span className="resource-card-name"><strong className="catalog-node-name"><span className="catalog-node-status" data-enabled={node.enabled} title={nodeStatus(node)} aria-hidden="true" />{node.displayName}</strong><span className="cell-note catalog-node-address">{node.server} · {node.port}{node.duplicateAcrossSources ? ' · 跨来源疑似重复' : ''}</span></span> },
    { key: 'protocol', width: '15%', header: '协议', render: (node) => <StatusBadge tone="muted" size="xs">{node.protocol}</StatusBadge> },
    { key: 'sources', hideBelow: 'tablet', header: '来源', render: (node) => node.sourceIds.map((id) => sourceNames.get(id) ?? '未知来源').join('、') || '手工保留' },
    { key: 'status', width: '17%', header: '状态', render: (node) => <StatusBadge tone={node.enabled ? 'success' : 'muted'} size="sm">{nodeStatus(node)}</StatusBadge> },
    { key: 'region', hideBelow: 'tablet', header: '地区', render: (node) => <span><StatusBadge tone="muted" size="xs">{regionLabelText(node.regionLabel)}</StatusBadge>{node.regionLabelManual ? <span className="cell-note">手动修正</span> : null}</span> },
    { key: 'updated', hideBelow: 'desktop', header: '最后同步', render: (node) => <RelativeTime value={node.lastSeenAt} /> },
    {
      key: 'actions',
      width: 52,
      header: '操作',
      align: 'right',
      render: (node) => <ResourceRowActions actions={[
        { label: '查看', onClick: (trigger) => { editorTrigger.current = trigger; setDetail(node); setRegionDraft(node.regionLabelManual && node.regionLabel ? node.regionLabel : 'auto') } },
        { label: '编辑', disabled: busy, onClick: (trigger) => openEdit(node, trigger) },
      ]} />,
    },
  ]

  return (
    <ListPage title="节点" navigation={<AdminModuleTabs />} header={{ id: 'nodes-title' }}>
      <div className="page-stack resource-pages phase3-catalog">
      <section className="catalog-data-section" aria-labelledby="nodes-title">
        <FilterBar actions={<Button variant="primary" size="page" onClick={(event) => openCreate(event.currentTarget)}><Plus aria-hidden="true" size={18} />添加节点</Button>} className="catalog-filters" searchRef={searchRef}
          onReset={query || protocol !== 'all' || sourceId !== 'all' || regionLabel !== 'all' || status !== 'all'
            ? () => updateFilters({ q: '', protocol: '', source: '', region: '', status: '' })
            : undefined}
          moreActive={protocol !== 'all' || sourceId !== 'all' || regionLabel !== 'all'}
          more={<>
            <label className="filter-field"><span>协议</span><FormSelect aria-label="节点协议" value={protocol} onChange={(event) => updateFilters({ protocol: event.currentTarget.value === 'all' ? '' : event.currentTarget.value })}><option value="all">全部</option>{protocols.map((item) => <option key={item} value={item}>{item}</option>)}</FormSelect></label>
            <label className="filter-field"><span>来源</span><FormSelect aria-label="节点来源" value={sourceId} onChange={(event) => updateFilters({ source: event.currentTarget.value === 'all' ? '' : event.currentTarget.value })}><option value="all">全部</option>{sources.map((source) => <option key={source.id} value={source.id}>{source.name}</option>)}</FormSelect></label>
            <label className="filter-field"><span>地区</span><FormSelect aria-label="节点地区" value={regionLabel} onChange={(event) => updateFilters({ region: event.currentTarget.value === 'all' ? '' : event.currentTarget.value })}>
              <option value="all">全部</option>{REGION_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </FormSelect></label>
            <label className="filter-field"><span>每页显示</span><FormSelect aria-label="每页显示" value={pageSize} onChange={(event) => updateFilters({ pageSize: event.currentTarget.value === '20' ? '' : event.currentTarget.value })}>
              {[20, 50, 100, 200].map((size) => <option key={size} value={size}>{size}</option>)}
            </FormSelect></label>
          </>}>
          <SearchInput inputRef={searchRef} label="搜索节点" placeholder="搜索节点" value={query} onChange={q => updateFilters({ q })} />
          <label className="filter-field"><span>状态</span><FormSelect aria-label="节点状态" value={status} onChange={(event) => updateFilters({ status: event.currentTarget.value === 'all' ? '' : event.currentTarget.value })}>{NODE_STATUS_FILTERS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</FormSelect></label>
          <NameOrder value={order} onChange={value => { setOrder(value); setPage(1) }} />
        </FilterBar>
        {error && <ErrorState message={error} onRetry={() => load()} />}
        {selected.size > 0 && <div style={{ position: 'relative', height: 0, zIndex: 5 }}>
          <div style={{ position: 'absolute', right: 0, bottom: 0, maxWidth: '100%', background: 'var(--color-surface-sunken)' }}>
            <BatchToolbar compact selectedCount={selected.size} totalCount={filteredNodes.length} onSelectAll={() => setSelected(new Set(filteredNodes.map((node) => node.id)))} onClear={() => { setSelected(new Set()); searchRef.current?.focus() }} actions={actions} busy={busy} />
          </div>
        </div>}
        {!catalog && error ? null : !loading && nodes.length === 0 ? (
          <EmptyState title="暂无节点"><Link className="button secondary" to={sourcesPath}>管理来源</Link></EmptyState>
        ) : (
          <DataTable columns={columns} rows={visibleRows} loadingLabel={loading && !catalog ? '正在加载节点' : undefined}
            rowKey={(node) => node.id} empty="暂无匹配节点"
            summary={catalog && `共 ${filteredNodes.length} 个节点 · ${nodes.filter((node) => node.enabled).length} 个启用${filteredNodes.length !== nodes.length ? ` · 全部 ${nodes.length} 个` : ''}`}
            pagination={{ page, pageCount, onPageChange: setPage, compact: true }} />
        )}
      </section>

      <Dialog appearance="content" open={detail !== null} title={detail?.displayName ?? '节点详情'} size="l"
        onClose={() => setDetail(null)} returnFocusRef={editorTrigger}
        footer={detail && <button type="button" className="button secondary" disabled={busy}
          onClick={() => openEdit(detail, editorTrigger.current)}>编辑节点</button>}>
        {detail && <PageContainer width="detail"><DetailList items={[
          { id: 'protocol', label: '协议', value: detail.protocol },
          { id: 'server', label: '服务器与端口', value: `${detail.server} · ${detail.port}` },
          { id: 'status', label: '状态', value: nodeStatus(detail) },
          { id: 'sources', label: '来源', value: detail.sourceIds.map((id) => sourceNames.get(id) ?? '未知来源').join('、') || '手工保留' },
          { id: 'region', label: '地区标注', value: `${regionLabelText(detail.regionLabel)}${detail.regionLabelManual ? '（手动修正）' : ''}` },
          ...(detail.originalName && detail.originalName !== detail.displayName
            ? [{ id: 'original', label: '原始名', value: detail.originalName }] : []),
          { id: 'updated', label: '最后同步', value: formatDate(detail.lastSeenAt) },
          { id: 'retained', label: '无来源时保留', value: detail.retained ? '是' : '否' },
        ]} />
        <div className="form-stack node-region-fix">
          <FormRow label="修正地区标注">{control => <FormSelect id={control.id} aria-label="修正地区标注" value={regionDraft} onChange={(event) => setRegionDraft(event.currentTarget.value)}>
              <option value="auto">自动判定</option>
              {REGION_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </FormSelect>
          }</FormRow>
          <div className="dialog-inline-actions">
            <button className="button primary" type="button" disabled={busy} onClick={() => void saveRegion()}>
              保存
            </button>
          </div>
          <p className="dialog-note">手动修正后同步不覆盖</p>
        </div>
        </PageContainer>}
      </Dialog>

      <Dialog appearance="content" open={editing !== null || adding} title={adding ? '添加节点' : '编辑节点'} busy={busy} size="l" onClose={closeEdit} returnFocusRef={editorTrigger}
        dirty={invalidFields.length > 0 || (!adding && connectionDirty) || JSON.stringify(nodeForm) !== JSON.stringify(nodeBaseline)}
        footer={(requestClose) => <>
          <button className="button secondary" type="button" onClick={requestClose} disabled={busy}>取消</button>
          <button className="button primary" type="submit" form="node-editor-form" disabled={busy || invalidFields.length > 0}>保存</button>
        </>}
      >
        {(editing || adding) && <form noValidate id="node-editor-form" className="form-stack" onSubmit={saveNode}>
          <div id="node-editor-error" role={editorError ? 'alert' : undefined} style={{ height: '2lh', overflow: 'auto', color: 'var(--color-danger)' }}>{editorError}</div>
          <fieldset className="choice-section catalog-node-fields"><legend>基础信息</legend>
            <FormRow label="节点名称">{control => <Input {...fieldProps(control.id)} aria-label="节点名称" value={nodeForm.displayName} maxLength={256} onChange={(event) => { const displayName = event.currentTarget.value; setNodeForm((current) => ({ ...current, displayName })) }} required />}</FormRow>
            <FormRow label="标签（逗号分隔）">{control => <Input {...fieldProps(control.id)} value={nodeForm.tags} onChange={(event) => setNodeForm({ ...nodeForm, tags: event.currentTarget.value })} />}</FormRow>
            <SwitchRow label="启用节点" checked={nodeForm.enabled} onChange={(enabled) => setNodeForm((current) => ({ ...current, enabled }))} />
            <SwitchRow label="无来源时保留" checked={nodeForm.retained} onChange={(retained) => setNodeForm((current) => ({ ...current, retained }))} />
          </fieldset>
          <fieldset className="choice-section catalog-node-fields"><legend>连接参数</legend>
            <FormRow label="协议">{control => <FormSelect {...fieldProps(control.id)} aria-label="协议" value={nodeForm.protocol} onChange={(event) => {
              setNodeForm({ ...nodeForm, protocol: event.currentTarget.value })
              setConnection((current) => current && { ...current, credentials: {} })
              setConnectionDirty(true)
            }} required disabled={!connection}><option value="">请选择协议</option>{protocolsSupported.map((item) => <option key={item}>{item}</option>)}</FormSelect>}</FormRow>
            {nodeForm.protocol && <>
              <FormRow label="服务器">{control => <Input {...fieldProps(control.id)} value={nodeForm.server} onChange={(event) => {
                setNodeForm({ ...nodeForm, server: event.currentTarget.value }); setConnectionDirty(true)
              }} required disabled={!connection} />}</FormRow>
              <FormRow label="端口">{control => <Input {...fieldProps(control.id)} type="number" min={1} max={65535} value={nodeForm.port} onChange={(event) => {
                setNodeForm({ ...nodeForm, port: event.currentTarget.value }); setConnectionDirty(true)
              }} required disabled={!connection} />}</FormRow>
              {connection && credentialKeys[nodeForm.protocol]?.map((key) => {
                const CredentialInput = /^(password|privateKey|psk|auth|uuid)$/u.test(key) ? PasswordInput : Input
                return <FormRow key={key} label={key} htmlFor={`credential-${key}`}>
                <CredentialInput {...fieldProps(`credential-${key}`)} autoComplete="off" value={String(connection.credentials[key] ?? '')}
                  required={!['http', 'https', 'socks5'].includes(nodeForm.protocol)} onChange={(event) => {
                    setConnection({ ...connection, credentials: { ...connection.credentials, [key]: event.currentTarget.value } })
                    setConnectionDirty(true)
                  }} /></FormRow>
              })}
            </>}
          </fieldset>
          {connection && nodeForm.protocol && <details><summary>TLS / 传输</summary>
            {(['tls', 'transport'] as const).map((key) => <FormRow key={key} label={`${key}（JSON）`}>{control => <><Textarea {...control} aria-invalid={invalidFields.includes(key)} aria-describedby={control.id + '-error'} defaultValue={JSON.stringify(connection[key] ?? {}, null, 2)}
                onChange={(event) => updateJsonField(key, event.currentTarget)} />
                <span id={control.id + '-error'} style={{ height: '1.5rem' }} aria-live="polite">{invalidFields.includes(key) ? '请输入有效的 JSON 对象' : ''}</span></>
            }</FormRow>)}
          </details>}
          <details><summary>高级原始字段</summary>
            {connection && (['extensions', 'plugin'] as const).map((key) => <FormRow key={key} label={`${key}（JSON）`}>{control => <><Textarea {...control} aria-invalid={invalidFields.includes(key)} aria-describedby={control.id + '-error'} defaultValue={JSON.stringify(connection[key] ?? {}, null, 2)}
                onChange={(event) => updateJsonField(key, event.currentTarget)} />
                <span id={control.id + '-error'} style={{ height: '1.5rem' }} aria-live="polite">{invalidFields.includes(key) ? '请输入有效的 JSON 对象' : ''}</span></>
            }</FormRow>)}
            {connection?.rawVariants.length ? <pre className="source-preview catalog-node-raw">{JSON.stringify(connection.rawVariants, null, 2)}</pre> : <p>暂无原始导入记录</p>}
          </details>
          {editing && <div className="form-stack">
            <button className="button secondary" type="button" disabled={busy} onClick={copyNode}>以此节点复制</button>
            <FormRow label="转换目标">{control => <FormSelect {...fieldProps(control.id)} value={testClient} onChange={(event) => { setTestClient(event.currentTarget.value); setTestResult(null) }}>
              {['mihomo', 'singbox', 'surge', 'loon', 'quantumultx', 'v2rayn', 'nekobox', 'shadowrocket', 'generic'].map((client) => <option key={client}>{client}</option>)}
            </FormSelect>}</FormRow>
            <div className="sp-hint-row">
              <button className="button secondary" type="button" onClick={testOutput}>测试转换输出</button>
              {connectionDirty ? <HintTip text="转换测试使用已保存的连接参数" /> : null}
            </div>
            {testResult && <section className="form-stack"><p>可输出 {testResult.outputNodes} 个节点</p>
              {testResult.diagnostics.map((diagnostic, index) => <p key={index}>{diagnostic.message}</p>)}
              {testResult.outputNodes > 0 && <details><summary>显示转换结果（含连接凭据）</summary><Textarea aria-label="转换结果" readOnly value={testResult.body} /></details>}
            </section>}
          </div>}
        </form>}
      </Dialog>

      <ConfirmDialog appearance="content" open={pending !== null}
        title={pending ? `${batchActions[pending].label}节点` : ''}
        description={pending ? `选中的 ${selected.size} 个节点将${batchActions[pending].impact}` : ''}
        confirmLabel={pending ? batchActions[pending].label : '确认'} danger={pending === 'disable'} busy={busy}
        onClose={() => setPending(null)} onConfirm={() => { if (pending) return executeBatch(pending) }} />
    </div>
    </ListPage>
  )
}
