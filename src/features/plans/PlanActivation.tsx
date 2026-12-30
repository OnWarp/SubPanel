import { useToast } from '../../ui/Toast'
import { useRef, useState } from 'react'
import { Button } from '../../ui/Button'
import { api, jsonBody } from '../../app/api'
import { RegionField } from './DistributionActions'
import { errorText, formatPlanTime, type ActivationState } from './my-plan-model'

export function PlanActivation({ instanceId, activation, regions, onActivated }: {
  instanceId: string
  activation: ActivationState
  regions?: string[]
  onActivated: () => void
}) {
  const key = useRef(crypto.randomUUID())
  const [busy, setBusy] = useState(false)
  const { notifyError } = useToast()
  const [region, setRegion] = useState('')
  if (activation.activationStatus === 'activationExpired') return <p>激活期限已过，请联系管理员</p>
  if (activation.activationStatus !== 'pending') return null
  async function activate() {
    setBusy(true)
    try {
      await api(`/api/me/plans/${encodeURIComponent(instanceId)}/activate`, {
        method: 'POST',
        body: jsonBody({ idempotencyKey: key.current, regionPreference: region || undefined }),
      })
      onActivated()
    } catch (cause) {
      notifyError(errorText(cause, '激活失败'))
    } finally {
      setBusy(false)
    }
  }
  return <div>
    {activation.activationDeadline != null && <p>激活截止 {formatPlanTime(activation.activationDeadline)}</p>}
    {regions && regions.length > 0 && <RegionField id={`activate-region-${instanceId}`}
      regions={regions} value={region} onChange={value => { setRegion(value); key.current = crypto.randomUUID() }} disabled={busy} />}
    <Button disabled={busy} onClick={() => void activate()}>{busy ? '激活中' : '激活套餐'}</Button>
  </div>
}
