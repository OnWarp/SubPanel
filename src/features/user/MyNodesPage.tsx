import { ListPage } from '../../ui/patterns/ListPage'
import { StatusBadge } from '../../ui/StatusBadge'
import { subscriptionError, unifiedSubscriptionPath } from '../delivery/unified-subscription'
import { GateEmptyState } from '../../ui/GateEmptyState'
import { Network } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api, peekApi, watchApi, ApiClientError } from '../../app/api'
import { useSession } from '../../app/session'
import { useUserEffectiveSettings } from '../../app/user-effective-settings'
import { FormSelect } from '../../ui/Controls'
import { DataTable, type DataTableColumn } from '../../ui/DataTable'
import { EmptyState } from '../../ui/EmptyState'
import { ErrorState } from '../../ui/ErrorState'
import { LoadingState } from '../../ui/LoadingState'
import { SearchInput } from '../../ui/SearchInput'

type NodeRef = {
  id: string
  name: string
}

export type UserNode = {
  id: string
  name: string
  protocol: string | null
  groups: NodeRef[]
  subscriptions: NodeRef[]
}

type UserNodesResponse = {
  hasActiveSubscription: boolean
  nodes: UserNode[]
  total: number
  page: number
  pageSize: number
  subscriptionOptions: NodeRef[]
  groupOptions: NodeRef[]
}

const PAGE_SIZE = 20
const EMPTY_REFS: NodeRef[] = []

function NodesPageFrame({ children, total }: { children: ReactNode; total?: number }) {
  return (
    <ListPage title="我的节点" header={{ status: total === undefined ? undefined : <span>{total} 个节点</span> }}>
      <div className="page-stack node-page upd-page upd-nodes">
        {children}
      </div>
    </ListPage>
  )
}

function errorMessage(cause: unknown, fallback: string): string {
  return cause instanceof ApiClientError ? cause.message : fallback
}

function joinedNames(items: NodeRef[]): string {
  return items.map((item) => item.name).join('、') || '—'
}

