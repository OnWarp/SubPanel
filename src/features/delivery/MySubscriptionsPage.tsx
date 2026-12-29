import { PageContainer } from '../../ui/PageContainer'
import { ListPage } from '../../ui/patterns/ListPage'
import { TrafficLedger } from '../plans/TrafficLedger'
import { Ticket } from 'lucide-react'
import { useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api, jsonBody } from '../../app/api'
import { Button } from '../../ui/Button'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { CopyButton } from '../../ui/CopyButton'
import { Dialog } from '../../ui/Dialog'
import { DetailList } from '../../ui/DetailList'
import { ErrorState } from '../../ui/ErrorState'
import { LoadingState } from '../../ui/LoadingState'
import { Pagination } from '../../ui/Pagination'
import type { RowAction } from '../../ui/RowActions'
import { StatusPill } from '../../ui/StatusPill'
import { StatusMessage } from '../../ui/StatusMessage'
import { RedeemPlanDialog } from '../plans/RedeemPlanDialog'
import { subscriptionFormatLink } from '../user/client-import'
import { formatExpiryTime } from './expiry'
import { LegacySubscriptionsPage } from './LegacySubscriptionsPage'
import { CLIENT_LABELS } from './platforms'
import { PackageSubscriptions } from './PackageSubscriptions'
import { SubscriptionImports } from './SubscriptionImports'
import { subscriptionError, subscriptionStatus, unifiedSubscriptionPath, useUnifiedSubscription, useSubscriptionPresentation, type UnifiedSubscription } from './unified-subscription'

const PAGE_SIZE = 20

export function SubscriptionManagement({ canReset, onReset, inline = false, renderActions }: {
  canReset: boolean; onReset: () => void; inline?: boolean
  renderActions?: (actions: RowAction[]) => React.ReactNode
}) {
  const [dialog, setDialog] = useState<'reset' | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const close = () => { setDialog(null); setError('') }

  async function submit() {
    setBusy(true)
    setError('')
    try {
      await api(`${unifiedSubscriptionPath}/reset-token`, { method: 'POST', body: jsonBody({}) })
      close()
      setNotice('旧链接已失效')
      onReset()
    } catch (cause) {
      setError(subscriptionError(cause, '操作失败，请重试'))
    } finally {
      setBusy(false)
    }
  }

  const trigger = useRef<HTMLElement | null>(null)
  const resetAction: RowAction = {
    label: '重置订阅链接', danger: true, onClick: button => {
      trigger.current = button
      setDialog('reset')
      setError('')
      setNotice('')
    },
  }
  const actions = canReset && <Button variant="secondary" onClick={event => resetAction.onClick(event.currentTarget)}>重置链接</Button>
  return <>
    {renderActions ? renderActions(canReset ? [resetAction] : []) : inline ? actions : <div className="upd-import-actions">{actions}</div>}
    {notice && <StatusMessage tone="success">{notice}</StatusMessage>}
    <ConfirmDialog open={dialog === 'reset'} appearance="content" title="重置订阅链接"
      description={error || '旧链接将立即失效，请重新导入客户端'}
      confirmLabel="重置" danger busy={busy} returnFocusRef={trigger} onClose={close}
      onConfirm={() => submit()} />
  </>
}

