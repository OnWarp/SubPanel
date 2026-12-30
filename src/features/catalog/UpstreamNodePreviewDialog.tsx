import { LayoutGrid, List, Network } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { UpstreamNodePreview, UpstreamPreviewNode } from '../../../shared/upstream-node-preview'
import { api } from '../../app/api'
import { useMobileViewport } from '../../app/layout'
import { Button } from '../../ui/Button'
import { DataTable, type DataTableColumn } from '../../ui/DataTable'
import { DetailList } from '../../ui/DetailList'
import { Dialog } from '../../ui/Dialog'
import { EmptyState } from '../../ui/EmptyState'
import { ErrorState } from '../../ui/ErrorState'
import { FilterBar } from '../../ui/FilterBar'
import { HintTip } from '../../ui/HintTip'
import { Skeleton } from '../../ui/LoadingState'
import { Pagination } from '../../ui/Pagination'
import { SearchInput } from '../../ui/SearchInput'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { Select } from '../../ui/Select'
import { StatCard } from '../../ui/StatCard'
import { StatusBadge } from '../../ui/StatusBadge'
import { matchesText } from './catalog-utils'
import { regionLabelText } from './node-rules'
import './upstream-node-preview.css'

const PAGE_SIZE = 10
const emptyTitles = {
  'never-synced': '尚无成功拉取记录',
  'no-workspace': '暂无已开通的工作区',
  'no-nodes': '暂无已保存的节点',
}

type PreviewRow = UpstreamPreviewNode & { rowKey: number }
type Layout = 'list' | 'cards'

const columns: Array<DataTableColumn<PreviewRow>> = [
  { key: 'displayName', header: '节点名', width: '26%', render: node => <strong>{node.displayName}</strong> },
  { key: 'server', header: '服务器地址', width: '28%' },
  { key: 'port', header: '端口', width: '10%' },
  { key: 'protocol', header: '类型', width: '15%', render: node => <StatusBadge size="xs" tone="muted">{node.protocol}</StatusBadge> },
  { key: 'region', header: '地区', width: '11%', render: node => regionLabelText(node.regionLabel) },
]

export function UpstreamNodePreviewDialog({ endpoint, name, onClose }: {
  endpoint: string
  name: string
  onClose: () => void
}) {
  const [result, setResult] = useState<UpstreamNodePreview>()
  const [error, setError] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    void api<UpstreamNodePreview>(endpoint, { signal: controller.signal, cache: 'no-store' }).then(
      data => { if (!controller.signal.aborted) setResult(data) },
      () => { if (!controller.signal.aborted) setError(true) },
    )
    return () => controller.abort()
  }, [endpoint, attempt])

  return <Dialog open appearance="content" size="xl" title="节点预览" className="upstream-node-preview" onClose={onClose}
    headerActions={<HintTip text="仅显示本地已保存的节点，打开预览不会拉取上游。远程订阅可在来源列表使用刷新" />}>
    <div className="upstream-preview-content">
      <p className="upstream-preview-name" tabIndex={-1} data-dialog-initial-focus>{name}</p>
      {result ? <PreviewResults result={result} /> : error
        ? <ErrorState message="加载节点预览失败" onRetry={() => { setError(false); setAttempt(value => value + 1) }} />
        : <div role="status" aria-label="正在加载节点预览"><Skeleton /></div>}
    </div>
  </Dialog>
}