export function UserNodesFilters({ query, subscriptionId, groupId, subscriptionOptions, groupOptions, onQuery, onSubscription, onGroup, onReset }: {
  query: string
  subscriptionId: string
  groupId: string
  subscriptionOptions: NodeRef[]
  groupOptions: NodeRef[]
  onQuery: (value: string) => void
  onSubscription: (value: string) => void
  onGroup: (value: string) => void
  onReset?: () => void
}) {
  return (
    <div className="node-toolbar upd-filters">
      <SearchInput className="node-search" label="搜索节点名称" placeholder="搜索节点名称" value={query} onChange={onQuery} />
      <FormSelect aria-label="按订阅筛选" value={subscriptionId} onChange={(event) => onSubscription(event.target.value)}>
        <option value="all">全部</option>
        {subscriptionOptions.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </FormSelect>
      <details className="upd-more-filters" {...(groupId !== 'all' ? { open: true } : {})}>
        <summary>更多筛选</summary>
        <FormSelect aria-label="按分组筛选" value={groupId} onChange={(event) => onGroup(event.target.value)}>
          <option value="all">全部</option>
          {groupOptions.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </FormSelect>
      </details>
      {onReset ? <button className="button ghost" type="button" onClick={onReset}>重置筛选</button> : null}
    </div>
  )
}

const columns: Array<DataTableColumn<UserNode>> = [
  {
    key: 'name',
    header: '节点',
    width: '28%',
    render: (node) => <div className="upd-twoline"><strong>{node.name}</strong><span>{node.id}</span></div>,
  },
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
  { key: 'groups', header: '所属分组', width: '22%', render: (node) => node.groups.length ? node.groups.map(group => <StatusBadge key={group.id} tone="muted" size="xs">{group.name}</StatusBadge>) : '—' },
  { key: 'subscriptions', header: '所属订阅', width: '22%', render: (node) => joinedNames(node.subscriptions) },
]

export function UserNodesTable({ nodes }: { nodes: UserNode[] }) {
  return <DataTable className="node-table" columns={columns} rows={nodes} rowKey={(node) => node.id} empty="没有匹配的节点" />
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

function LegacyMyNodesPage() {
  const [initial] = useState(() => peekApi<UserNodesResponse>(`/api/user/nodes?page=1&pageSize=${PAGE_SIZE}&subscriptionId=all&groupId=all`))
  const [hasActiveSubscription, setHasActiveSubscription] = useState(initial?.hasActiveSubscription ?? false)
  const [nodes, setNodes] = useState<UserNode[]>(initial?.nodes ?? [])
  const [total, setTotal] = useState(initial?.total ?? 0)
  const [page, setPage] = useState(1)
  const [subscriptionOptions, setSubscriptionOptions] = useState<NodeRef[]>(initial?.subscriptionOptions ?? EMPTY_REFS)
  const [groupOptions, setGroupOptions] = useState<NodeRef[]>(initial?.groupOptions ?? EMPTY_REFS)
  const [loading, setLoading] = useState(initial === undefined)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [subscriptionId, setSubscriptionId] = useState('all')
  const [groupId, setGroupId] = useState('all')
  const requestSeq = useRef(0)

  const activeSubscription = subscriptionId !== 'all' && subscriptionOptions.some((item) => item.id === subscriptionId) ? subscriptionId : 'all'
  const activeGroup = groupId !== 'all' && groupOptions.some((item) => item.id === groupId) ? groupId : 'all'

  const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) })
  const needle = query.trim()
  if (needle) params.set('q', needle)
  params.set('subscriptionId', activeSubscription)
  params.set('groupId', activeGroup)
  const path = `/api/user/nodes?${params}`

  const load = useCallback(async () => {
    const seq = ++requestSeq.current
    try {
      await watchApi<UserNodesResponse>(path, (result) => {
        if (seq !== requestSeq.current) return
        setHasActiveSubscription(result.hasActiveSubscription)
        setNodes(result.nodes)
        setTotal(result.total)
        setSubscriptionOptions(result.subscriptionOptions)
        setGroupOptions(result.groupOptions)
        setError('')
      })
    } catch (cause) {
      if (seq !== requestSeq.current) return
      setError(errorMessage(cause, '加载节点失败'))
    } finally {
      if (seq === requestSeq.current) setLoading(false)
    }
  }, [path])

  useEffect(() => { load().catch(() => undefined) }, [load])

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const filtersActive = query.trim() !== '' || activeSubscription !== 'all' || activeGroup !== 'all'

  useEffect(() => { setPage((current) => Math.min(current, pageCount)) }, [pageCount])

  const changeQuery = (value: string) => {
    setQuery(value)
    setPage(1)
  }

  const changeSubscription = (value: string) => {
    setSubscriptionId(value)
    setPage(1)
  }

  const changeGroup = (value: string) => {
    setGroupId(value)
    setPage(1)
  }

  const resetFilters = () => {
    setQuery('')
    setSubscriptionId('all')
    setGroupId('all')
    setPage(1)
  }

  if (!loading && !error && !hasActiveSubscription) {
    return (
      <NodesPageFrame>
        <GateEmptyState icon={<Network size={48} />} message="需要有效订阅才能查看节点" action={<Link className="button primary" to="/subscriptions">去订阅</Link>} />
      </NodesPageFrame>
    )
  }

  return (
    <NodesPageFrame>
      {loading ? <LoadingState label="正在加载节点" /> : null}
      {!loading && error ? <ErrorState message={error} onRetry={() => { load().catch(() => undefined) }} /> : null}
      {!loading && !error && total === 0 && !filtersActive ? (
        <EmptyState icon={Network} title="暂无可用节点">
          <Link className="button primary" to="/subscriptions">去订阅</Link>
        </EmptyState>
      ) : null}
      {!loading && !error && (total > 0 || filtersActive) ? (
        <section className="data-section node-list" aria-label="节点列表">
          <UserNodesFilters
            query={query}
            subscriptionId={activeSubscription}
            groupId={activeGroup}
            subscriptionOptions={subscriptionOptions}
            groupOptions={groupOptions}
            onQuery={changeQuery}
            onSubscription={changeSubscription}
            onGroup={changeGroup}
            onReset={filtersActive ? resetFilters : undefined}
          />
          <UserNodesTable nodes={nodes} />
          <UserNodesFooter total={total} page={page} pageCount={pageCount} onPage={setPage} />
        </section>
      ) : null}
    </NodesPageFrame>
  )
}

