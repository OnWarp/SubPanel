import { useRef, useState } from 'react'
import { api, jsonBody } from '../../app/api'
import { Button } from '../../ui/Button'
import { Input } from '../../ui/Controls'
import { Dialog } from '../../ui/Dialog'
import { FormField } from '../../ui/FormField'
import { PlanSupply, type SupplyDraft } from '../providers/SupplyTemplates'
import { useContractToast } from '../layout-feedback/toast-contract-c1'
import { PlanNodesPanel } from './PlanNodesPanel'
import { DAY_SECONDS, errorText, type PlanDefinition } from './model'

export function PlanEditor({ plan, onClose, onSaved }: {
  plan: PlanDefinition | null
  onClose: () => void
  onSaved: (reported?: boolean) => void
}) {
  const [saved, setSaved] = useState(plan)
  const [price, setPrice] = useState(plan?.priceMinor?.toString() ?? '')
  const [name, setName] = useState(plan?.name ?? '')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [changed, setChanged] = useState(false)
  const [nodes, setNodes] = useState(false)
  const toast = useContractToast()
  const draft = useRef<SupplyDraft>(null)
  const dirty = changed || name !== (saved?.name ?? '') || price !== (saved?.priceMinor?.toString() ?? '')
  const seconds = saved ? saved.duration_seconds : 30 * DAY_SECONDS
  const priceMinor = price === '' ? undefined : Number(price)

  async function save() {
    if (busy) return
    if (!name.trim()) return setError('请填写套餐名称')
    if (priceMinor === undefined ? saved?.priceMinor != null : !Number.isSafeInteger(priceMinor) || priceMinor < 0) {
      return setError('请填写有效的套餐售价')
    }
    const supply = draft.current
    if (supply?.problem) return setError(supply.problem)
    setBusy(true)
    setError('')
    const operation = supply?.write ? `mitce-plan-supply-${plan?.id ?? 'new'}` : null
    if (operation) toast.start(operation, '保存供应配置中')
    let product = saved
    try {
      const body = { name: name.trim(), priceMinor }
      if (!product) {
        const result = await api<{ plan: PlanDefinition }>('/api/admin/plan-definitions', {
          method: 'POST', body: jsonBody({ ...body, description: '', remark: null, durationSeconds: seconds, enabled: true }),
        })
        product = result.plan
      } else if (name.trim() !== product.name || priceMinor !== (product.priceMinor ?? undefined)) {
        const result = await api<{ plan: PlanDefinition }>('/api/admin/plan-definitions/' + encodeURIComponent(product.id), {
          method: 'PATCH', body: jsonBody({ ...body, version: product.version }),
        })
        product = result.plan
      }
      setSaved(product)
      await supply?.write?.(product.id, name.trim())
      if (operation) toast.succeed(operation, '套餐与供应配置已保存')
      onSaved(!!operation)
    } catch (cause) {
      const message = (product !== saved ? '套餐已保存，供应未保存 · ' : '') + errorText(cause, '保存套餐失败')
      if (operation) toast.fail(operation, message.trim().replace(/[。.]$/, ''))
      else toast.notifyError(message)
    } finally {
      setBusy(false)
    }
  }

  return <Dialog appearance="content" open size="l" busy={busy} dirty={dirty}
    title={saved ? '编辑套餐' : '新建'} onClose={saved !== plan ? onSaved : onClose}
    footer={cancel => <>
      <Button disabled={busy} onClick={cancel}>取消</Button>
      <Button variant="primary" disabled={busy} onClick={() => void save()}>{busy ? '保存中' : '保存套餐'}</Button>
    </>}>
    <div className="form-stack supply-fields">
      <FormField label="名称" htmlFor="plan-name">
        <Input id="plan-name" aria-label="套餐名称" aria-describedby="plan-error" aria-invalid={error.includes('名称')} value={name} maxLength={200} required onChange={event => setName(event.target.value)} />
      </FormField>
      <FormField label="价格（美分）">{c =>
        <Input id={c.id} type="number" min="0" step="1" aria-describedby="plan-error" aria-invalid={error.includes('售价')} value={price} onChange={event => setPrice(event.target.value)} />}
      </FormField>
      <PlanSupply ref={draft} plan={saved} price={priceMinor} changed={() => setChanged(true)} />
      <div id="plan-error" style={{height: '2lh', overflow: 'auto'}} role={error ? 'alert' : undefined}>{error}</div>
    </div>
    {saved && <details className="plan-nodes" onToggle={event => event.currentTarget.open && setNodes(true)}>
      <summary>静态节点</summary>
      {nodes && <PlanNodesPanel planId={saved.id} planName={saved.name} onChanged={() => setSaved({ ...saved })} />}
    </details>}
  </Dialog>
}
