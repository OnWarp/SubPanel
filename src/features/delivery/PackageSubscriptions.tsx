import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { api, ApiClientError, jsonBody } from '../../app/api'
import { copyToClipboard } from '../../app/clipboard'
import { Button } from '../../ui/Button'
import { Input } from '../../ui/Controls'
import { Dialog } from '../../ui/Dialog'
import { ErrorState } from '../../ui/ErrorState'
import { HintTip } from '../../ui/HintTip'
import { RowActions, type RowAction } from '../../ui/RowActions'
import { LoadingState } from '../../ui/LoadingState'
import { ListPage } from '../../ui/patterns/ListPage'
import { Pagination } from '../../ui/Pagination'
import { StatusMessage } from '../../ui/StatusMessage'
import { RedeemPlanDialog } from '../plans/RedeemPlanDialog'
import { formatQuotaBytes } from '../plans/traffic-model'
import { TrafficLedger } from '../plans/TrafficLedger'
import { formatPlanDate, planStatusLabel, type MyPlanStatus, type PlanSummary } from '../plans/my-plan-model'
import { subscriptionFormatLink } from '../user/client-import'
import { formatExpiryTime } from './expiry'
import { CLIENT_LABELS } from './platforms'
import { SubscriptionImports } from './SubscriptionImports'
import { subscriptionError, type PlanSubscriptionPackage, type SubscriptionPresentation } from './unified-subscription'

type MaskedLink = { subscriptionUrl: string | null; issued: boolean; copyable: boolean; nodeCount: number }
type Package = Omit<PlanSubscriptionPackage, 'status' | 'permanent' | 'bucket'> & MaskedLink & { status: MyPlanStatus }
export type PackagesResponse = {
  plans: PlanSummary
  aggregate: MaskedLink & { name?: string | null; activationRequired: boolean; domainConfigured: boolean; activeCount: number }
  packages: Package[]
}

function requestPackageUrl(instanceId: string | null) {
  return api<{ subscriptionUrl: string | null }>('/api/me/subscriptions/copy', {
    method: 'POST', body: jsonBody({ instanceId }), cache: 'no-store',
  })
}

function linkError(cause: unknown) {
  if (cause instanceof ApiClientError) {
    if (cause.code === 'ACTIVATION_REQUIRED') return '请先激活套餐'
    if (cause.code === 'TOKEN_RESET_REQUIRED') return '订阅链接无法恢复，请联系管理员处理'
    if (cause.status === 404) return '订阅已不可用，请刷新后重试'
  }
  return subscriptionError(cause, '获取订阅链接失败，请重试')
}

type CopyFeedback = {
  copied: boolean
  onCopySuccess: () => void
  onCopyStart: () => void
}

