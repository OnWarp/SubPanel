import { formatGb, isSupplyProduct, regionLabel, productStatusLabel, productStatusTone } from './distribution-model'
import { useDistribution } from './use-distribution'
import { useToast } from '../../ui/Toast'
import { PlanMembers } from './PlanMembers'
import { PlanActivation } from './PlanActivation'
import { TrafficLedger } from './TrafficLedger'
import { ArrowLeft, ChevronRight } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { copyToClipboard } from '../../app/clipboard'
import { api, jsonBody } from '../../app/api'
import { RedeemPlanDialog } from './RedeemPlanDialog'
import { Button } from '../../ui/Button'
import { ErrorState } from '../../ui/ErrorState'
import { LoadingState } from '../../ui/LoadingState'
import { DetailAttributes, DetailPage } from '../../ui/patterns/DetailPage'
import {
  errorText, formatPlanTime, planRangeText, planSourceLabel, planStatusLabel, planStatusTone,
  remainingSecondsText,
  type PlanDetail,
} from '../plans/my-plan-model'

// A non-active instance must not offer client import: the subscription output
// is empty for it, so the entry is disabled with the reason in place.
function importBlockedReason(plan: PlanDetail): string | null {
  if (plan.activationStatus === 'pending' || plan.activationStatus === 'activationExpired') return '套餐未激活，暂不能导入客户端'
  if (plan.status === 'active') return null
  if (plan.status === 'pending') return '套餐尚未生效，暂不能导入客户端'
  if (plan.status === 'expired') return '套餐已过期，暂不能导入客户端'
  if (plan.status === 'paused') return '套餐已暂停，暂不能导入客户端'
  return '套餐已停用，暂不能导入客户端'
}

function DetailSkeleton() {
  return <section className="upd-plan-detail upd-plan-skeleton" aria-busy="true" aria-label="正在加载套餐详情">
    <LoadingState label="正在加载套餐" />
  </section>
}

function CopyPackageLink({ instanceId }: { instanceId: string }) {
  const { notify, notifyError } = useToast()
  const [busy, setBusy] = useState(false)
  async function copyPackageLink() {
    setBusy(true)
    try {
      const { subscriptionUrl } = await api<{ subscriptionUrl: string | null }>('/api/me/subscriptions/copy', {
        method: 'POST', body: jsonBody({ instanceId }),
      })
      if (!subscriptionUrl) throw new Error('未配置订阅域名')
      await copyToClipboard(subscriptionUrl)
      notify('链接已复制')
    } catch (cause) {
      notifyError(errorText(cause, '复制套餐链接失败'))
    } finally {
      setBusy(false)
    }
  }

  return <Button disabled={busy} onClick={() => void copyPackageLink()}>复制此套餐链接</Button>
}

export function MyPlanDetailPage() {
  const { instanceId = '' } = useParams()
  const [plan, setPlan] = useState<PlanDetail>()
  const [error, setError] = useState('')
  const [redeemOpen, setRedeemOpen] = useState(false)
  const [revision, setRevision] = useState(0)
  const { products, reload } = useDistribution()
  useEffect(() => {
    const controller = new AbortController()
    setError('')
    void api<{ plan: PlanDetail }>(`/api/me/plans/${encodeURIComponent(instanceId)}`, { signal: controller.signal, cache: 'no-store' })
      .then(result => { if (!controller.signal.aborted) setPlan(result.plan) })
      .catch((cause: unknown) => { if (!controller.signal.aborted) setError(errorText(cause, '加载套餐详情失败')) })
    return () => controller.abort()
  }, [instanceId, revision])

  const product = products.get(instanceId)
  const supply = isSupplyProduct(product)
  const status = supply && plan?.activationStatus !== 'pending' && plan?.activationStatus !== 'activationExpired'
    ? product.status : undefined
  const refresh = () => { reload(); setRevision(value => value + 1) }
  const blocked = plan ? importBlockedReason(plan) : null

  return <DetailPage title={plan?.name ?? '套餐详情'} className="upd-page upd-plans"
    actions={<Button variant="secondary" onClick={() => setRedeemOpen(true)}>兑换套餐</Button>}
    back={<Link className="upd-mine-back" to="/me/plans"><ArrowLeft size={16} aria-hidden="true" />我的套餐</Link>}
    status={!error && plan?.instanceId === instanceId && <span className={`upd-plan-status is-${status ? productStatusTone(status) : planStatusTone(plan.status)}`}>{status ? productStatusLabel(status) : planStatusLabel(plan.status)}</span>}>
    {error ? <ErrorState message={error} onRetry={() => setRevision(value => value + 1)} />
      : !plan || plan.instanceId !== instanceId ? <DetailSkeleton /> : <>
        <section className="upd-plan-detail" aria-label="套餐详情">
          <p className="upd-plan-range">{planRangeText(plan.startsAt, plan.expiresAt)}</p>
          {plan.description ? <p className="upd-plan-description">{plan.description}</p> : null}
          <DetailAttributes items={[
            { id: 'startsAt', label: '生效时间', value: formatPlanTime(plan.startsAt) },
            { id: 'expiresAt', label: '到期时间', value: formatPlanTime(plan.expiresAt) },
            { id: 'remaining', label: '剩余有效期', value: remainingSecondsText(plan.remainingSeconds) ?? '—' },
            { id: 'source', label: '领取方式', value: planSourceLabel(plan.source) },
            ...(supply ? [
              { id: 'region', label: '地区', value: regionLabel(product.region) },
              { id: 'usage', label: '流量', value: `${formatGb(product.usedGb)} / ${formatGb(product.trafficGb)}` },
            ] : []),
          ]} />
        </section>
        <PlanMembers key={`members:${plan.instanceId}`} instanceId={plan.instanceId} />
        <PlanActivation key={`activation:${plan.instanceId}`} instanceId={plan.instanceId} activation={plan}
          regions={product?.regions} onActivated={refresh} />
        <TrafficLedger {...plan} compact={supply} />
        {plan.activationStatus !== 'pending' && plan.activationStatus !== 'activationExpired' && <section className="upd-plan-groups" aria-labelledby="plan-nodes-title">
          <h2 id="plan-nodes-title">包含节点 ({plan.nodeCount})</h2>
          {plan.nodeCount === 0 ? <p className="upd-plan-empty">这个套餐暂无可用节点</p> : null}
        </section>}
        <div className="upd-plan-actions">
          {!blocked && <Button as="link" to={`/nodes?view=subscriptions&instance=${encodeURIComponent(plan.instanceId)}`}>查看节点</Button>}
          {plan.status === 'active' && plan.activationStatus === 'activated' && <CopyPackageLink instanceId={instanceId} />}
          {blocked
            ? <p className="upd-plan-blocked" role="note">{blocked}</p>
            : <>
              <Button as="link" variant="primary" to={`/subscriptions?subscription=${encodeURIComponent(plan.instanceId)}`}>
                查看此套餐订阅<ChevronRight size={16} aria-hidden="true" />
              </Button>
              <Button as="link" to="/downloads">下载客户端</Button>
            </>}
        </div>
      </>}
    <RedeemPlanDialog open={redeemOpen} onClose={() => setRedeemOpen(false)} onRedeemed={refresh} />
  </DetailPage>
}
