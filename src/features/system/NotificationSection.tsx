import { DetailList } from '../../ui/DetailList'
import { Dialog } from '../../ui/Dialog'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { api, jsonBody } from '../../app/api'
import { Checkbox, Input, FormSelect } from '../../ui/Controls'
import { DataTable } from '../../ui/DataTable'
import { ErrorState } from '../../ui/ErrorState'
import { LoadingState } from '../../ui/LoadingState'
import { StatusMessage } from '../../ui/StatusMessage'
import { Section } from '../../ui/Section'
import { FormRow } from '../../ui/FormField'
import { useToast } from '../../ui/Toast'
import {
  isNotificationEvent, liveNotificationEvents, renderNotification, type NotificationEventKey,
  type NotificationRule, type notificationEvents,
} from '../../../shared/notification-events'

const root = '/api/admin/system/notifications'
type Connection = { id: string; name: string; secret_ref: string; version: number; verified: boolean }
type Target = {
  id: string; name: string; address: string; connection_id: string; enabled: number
  verified_at: number | null; verified_connection_version: number | null
  rule_count: number; last_status: string | null
}
type Data = {
  enabled: boolean
  connections: Connection[]
  targets: Target[]
  rules: Array<Omit<NotificationRule, 'enabled'> & { enabled: number; target_id: string; event_key: string }>
  deliveries: Array<{ id: number; target_id: string; event_key: string; status: string; created_at: number; delivered_at: number | null; attempts: number }>
  events: typeof notificationEvents
}
type SaveFailure = { path: string; message: string }
type Mutate = (path: string, method: string, body?: unknown) => Promise<{ id?: string } | null>
const labels: Record<string, string> = {
  pending: '待投递', sending: '投递中', sent: '已送达', failed: '失败', cancelled: '已取消',
}

function ConnectionForm({ connection, mutate, busy, failure }: { connection?: Connection; mutate: Mutate; busy: boolean; failure?: SaveFailure }) {
  const [name, setName] = useState(connection?.name ?? '')
  const [secret, setSecret] = useState(connection?.secret_ref ?? '')
  const secretChanged = secret !== connection?.secret_ref
  const path = '/connections' + (connection ? '/' + connection.id : '')
  async function save(event: FormEvent) {
    event.preventDefault()
    if (await mutate(path, connection ? 'PUT' : 'POST', { name, secret_ref: secret }) && !connection) {
      setName('')
      setSecret('')
    }
  }
  return <form className="sys-form" onSubmit={save}>
    <fieldset disabled={busy} className="sys-grid">
      <FormRow label="连接名称">{control => <Input {...control} required maxLength={100} value={name} onChange={e => setName(e.target.value)} />}</FormRow>
      <FormRow label="Worker Secret 名称">{control => <Input {...control} required pattern="TELEGRAM_BOT_[A-Z0-9_]{1,64}" placeholder="TELEGRAM_BOT_PRIMARY"
        value={secret} onChange={e => setSecret(e.target.value)} />}</FormRow>
      <div className="sys-test-row">
        <button className="button" type="submit">{connection ? '保存连接' : '添加连接'}</button>
        {connection && <button className="button" type="button" disabled={secretChanged} onClick={() => void mutate(path + '/verify', 'POST')}>验证 Bot</button>}
        {connection && <span>{!secretChanged && connection.verified ? '已验证' : '待验证'}</span>}
      </div>
    </fieldset>
    {failure && [path, path + '/verify', path + '/test'].includes(failure.path) && <StatusMessage tone="error">{failure.message}</StatusMessage>}
  </form>
}