export function LinkActions({ instanceId, canImport, platforms, disabled, copied, onCopySuccess, onCopyStart, onCopied, maskedLink, children,
  copyLabel, menuActions, copyInMenu = false, requestUrl = requestPackageUrl }: {
  instanceId: string | null
  canImport: boolean
  platforms: SubscriptionPresentation['importPlatforms']
  disabled: boolean
  maskedLink?: string | null
  copyLabel?: string
  menuActions?: readonly RowAction[]
  copyInMenu?: boolean
  requestUrl?: (instanceId: string | null) => Promise<{ subscriptionUrl: string | null }>
  children?: ReactNode
  onCopied?: () => void
} & CopyFeedback) {
  const [pending, setPending] = useState<'copy' | 'import'>()
  const [message, setMessage] = useState<string>()
  const [dialog, setDialog] = useState<{ kind: 'import' | 'manual'; url: string }>()
  // run() awaits the link request while the clicked button is disabled by busy,
  // so the browser drops focus to <body> before the dialog opens. Keep the
  // clicked button so Dialog can return focus to it on close.
  const triggerRef = useRef<HTMLElement | null>(null)
  async function run(action: 'copy' | 'import') {
    if (pending) return
    setPending(action)
    setMessage(undefined)
    onCopyStart()
    try {
      const { subscriptionUrl: url } = await requestUrl(instanceId)
      if (!url) { setMessage('未配置订阅主域，请联系管理员'); return }
      onCopied?.()
      if (action === 'import') { setDialog({ kind: 'import', url }); return }
      try {
        await copyToClipboard(url)
        onCopySuccess()
      } catch {
        setDialog({ kind: 'manual', url })
      }
    } catch (cause) {
      setMessage(linkError(cause))
    } finally {
      setPending(undefined)
    }
  }
  const label = copyLabel ?? (instanceId === null ? '复制聚合链接' : '复制单独链接')
  const invoke = (action: 'copy' | 'import', trigger: HTMLButtonElement | null) => {
    triggerRef.current = trigger
    void run(action)
  }
  const copy = <Button variant={copyLabel ? 'primary' : 'secondary'} loading={pending === 'copy'} disabled={disabled || Boolean(pending)}
    onClick={event => invoke('copy', event.currentTarget)}>{label}</Button>
  const importAction: RowAction | undefined = canImport && platforms.length > 0
    ? { label: '导入客户端', disabled: disabled || Boolean(pending), onClick: trigger => invoke('import', trigger) }
    : undefined
  const actions = [...(copyInMenu ? [{ label, disabled: disabled || Boolean(pending), onClick: (trigger: HTMLButtonElement | null) => invoke('copy', trigger) }] : []),
    ...(importAction ? [importAction] : []), ...(menuActions ?? [])]
  return <>
    {maskedLink && <div className="del-link-line"><code className="del-link-text">{maskedLink}</code>{copy}</div>}
    <div className="upd-import-actions">
      {!maskedLink && !copyInMenu && copy}
      {menuActions ? actions.length > 0 && <RowActions actions={actions} />
        : importAction && <Button variant="secondary" loading={pending === 'import'} disabled={importAction.disabled}
          onClick={event => importAction.onClick(event.currentTarget)}>{importAction.label}</Button>}
      {children}
    </div>
    <StatusMessage tone={copied ? 'success' : 'warning'}>{message ?? (copied ? '链接已复制' : '')}</StatusMessage>
    <Dialog open={Boolean(dialog)} title={dialog?.kind === 'manual' ? '手动复制订阅链接' : '导入客户端'} onClose={() => setDialog(undefined)} returnFocusRef={triggerRef}>
      {dialog?.kind === 'manual' && <div className="del-link-line"><Input className="del-link-text" aria-label="订阅链接" readOnly value={dialog.url} onFocus={event => event.currentTarget.select()} /></div>}
      {dialog?.kind === 'import' && <SubscriptionImports entries={platforms.map(({ platform, displayName }) => ({
        client: platform, label: displayName || CLIENT_LABELS[platform] || platform, link: subscriptionFormatLink(dialog.url, platform),
      }))} />}
    </Dialog>
  </>
}

const order: Record<MyPlanStatus, number> = { active: 0, pending: 1, paused: 2, plan_disabled: 3, expired: 4 }

