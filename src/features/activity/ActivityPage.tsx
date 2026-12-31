import { adminRecordTabs } from '../../app/navigation'
import { ListPage } from '../../ui/patterns/ListPage'
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api } from '../../app/api'
import { useMobileViewport } from '../../app/layout'
import { DataTable, type DataTableColumn } from '../../ui/DataTable'
import { DetailList } from '../../ui/DetailList'
import { Dialog } from '../../ui/Dialog'
import { ErrorState } from '../../ui/ErrorState'
import { LoadingState, Skeleton } from '../../ui/LoadingState'
import { PageContainer } from '../../ui/PageContainer'
import { PageHeader } from '../../ui/PageHeader'
import { StatusBadge } from '../../ui/StatusBadge'
import { Button } from '../../ui/Button'
import { FormSelect, Input } from '../../ui/Controls'
import { SettingsActionBar } from '../../ui/SettingsActionBar'
import { ModuleTabs, SettingsTabs } from '../../ui/SectionTabs'
import { useContractToast } from '../layout-feedback/toast-contract-c1'
import './activity.css'

const endpoint = '/api/admin/activity-events'
const pagePath = '/admin/activity'
const categories = { subscription: '订阅拉取', account: '账号操作', management: '管理操作' }
const subscriptions: Record<string, string> = { aggregate: '聚合', package: '单套餐', member: '成员' }
const outcomes: Record<string, string> = {
  returned: '已返回', empty: '空订阅', not_modified: '未变更', denied: '已拒绝', failed: '失败', success: '成功',
}
const types: Record<string, string> = {
  'user.login': '用户登录', 'admin.login': '管理员登录', 'user.registered': '用户注册',
  'plan.created': '创建套餐', 'user_plan.assigned': '分配套餐',
  'user_plan.redeemed': '兑换套餐', 'user_plan.revoked': '撤销套餐',
}
const reasons: Record<string, string> = {
  no_effective_plan: '无有效权益', no_nodes: '无可下发节点', expired: '套餐已到期', revoked: '订阅已撤销',
  rate_limited: '请求频率超限', invalid_format: '订阅格式无效', unavailable: '订阅不可用', render_failed: '生成失败',
}
const formats = ['mihomo', 'singbox', 'surge', 'loon', 'quantumultx', 'v2rayn', 'nekobox', 'shadowrocket', 'generic']
const unknown = '未知'
const displayTime = (time: number) => new Date(time).toLocaleString()
const mapped = (labels: Record<string, string>, key?: string | null) => key ? labels[key] ?? key : undefined

type EventRow = {
  id: string
  occurred_at: number
  type: string
  outcome: string
  trace_id: string
  subject_user_id: string | null
  subject_username: string | null
  actor_id: string | null
  resource_id: string | null
  request_host: string | null
  http_status: number | null
  output_format: string | null
  client_name: string | null
  country_code: string | null
  ip: string | null
  details: {
    subscriptionType?: string; memberId?: string; requestedFormat?: string; clientVersion?: string; system?: string
    region?: string; city?: string; network?: string; asn?: number; sourceTrust?: string; artifactSource?: string
    nodeCount?: number; expiresAt?: number | null; planCount?: number; planName?: string; planNames?: string[]
    bodyTransferred?: boolean; reason?: string; registrationMethod?: string
  }
}
type EventPage = { events: EventRow[]; nextCursor: string | null }

function describeResult(event: EventRow) {
  const reason = mapped(reasons, event.details.reason)
  return [outcomes[event.outcome], reason].filter(Boolean).join(' · ')
}

function describeClient(event: EventRow) {
  return [event.client_name === 'unknown' ? unknown : event.client_name, event.details.clientVersion].filter(Boolean).join(' ')
}

function describePlan(event: EventRow) {
  return event.details.planName ?? event.details.planNames?.join('、')
}