type BrowserNode = Pick<UserNode, 'id' | 'name' | 'protocol' | 'subscriptions'>
type NodeBrowserResponse = {
  hasActiveSubscription: boolean
  nodes: BrowserNode[]
  total: number
  matched: number
  protocols: string[]
  groups: Array<NodeRef & { count: number }>
  nextCursor: string | null
}

function useNodeBrowser(path: string) {
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<{ path: string; data?: NodeBrowserResponse; error?: unknown }>()
  useEffect(() => {
    const controller = new AbortController()
    void api<NodeBrowserResponse>(path, { signal: controller.signal, cache: 'no-store' })
      .then(data => { if (!controller.signal.aborted) setResult({ path, data }) })
      .catch((error: unknown) => { if (!controller.signal.aborted) setResult({ path, error }) })
    return () => controller.abort()
  }, [path, revision])
  return { result: result?.path === path ? result : undefined, retry: () => {
    setResult(undefined)
    setRevision(value => value + 1)
  } }
}

const browserColumns: Array<DataTableColumn<BrowserNode>> = [
  { key: 'name', header: '节点名', render: node => <span className="upd-twoline"><strong>{node.name}</strong><code>{node.id}</code></span> },
  { key: 'protocol', header: '协议', render: node => node.protocol && <StatusBadge tone="muted" size="xs">{node.protocol}</StatusBadge> },
  { key: 'subscriptions', header: '所属订阅', render: ({ subscriptions: [first, ...others] }) =>
    first && <div className="node-subscription-names">{first.name}{others.length > 0 && <details>
      <summary>另 {others.length} 份</summary>
      <ul>{others.map(item => <li key={item.id}>{item.name}</li>)}</ul>
    </details>}</div> },
]

const nodeBrowserPath = `${unifiedSubscriptionPath}/node-browser`
function BrowserRows({ data, previous, next }: { data: NodeBrowserResponse; previous?: () => void; next: (cursor: string) => void }) {
  const cursor = data.nextCursor
  return <>
    <DataTable className="stage2-node-table" rows={data.nodes} rowKey={row => row.id} columns={browserColumns} />
    <div className="upd-pager">
      <span>匹配 {data.matched} 个节点</span>
      {(previous || cursor) && <>
        <button type="button" disabled={!previous} onClick={previous}>上一页</button>
        <button type="button" disabled={!cursor} onClick={() => { if (cursor) next(cursor) }}>下一页</button>
      </>}
    </div>
  </>
}

function InstanceRows({ path }: { path: string }) {
  const [cursors, setCursors] = useState<string[]>([])
  const cursor = cursors.at(-1)
  const { result, retry } = useNodeBrowser(cursor ? `${path}&cursor=${encodeURIComponent(cursor)}` : path)
  if (!result) return <LoadingState label="正在加载订阅节点" />
  if (!result.data) return <ErrorState message="加载订阅节点失败，请重试或选择其他订阅" onRetry={retry} />
  if (!result.data.matched) return <EmptyState icon={Network} title="此订阅暂无匹配的节点" />
  return <BrowserRows data={result.data} previous={cursors.length ? () => setCursors(cursors.slice(0, -1)) : undefined}
    next={value => setCursors([...cursors, value])} />
}

