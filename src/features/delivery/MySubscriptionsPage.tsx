import { PageContainer } from '../../ui/PageContainer'
import { ListPage } from '../../ui/patterns/ListPage'
import { TrafficLedger } from '../plans/TrafficLedger'
import { Ticket } from 'lucide-react'
import { useState } from 'react'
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
import { StatusPill } from '../../ui/StatusPill'
import { StatusMessage } from '../../ui/StatusMessage'
import { RedeemPlanDialog } from '../plans/RedeemPlanDialog'
import { CreateShareForm } from '../shares/ShareDialog'
import { subscriptionFormatLink } from '../user/client-import'
import { formatExpiryTime } from './expiry'
import { LegacySubscriptionsPage } from './LegacySubscriptionsPage'
import { CLIENT_LABELS } from './platforms'
import { PackageSubscriptions } from './PackageSubscriptions'
import { SubscriptionImports } from './SubscriptionImports'
import { subscriptionError, subscriptionStatus, unifiedSubscriptionPath, useUnifiedSubscription, useSubscriptionPresentation, type UnifiedSubscription } from './unified-subscription'
import { useSession } from '../../app/session'
import { useUserEffectiveSettings, useRedeemAllowed } from '../../app/user-effective-settings'
import { ClientDownloads } from '../user/ClientDownloads'

const PAGE_SIZE = 20

function SubscriptionManagement({ canReset, shareEnabled, available, onReset, inline = false }: {
  canReset: boolean; shareEnabled: boolean; available: boolean; onReset: () => void; inline?: boolean
}) {
  const [dialog, setDialog] = useState<'reset' | 'share' | 'revoke' | null>(null)
  const [shareUrl, setShareUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const close = () => { setDialog(null); setError('') }
  const open = (next: typeof dialog) => { setDialog(next); setShareUrl(''); setError(''); setNotice('') }

  async function submit(path: string, message: string) {
    setBusy(true)
    setError('')
    try {
      await api(path, { method: 'POST', body: jsonBody({}) })
      close()
      setNotice(message)
      if (path.endsWith('reset-token')) onReset()
    } catch (cause) {
      setError(subscriptionError(cause, '操作失败，请重试'))
    } finally {
      setBusy(false)
    }
  }

  const actions = <>
    {shareEnabled && <Button variant="secondary" onClick={() => open('share')}>分享管理</Button>}
    {canReset && <Button variant="secondary" onClick={() => open('reset')}>重置链接</Button>}
  </>
  return <>
    {inline ? actions : <div className="upd-import-actions">{actions}</div>}
    {notice && <StatusMessage tone="success">{notice}</StatusMessage>}
    <Dialog open={shareEnabled && dialog === 'share'} appearance="content" title="分享管理" onClose={close} busy={busy}
      footer={<Button variant="secondary" disabled={busy} onClick={() => setDialog('revoke')}>撤销全部分享</Button>}>
      {dialog === 'share' && available && (shareUrl ? <div className="del-link-line"><code className="del-link-text">{new URL(shareUrl).origin}/s/••••••••</code><CopyButton value={shareUrl} label="复制分享链接" /></div>
        : <CreateShareForm scope={{ type: 'unified' }} onCancel={close} onPending={setBusy} onCreated={(_share, url) => setShareUrl(url)} />)}
    </Dialog>
    <ConfirmDialog open={dialog === 'reset' || (shareEnabled && dialog === 'revoke')} appearance="content" title={dialog === 'reset' ? '重置订阅链接' : '撤销全部分享'}
      description={error || (dialog === 'reset' ? '旧链接将立即失效，请重新导入客户端' : '现有分享链接将失效')}
      confirmLabel={dialog === 'reset' ? '重置' : '撤销'} danger busy={busy} onClose={dialog === 'revoke' ? () => { setDialog('share'); setError('') } : close}
      onConfirm={() => dialog === 'reset' ? submit(`${unifiedSubscriptionPath}/reset-token`, '旧链接已失效') : submit('/api/shares/revoke-all', '已撤销全部分享')} />
  </>
}

function UnifiedDetails({ summary, reload, onRedeemed, showLink }: { summary: UnifiedSubscription; reload: () => void; onRedeemed: () => void; showLink: boolean }) {
  const [params] = useSearchParams()
  const [dialog, setDialog] = useState<'import' | 'redeem' | null>(null)
  const [retiredLink, setRetiredLink] = useState<string | null>(null)
  const link = summary.subscriptionUrl === retiredLink ? null : summary.subscriptionUrl
  const close = () => setDialog(null)
  const open = setDialog
  const { user } = useSession()
  const redeemAllowed = useRedeemAllowed(user?.id)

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
      <SubscriptionManagement canReset={Boolean(link)} shareEnabled={summary.shareEnabled} available={summary.hasAvailableNodes}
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
      {redeemAllowed ? <Button variant={entries.length > 0 && summary.hasAvailableNodes ? 'secondary' : 'primary'} onClick={() => open('redeem')}><Ticket size={16} aria-hidden="true" />兑换套餐</Button> : null}
    </div>
    <ClientDownloads scale="compact" />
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
  const { user } = useSession()
  const { settings } = useUserEffectiveSettings(user?.role === 'user' ? user.id : undefined)
  // At least one link display stays enabled while the page is open (registry validation).
  const showAggregate = settings?.subscriptions.showAggregate !== false
  const showPerPlan = settings?.subscriptions.showPerPlan !== false
  const { state, reload } = useSubscriptionPresentation()
  if (state.kind === 'legacy') return <PageContainer width="list"><LegacySubscriptionsPage /></PageContainer>
  if (state.kind === 'ready') {
    const { presentation } = state
    if (!presentation.ownsInstances) return <PreviousSubscriptionsPage onRedeemed={reload} showLink={showAggregate || showPerPlan} />
    return <PackageSubscriptions presentation={presentation} showAggregate={showAggregate} showPerPlan={showPerPlan}
      management={(refresh, issued, available) => <SubscriptionManagement inline canReset={issued}
        shareEnabled={presentation.shareEnabled} available={available} onReset={refresh} />} />
  }
  return <ListPage title="我的订阅">
    {state.kind === 'loading' ? <LoadingState label="正在加载订阅" /> : <ErrorState message="加载订阅失败" onRetry={reload} />}
  </ListPage>
}
