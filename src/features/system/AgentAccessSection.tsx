import { useCallback, useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api, jsonBody } from '../../app/api'
import { copyToClipboard } from '../../app/clipboard'
import { Button } from '../../ui/Button'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { DetailList } from '../../ui/DetailList'
import { Dialog } from '../../ui/Dialog'
import { RowActions } from '../../ui/RowActions'
import { Section } from '../../ui/Section'
import { Switch } from '../../ui/Switch'

const path = '/api/admin/system/agent'
const labels = { active: '有效', paused: '已暂停', revoked: '已撤销', expired: '已过期' }
const permissions: Record<string, string> = { 'users.read': '读取用户', 'users.purge': '永久删除用户', 'user_plans.assign': '分配套餐' }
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
type Approval = { id: string; userId: string; username: string; client: string; expiresAt: number; approvedAt: number | null }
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
  const [state, setState] = useState<State | null>(null)
  const [approval, setApproval] = useState<Approval | null>(null)
  const [dialog, setDialog] = useState<{ connection: Connection; mode: Mode } | null>(null)
  const [selection, setSelection] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const approvalId = query.get('approval')
  const refresh = useCallback(async () => setState(await api<State>(path)), [])

  useEffect(() => {
    void refresh().catch(() => setNotice('无法加载 Agent 接入设置'))
  }, [refresh])

  useEffect(() => {
    if (!approvalId) return
    const controller = new AbortController()
    void api<Approval>(`${path}/approvals/${encodeURIComponent(approvalId)}`, { signal: controller.signal })
      .then(setApproval)
      .catch(() => { if (!controller.signal.aborted) setNotice('无法加载审批') })
    return () => controller.abort()
  }, [approvalId])

  async function mutate(operation: () => Promise<unknown>) {
    setBusy(true)
    setNotice('')
    try {
      await operation()
      await refresh()
      setDialog(null)
    } catch (error) {
      setNotice(error instanceof Error ? error.message.replace(/[。.]$/, '') : '操作失败')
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
      <Link to="/system/agent">返回连接列表</Link>
      <DetailList items={connectionDetails(detail)} />
      <RowActions actions={actions(detail).slice(1)} />
    </Section> : <>
      <Section title="Agent 接入">
        <Switch label="启用 Agent 接入" checked={state?.enabled ?? false} disabled={busy || !state}
          onChange={enabled => void mutate(() => api(path, { method: 'PUT', body: jsonBody({ enabled }) }))} />
        <p>服务地址 <code>{state?.address ?? '等待配置'}</code></p>
        <Button type="button" disabled={!state?.address} onClick={() => {
          if (state?.address) void copyToClipboard(state.address).then(() => setNotice('地址已复制'), () => setNotice('无法复制地址'))
        }}>复制地址</Button>
      </Section>
      <Section title="连接">
        {state?.connections.length ? <ul className="resource-card-list">
          {state.connections.map(connection => <li className="resource-card" key={connection.id}>
            <strong>{connection.client}</strong>
            <DetailList items={connectionDetails(connection)} variant="summary" />
            <RowActions label={`${connection.client} 更多操作`} actions={actions(connection)} />
          </li>)}
        </ul> : <p>{state ? '暂无连接' : '正在加载连接'}</p>}
      </Section>
    </>}
    {activeApproval && <Section title="永久删除审批">
      <p>{activeApproval.client} 请求永久删除回收站用户 {activeApproval.username}（{activeApproval.userId}）</p>
      <p>审批截止时间 {new Date(activeApproval.expiresAt).toLocaleString()}</p>
      {activeApproval.approvedAt ? <p>已确认，等待客户端提交</p> :
        <Button type="button" disabled={busy || activeApproval.expiresAt <= Date.now()} onClick={() => void mutate(async () => {
          await api(`${path}/approvals/${encodeURIComponent(activeApproval.id)}`, { method: 'POST' })
          setApproval({ ...activeApproval, approvedAt: Date.now() })
        })}>确认永久删除</Button>}
    </Section>}
    {notice && <p role="status">{notice}</p>}
    {dialog?.mode === 'details' && <Dialog open placement="end" title={dialog.connection.client} onClose={() => setDialog(null)}>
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
