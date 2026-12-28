import { useState } from 'react'
import { api, errorMessage, jsonBody } from '../../app/api'
import { FormSelect } from '../../ui/Controls'
import { Dialog } from '../../ui/Dialog'
import { FormActions, FormField } from '../../ui/FormField'
import { StatusMessage } from '../../ui/StatusMessage'
import { regionLabel, type DistributionProduct } from './distribution-model'

/** Region picker shared by redeem, activation and change-region flows. */
export function RegionField({ id, regions, value, onChange, disabled, allowAuto = true, label = '地区' }: {
  id: string
  regions: string[]
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  allowAuto?: boolean
  label?: string
}) {
  return <FormField label={label} htmlFor={id}
    hintTip={allowAuto ? '就近自动会按你所在地区选最近的可用地区开通' : undefined}>
    <FormSelect id={id} value={value} disabled={disabled} onChange={event => onChange(event.target.value)}>
      {allowAuto ? <option value="">就近自动</option> : <option value="">选择地区</option>}
      {regions.map(region => <option key={region} value={region}>{regionLabel(region)}</option>)}
    </FormSelect>
  </FormField>
}

/**
 * Change-region dialog. The backend answers with a human message either way
 * (auto-provision off, no stock, invalid region); it is shown verbatim and a
 * queued migration is only reported after the server accepts it.
 */
export function ChangeRegionDialog({ product, open, onClose, onSubmitted }: {
  product: DistributionProduct
  open: boolean
  onClose: () => void
  onSubmitted: () => void
}) {
  const choices = (product.regions ?? []).filter(region => region !== product.region)
  const [region, setRegion] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [done, setDone] = useState(false)

  const close = () => {
    if (busy) return
    setRegion('')
    setMessage('')
    setDone(false)
    onClose()
  }

  async function submit() {
    if (busy || !region) return
    setBusy(true)
    setMessage('')
    try {
      const result = await api<{ message?: string }>(
        `/api/me/distribution/${encodeURIComponent(product.instanceId)}/region`,
        { method: 'POST', body: jsonBody({ region }) })
      setDone(true)
      setMessage(result.message ?? '换地区申请已提交，请稍后查看套餐')
      onSubmitted()
    } catch (cause) {
      setMessage(errorMessage(cause, '暂时无法换地区，请稍后再试'))
    } finally {
      setBusy(false)
    }
  }

  return <Dialog open={open} onClose={close} title="换地区" appearance="content" size="m" busy={busy}
    description={`当前地区 ${regionLabel(product.region)}，订阅链接不变`}>
    <div className="sp-form-stack">
      {done
        ? <StatusMessage tone="success">{message}</StatusMessage>
        : <>
          <RegionField id={`change-region-${product.instanceId}`} label="目标地区" regions={choices}
            value={region} onChange={setRegion} disabled={busy} allowAuto={false} />
          {message ? <StatusMessage tone="error">{message}</StatusMessage> : null}
        </>}
      <FormActions>
        {done
          ? <button className="button primary" type="button" onClick={close}>完成</button>
          : <>
            <button className="button primary" type="button" disabled={busy || !region}
              onClick={() => { void submit() }}>{busy ? '提交中' : '申请换地区'}</button>
            <button className="button secondary" type="button" disabled={busy} onClick={close}>取消</button>
          </>}
      </FormActions>
    </div>
  </Dialog>
}
