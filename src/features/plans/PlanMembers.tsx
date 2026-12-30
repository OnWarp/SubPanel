import { useToast } from '../../ui/Toast'
import { useEffect, useState } from 'react'
import { api, jsonBody } from '../../app/api'
import { copyToClipboard } from '../../app/clipboard'
import { errorText, formatInstant } from './model'
import { HintTip } from '../../ui/HintTip'
import { RowActions } from '../../ui/RowActions'
import { Input } from '../../ui/Controls'

type Membership = {
  membershipId: string
  status: 'invited' | 'active' | 'removed' | 'declined' | 'expired'
  inviteExpiresAt: number
}
type Members = {
  sharingAllowed: boolean
  members: (Membership & { memberUserId: string; username: string })[]
  audit?: { action: string; actor_user_id: string; target_id: string; created_at: string; detail: string }[]
}
const labels = { invited: '待接受', active: '已接受', removed: '已移除', declined: '已拒绝', expired: '邀请已过期' }
const auditLabels: Record<string, string> = {
  invite: '邀请', accept: '接受', decline: '拒绝', leave: '退出', remove: '移除',
  admin_remove: '管理员移除', expire: '邀请过期', instance_revoke: '套餐撤销',
}

export function PlanMembers({ instanceId, admin = false, embedded = false }: { instanceId: string; admin?: boolean; embedded?: boolean }) {
  const toast = useToast()
  const [data, setData] = useState<Members | null>(null)
  const [member, setMember] = useState('')
  const [reason, setReason] = useState('')
  const [removing, setRemoving] = useState('')
  const [revision, setRevision] = useState(0)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const endpoint = `${admin ? '/api/admin/user-plans' : '/api/me/plans'}/${encodeURIComponent(instanceId)}/members`
  useEffect(() => {
    const controller = new AbortController()
    void api<Members>(endpoint, { signal: controller.signal }).then(setData)
      .catch(cause => { if (!controller.signal.aborted) (data ? toast.notifyError : setError)(errorText(cause, '加载成员失败')) })
    return () => controller.abort()
  }, [endpoint, revision])

  async function mutate(path: string, method: string, body: object) {
    setBusy(true); setError('')
    try {
      await api(path, { method, body: jsonBody({ ...body, idempotencyKey: crypto.randomUUID() }) })
      toast.notify('成员已更新')
      setMember(''); setRemoving(''); setReason('')
      setRevision(value => value + 1)
    } catch (cause) {
      toast.notifyError(errorText(cause, '更新成员失败'))
    } finally {
      setBusy(false)
    }
  }

  return <section className="form-stack" aria-label="成员">
    {!embedded && <h2>成员</h2>}
    {!data && <p role={error ? 'alert' : 'status'}>{error || '正在加载成员'}</p>}
    {data && <>
      {!admin && (data.sharingAllowed
        ? <form onSubmit={event => { event.preventDefault(); void mutate(endpoint, 'POST', { memberUserId: member.trim() }) }}>
          <label>成员账号标识<Input value={member} onChange={event => setMember(event.target.value)} required maxLength={512} /></label>
          <button className="button secondary" disabled={busy || !member.trim()} type="submit">邀请成员</button>
          <HintTip text="邀请有效期 7 天，最多 5 人，共用流量额度" />
        </form>
        : <p>此套餐版本未开放共享</p>)}
      {data.members.length === 0 && <p>暂无成员</p>}
      <ul>{data.members.map(item => <li key={item.membershipId}>
        <span>{item.username} · {labels[item.status]}</span>
        {item.status === 'invited' && <span> · 截止 {formatInstant(item.inviteExpiresAt)}</span>}
        {(item.status === 'active' || item.status === 'invited') && <button className="button danger" type="button" disabled={busy}
          onClick={() => { setRemoving(item.membershipId); setReason('') }}>移除</button>}
        {removing === item.membershipId && <form onSubmit={event => {
          event.preventDefault()
          void mutate(`${endpoint}/${encodeURIComponent(item.membershipId)}`, 'DELETE', admin ? { reason } : {})
        }}>
          {admin && <label>移除原因<Input value={reason} onChange={event => setReason(event.target.value)} required maxLength={2000} /></label>}
          <button className="button secondary" type="button" disabled={busy} onClick={() => setRemoving('')}>取消</button>
          <button className="button danger" type="submit" disabled={busy || (admin && !reason.trim())}>确认移除</button>
        </form>}
      </li>)}</ul>
      {admin && <section>
        <h3>成员审计</h3>
        {data.audit?.length ? <ul>{data.audit.map((entry, index) => <li key={`${entry.target_id}:${index}`}>
          {formatInstant(Date.parse(entry.created_at))} · {auditLabels[entry.action.split('.').at(-1) ?? ''] ?? entry.action} · {entry.actor_user_id}
        </li>)}</ul> : <p>暂无记录</p>}
      </section>}
    </>}
  </section>
}