function PreviewResults({ result }: { result: UpstreamNodePreview }) {
  const [query, setQuery] = useState('')
  const [protocol, setProtocol] = useState('')
  const [region, setRegion] = useState('')
  const [layout, setLayout] = useState<Layout>('list')
  const [page, setPage] = useState(1)
  const [detail, setDetail] = useState<PreviewRow | null>(null)
  const mobile = useMobileViewport()
  const searchRef = useRef<HTMLInputElement>(null)

  const { nodes, emptyReason } = result
  const protocols = [...new Set(nodes.map(node => node.protocol))].sort()
  const regions = [...new Set(nodes.map(node => node.regionLabel ?? 'unknown'))]
    .sort((a, b) => regionLabelText(a === 'unknown' ? null : a).localeCompare(regionLabelText(b === 'unknown' ? null : b), 'zh-CN'))
  const filtered = nodes.map((node, rowKey) => ({ ...node, rowKey })).filter(node =>
    (!protocol || node.protocol === protocol) &&
    (!region || (node.regionLabel ?? 'unknown') === region) &&
    matchesText(`${node.displayName} ${node.server} ${node.port} ${node.protocol} ${regionLabelText(node.regionLabel)}`, query),
  )
  const pageCount = Math.ceil(filtered.length / PAGE_SIZE)
  const rows = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
  const pagination = { page, pageCount, onPageChange: setPage, compact: mobile }
  const rowAction = (node: PreviewRow) => <Button aria-label={`查看 ${node.displayName}`} onClick={() => setDetail(node)}>查看</Button>

  return <>
    <div className="upstream-preview-stats">
      <StatCard label="节点总数" value={nodes.length} />
      <StatCard label="协议数" value={protocols.length} />
      <StatCard label="地区数" value={regions.filter(value => value !== 'unknown').length} />
      <StatCard label="总页数" value={pageCount} />
    </div>
    {emptyReason ? <EmptyState icon={Network} title={emptyTitles[emptyReason]} /> : <>
      <FilterBar className="upstream-preview-filters" searchRef={searchRef}
        onReset={query || protocol || region ? () => { setQuery(''); setProtocol(''); setRegion(''); setPage(1) } : undefined}>
        <SearchInput placement="inline" inputRef={searchRef} label="搜索节点" value={query}
          onChange={value => { setQuery(value); setPage(1) }} />
        <Select label="协议" value={protocol} onChange={value => { setProtocol(value); setPage(1) }}
          options={[{ value: '', label: '全部协议' }, ...protocols.map(value => ({ value, label: value }))]} />
        <Select label="地区" value={region} onChange={value => { setRegion(value); setPage(1) }}
          options={[{ value: '', label: '全部地区' }, ...regions.map(value => ({ value, label: regionLabelText(value === 'unknown' ? null : value) }))]} />
        <SegmentedControl<Layout> label="布局" value={layout} onChange={setLayout} options={[
          { value: 'list', label: '列表', icon: <List size={16} aria-hidden="true" /> },
          { value: 'cards', label: '卡片', icon: <LayoutGrid size={16} aria-hidden="true" /> },
        ]} />
      </FilterBar>
      {!rows.length ? <EmptyState icon={Network} title="没有匹配的节点" /> : layout === 'list' ?
        <DataTable className="upstream-preview-table" rows={rows} rowKey={row => row.rowKey} columns={columns}
          rowActions={rowAction} pagination={pageCount > 1 ? pagination : undefined} /> : <>
          <div className="upstream-preview-cards">
            {rows.map(node => <article key={node.rowKey} className="object-card upstream-preview-card">
              <strong>{node.displayName}</strong>
              <span>{node.server} · {node.port}</span>
              <div className="upstream-preview-card-actions">
                <StatusBadge size="xs" tone="muted">{node.protocol}</StatusBadge>
                <span>{regionLabelText(node.regionLabel)}</span>
                {rowAction(node)}
              </div>
            </article>)}
          </div>
          {pageCount > 1 && <Pagination {...pagination} />}
        </>}
    </>}
    {detail && <Dialog open appearance="content" title="节点详情" onClose={() => setDetail(null)}>
      <DetailList items={[
        { id: 'name', label: '节点名', value: detail.displayName },
        { id: 'server', label: '服务器地址', value: detail.server },
        { id: 'port', label: '端口', value: detail.port },
        { id: 'protocol', label: '类型', value: detail.protocol },
        { id: 'region', label: '地区', value: regionLabelText(detail.regionLabel) },
      ]} />
    </Dialog>}
  </>
}