function EventDetails({ id }: { id: string }) {
  const { data, error, retry } = useActivityData<{ event: EventRow }>(`${endpoint}/${encodeURIComponent(id)}`)
  if (!data) return <div className="activity-detail-slot">
    {error ? <ErrorState message="无法加载详情" onRetry={retry} /> :
      <div role="status" aria-label="加载详情">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} />)}</div>}
  </div>
  const event = data.event
  const d = event.details
  const subscription = event.type === 'subscription.fetch'
  const fields: ReadonlyArray<readonly [string, string | number | null | undefined, boolean?]> = [
    ['时间', displayTime(event.occurred_at)],
    ['所属账号', event.subject_username ?? event.subject_user_id],
    ['结果', describeResult(event)],
    ['IP', event.ip, true],
    ...(subscription ? ([
      ['国家', event.country_code], ['省份', d.region], ['城市', d.city],
      ['网络组织', d.network], ['ASN', d.asn], ['访问域名', event.request_host],
      ['请求格式', d.requestedFormat], ['输出格式', event.output_format],
      ['客户端', describeClient(event)], ['系统', d.system === 'unknown' ? unknown : d.system],
      ['来源可信度', d.sourceTrust === 'cloudflare' ? 'Cloudflare 边缘数据' : unknown],
      ['订阅类型', mapped(subscriptions, d.subscriptionType)], ['成员 ID', d.memberId, true],
      ['产物来源', mapped({ builtin: '内置转换', custom_template: '自定义模板', unknown }, d.artifactSource)],
      ['输出节点数', d.nodeCount], ['参与套餐数', d.planCount],
      ['正文传输', d.bodyTransferred === undefined ? undefined : d.bodyTransferred ? '已传输' : '未传输'],
      ['HTTP 状态', event.http_status],
    ] as const) : ([
      ['操作', mapped(types, event.type)], ['操作者 ID', event.actor_id, true], ['资源 ID', event.resource_id, true],
      ['注册方式', mapped({ invite: '邀请码', email: '邮箱验证' }, d.registrationMethod)],
    ] as const)),
    ['套餐名称', describePlan(event)],
    [d.subscriptionType === 'aggregate' ? '最晚到期' : '到期时间',
      d.expiresAt === null ? '长期有效' : d.expiresAt === undefined ? undefined : displayTime(d.expiresAt)],
    ['追踪 ID', event.trace_id, true],
  ] as const
  return <DetailList items={fields.map(([label, value, mono]) => ({ id: label, label, value: mono && value != null ? <code translate="no">{value}</code> : value ?? '—' }))} />
}

function useActivityData<T>(path: string, readError = '无法加载记录', keepPrevious = false) {
  const [result, setResult] = useState<{ path: string; data: T }>()
  const latest = useRef<typeof result>(undefined)
  const [failedPath, setFailedPath] = useState('')
  const [attempt, setAttempt] = useState(0)
  const toast = useContractToast()
  if (failedPath && failedPath !== path) setFailedPath('')
  const retry = () => {
    setFailedPath('')
    setAttempt(value => value + 1)
  }
  useEffect(() => {
    const controller = new AbortController()
    void api<T>(path, { signal: controller.signal }).then(data => {
      if (controller.signal.aborted) return
      latest.current = { path, data }
      setResult(latest.current)
    }).catch(() => {
      if (controller.signal.aborted) return
      setFailedPath(path)
      if (latest.current && (keepPrevious || latest.current.path === path)) toast.notifyError(readError)
    })
    return () => controller.abort()
  }, [path, attempt, keepPrevious, readError, toast])
  const visible = keepPrevious || result?.path === path ? result : undefined
  return { data: visible?.data, dataPath: visible?.path, error: !visible && failedPath === path, retry }
}

type Settings = { activity_log_enabled: boolean; activity_log_collect_ip: boolean }
const settingsPath = '/api/admin/activity-settings'

function ActivitySettings({ onClose }: { onClose: () => void }) {
  const { data, error, retry } = useActivityData<Settings>(settingsPath)
  const [saving, setSaving] = useState(false)
  const toast = useContractToast()

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    const form = new FormData(event.currentTarget)
    setSaving(true)
    const operation = 'activity-settings-save'
    toast.start(operation, '保存中')
    try {
      await api<Settings>(settingsPath, { method: 'PUT', body: JSON.stringify({
        activity_log_enabled: form.has('enabled'),
        activity_log_collect_ip: form.has('collectIp'),
      }) })
      toast.succeed(operation, '记录设置已保存')
      onClose()
    } catch {
      toast.fail(operation, '保存设置失败')
    } finally {
      setSaving(false)
    }
  }

  return <Dialog open title="设置" onClose={onClose} busy={saving}
    footer={data && !error && <SettingsActionBar>
      <Button type="submit" form="activity-settings" variant="primary" loading={saving}>保存</Button>
    </SettingsActionBar>}>
    {error ? <ErrorState message="加载记录设置失败" onRetry={retry} /> : !data ? <LoadingState /> :
      <form id="activity-settings" className="activity-settings" onSubmit={submit}>
        <label><input type="checkbox" name="enabled" defaultChecked={data.activity_log_enabled} /> 启用操作记录</label>
        <label><input type="checkbox" name="collectIp" defaultChecked={data.activity_log_collect_ip} /> 采集完整 IP</label>
        <p>记录保留 30 天，完整 IP 保留 7 天</p>
      </form>}
  </Dialog>
}