function PackageRow({ item, duplicate, focused, platforms, domainConfigured, feedback, showLink }: {
  item: Package; duplicate: boolean; focused: boolean
  platforms: SubscriptionPresentation['importPlatforms']; domainConfigured: boolean; feedback: CopyFeedback; showLink: boolean
}) {
  const activationBlocked = item.activationStatus === 'pending' || item.activationStatus === 'activationExpired'
  const detail = `/me/plans/${encodeURIComponent(item.instanceId)}`
  return <li className={`upd-sub-package${focused ? ' is-focused' : ''}`}>
    <div className="stage2-package-heading">
      <strong>{item.name}</strong>
      <span className={`upd-plan-status is-${item.status === 'active' ? 'success' : 'muted'}`}>
        {item.activationStatus === 'pending' ? '待激活' : item.activationStatus === 'activationExpired' ? '激活期限已过' : planStatusLabel(item.status)}
      </span>
    </div>
    {duplicate && <p>{formatPlanDate(item.startsAt)} · {item.instanceId.slice(0, 8)}</p>}
    <p>{activationBlocked && item.activationDeadline != null ? `激活截止 ${formatExpiryTime(item.activationDeadline)}`
      : item.status === 'pending' ? `生效 ${formatExpiryTime(item.startsAt)}`
      : item.expiresAt === null ? '长期有效' : `到期 ${formatExpiryTime(item.expiresAt)}`} · {item.nodeCount} 个节点</p>
    {item.activationStatus === 'pending' && <p>请在套餐详情中激活后使用</p>}
    {item.status === 'active' && item.nodeCount === 0 && <p>套餐有效，暂无可用节点</p>}
    {!activationBlocked && !item.copyable && <StatusMessage tone="warning">订阅链接无法恢复，请联系管理员处理</StatusMessage>}
    {item.providerUsage && <div>
      <p>{item.providerUsage.capturedAt === null ? '供应流量待同步' :
        `供应流量 ${formatQuotaBytes(item.providerUsage.usedBytes)}${item.providerUsage.quotaBytes === null
          ? '' : ` / ${formatQuotaBytes(item.providerUsage.quotaBytes)}`}`}</p>
      {item.providerUsage.capturedAt !== null && item.providerUsage.quotaBytes !== null &&
        <progress aria-label="供应流量用量" value={Math.min(item.providerUsage.usedBytes, item.providerUsage.quotaBytes)}
          max={item.providerUsage.quotaBytes} />}
    </div>}
    <div className="stage2-package-actions">
      {showLink && <LinkActions maskedLink={item.subscriptionUrl} instanceId={item.instanceId} canImport={item.status === 'active' && item.nodeCount > 0}
        platforms={platforms} disabled={!domainConfigured || !item.copyable} {...feedback} />}
      <details open={focused || undefined}>
        <summary>订阅详情</summary>
        <TrafficLedger {...item} />
        {item.status === 'active' && <Button as="link" variant="secondary" to={`/nodes?view=subscriptions&instance=${encodeURIComponent(item.instanceId)}`}>查看节点</Button>}
        {!activationBlocked && <Button as="link" variant="secondary" to={detail}>查看套餐</Button>}
      </details>
    </div>
    {activationBlocked && <Button as="link" variant="secondary" to={detail}>查看套餐</Button>}
  </li>
}

