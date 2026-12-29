import { ListPage } from '../../ui/patterns/ListPage'
import { StatusBadge } from '../../ui/StatusBadge'
import { Network } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { usePlanResource } from '../plans/use-plan-overview'
import { regionLabel } from '../plans/distribution-model'
import { FormSelect } from '../../ui/Controls'
import { DataTable, type DataTableColumn } from '../../ui/DataTable'
import { EmptyState } from '../../ui/EmptyState'
import { ErrorState } from '../../ui/ErrorState'
import { Skeleton } from '../../ui/LoadingState'
import { SearchInput } from '../../ui/SearchInput'

type NodeRef = {
  id: string
  name: string
}

export type UserNode = {
  id: string
  name: string
  protocol: string | null
  regionLabel: string | null
  latencyMs?: number | null
}

type UserNodesResponse = {
  hasActiveSubscription: boolean
  nodes: UserNode[]
  total: number
  page: number
  pageSize: number
  regionOptions: NodeRef[]
}

const PAGE_SIZE = 20

export function UserNodesFilters({ query, region, regionOptions, onQuery, onRegion }: {
  query: string
  region: string
  regionOptions: NodeRef[]
  onQuery: (value: string) => void
  onRegion: (value: string) => void
}) {
  return (
    <div className="node-toolbar upd-filters">
      <SearchInput className="node-search" label="搜索节点" placeholder="搜索节点" value={query} onChange={onQuery} />
      <FormSelect aria-label="按地区筛选" value={region} onChange={(event) => onRegion(event.target.value)}>
        <option value="all">全部地区</option>
        {regionOptions.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </FormSelect>
    </div>
  )
}

const columns: Array<DataTableColumn<UserNode>> = [
  {
    key: 'name',
    header: '节点',
    width: '28%',
    render: (node) => <strong>{node.name}</strong>,
  },
  { key: 'region', header: '地区', width: '22%', render: node => regionLabel(node.regionLabel) },
  {
    key: 'protocol',
    header: '协议',
    width: '14%',
    render: (node) => node.protocol ? <StatusBadge tone="muted" size="xs">{node.protocol}</StatusBadge> : <span className="node-missing">—</span>,
  },
  {
    key: 'status',
    header: '状态',
    width: '14%',
    render: () => <span className="upd-status upd-status-ok"><i aria-hidden="true" />可用</span>,
  },
  { key: 'latency', header: '延迟', width: '22%', render: ({ latencyMs }) =>
    typeof latencyMs === 'number' && Number.isFinite(latencyMs) && latencyMs >= 0 ? `${latencyMs} ms` : '—' },
]

export function UserNodesTable({ nodes }: { nodes: UserNode[] }) {
  return <DataTable className="node-table" columns={columns} rows={nodes} rowKey={(node) => node.id} empty="无匹配节点" />
}

export function UserNodesFooter({ total, page, pageCount, onPage }: {
  total: number
  page: number
  pageCount: number
  onPage: (page: number) => void
}) {
  const current = Math.min(Math.max(page, 1), Math.max(pageCount, 1))
  return (
    <footer className="upd-foot">
      <span>共 {total} 个节点</span>
      <div className="upd-pager">
        <span>{current} / {Math.max(pageCount, 1)} 页</span>
        <button type="button" aria-label="上一页" disabled={current <= 1} onClick={() => onPage(current - 1)}>上一页</button>
        <button type="button" aria-label="下一页" disabled={current >= pageCount} onClick={() => onPage(current + 1)}>下一页</button>
      </div>
    </footer>
  )
}

export function MyNodesPage() {
  const [page, setPage] = useState(1)
  const [query, setQuery] = useState('')
  const [region, setRegion] = useState('all')
  const [regionOptions, setRegionOptions] = useState<NodeRef[]>([])
  const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE), region })
  if (query.trim()) params.set('q', query.trim())
  const { state, reload } = usePlanResource<UserNodesResponse>(`/api/user/nodes?${params}`, '加载节点失败')
  const data = state.kind === 'ready' ? state.data : undefined
  const pageCount = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : undefined
  useEffect(() => {
    if (data) setRegionOptions(data.regionOptions)
  }, [data])
  useEffect(() => {
    if (pageCount !== undefined) setPage(current => Math.min(current, pageCount))
  }, [pageCount])
  const filtered = query.trim() !== '' || region !== 'all'
  const empty = data && (data.total === 0 && !filtered || !data.hasActiveSubscription && data.total === 0)
  return <ListPage title="节点">
    <div className="page-stack node-page upd-page upd-nodes">
      {empty ? <EmptyState icon={Network} title={data.hasActiveSubscription ? '暂无可用节点' : '暂无有效套餐'}>
        <Link className="button primary" to="/me/plans">我的套餐</Link>
      </EmptyState> : <section className="data-section node-list" aria-label="节点列表">
        <UserNodesFilters query={query} region={region} regionOptions={data?.regionOptions ?? regionOptions}
          onQuery={value => { setQuery(value); setPage(1) }}
          onRegion={value => { setRegion(value); setPage(1) }} />
        {state.kind === 'loading' && <div role="status" aria-label="正在加载节点">{Array.from({ length: 6 }, (_, index) => <div key={index} style={{ height: 48 }}><Skeleton /></div>)}</div>}
        {state.kind === 'error' && <ErrorState message={state.message} onRetry={reload} />}
        {data && pageCount !== undefined && <>
          {data.nodes.length ? <UserNodesTable nodes={data.nodes} /> : <EmptyState icon={Network} title="无匹配节点"><button className="button" type="button" onClick={() => { setRegion('all'); setQuery(''); setPage(1) }}>重置</button></EmptyState>}
          <UserNodesFooter total={data.total} page={page} pageCount={pageCount} onPage={setPage} />
        </>}
      </section>}
    </div>
  </ListPage>
}