function localInput(value: string | null) {
  if (!value || !Number.isFinite(Number(value))) return ''
  const date = new Date(Number(value))
  if (Number.isNaN(date.getTime())) return ''
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

function Options({ options }: { options: Record<string, string> }) {
  return <><option value="">全部</option>{Object.entries(options).map(([value, label]) =>
    <option value={value} key={value}>{label}</option>)}</>
}

function ActivityFilters({ params, subscription, onApply }: {
  params: URLSearchParams; subscription: boolean; onApply: (params: URLSearchParams) => void
}) {
  const [subscriptionType, setSubscriptionType] = useState(params.get('subscriptionType') ?? '')
  const [format, setFormat] = useState(params.get('format') ?? '')
  const [outcome, setOutcome] = useState(params.get('outcome') ?? '')
  const errorId = useId()
  const [rangeError, setRangeError] = useState(false)
  const [userError, setUserError] = useState(false)
  const [hostError, setHostError] = useState(false)
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const fields = new FormData(form)
    const from = String(fields.get('from'))
    const to = String(fields.get('to'))
    const userId = String(fields.get('userId')).trim()
    const host = String(fields.get('host') ?? '').trim()
    const badHost = !!host && !/^(?:[a-z\d.-]+|\[[a-f\d:]+\])$/iu.test(host)
    const badRange = !!from && !!to && new Date(from) > new Date(to)
    const badUser = !!userId && !/^usr_[0-9]+$/.test(userId)
    setRangeError(badRange)
    setUserError(badUser)
    setHostError(badHost)
    if (badRange || badUser || badHost) {
      form.querySelector<HTMLElement>(badRange ? '[name=to]' : badUser ? '[name=userId]' : '[name=host]')?.focus()
      return
    }
    const query = new URLSearchParams()
    const category = params.get('category')
    if (category) query.set('category', category)
    for (const [key, value] of fields) {
      if (typeof value !== 'string' || !value.trim()) continue
      query.set(key, key === 'from' || key === 'to' ? String(new Date(value).getTime()) : value.trim())
    }
    onApply(query)
  }
  return <form className="activity-filters" onSubmit={submit}>
    <label>开始时间<Input name="from" type="datetime-local" defaultValue={localInput(params.get('from'))} onChange={() => setRangeError(false)} /></label>
    <label>结束时间<Input name="to" type="datetime-local" defaultValue={localInput(params.get('to'))}
      onChange={() => setRangeError(false)} aria-invalid={rangeError || undefined} aria-describedby={`${errorId}-range`} />
      <span className="activity-field-error" id={`${errorId}-range`}>{rangeError && '结束时间须晚于或等于开始时间'}</span>
    </label>
    <label>用户 ID<Input name="userId" placeholder="usr_123" defaultValue={params.get('userId') ?? ''}
      onChange={() => setUserError(false)} aria-invalid={userError || undefined} aria-describedby={`${errorId}-user`} />
      <span className="activity-field-error" id={`${errorId}-user`}>{userError && '请输入有效的用户 ID'}</span>
    </label>
    {subscription && <>
      <label>访问域名<Input name="host" maxLength={253} defaultValue={params.get('host') ?? ''}
        onChange={() => setHostError(false)} aria-invalid={hostError || undefined} aria-describedby={`${errorId}-host`} />
        <span className="activity-field-error" id={`${errorId}-host`}>{hostError && '请输入有效的访问域名'}</span>
      </label>
      <label>订阅类型<FormSelect name="subscriptionType" value={subscriptionType} onChange={event => setSubscriptionType(event.target.value)}><Options options={subscriptions} /></FormSelect></label>
      <label>输出格式<FormSelect name="format" value={format} onChange={event => setFormat(event.target.value)}>
        <Options options={Object.fromEntries(formats.map(item => [item, item]))} />
      </FormSelect></label>
    </>}
    <label>结果<FormSelect name="outcome" value={outcome} onChange={event => setOutcome(event.target.value)}>
      <Options options={subscription ? Object.fromEntries(Object.entries(outcomes).filter(([key]) => key !== 'success')) : { success: outcomes.success }} />
    </FormSelect></label>
    <button type="submit" className="button secondary">筛选</button>
    {!params.has('from') && !params.has('to') && <span>最近 24 小时</span>}
  </form>
}