export function PackageSubscriptions({ presentation, management }: {
  presentation: SubscriptionPresentation
  management: (refresh: () => void, issued: boolean, available: boolean) => ReactNode
}) {
  const [params] = useSearchParams()
  const [result, setResult] = useState<PackagesResponse>()
  const [error, setError] = useState(false)
  const [revision, setRevision] = useState(0)
  const [copied, setCopied] = useState<{ instanceId: string | null }>()
  useEffect(() => {
    if (!copied) return
    const timeout = window.setTimeout(() => setCopied(undefined), 1500)
    return () => window.clearTimeout(timeout)
  }, [copied])
  const feedback = (instanceId: string | null): CopyFeedback => ({
    copied: copied?.instanceId === instanceId,
    onCopySuccess: () => setCopied({ instanceId }),
    onCopyStart: () => setCopied(current => current?.instanceId === instanceId ? undefined : current),
  })
  const [redeem, setRedeem] = useState(false)
  const [pagination, setPagination] = useState<{ focus: string | null; page: number }>()
  const reload = () => { setError(false); setRevision(value => value + 1) }
  useEffect(() => {
    const controller = new AbortController()
    void api<PackagesResponse>('/api/me/subscriptions?view=account', { signal: controller.signal, cache: 'no-store' })
      .then(data => { if (!controller.signal.aborted) setResult(data) })
      .catch(() => { if (!controller.signal.aborted) setError(true) })
    return () => controller.abort()
  }, [revision])

  const focusedId = params.get('subscription')
  const packages = [...(result?.packages ?? [])].sort((a, b) => order[a.status] - order[b.status] ||
    (a.expiresAt ?? Number.MAX_SAFE_INTEGER) - (b.expiresAt ?? Number.MAX_SAFE_INTEGER) || a.instanceId.localeCompare(b.instanceId))
  const names = new Map<string, number>()
  for (const item of packages) names.set(item.name, (names.get(item.name) ?? 0) + 1)
  const current = packages.filter(item => item.status !== 'expired')
  const pageSize = 20
  const pageCount = Math.max(1, Math.ceil(current.length / pageSize))
  const focusedPage = Math.max(1, Math.floor(current.findIndex(item => item.instanceId === focusedId) / pageSize) + 1)
  const page = pagination?.focus === focusedId ? Math.min(pageCount, pagination.page) : focusedPage
  const expired = packages.filter(item => item.status === 'expired')
  const aggregate = result?.aggregate
  const row = (item: Package) => <PackageRow key={item.instanceId} item={item} duplicate={(names.get(item.name) ?? 0) > 1}
    focused={focusedId === item.instanceId} platforms={presentation.importPlatforms} domainConfigured={Boolean(aggregate?.domainConfigured)} feedback={feedback(item.instanceId)} showLink />

  return <ListPage title="我的订阅">
    <div className="page-stack upd-page upd-subs stage2-subscriptions">
      {error ? <ErrorState message="加载订阅失败" onRetry={reload} /> : !result || !aggregate ? <LoadingState label="正在加载订阅" /> : <>
        <section className="content-section" aria-labelledby="aggregate-subscription">
          <div className="subscription-aggregate-heading">
            <h2 id="aggregate-subscription">聚合订阅</h2>
            <HintTip text="包含当前账号所有可用订阅的节点" />
          </div>
          <div className="subscription-aggregate-meta">
            {aggregate.name && <strong>{aggregate.name}</strong>}
            <span>{aggregate.activeCount} 份有效订阅 · {aggregate.nodeCount} 个去重节点</span>
          </div>
          {aggregate.activationRequired ? <StatusMessage tone="warning">请先激活套餐</StatusMessage>
            : !aggregate.domainConfigured ? <StatusMessage tone="warning">未配置订阅主域，请联系管理员</StatusMessage>
            : !aggregate.copyable ? <StatusMessage tone="warning">订阅链接无法恢复，请联系管理员处理</StatusMessage>
            : aggregate.nodeCount === 0 && <p>{aggregate.activeCount ? '套餐有效，暂无可用节点' : '暂无有效套餐'}</p>}
          <LinkActions maskedLink={aggregate.subscriptionUrl} instanceId={null} canImport={aggregate.nodeCount > 0} platforms={presentation.importPlatforms}
            disabled={!aggregate.domainConfigured || !aggregate.copyable || result.plans.total === 0} onCopied={reload} {...feedback(null)}>
            {management(reload, aggregate.issued, aggregate.nodeCount > 0)}
          </LinkActions>
        </section>
        <section className="content-section upd-sub-packages" aria-labelledby="my-subscription-packages">
          <h2 id="my-subscription-packages">我的套餐</h2>
          {packages.length === 0 && <p>暂无套餐订阅</p>}
          <ul className="upd-sub-package-list">{current.slice((page - 1) * pageSize, page * pageSize).map(row)}</ul>
          {pageCount > 1 && <Pagination compact={false} page={page} pageCount={pageCount} onPageChange={next => setPagination({ focus: focusedId, page: next })} />}
          {expired.length > 0 && <details open={expired.some(item => item.instanceId === focusedId) || undefined}>
            <summary>已过期（{expired.length}）</summary>
            <ul className="upd-sub-package-list">{expired.map(row)}</ul>
          </details>}
        </section>
      </>}
      <Button onClick={() => setRedeem(true)}>兑换套餐</Button>
      <RedeemPlanDialog open={redeem} onClose={() => setRedeem(false)} onRedeemed={reload} />
    </div>
  </ListPage>
}
