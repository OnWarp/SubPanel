import { useToast } from '../../ui/Toast'
import { useEffect, useState } from 'react'
import { api, jsonBody, type UserSummary } from '../../app/api'

import { FormSelect, Textarea } from '../../ui/Controls'
import { FormField } from '../../ui/FormField'
import { SearchInput } from '../../ui/SearchInput'
import { formatInstant } from './model'
import { useAssignmentUserSearch } from './use-assignment-user-search'

type Preview = {
  plan: { name: string; duration: { unit: 'second' | 'day' | 'week' | 'month' | 'year'; value: number } | null }
  summary: { total: number; eligible: number; excluded: number }
  candidates: { userId: string; username: string; exclusionReason: string | null }[]
}
const durationUnits = { second: '秒', day: '天', week: '周', month: '个月', year: '年' }
const jobStatusLabels: Record<string, string> = {
  queued: '排队中',
  running: '分配中',
  completed: '已完成',
  cancelled: '已取消',
}

type Job = { jobId: string; state: string; counts: Record<string, number>;
  items: { user_id: string; state: string; error_code: string | null }[] }
const endpoint = '/api/admin/plan-assignments'

export function BatchAssignment({ planId, onAssigned }: { planId: string; onAssigned: () => void }) {
  const toast = useToast()
  const [versions, setVersions] = useState<{ id: string; definition_version: number; created_at?: number }[]>([])
  const [version, setVersion] = useState('')
  const [query, setQuery] = useState('')
  const users = useAssignmentUserSearch(query)
  const [picked, setPicked] = useState<UserSummary[]>([])
  const [remark, setRemark] = useState('')
  const [preview, setPreview] = useState<Preview | null>(null)
  const [key, setKey] = useState(() => crypto.randomUUID())
  const [jobId, setJobId] = useState(() => sessionStorage.getItem(`plan-assignment:${planId}`) ?? '')
  const [job, setJob] = useState<Job | null>(null)
  const [busy, setBusy] = useState(false)
  const input = { planId, templateVersionId: version, userIds: picked.map(user => user.id) }
  const report = (cause: unknown) => toast.notifyError(cause instanceof Error ? cause.message : '操作失败')
  const resetPreview = () => { setPreview(null); setKey(crypto.randomUUID()) }

  useEffect(() => {
    const controller = new AbortController()
    void api<{ versions: typeof versions }>(`/api/admin/plan-definitions/${encodeURIComponent(planId)}/assignment-versions`, { signal: controller.signal })
      .then(result => { setVersions(result.versions); setVersion(result.versions[0]?.id ?? '') })
      .catch(cause => { if (!controller.signal.aborted) report(cause) })
    return () => controller.abort()
  }, [planId])
  useEffect(() => {
    if (!jobId) return
    const controller = new AbortController()
    let timer: number
    const id = `assignment:${jobId}`
    let started = false
    async function refresh() {
      try {
        const result = await api<Job>(`${endpoint}/${encodeURIComponent(jobId)}?limit=100`, { signal: controller.signal })
        if (controller.signal.aborted) return
        setJob(result)
        const message = `批量分配 · 成功 ${result.counts.success} · 失败 ${result.counts.failed} · 排队 ${result.counts.queued}`
        if (result.state === 'queued' || result.state === 'running') {
          if (started) toast.update?.(id, message)
          else if (toast.start) toast.start(id, message)
          else toast.notify(message)
          started = true
          timer = window.setTimeout(() => void refresh(), 2500)
        } else {
          if (started || !sessionStorage.getItem(id)) {
            if (result.counts.failed) {
              if (toast.fail) toast.fail(id, message)
              else toast.notifyError(message)
            } else if (toast.succeed) toast.succeed(id, message)
            else toast.notify(message)
            sessionStorage.setItem(id, 'done')
          }
          started = false
          onAssigned()
        }
      } catch (cause) {
        if (controller.signal.aborted) return
        if (started && toast.fail) toast.fail(id, '加载分配进度失败')
        else report(cause)
        started = false
      }
    }
    void refresh()
    return () => { controller.abort(); window.clearTimeout(timer); if (started && toast.start) toast.dismiss(id) }
  }, [jobId, onAssigned])

  async function run(action: () => Promise<void>) {
    setBusy(true)
    try { await action() } catch (cause) { report(cause) } finally { setBusy(false) }
  }

  return <section>
    <h3>批量分配</h3>
    <fieldset className="form-stack" disabled={busy}>
      <FormField label="固定版本"><FormSelect aria-label="固定版本" value={version} onChange={event => { setVersion(event.target.value); resetPreview() }}>
        {!versions.length && <option value="">暂无固定快照</option>}
        {versions.map(item => <option key={item.id} value={item.id}>版本 {item.definition_version}{item.created_at == null ? '' : ` · ${formatInstant(item.created_at)}`}</option>)}
      </FormSelect></FormField>
      <SearchInput placement="inline" label="搜索用户" placeholder="搜索用户" value={query} onChange={setQuery} />
      <div className="choice-list" aria-label="搜索结果">
      {users.map(user => <button className="button secondary" type="button" key={user.id}
        disabled={picked.length >= 100 || picked.some(item => item.id === user.id)}
        onClick={() => { setPicked(current => [...current, user]); resetPreview() }}>{user.username}</button>)}
      </div>
      <p>已选择 {picked.length} / 100</p>
      {picked.map(user => <button className="button secondary" type="button" key={user.id}
        onClick={() => { setPicked(current => current.filter(item => item.id !== user.id)); resetPreview() }}>移除 {user.username}</button>)}
      <FormField label="备注"><Textarea aria-label="分配备注" maxLength={2000} rows={2} value={remark}
        onChange={event => { setRemark(event.target.value); resetPreview() }} /></FormField>
      <button className="button secondary" type="button" disabled={!version || !picked.length} onClick={() => void run(async () => {
        setPreview(await api<Preview>(`${endpoint}/preview`, { method: 'POST', body: jsonBody(input) }))
      })}>预览分配</button>
      {preview && <>
        <p>{preview.plan.name} · {preview.plan.duration
          ? `${preview.plan.duration.value} ${durationUnits[preview.plan.duration.unit]}` : '永久'}</p>
        <p>共 {preview.summary.total} 人 · 可分配 {preview.summary.eligible} · 不可分配 {preview.summary.excluded}</p>
        <ul>{preview.candidates.map(item => <li key={item.userId}>{item.username} · {item.exclusionReason ?? '可分配'}</li>)}</ul>
        <button className="button primary" type="button" onClick={() => void run(async () => {
          const result = await api<{ jobId: string }>(endpoint, { method: 'POST', body: jsonBody({ ...input, idempotencyKey: key, remark }) })
          sessionStorage.setItem(`plan-assignment:${planId}`, result.jobId)
          setJob(null); setJobId(result.jobId); resetPreview()
        })}>确认分配</button>
      </>}
    </fieldset>
    {job && <section aria-label="批量分配结果">
      <h4>批量分配结果</h4>
      <p>{jobStatusLabels[job.state] ?? '状态未知'}</p>
      <p>排队 {job.counts.queued} · 成功 {job.counts.success} · 失败 {job.counts.failed} · 已取消 {job.counts.cancelled}</p>
      {(job.state === 'queued' || job.state === 'running') && <button className="button danger" type="button" disabled={busy} onClick={() => void run(async () => {
        await api(`${endpoint}/${encodeURIComponent(job.jobId)}/cancel`, { method: 'POST' })
        setJob(await api<Job>(`${endpoint}/${encodeURIComponent(job.jobId)}?limit=100`))
      })}>取消排队项</button>}
      <ul>{job.items.map(item => <li key={item.user_id}>{item.user_id} · {item.error_code ?? item.state}</li>)}</ul>
    </section>}
  </section>
}