function UnifiedNodeBrowser({ view, query, protocol, selected, allowSwitch, onChange }: {
  view: 'all' | 'subscriptions'; query: string; protocol: string; selected: string | null; allowSwitch: boolean
  onChange: (changes: Record<string, string | null>, replace?: boolean) => void
}) {
  const filterKey = JSON.stringify([query, protocol])
  const [pages, setPages] = useState<{ key: string; cursors: string[] }>({ key: filterKey, cursors: [] })
  const cursors = pages.key === filterKey ? pages.cursors : []
  const setCursors = (next: string[]) => setPages({ key: filterKey, cursors: next })
  if (pages.key !== filterKey) setCursors([])
  const filters = new URLSearchParams({ view, q: query, protocol })
  const cursor = cursors.at(-1)
  const page = new URLSearchParams(filters)
  if (cursor) page.set('cursor', cursor)
  const { result, retry } = useNodeBrowser(`${nodeBrowserPath}?${page}`)
  const error = result?.error
  const data = result?.data
  const filtered = Boolean(query.trim() || protocol)
  const clear = () => onChange({ q: null, protocol: null })
  if (error instanceof ApiClientError && error.code === 'UNIFIED_SUBSCRIPTION_DISABLED') return <LegacyMyNodesPage />

  const groups = data?.groups ?? []
  const opened = selected ?? (groups.length === 1 ? groups[0].id : null)
  return <NodesPageFrame total={data?.total}>
    <div className="node-toolbar upd-filters">
      {allowSwitch && <FormSelect aria-label="节点视图" value={view} onChange={event => onChange({
        // Keep "all" explicit in the URL: with a 按订阅 default, a bare /nodes must not override a user's switch.
        view: event.target.value, instance: null,
      })}>
        <option value="all">全部节点</option>
        <option value="subscriptions">按订阅</option>
      </FormSelect>}
      <SearchInput label="搜索节点名称" placeholder="搜索节点名称" value={query}
        onChange={value => onChange({ q: value || null }, true)} />
      <details className="upd-more-filters" open={protocol ? true : undefined}>
        <summary>更多筛选</summary>
        <FormSelect aria-label="按协议筛选" value={protocol} onChange={event => onChange({ protocol: event.target.value || null })}>
          <option value="">全部协议</option>
          {[...new Set([...(data?.protocols ?? []), ...(protocol ? [protocol] : [])])].map(value =>
            <option key={value} value={value}>{value}</option>)}
        </FormSelect>
      </details>
    </div>
    {!result ? <LoadingState label="正在加载节点" /> : !data ?
      <ErrorState message={subscriptionError(error, '加载节点失败')} onRetry={retry} />
      : !data.hasActiveSubscription ? <GateEmptyState icon={<Network size={48} />} message="需要有效订阅才能查看节点"
        action={<Link className="button primary" to="/subscriptions">去订阅</Link>} />
      : data.total === 0 ? <EmptyState icon={Network} title="套餐有效，暂无可用节点" /> : null}
    {data && data.total > 0 && data.matched === 0 && filtered && <EmptyState icon={Network} title="没有匹配的节点">
      <button className="button ghost" type="button" onClick={clear}>清除筛选</button>
    </EmptyState>}
    {data && view === 'all' && (data.nodes.length > 0 || cursors.length > 0) &&
      <BrowserRows data={data} previous={cursors.length ? () => setCursors(cursors.slice(0, -1)) : undefined}
        next={value => setCursors([...cursors, value])} />}
    {data && view === 'subscriptions' && data.hasActiveSubscription && <section className="stage2-node-groups" aria-label="按订阅查看节点">
      {selected && selected !== 'closed' && !groups.some(group => group.id === selected) && <p role="status">所选订阅已不可用</p>}
      {groups.map(group => <section key={group.id} className="data-section">
        <h2><button className="button ghost" type="button" aria-expanded={opened === group.id}
          onClick={() => onChange({ instance: opened === group.id ? 'closed' : group.id })}>{group.name} · {group.count} 个节点</button></h2>
        {opened === group.id && (group.count > 0
          ? <InstanceRows key={filterKey} path={`${nodeBrowserPath}?${new URLSearchParams({ ...Object.fromEntries(filters), instance: group.id })}`} />
          : <EmptyState icon={Network} title={filtered ? '此订阅暂无匹配的节点' : '此订阅暂无可用节点'} />)}
      </section>)}
    </section>}
  </NodesPageFrame>
}

export function MyNodesPage() {
  const { user } = useSession()
  const { settings } = useUserEffectiveSettings(user?.role === 'user' ? user.id : undefined)
  const defaultView = settings?.nodes.defaultView === 'subscriptions' ? 'subscriptions' : 'all'
  const allowSwitch = settings?.nodes.allowViewSwitch !== false
  const [params, setParams] = useSearchParams()
  const viewParam = params.get('view')
  // Without the switch permission the configured default view always wins.
  const view = !allowSwitch ? defaultView
    : viewParam === 'subscriptions' || viewParam === 'all' ? viewParam
      : defaultView
  const query = params.get('q') ?? ''
  const protocol = params.get('protocol') ?? ''
  const selected = params.get('instance')
  return <UnifiedNodeBrowser key={view} view={view} query={query} protocol={protocol} selected={selected} allowSwitch={allowSwitch}
    onChange={(changes, replace) => {
      const next = new URLSearchParams(params)
      for (const [name, value] of Object.entries(changes)) {
        if (value === null) next.delete(name)
        else next.set(name, value)
      }
      setParams(next, { replace })
    }} />
}