export function ActivityPage() {
  const { id } = useParams()
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const mobile = useMobileViewport()
  const [settings, setSettings] = useState(false)
  const [previousCursors, setHistory] = useState<string[]>([])
  const category = params.get('category') ?? 'subscription'
  const subscription = category === 'subscription'
  const search = params.toString()
  const path = `${endpoint}?${search}`
  const { data, dataPath, error, retry } = useActivityData<EventPage>(path, '无法加载记录', true)
  const shownSearch = dataPath?.slice(endpoint.length + 1) ?? search
  const shownParams = new URLSearchParams(shownSearch)
  const shownCategory = shownParams.get('category') ?? 'subscription'
  const shownSubscription = shownCategory === 'subscription'
  const canPage = dataPath === path
  const history = shownParams.has('cursor') ? previousCursors : []
  const close = () => void navigate({ pathname: pagePath, search }, { replace: true })
  const tabQuery = (key: string) => {
    const next = new URLSearchParams()
    if (key !== 'subscription') next.set('category', key)
    const user = params.get('userId')
    if (user) next.set('userId', user)
    return next
  }
  const listColumns: DataTableColumn<EventRow>[] = [
    { key: 'time', header: '时间', sortDirection: 'descending', render: row => <Link className="activity-row-link"
      to={{ pathname: `${pagePath}/${row.id}`, search: shownSearch }}><span className="sp-timeline-marker" data-kind={shownSubscription ? 'read' : shownCategory === 'account' ? 'thinking' : 'edit'} aria-hidden="true" />{displayTime(row.occurred_at)}</Link> },
    { key: 'subject', header: '所属账号', render: row => row.subject_username ?? row.subject_user_id },
    ...(shownSubscription ? [
      { key: 'subscription', header: '订阅对象', render: (row: EventRow) =>
        [mapped(subscriptions, row.details.subscriptionType), row.details.planName].filter(Boolean).join(' · ') },
      { key: 'client', header: '客户端与系统', render: (row: EventRow) =>
        [describeClient(row), row.details.system === 'unknown' ? unknown : row.details.system].filter(Boolean).join(' · ') },
      { key: 'region', header: '来源地区', render: (row: EventRow) =>
        [row.country_code, row.details.region, row.details.city].filter(Boolean).join(' · ') },
    ] : [
      { key: 'type', header: '操作', render: (row: EventRow) => mapped(types, row.type) },
      { key: 'resource', header: '套餐名称', render: (row: EventRow) => describePlan(row) },
    ]),
    { key: 'outcome', header: '结果', render: row => <StatusBadge
      tone={row.outcome === 'failed' || row.outcome === 'denied' ? 'danger' : row.outcome === 'success' || row.outcome === 'returned' ? 'success' : 'muted'}>
      {describeResult(row)}
    </StatusBadge> },
  ]

  function move(cursor?: string) {
    const query = new URLSearchParams(params)
    if (cursor) query.set('cursor', cursor)
    else query.delete('cursor')
    setParams(query)
  }

  if (id && mobile) return <PageContainer width="detail">
    <PageHeader title="记录详情" leading={<Link to={{ pathname: pagePath, search }} replace>返回记录</Link>} />
    <EventDetails id={id} />
  </PageContainer>

  return <ListPage title="操作与审计记录" header={{ actions: <Button onClick={() => setSettings(true)}>设置</Button> }}
    navigation={<SettingsTabs {...adminRecordTabs} />}>
    <ModuleTabs label="操作记录分类" tabs={Object.entries(categories).map(([key, label]) => ({
      to: `${pagePath}?${tabQuery(key)}`, label,
    }))} activeTo={`${pagePath}?${tabQuery(category)}`} />
    <ActivityFilters key={JSON.stringify([...params].filter(([key]) => key !== 'cursor'))}
      params={params} subscription={subscription} onApply={query => { setHistory([]); setParams(query) }} />
    <div className="activity-list-slot">{error ? <ErrorState message="无法加载记录" onRetry={retry} /> :
      <DataTable rows={data?.events ?? []} columns={listColumns} rowKey={row => row.id}
        flat className="activity-table" loadingLabel={data ? undefined : '正在加载操作记录'} empty="暂无操作记录" />}</div>
    <nav className="activity-pagination" aria-label="操作记录分页" style={{ visibility: history.length || data?.nextCursor ? undefined : 'hidden' }}>
      <button type="button" className="button secondary" disabled={!canPage || !history.length} onClick={() => {
        move(history.at(-1))
        setHistory(history.slice(0, -1))
      }}>上一页</button>
      <button type="button" className="button secondary" disabled={!canPage || !data?.nextCursor} onClick={() => {
        if (!data?.nextCursor) return
        setHistory([...history, params.get('cursor') ?? ''])
        move(data.nextCursor)
      }}>下一页</button>
    </nav>
    {id && <Dialog open title="记录详情" onClose={close}><EventDetails id={id} /></Dialog>}
    {settings && <ActivitySettings onClose={() => setSettings(false)} />}
  </ListPage>
}
