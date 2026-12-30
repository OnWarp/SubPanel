import { useToast } from '../../ui/Toast'
import type { GrantResult } from '../../../shared/distribution'
import { GrantRegionField } from './GrantRegionField'
import { useEffect, useState } from 'react'
import { api, jsonBody, type UserSummary } from '../../app/api'
import { FormSelect, Textarea } from '../../ui/Controls'
import { Dialog } from '../../ui/Dialog'
import { FormField } from '../../ui/FormField'
import { useAssignmentUserSearch } from './use-assignment-user-search'
import { SearchInput } from '../../ui/SearchInput'
import { DAY_SECONDS, errorText, type PlanDefinition } from './model'

type Target = { id: string; label: string }
type DurationMode = 'inherit' | 'custom' | 'permanent'
type RowResult = { ok: boolean; message: string }

export function AssignPlanDialog({
  targets, fixedPlanId, onClose, onAssigned,
}: {
  targets: Target[]
  fixedPlanId?: string
  onClose: () => void
  onAssigned: () => void
}) {
  const toast = useToast()
  const [plans, setPlans] = useState<PlanDefinition[]>([])
  const [planId, setPlanId] = useState(fixedPlanId ?? '')
  const [region, setRegion] = useState('')
  const [mode, setMode] = useState<DurationMode>('inherit')
  const [days, setDays] = useState('30')
  const [note, setNote] = useState('')
  const [query, setQuery] = useState('')
  const found = useAssignmentUserSearch(query, targets.length === 0)
  const [picked, setPicked] = useState<Target[]>([])
  const [keys, setKeys] = useState<Record<string, string>>({})
  const [results, setResults] = useState<Record<string, RowResult>>({})
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const chosen = targets.length ? targets : picked
  const targetKey = targets.map((target) => target.id).join('\0')

  useEffect(() => {
    const ids = targetKey ? targetKey.split('\0') : []
    setKeys((current) => {
      const next = { ...current }
      for (const id of ids) if (!next[id]) next[id] = crypto.randomUUID()
      return next
    })
  }, [targetKey])

  useEffect(() => {
    const controller = new AbortController()
    const load = fixedPlanId
      ? api<{ plan: PlanDefinition }>(`/api/admin/plan-definitions/${encodeURIComponent(fixedPlanId)}`, { signal: controller.signal }).then(result => [result.plan])
      : api<{ plans: PlanDefinition[] }>('/api/admin/plan-definitions?limit=200&status=enabled', { signal: controller.signal }).then(result => result.plans)
    void load.then(items => { if (!controller.signal.aborted) setPlans(items) })
      .catch((cause) => { if (!controller.signal.aborted) toast.notifyError(errorText(cause, '加载套餐失败')) })
    return () => controller.abort()
  }, [fixedPlanId])

  const addUser = (user: UserSummary) => {
    setPicked((current) => current.some((item) => item.id === user.id) ? current : [...current, { id: user.id, label: user.username }])
    setKeys((current) => current[user.id] ? current : { ...current, [user.id]: crypto.randomUUID() })
  }

  const submit = async () => {
    const pending = chosen.filter((target) => !results[target.id]?.ok)
    const customDays = Number(days)
    if (!planId) {
      setError('请选择套餐')
      return
    }
    if (!pending.length) return
    if (mode === 'custom' && (!Number.isInteger(customDays) || customDays <= 0)) {
      setError('请填写大于 0 的天数')
      return
    }
    setBusy(true)
    setError('')
    let keepOpen = false
    const id = crypto.randomUUID()
    let completed = 0
    let failures = 0
    const progress = () => `分配套餐 ${completed}/${pending.length}`
    if (toast.start) toast.start(id, progress())
    else toast.notify(progress())
    for (const target of pending) {
      const body: Record<string, unknown> = {
        userId: target.id, planId, regionPreference: region || undefined, durationMode: mode, idempotencyKey: keys[target.id] ?? crypto.randomUUID(), remark: note.trim() || null,
      }
      if (mode === 'custom') body.durationSeconds = customDays * DAY_SECONDS
      try {
        const result = await api<GrantResult>('/api/admin/distribution/grant', { method: 'POST', body: jsonBody(body) })
        if (result.status === 'failed') failures++
        keepOpen ||= result.status !== 'active'
        setResults(current => ({ ...current, [target.id]: { ok: result.status !== 'failed', message: result.message } }))
      } catch (cause) {
        failures++
        keepOpen = true
        setResults((current) => ({ ...current, [target.id]: { ok: false, message: errorText(cause, '分配失败') } }))
      }
      completed++
      toast.update?.(id, progress())
    }
    const message = progress() + (failures ? ` · 失败 ${failures}` : keepOpen ? ' · 请查看结果' : ' · 已完成')
    if (failures) {
      if (toast.fail) toast.fail(id, message)
      else toast.notifyError(message)
    } else if (toast.succeed) toast.succeed(id, message)
    else toast.notify(message)
    setBusy(false)
    onAssigned()
    if (!keepOpen) onClose()
  }

  return (
    <Dialog
      appearance="content"
      open
      size="l"
      busy={busy}
      dirty={note !== '' || picked.length > 0 || (!fixedPlanId && planId !== '') || mode !== 'inherit' || days !== '30'}
      title="分配套餐"
      onClose={onClose}
      footer={(cancel) => <>
        <button className="button secondary" type="button" disabled={busy} onClick={cancel}>关闭</button>
        <button className="button primary" type="button" disabled={busy || !chosen.length} onClick={() => void submit()}>{busy ? '分配中' : '分配套餐'}</button>
      </>}
    >
      <div className="form-stack">
        {fixedPlanId ? null : (
          <FormField label="套餐">
            <FormSelect aria-label="选择套餐" aria-describedby="grant-error" aria-invalid={error.includes('套餐')} value={planId} onChange={(event) => { setPlanId(event.currentTarget.value); setRegion('') }}>
              <option value="">选择套餐</option>
              {plans.map((plan) => <option key={plan.id} value={plan.id}>{plan.name}</option>)}
            </FormSelect>
          </FormField>
        )}
        <GrantRegionField regions={plans.find(plan => plan.id === planId)?.regions ?? []} value={region} onChange={setRegion} disabled={busy} />
        <FormField label="时长" hintTip="再次分配将新建实例">
          <FormSelect aria-label="分配时长" value={mode} onChange={(event) => setMode(event.currentTarget.value as DurationMode)}>
            <option value="inherit">套餐默认时长</option>
            <option value="custom">自定义天数</option>
            <option value="permanent">永久</option>
          </FormSelect>
          {mode === 'custom' ? <FormSelect aria-label="分配天数" aria-describedby="grant-error" aria-invalid={error.includes('天数')} value={days} onChange={event => setDays(event.currentTarget.value)}>{[1, 3, 7, 14, 15, 30, 45, 60, 90, 180, 365, 730].map(n => <option key={n} value={n}>{n}</option>)}</FormSelect> : null}
        </FormField>
        <FormField label="备注" htmlFor="assign-note">
          <Textarea id="assign-note" aria-label="分配备注" value={note} maxLength={2000} rows={2} onChange={(event) => setNote(event.currentTarget.value)} />
        </FormField>
        {targets.length ? <p>将分配给 {targets.map((target) => target.label).join('、')}</p> : (
          <FormField label="用户">
            <SearchInput placement="inline" label="搜索用户" placeholder="搜索用户" value={query} onChange={setQuery} />
            <div className="choice-list" aria-label="搜索结果">
              {found.map((user) => (
                <button key={user.id} className="button secondary" type="button" onClick={() => addUser(user)}>{user.username}</button>
              ))}
              {!found.length ? <p className="dialog-note">暂无匹配用户</p> : null}
            </div>
          </FormField>
        )}
        {chosen.length ? (
          <ul aria-label="分配结果" aria-live="polite">
            {chosen.map((target) => (
              <li key={target.id}>{target.label}{results[target.id] ? ` · ${results[target.id].message}` : ''}</li>
            ))}
          </ul>
        ) : null}
        <div id="grant-error" style={{height: '2lh', overflow: 'auto'}} role={error ? 'alert' : undefined}>{error}</div>
      </div>
    </Dialog>
  )
}