function TargetForm({ target, connections, mutate, busy, failure, onCreated }: {
  target?: Target; connections: Connection[]; mutate: Mutate; busy: boolean; failure?: SaveFailure; onCreated: (id: string) => void
}) {
  const [name, setName] = useState(target?.name ?? '')
  const [address, setAddress] = useState(target?.address ?? '')
  const [connectionId, setConnectionId] = useState(target?.connection_id ?? connections[0]?.id ?? '')
  const [enabled, setEnabled] = useState(Boolean(target?.enabled))
  const connection = connections.find(row => row.id === target?.connection_id)
  const verified = Boolean(connection?.verified && target?.verified_at && connection.version === target.verified_connection_version)
  const dirty = address !== target?.address || connectionId !== target?.connection_id
  const path = '/targets' + (target ? '/' + target.id : '')
  async function save(event: FormEvent) {
    event.preventDefault()
    const result = await mutate(path, target ? 'PUT' : 'POST', { name, address, connection_id: connectionId, enabled })
    if (result?.id) onCreated(result.id)
  }
  return <form className="sys-form" onSubmit={save}>
    <fieldset disabled={busy} className="sys-grid">
      <FormRow label="目标名称">{control => <Input {...control} required maxLength={100} value={name} onChange={e => setName(e.target.value)} />}</FormRow>
      <FormRow label="Telegram 聊天 ID">{control => <Input {...control} required pattern="-?[1-9][0-9]{0,15}" value={address} onChange={e => setAddress(e.target.value)} />}</FormRow>
      <FormRow label="渠道连接">{control => <FormSelect {...control} required value={connectionId} onChange={e => setConnectionId(e.target.value)}>
        <option value="">请选择</option>
        {connections.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
      </FormSelect>}</FormRow>
      {target && <FormRow label="启用目标">{control => <Checkbox {...control} checked={enabled} onChange={e => setEnabled(e.target.checked)} />}</FormRow>}
      <div className="sys-test-row">
        <button className="button" type="submit">{target ? '保存目标' : '添加目标'}</button>
        {target && <button className="button" type="button" disabled={dirty || !connection?.verified}
          onClick={() => void mutate(path + '/verify', 'POST')}>验证目标</button>}
        {target && <button className="button" type="button" disabled={dirty || !verified}
          onClick={() => void mutate(path + '/test', 'POST')}>发送测试</button>}
        {target && <span>{!dirty && verified ? '已验证' : '待验证'}</span>}
      </div>
    </fieldset>
    {failure && [path, path + '/verify', path + '/test'].includes(failure.path) && <StatusMessage tone="error">{failure.message}</StatusMessage>}
  </form>
}

function RuleForm({ eventKey, target, data, busy, mutate, failure }: {
  eventKey: NotificationEventKey; target: Target; data: Data; busy: boolean; mutate: Mutate; failure?: SaveFailure
}) {
  const event = data.events[eventKey]
  const existing = data.rules.find(row => row.target_id === target.id && row.event_key === eventKey)
  const [rule, setRule] = useState<NotificationRule>(existing ? {
    enabled: Boolean(existing.enabled), outcome: existing.outcome, mode: existing.mode,
    interval_minutes: existing.interval_minutes, time_zone: existing.time_zone, template: existing.template,
  } : { enabled: false, outcome: 'any', mode: 'immediate', interval_minutes: 0, time_zone: 'UTC', template: null })
  const live = liveNotificationEvents.some(key => key === eventKey)
  let preview = ''
  try { preview = renderNotification(eventKey, rule.template, event.example, rule.time_zone) } catch { /* Invalid draft time zone. */ }
  const path = '/targets/' + target.id + '/rules/' + eventKey
  function save(e: FormEvent) {
    e.preventDefault()
    void mutate(path, 'PUT', rule)
  }
  return <details>
    <summary>{event.label} · {eventKey}{live ? '' : ' · 仅登记'}{existing?.enabled ? ' · 已启用' : ''}</summary>
    <form className="sys-form" onSubmit={save}>
      <fieldset disabled={busy} className="sys-grid">
        <FormRow label="启用事件">{control => <Checkbox {...control} checked={rule.enabled} onChange={e => setRule({ ...rule, enabled: e.target.checked })} />}</FormRow>
        <FormRow label="结果筛选">{control => <FormSelect {...control} value={rule.outcome} onChange={e => setRule({ ...rule, outcome: e.target.value })}>
          <option value="any">全部</option>{event.outcomes.map(outcome => <option key={outcome}>{outcome}</option>)}
        </FormSelect>}</FormRow>
        <FormRow label="发送方式">{control => <FormSelect {...control} value={rule.mode} onChange={e => setRule({ ...rule, mode: e.target.value as NotificationRule['mode'] })}>
          <option value="immediate">即时发送</option><option value="cooldown">冷却（待支持）</option><option value="digest">摘要（待支持）</option>
        </FormSelect>}</FormRow>
        {rule.mode !== 'immediate' && <FormRow label={rule.mode === 'digest' ? '摘要周期（分钟）' : '冷却间隔（分钟）'}>
          {control => <Input {...control} type="number" required min={1} max={10080} value={rule.interval_minutes}
            onChange={e => setRule({ ...rule, interval_minutes: e.target.valueAsNumber })} />}</FormRow>}
        <FormRow label="显示时区">{control => <Input {...control} required value={rule.time_zone} onChange={e => setRule({ ...rule, time_zone: e.target.value })} />}</FormRow>
        <FormRow label="消息模板">{control => <textarea {...control} className="input" maxLength={2000} value={rule.template ?? ''} placeholder={event.templates.telegram}
          onChange={e => setRule({ ...rule, template: e.target.value || null })} />}</FormRow>
        <p className="sys-hint">可用字段 {Object.keys(event.example).map(field => '{{' + field + '}}').join('、')}</p>
        <p className="notification-preview">预览　{preview}</p>
        <button className="button" type="submit">保存规则</button>
      </fieldset>
      {failure?.path === path && <StatusMessage tone="error">{failure.message}</StatusMessage>}
    </form>
  </details>
}

export function NotificationSection() {
  const [data, setData] = useState<Data | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<SaveFailure>()
  const [deliveryId, setDeliveryId] = useState<number | null>(null)
  const [targetId, setTargetId] = useState('')
  const toast = useToast()
  const load = useCallback(() => api<Data>(root, { cache: 'no-store' }).then(result => {
    setData(result)
    setError('')
  }), [])
  const reload = () => { void load().catch(() => setError('加载通知设置失败')) }
  useEffect(() => { void load().catch(() => setError('加载通知设置失败')) }, [load])
  const mutate: Mutate = async (path, method, body) => {
    if (busy) return null
    setBusy(true)
    setFailure(undefined)
    try {
      const result = await api<{ id?: string }>(root + path, { method, body: body === undefined ? undefined : jsonBody(body) })
      toast.notify(path.endsWith('/test') ? '测试消息已发送' : path.endsWith('/verify') ? '验证成功' : '已保存')
      try { await load() } catch { setError('加载通知设置失败') }
      return result
    } catch (cause) {
      setFailure({ path, message: cause instanceof Error ? cause.message : '操作失败' })
      return null
    } finally {
      setBusy(false)
    }
  }

  if (error) return <ErrorState message={error} onRetry={reload} />
  if (!data) return <LoadingState label="正在加载通知设置" />
  const target = data.targets.find(row => row.id === targetId)
  const delivery = data.deliveries.find(row => row.id === deliveryId)
  const targetName = (id: string) => data.targets.find(item => item.id === id)?.name ?? id
  const time = (value: number | null) => value === null ? '—' : new Date(value).toLocaleString('zh-CN')
  return <Section title="旧渠道通知" actions={
    <label><input type="checkbox" disabled={busy} checked={data.enabled}
      onChange={e => void mutate('/switch', 'PUT', { enabled: e.target.checked })} /> 启用正式通知</label>
  }>
    <div className="sys-body content-stack notification-settings">
      {failure?.path === '/switch' && <StatusMessage tone="error">{failure.message}</StatusMessage>}
      <h3>接收目标</h3>
      {!target && <>
        <DataTable rows={data.targets} rowKey={row => row.id} empty="暂无接收目标" flat columns={[
          { key: 'name', header: '名称', render: row => <button type="button" className="button secondary" onClick={() => setTargetId(row.id)}>{row.name}</button> },
          { key: 'channel', header: '渠道', render: () => 'Telegram' },
          { key: 'rule_count', header: '已启用规则数' },
          { key: 'last_status', header: '最近投递', render: row => row.last_status ? labels[row.last_status] : '暂无' },
          { key: 'connection_id', header: '连接状态', render: row =>
            data.connections.find(connection => connection.id === row.connection_id)?.verified ? '已验证' : '待验证' },
        ]} />
        {data.connections.length ? <TargetForm connections={data.connections} mutate={mutate} busy={busy} failure={failure} onCreated={setTargetId} />
          : <p>请先添加 Telegram 渠道连接</p>}
      </>}
      {target && <>
        <button className="button" type="button" onClick={() => setTargetId('')}>返回目标列表</button>
        <h3>{target.name}</h3>
        <TargetForm key={target.id} target={target} connections={data.connections} mutate={mutate} busy={busy} failure={failure} onCreated={setTargetId} />
        <h3>事件规则</h3>
        {Object.keys(data.events).filter(isNotificationEvent).map(key =>
          <RuleForm key={target.id + key} eventKey={key} target={target} data={data} busy={busy} mutate={mutate} failure={failure} />)}
      </>}
      <h3>渠道连接</h3>
        {data.connections.map(connection => <ConnectionForm key={connection.id} connection={connection} mutate={mutate} busy={busy} failure={failure} />)}
        <ConnectionForm mutate={mutate} busy={busy} failure={failure} />
      <h3>旧渠道投递记录</h3>
        <button className="button" type="button" onClick={reload}>刷新记录</button>
        <DataTable rows={data.deliveries} rowKey={row => row.id} empty="暂无投递记录" flat columns={[
          { key: 'target_id', header: '目标', render: row => targetName(row.target_id) },
          { key: 'event_key', header: '事件' },
          { key: 'status', header: '状态', render: row => labels[row.status] },
          { key: 'created_at', header: '创建时间', render: row => time(row.created_at) },
        ]} rowActions={row => <button className="button secondary" type="button" onClick={() => setDeliveryId(row.id)}>查看详情</button>} />
        <Dialog open={Boolean(delivery)} title="投递详情" onClose={() => setDeliveryId(null)}>
          {delivery && <DetailList items={[
            { id: 'target', label: '目标', value: targetName(delivery.target_id) },
            { id: 'event', label: '事件类型', value: isNotificationEvent(delivery.event_key) ? data.events[delivery.event_key]?.label ?? delivery.event_key : delivery.event_key },
            { id: 'status', label: '状态', value: labels[delivery.status] },
            { id: 'created', label: '创建时间', value: time(delivery.created_at) },
            { id: 'delivered', label: '送达时间', value: time(delivery.delivered_at) },
            { id: 'attempts', label: '尝试次数', value: delivery.attempts },
          ]} />}
        </Dialog>
    </div>
  </Section>
}