function UnifiedDetails({ summary, reload, onRedeemed, showLink }: { summary: UnifiedSubscription; reload: () => void; onRedeemed: () => void; showLink: boolean }) {
  const [params] = useSearchParams()
  const [dialog, setDialog] = useState<'import' | 'redeem' | null>(null)
  const [retiredLink, setRetiredLink] = useState<string | null>(null)
  const link = summary.subscriptionUrl === retiredLink ? null : summary.subscriptionUrl
  const close = () => setDialog(null)
  const open = setDialog

  // Plans can be several instances; `?subscription=` names the one the user
  // opened from the detail page. The aggregate link stays the copy target.
  const packages = summary.source === 'plans' ? summary.packages ?? [] : []
  const focusedId = params.get('subscription')
  const focusedIndex = packages.findIndex(item => item.instanceId === focusedId)
  const focusedPage = Math.floor(focusedIndex / PAGE_SIZE) + 1
  const pageCount = Math.max(1, Math.ceil(packages.length / PAGE_SIZE))
  const [pagination, setPagination] = useState({ page: Math.max(1, focusedPage), focusedId, focusedPage })
  const focusChanged = pagination.focusedId !== focusedId || pagination.focusedPage !== focusedPage
  const currentPage = focusChanged && focusedPage > 0 ? focusedPage : Math.min(pagination.page, pageCount)
  if (focusChanged || currentPage !== pagination.page) {
    setPagination({ page: currentPage, focusedId, focusedPage })
  }
  const visiblePackages = packages.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE)

  const expiry = summary.expiresAt ?? summary.lastExpiredAt
  const entries = link && showLink ? summary.importPlatforms.map(({ platform, displayName }) => ({
    client: platform, label: displayName || CLIENT_LABELS[platform] || platform, link: subscriptionFormatLink(link, platform),
  })) : []
  const maskedLink = link ? `${new URL(link).origin}/s/••••••••` : ''
  return <ListPage title="我的订阅">
    <div className="page-stack upd-page upd-subs">
    <section className="content-section" aria-label="订阅详情">
      <div className="subscription-link-section">
        <h2>{packages.length > 0 ? '聚合订阅' : '订阅链接'}</h2>
        {summary.name && <p className="del-aggregate-name"><strong>{summary.name}</strong></p>}
        {link && showLink ? <div className="del-link-line"><p className="del-link-text">{maskedLink}</p><CopyButton value={link} /></div>
          : <p>订阅链接暂不可用</p>}
      </div>
      <DetailList items={[
        { id: 'status', label: '状态', value: <StatusPill tone={summary.status === 'active' ? 'success' : summary.status === 'expired' ? 'danger' : 'neutral'}>{subscriptionStatus[summary.status]}</StatusPill> },
        {
          id: 'expiry',
          label: packages.length > 0 ? '最近到期' : '到期时间',
          value: summary.permanent ? '长期有效' : expiry ? formatExpiryTime(Date.parse(expiry)) : '—',
        },
        ...(packages.length > 0 ? [{ id: 'aggregate', label: '可用节点', value: `${summary.nodeCount} 个` }] : []),
      ]} />
      {!summary.hasAvailableNodes && <p role="status">{summary.status === 'expired' ? '订阅已过期，可兑换或联系管理员续期' : '暂无可用节点'}</p>}
      <div className="upd-import-actions">
        {entries.length > 0 && summary.hasAvailableNodes && <Button variant="secondary" onClick={() => open('import')}>导入客户端</Button>}
      </div>
      <SubscriptionManagement canReset={Boolean(link)}
        onReset={() => { setRetiredLink(link); reload() }} />
    </section>
    {packages.length > 0 ? <section className="content-section upd-sub-packages" aria-labelledby="sub-packages-title">
      <h2 id="sub-packages-title">套餐订阅</h2>
      <ul className="upd-sub-package-list">
        {visiblePackages.map(item => <li key={item.instanceId} className={`upd-sub-package${focusedId === item.instanceId ? ' is-focused' : ''}`}>
          <div>
            <strong>{item.name}</strong>
            <span className={`upd-plan-status is-${item.bucket === 'active' ? 'success' : item.bucket === 'expired' ? 'muted' : 'warning'}`}>
              {item.activationStatus === 'pending' ? '待激活' : item.activationStatus === 'activationExpired' ? '激活期限已过' : subscriptionStatus[item.status as keyof typeof subscriptionStatus] ?? item.status}
            </span>
          </div>
          <p>{item.permanent ? '长期有效' : item.expiresAt === null ? '—' : `到期 ${formatExpiryTime(item.expiresAt)}`} · {item.nodeCount} 个节点</p>
          <TrafficLedger {...item} />
          <Link className="button secondary" to={`/me/plans/${encodeURIComponent(item.instanceId)}`}>查看套餐</Link>
        </li>)}
      </ul>
      {pageCount > 1 && <Pagination compact={false} page={currentPage} pageCount={pageCount} onPageChange={page => setPagination({ page, focusedId, focusedPage })} />}
    </section> : null}
    <div className="upd-import-actions">
      <Button variant={entries.length > 0 && summary.hasAvailableNodes ? 'secondary' : 'primary'} onClick={() => open('redeem')}><Ticket size={16} aria-hidden="true" />兑换套餐</Button>
    </div>
    <Dialog open={dialog === 'import'} appearance="content" className="subscription-import-dialog" title="导入客户端" onClose={close}>
      {dialog === 'import' && <SubscriptionImports entries={entries} />}
    </Dialog>
    <RedeemPlanDialog open={dialog === 'redeem'} onClose={close} onRedeemed={() => { reload(); onRedeemed() }} />
    </div>
  </ListPage>
}

function PreviousSubscriptionsPage({ onRedeemed, showLink }: { onRedeemed: () => void; showLink: boolean }) {
  const { state, reload } = useUnifiedSubscription()
  if (state.kind === 'legacy') return <PageContainer width="list"><LegacySubscriptionsPage /></PageContainer>
  if (state.kind === 'ready') return <UnifiedDetails summary={state.summary} reload={reload} onRedeemed={onRedeemed} showLink={showLink} />
  return <ListPage title="我的订阅">
    {state.kind === 'loading' ? <LoadingState label="正在加载订阅" /> : <ErrorState message={state.message} onRetry={reload} />}
  </ListPage>
}

export function MySubscriptionsPage() {
  const { state, reload } = useSubscriptionPresentation()
  if (state.kind === 'legacy') return <PageContainer width="list"><LegacySubscriptionsPage /></PageContainer>
  if (state.kind === 'ready') {
    const { presentation } = state
    if (!presentation.ownsInstances) return <PreviousSubscriptionsPage onRedeemed={reload} showLink />
    return <PackageSubscriptions presentation={presentation}
      management={(refresh, issued) => <SubscriptionManagement inline canReset={issued}
        onReset={refresh} />} />
  }
  return <ListPage title="我的订阅">
    {state.kind === 'loading' ? <LoadingState label="正在加载订阅" /> : <ErrorState message="加载订阅失败" onRetry={reload} />}
  </ListPage>
}
