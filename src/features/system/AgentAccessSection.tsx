import { useToast } from '../../ui/Toast'
import { useCallback, useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api, jsonBody } from '../../app/api'
import { copyToClipboard } from '../../app/clipboard'
import { Button } from '../../ui/Button'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { DetailList } from '../../ui/DetailList'
import { Dialog } from '../../ui/Dialog'
import { RowActions } from '../../ui/RowActions'
import { FormRow } from '../../ui/FormField'
import { Section } from '../../ui/Section'
import { Switch } from '../../ui/Switch'

const path = '/api/admin/system/agent'
// One-time delivery claims are shared per id: StrictMode double effects and
// remounts must not POST twice, or the second claim fails after the first
// already consumed the plaintext.
const deliveryClaims = new Map<string, Promise<Delivery>>()
const labels = { active: '有效', paused: '已暂停', revoked: '已撤销', expired: '已过期' }
const permissions: Record<string, string> = {
  'users.read': '读取用户', 'users.update': '更新用户资料', 'users.email.update': '更新用户邮箱',
  'users.role.update': '更新用户角色', 'users.enabled.update': '更新用户启用状态',
  'users.admin.grant': '提升管理员', 'users.admin.email.update': '变更管理员邮箱',
  'users.purge': '永久删除用户', 'user_plans.assign': '分配套餐',
  'plan_definitions.delete': '永久删除套餐', 'user_plans.batch_revoke': '批量撤销套餐', 'redeem_codes.create': '生成兑换码',
  'catalog.sources.delete': '删除节点来源', 'catalog.sources.confirm': '提交来源同步', 'compile_jobs.batch': '提交批量订阅变更',
}
type Connection = {
  id: string
  administrator: string
  client: string
  permissions: string[]
  scope: 'all' | string[]
  lastUsedAt: number | null
  status: keyof typeof labels
}
type State = { enabled: boolean; address: string | null; connections: Connection[] }
type Approval = {
  subject?: string
  target?: string
  targets?: { purpose: string; id: string }[]
  targetId?: string
  id: string
  actionId?: string
  targetVersion?: string
  parameters?: Record<string, unknown>
  userId?: string
  username?: string
  planId?: string
  planName?: string
  version?: number
  count?: number
  impact?: string
  sourceId?: string
  sourceName?: string
  revision?: number
  removableNodes?: number
  client: string
  expiresAt: number
  approvedAt: number | null
}
type Delivery =
  | { kind?: undefined; batchId: string; codes: { id: string; code: string; tail: string }[] }
  | { kind: 'invitations'; codes: { id: string; code: string; link: string | null }[] }

function approvalCopy(approval: Approval) {
  if (approval.actionId === 'site_maintenance_update' || approval.actionId === 'system_domains_configuration_update'
    || approval.actionId === 'system_domains_retire_create') {
    return {
      title: '确认站点管理操作',
      body: `${approval.client} 请求执行站点管理操作。
${approval.impact ?? ''}
版本 ${approval.targetVersion ?? ''}
${JSON.stringify(approval.parameters ?? {})}`,
      confirm: '批准操作',
    }
  }
  if (approval.targets) {
    const targets = approval.targets.map(target => `${target.purpose === 'panel' ? '面板' : '订阅'}（${target.id}）`).join('、')
    const remove = approval.actionId === 'system_domains_delete'
    return {
      title: remove ? '域名删除审批' : '主域更改审批',
      body: `${approval.client} 请求${remove ? '删除域名绑定' : '配置主域'}，影响用途为 ${targets}`,
      confirm: remove ? '确认删除' : '确认更改',
    }
  }
  if (approval.actionId === 'mail_broadcasts_create') {
    return {
      title: '邮件群发审批',
      body: `${approval.client} 请求发送“${approval.subject ?? ''}”，预计投递 ${approval.count ?? 0} 个地址`,
      confirm: '确认群发',
    }
  }
  if (approval.actionId === 'invitations_delete_permanent') {
    return {
      title: '永久删除邀请码',
      body: `${approval.client} 请求永久删除已停用且未使用的邀请码（${approval.targetId ?? ''}）`,
      confirm: '确认永久删除',
    }
  }
  if (approval.actionId === 'plan_definitions_delete_permanent') {
    return {
      title: '删除套餐审批',
      body: `${approval.client} 请求永久删除套餐 ${approval.planName ?? ''}（${approval.planId ?? ''}），版本 ${approval.version ?? ''}`,
      confirm: '确认删除套餐',
    }
  }
  if (approval.actionId === 'user_plans_batch_revoke') {
    return {
      title: '批量撤销审批',
      body: `${approval.client} 请求撤销 ${approval.count ?? 0} 个套餐实例。${approval.impact ?? ''}`,
      confirm: '确认批量撤销',
    }
  }
  if (approval.actionId === 'catalog_sources_delete') {
    return {
      title: '删除节点来源审批',
      body: `${approval.client} 请求删除来源 ${approval.sourceName ?? ''}（${approval.sourceId ?? ''}），将移除 ${approval.removableNodes ?? 0} 个未保留节点。目录版本 ${approval.revision ?? ''}`,
      confirm: '确认删除来源',
    }
  }
  if (approval.actionId === 'catalog_sources_confirm_sync_create') {
    return {
      title: '提交来源同步审批',
      body: `${approval.client} 请求按预览提交来源 ${approval.sourceId ?? ''} 的同步。目录版本 ${approval.revision ?? ''}`,
      confirm: '确认提交同步',
    }
  }
  if (approval.actionId === 'compile_jobs_batch_create') {
    return {
      title: '批量订阅变更审批',
      body: `${approval.client} 请求提交 ${approval.count ?? 0} 项批量订阅变更。${approval.impact ?? ''}`,
      confirm: '确认提交批量变更',
    }
  }
  return {
    title: '永久删除审批',
    body: `${approval.client} 请求永久删除回收站用户 ${approval.username ?? ''}（${approval.userId ?? ''}）`,
    confirm: '确认永久删除',
  }
}
type Mode = 'details' | 'restrict' | 'pause' | 'revoke'