type Shared = Membership & { name: string; expiresAt: number | null }
type Node = { displayName: string; protocol: string }
const sharedEndpoint = '/api/me/shared-plans'

export function SharedPlans() {
  const [items, setItems] = useState<Shared[]>([])
  const [nodes, setNodes] = useState<{ id: string; items: Node[] } | null>(null)
  const [revision, setRevision] = useState(0)
  const [feedback, setFeedback] = useState({ text: '', error: false })
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    void api<{ items: Shared[] }>(sharedEndpoint, { signal: controller.signal }).then(result => setItems(result.items))
      .catch(cause => { if (!controller.signal.aborted) setFeedback({ text: errorText(cause, '加载共享套餐失败'), error: true }) })
    return () => controller.abort()
  }, [revision])

  async function act(item: Shared, action: string) {
    setBusy(true); setFeedback({ text: '', error: false }); setNodes(null)
    const path = `${sharedEndpoint}/${encodeURIComponent(item.membershipId)}/${action}`
    try {
      if (action === 'nodes') {
        const result = await api<{ nodes: Node[] }>(path)
        setNodes({ id: item.membershipId, items: result.nodes })
      } else if (action === 'subscription-link') {
        const result = await api<{ subscriptionUrl: string }>(path, { method: 'POST' })
        await copyToClipboard(result.subscriptionUrl)
        setFeedback({ text: '已复制共享订阅链接', error: false })
      } else {
        await api(path, { method: 'POST', body: jsonBody({ idempotencyKey: crypto.randomUUID() }) })
        setRevision(value => value + 1)
      }
    } catch (cause) {
      setFeedback({ text: errorText(cause, '操作失败'), error: true })
    } finally {
      setBusy(false)
    }
  }

  if (!items.length && !feedback.text) return null
  return <section className="form-stack" aria-label="受邀／共享给我">
    {feedback.text && <p role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
    {items.map(item => <article className="upd-plan-card" key={item.membershipId}>
      <strong>{item.name}</strong><span>{labels[item.status]}</span>
      {item.status === 'invited' && <>
        <p>邀请截止 {formatInstant(item.inviteExpiresAt)}</p>
        <RowActions actions={[
          { label: '接受', disabled: busy, onClick: () => void act(item, 'accept') },
          { label: '拒绝', disabled: busy, onClick: () => void act(item, 'decline') },
        ]} />
      </>}
      {item.status === 'active' && <>
        <p>{item.expiresAt === null ? '长期有效' : `到期 ${formatInstant(item.expiresAt)}`}</p>
        <div className="upd-import-actions">
          <button className="button primary" type="button" disabled={busy} onClick={() => void act(item, 'subscription-link')}>复制订阅链接</button>
          <RowActions actions={[
            { label: '查看节点', disabled: busy, onClick: () => void act(item, 'nodes') },
            { label: '退出共享', danger: true, disabled: busy, onClick: () => void act(item, 'leave') },
          ]} />
        </div>
        {nodes?.id === item.membershipId && (nodes.items.length
          ? <ul>{nodes.items.map((node, index) => <li key={index}>{node.displayName} · {node.protocol}</li>)}</ul>
          : <p>暂无可用节点</p>)}
      </>}
    </article>)}
  </section>
}