function connectionDetails(connection: Connection) {
  return [
    { id: 'admin', label: '授权管理员', value: connection.administrator },
    { id: 'scope', label: '范围', value: connection.scope === 'all' ? '全部适用用户' : connection.scope.join('、') },
    { id: 'permissions', label: '权限', value: connection.permissions.map(key => permissions[key] ?? key).join('、') || '无' },
    { id: 'last-use', label: '最近使用', value: connection.lastUsedAt ? new Date(connection.lastUsedAt).toLocaleString() : '未使用' },
    { id: 'status', label: '状态', value: labels[connection.status] },
  ]
}

export function AgentAccessSection() {
  const [query, setQuery] = useSearchParams()
  const toast = useToast()
  const [state, setState] = useState<State | null>(null)
  const [approval, setApproval] = useState<Approval | null>(null)
  const [delivery, setDelivery] = useState<Delivery | null>(null)
  const [dialog, setDialog] = useState<{ connection: Connection; mode: Mode } | null>(null)
  const [selection, setSelection] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const approvalId = query.get('approval')
  const deliveryId = query.get('delivery')
  const refresh = useCallback(async () => setState(await api<State>(path)), [])

  useEffect(() => {
    void refresh().catch(() => setNotice('无法加载 MCP 设置'))
  }, [refresh])

  useEffect(() => {
    if (!approvalId) return
    const controller = new AbortController()
    void api<Approval>(`${path}/approvals/${encodeURIComponent(approvalId)}`, { signal: controller.signal })
      .then(setApproval)
      .catch(() => { if (!controller.signal.aborted) setNotice('审批加载失败') })
    return () => controller.abort()
  }, [approvalId])

  useEffect(() => {
    if (!deliveryId) return
    let cancelled = false
    // N06: claiming a one-time delivery is a POST; the plaintext stays in
    // this component's state only and never enters the generic cache.
    let claim = deliveryClaims.get(deliveryId)
    if (!claim) {
      claim = api<Delivery>(`/api/admin/plan-deliveries/${encodeURIComponent(deliveryId)}`, { method: 'POST' })
      deliveryClaims.set(deliveryId, claim)
      claim.catch(() => deliveryClaims.delete(deliveryId))
    }
    void claim
      .then((result) => { if (!cancelled) setDelivery(result) })
      .catch(() => { if (!cancelled) setNotice('无法加载交付') })
    return () => { cancelled = true }
  }, [deliveryId])

  async function mutate(operation: () => Promise<unknown>) {
    setBusy(true)
    try {
      await operation()
      toast.notify('操作成功')
      await refresh()
      setDialog(null)
    } catch (error) {
      toast.notifyError(error instanceof Error ? error.message.replace(/[。.]$/, '') : '操作失败')
    } finally {
      setBusy(false)
    }
  }

  function show(connection: Connection, mode: Mode) {
    if (mode === 'details' && matchMedia('(max-width: 700px)').matches) {
      setQuery({ connection: connection.id })
    } else {
      setSelection(connection.permissions)
      setDialog({ connection, mode })
    }
  }

  function actions(connection: Connection) {
    return [
      { label: '详情', onClick: () => show(connection, 'details') },
      { label: '修改授权', disabled: connection.status === 'revoked', onClick: () => show(connection, 'restrict') },
      { label: '暂停', disabled: connection.status !== 'active', onClick: () => show(connection, 'pause') },
      { label: '撤销', danger: true, disabled: connection.status === 'revoked', onClick: () => show(connection, 'revoke') },
    ]
  }

  function apply() {
    if (!dialog || dialog.mode === 'details') return
    const { connection, mode } = dialog
    void mutate(() => api(`${path}/${encodeURIComponent(connection.id)}`, {
      method: 'PATCH',
      body: jsonBody(mode === 'restrict' ? { action: mode, permissions: selection } : { action: mode }),
    }))
  }

  const detail = state?.connections.find(connection => connection.id === query.get('connection'))
  const activeApproval = approval?.id === approvalId ? approval : null
  return <>
    {detail ? <Section title={detail.client}>
      <Link to="/admin/settings/mcp">返回连接列表</Link>
      <DetailList items={connectionDetails(detail)} />
      <RowActions actions={actions(detail).slice(1)} />
    </Section> : <>
      <Section title="连接与授权">
        <FormRow label="启用 MCP"><Switch ariaLabel="启用 MCP" checked={state?.enabled ?? false} disabled={busy || !state}
          onChange={enabled => void mutate(() => api(path, { method: 'PUT', body: jsonBody({ enabled }) }))} /></FormRow>
        <p>服务地址 <code translate="no">{state?.address ?? '等待配置'}</code></p>
        <Button type="button" disabled={!state?.address} onClick={() => {
          if (state?.address) void copyToClipboard(state.address).then(() => toast.notify('地址已复制'), () => toast.notifyError('无法复制地址'))
        }}>复制地址</Button>
      </Section>
      <Section title="连接">
        {state?.connections.length ? <ul className="resource-card-list">
          {state.connections.map(connection => <li className="resource-card" key={connection.id}>
            <strong>{connection.client}</strong>
            <DetailList items={connectionDetails(connection)} variant="summary" />
            <RowActions label={`${connection.client} 更多操作`} actions={actions(connection)} />
          </li>)}
        </ul> : <p>{state ? '暂无连接' : notice || '正在加载连接'}</p>}
      </Section>
    </>}
    {activeApproval && (() => {
      const copy = approvalCopy(activeApproval)
      return <Section title={copy.title}>
        <p>{copy.body}</p>
        <p>审批截止时间 {new Date(activeApproval.expiresAt).toLocaleString()}</p>
        {activeApproval.approvedAt ? <p>已确认，等待客户端提交</p> :
          <Button type="button" disabled={busy || activeApproval.expiresAt <= Date.now()} onClick={() => void mutate(async () => {
            await api(`${path}/approvals/${encodeURIComponent(activeApproval.id)}`, { method: 'POST' })
            setApproval({ ...activeApproval, approvedAt: Date.now() })
          })}>{copy.confirm}</Button>}
      </Section>
    })()}
    {deliveryId && delivery && <Section title={delivery.kind === 'invitations' ? '邀请码交付' : '兑换码交付'}>
      <p>{delivery.kind === 'invitations' ? '这些邀请链接只显示一次' : `批次 ${delivery.batchId}。这些兑换码只显示一次`}</p>
      <ul>
        {delivery.codes.map(code => <li key={code.id}><code translate="no">{('link' in code && code.link) || code.code}</code></li>)}
      </ul>
    </Section>}
    {notice && (approvalId || deliveryId) && <Section title={approvalId ? '审批' : '交付'}><p role="alert">{notice}</p></Section>}
    {dialog?.mode === 'details' && <Dialog open title={dialog.connection.client} onClose={() => setDialog(null)}>
      <DetailList items={connectionDetails(dialog.connection)} />
    </Dialog>}
    {dialog && dialog.mode !== 'details' && <ConfirmDialog open
      title={dialog.mode === 'restrict' ? '修改授权' : dialog.mode === 'pause' ? '暂停连接' : '撤销连接'}
      description={dialog.connection.client}
      confirmLabel={dialog.mode === 'restrict' ? '保存授权' : dialog.mode === 'pause' ? '确认暂停' : '确认撤销'}
      busy={busy} danger={dialog.mode === 'revoke'} onClose={() => setDialog(null)} onConfirm={apply}>
      {dialog.mode === 'restrict' && dialog.connection.permissions.map(key => <label key={key}>
        <input type="checkbox" checked={selection.includes(key)} onChange={event => {
          setSelection(event.currentTarget.checked ? [...selection, key] : selection.filter(item => item !== key))
        }} />
        {permissions[key] ?? key}
      </label>)}
    </ConfirmDialog>}
  </>
}
