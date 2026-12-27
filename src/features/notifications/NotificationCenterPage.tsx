import { useEffect, useMemo, useRef, useState } from 'react'
import { Settings } from 'lucide-react'
import { Navigate, useNavigate, useParams } from 'react-router-dom'
import { errorMessage as failure, api, jsonBody } from '../../app/api'
import { Button } from '../../ui/Button'
import { DataTable } from '../../ui/DataTable'
import { Dialog } from '../../ui/Dialog'
import { ErrorState } from '../../ui/ErrorState'
import { FormField, FormGroup } from '../../ui/FormField'
import { Input, FormSelect, Textarea } from '../../ui/Controls'
import { Switch } from '../../ui/Switch'
import { LoadingState } from '../../ui/LoadingState'
import { SettingsTabs } from '../../ui/SectionTabs'
import { Section } from '../../ui/Section'
import { HintTip } from '../../ui/HintTip'
import { PageContainer } from '../../ui/PageContainer'
import { PageHeader } from '../../ui/PageHeader'
import { StatusMessage } from '../../ui/StatusMessage'
import { useToast } from '../../ui/Toast'

const root = '/api/admin/notifications'
const policyPriorityLabels: Record<string, string> = {
  required: '必达', optional: '普通', disabled: '停用',
}
const deliveryStatusLabels: Record<string, string> = {
  queued: '排队中', processing: '投递中', sent: '已送达', retry_wait: '等待重试',
  failed: '失败', skipped: '已跳过', cancelled: '已取消',
}

type EventRow = {
  id: string
  category: string
  title: string
  audience: string
  kind: string
  variables: string[]
  supportedChannels: string[]
  policies: Array<{ channelId: string; priority: string; source: string }>
}
type ChannelRow = {
  id: string
  title: string
  enabled: boolean
  capabilities: Record<string, unknown>
  config: Record<string, unknown>
  registered: boolean
  configured: boolean
  configProblems: string[]
}
type TemplateRow = {
  id: string
  channel_id: string
  locale: string
  version: number
  subject: string | null
  body: string
  updated_at: string
}
type DeliveryRow = {
  id: string
  channel_id: string
  status: string
  attempts: number
  max_attempts: number
  error: string | null
  created_at: number
  recipient_id: string
  event_key: string
}


function useApiData<T>(path: string) {
  const [result, setResult] = useState<{ path: string; data: T }>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    setError('')
    void api<T>(path, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setResult({ path, data })
    }).catch(cause => {
      if (!controller.signal.aborted) setError(failure(cause, '加载失败'))
    })
    return () => controller.abort()
  }, [path, attempt])
  return { data: result?.data, dataPath: result?.path, error, reload: () => setAttempt(value => value + 1) }
}

function PoliciesTab() {
  const { data, error, reload } = useApiData<{ events: EventRow[] }>(`${root}/events`)
  const [saving, setSaving] = useState('')
  const toast = useToast()
  // Transactional events (verification codes, password resets) are fixed
  // must-deliver and not configurable by anyone, so they never appear in the
  // policy matrix. Only business events are listed here.
  const events = useMemo(
    () => (data?.events ?? []).filter(event => event.kind !== 'transactional'),
    [data])
  // In-app is always on; the matrix covers external channels only.
  const channels = useMemo(() => (events[0]?.policies.map(p => p.channelId) ?? []).filter(id => id !== 'inapp'), [events])

  const setPriority = async (eventId: string, channelId: string, priority: string) => {
    setSaving(`${eventId}:${channelId}`)
    try {
      await api(`${root}/policies`, { method: 'PATCH', body: jsonBody({ eventId, channelId, priority }) })
      toast.notify('通知策略已更新')
      reload()
    } catch (cause) {
      toast.notifyError(failure(cause, '更新通知策略失败'))
    } finally {
      setSaving('')
    }
  }

  return <Section title="通知策略矩阵"
    actions={<HintTip text="站内默认开启；必达始终投递，普通由用户开启，停用取消待投递" />}>
    {error ? <ErrorState message={error} onRetry={reload} /> : null}
    {!data && !error ? <LoadingState label="正在加载策略矩阵" /> : null}
    {data ? (
      <DataTable
        rows={events}
        rowKey={event => event.id}
        empty="暂无通知事件"
        flat
        columns={[
          { key: 'title', header: '事件', render: event => <strong>{event.title}</strong> },
          ...channels.map(channelId => ({
            key: channelId,
            header: channelLabel(channelId),
            render: (event: EventRow) => {
              const policy = event.policies.find(p => p.channelId === channelId)
              const applies = event.supportedChannels.includes(channelId)
              if (!applies) return <span className="sp-hint-row">—</span>
              return <FormSelect
                aria-label={`${event.title} ${channelLabel(channelId)} 优先级`}
                value={policy?.priority ?? 'optional'}
                disabled={saving === `${event.id}:${channelId}`}
                onChange={e => { void setPriority(event.id, channelId, e.currentTarget.value) }}
              >
                {Object.entries(policyPriorityLabels).map(([priority, label]) =>
                  <option key={priority} value={priority}>{label}</option>)}
              </FormSelect>
            },
          })),
        ]}
      />
    ) : null}
  </Section>
}

function channelLabel(channelId: string) {
  return channelId === 'inapp' ? '站内' : channelId === 'email' ? '邮件' : channelId === 'telegram' ? 'Telegram' : channelId
}

function TelegramChannelForm({ channel, onSaved }: { channel: ChannelRow; onSaved: () => void }) {
  const [draft, setDraft] = useState({
    botUsername: String(channel.config.botUsername ?? ''),
  })
  const [saving, setSaving] = useState(false)
  const [registering, setRegistering] = useState(false)
  const toast = useToast()

  const save = async () => {
    setSaving(true)
    try {
      await api(`${root}/channels/telegram`, {
        method: 'PATCH',
        body: jsonBody({
          config: {
            // Secret reference names are code defaults, not admin settings;
            // preserve any stored values while saving the bot username.
            botTokenRef: String(channel.config.botTokenRef ?? 'TELEGRAM_BOT_TOKEN'),
            webhookSecretRef: String(channel.config.webhookSecretRef ?? 'TELEGRAM_WEBHOOK_SECRET'),
            ...(draft.botUsername.trim() ? { botUsername: draft.botUsername.trim().replace(/^@/, '') } : {}),
          },
        }),
      })
      toast.notify('Telegram 配置已保存')
      onSaved()
    } catch (cause) {
      toast.notifyError(failure(cause, '保存 Telegram 配置失败'))
    } finally {
      setSaving(false)
    }
  }

  const register = async () => {
    setRegistering(true)
    try {
      const result = await api<{ ok: boolean; detail: string | null }>(`${root}/telegram/webhook`, { method: 'POST', body: jsonBody({}) })
      if (result.ok) toast.notify('Webhook 已向 Telegram 注册')
      else toast.notifyError(result.detail ?? 'Webhook 注册失败')
    } catch (cause) {
      toast.notifyError(failure(cause, 'Webhook 注册失败'))
    } finally {
      setRegistering(false)
    }
  }

  return <>
    <FormField label="Bot 用户名（可选）" hintTip="用于生成绑定链接" htmlFor="tg-bot-username">
      <Input id="tg-bot-username" value={draft.botUsername} placeholder="your_site_bot" disabled={saving}
        onChange={e => setDraft(current => ({ ...current, botUsername: e.currentTarget.value }))} />
    </FormField>
    <div className="sys-test-row">
      <Button variant="primary" loading={saving} onClick={() => { void save() }}>保存配置</Button>
      <Button variant="secondary" loading={registering}
        disabled={!channel.enabled}
        onClick={() => { void register() }}>
        注册 Webhook
      </Button>
    </div>
    {!channel.enabled ? <StatusMessage tone="warning">启用渠道并完成配置后，才能注册 Webhook</StatusMessage> : null}
  </>
}

function ChannelsTab() {
  const { data, error, reload } = useApiData<{ channels: ChannelRow[] }>(`${root}/channels`)
  const [testTo, setTestTo] = useState<Record<string, string>>({})
  const [testing, setTesting] = useState('')
  // Optimistic enable toggles: the switch reflects the click immediately and
  // reverts only when the server refuses the change.
  const [enabledDrafts, setEnabledDrafts] = useState<Record<string, boolean>>({})
  const toast = useToast()

  const update = async (id: string, body: Record<string, unknown>) => {
    if (body.enabled !== undefined) setEnabledDrafts(current => ({ ...current, [id]: body.enabled as boolean }))
    try {
      await api(`${root}/channels/${id}`, { method: 'PATCH', body: jsonBody(body) })
      toast.notify('通知渠道已更新')
    } catch (cause) {
      if (body.enabled !== undefined) {
        setEnabledDrafts(current => {
          const next = { ...current }
          delete next[id]
          return next
        })
      }
      toast.notifyError(failure(cause, '更新通知渠道失败'))
    }
  }
  const test = async (id: string) => {
    setTesting(id)
    try {
      const result = await api<{ ok: boolean }>(`${root}/channels/${id}/test`, {
        method: 'POST', body: jsonBody({ address: testTo[id] ?? '' }),
      })
      if (result.ok) toast.notify('测试消息已发送')
      else toast.notifyError('测试发送失败，请检查渠道配置')
    } catch (cause) {
      toast.notifyError(failure(cause, '发送测试消息失败'))
    } finally {
      setTesting('')
    }
  }

  return <>
    {error ? <ErrorState message={error} onRetry={reload} /> : null}
    {!data && !error ? <LoadingState label="正在加载通知渠道" /> : null}
    {data?.channels.filter(channel => channel.id !== 'inapp').map(channel => (
      <Section key={channel.id} title={channel.title}
        actions={channel.id === data.channels[0]?.id
          ? <HintTip text="新渠道默认关闭；启用后事件才会向该渠道投递。邮件渠道复用「系统设置 → 邮件设置」的 SMTP / Resend 配置" /> : undefined}>
        <FormField label="启用渠道">
          <Switch ariaLabel={`启用${channel.title}渠道`} checked={channel.id in enabledDrafts ? enabledDrafts[channel.id] : channel.enabled}
            onChange={checked => { void update(channel.id, { enabled: checked }) }} />
        </FormField>
        {channel.configProblems.length ? <StatusMessage tone="warning">{channel.configProblems.join('；')}</StatusMessage> : null}
        {channel.id === 'telegram' ? <TelegramChannelForm channel={channel} onSaved={reload} /> : null}
        {channel.capabilities.test ? (
          <div className="sys-test-row">
            <FormField label={channel.id === 'telegram' ? '测试聊天 ID' : '测试收件地址'} htmlFor={`channel-test-${channel.id}`}>
              <Input id={`channel-test-${channel.id}`} type={channel.id === 'telegram' ? 'text' : 'email'}
                placeholder={channel.id === 'telegram' ? '123456789' : 'you@example.com'}
                value={testTo[channel.id] ?? ''} disabled={testing === channel.id}
                onChange={e => setTestTo(current => ({ ...current, [channel.id]: e.currentTarget.value }))} />
            </FormField>
            <Button variant="secondary" disabled={!(channel.id in enabledDrafts ? enabledDrafts[channel.id] : channel.enabled) || testing === channel.id || (testTo[channel.id] ?? '').trim() === ''}
              onClick={() => { void test(channel.id) }}>
              {testing === channel.id ? '发送中' : '发送测试'}
            </Button>
          </div>
        ) : null}
      </Section>
    ))}
  </>
}

function TemplatesTab() {
  const { data: eventsData, error: eventsError, reload: reloadEvents } = useApiData<{ events: EventRow[] }>(`${root}/events`)
  const [eventId, setEventId] = useState('')
  const [slot, setSlot] = useState<{ channelId: string; locale: string }>({ channelId: '*', locale: 'zh-CN' })
  const [draft, setDraft] = useState<{ subject: string; body: string } | null>(null)
  const [status, setStatus] = useState('')
  const [saveError, setSaveError] = useState('')
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<{ ok: boolean; errors: string[]; rendered: { subject: string | null; text: string } | null } | null>(null)
  const toast = useToast()
  const events = eventsData?.events ?? []
  const selected = events.find(event => event.id === eventId)
  const templatesPath = eventId ? `${root}/templates/${encodeURIComponent(eventId)}` : ''
  const { data: templateResult, dataPath, error: templatesError, reload: reloadTemplates } =
    useApiData<{ templates: TemplateRow[] }>(templatesPath)
  // The previous event's data cannot populate or submit the newly selected event's editor.
  const templatesData = dataPath === templatesPath ? templateResult : undefined

  useEffect(() => {
    if (!eventId && events.length) setEventId(events[0].id)
  }, [events, eventId])

  const slotRows = (templatesData?.templates ?? [])
    .filter(t => t.locale === slot.locale)
    .filter((t, index, all) => all.findIndex(x => x.channel_id === t.channel_id) === index)
  const current = useMemo(() => {
    const rows = (templatesData?.templates ?? []).filter(t => t.channel_id === slot.channelId && t.locale === slot.locale)
    return rows.sort((a, b) => b.version - a.version)[0] ?? null
  }, [templatesData, slot])
  useEffect(() => {
    setDraft(current ? { subject: current.subject ?? '', body: current.body } : null)
    setPreview(null)
    setStatus('')
    setSaveError('')
  }, [current])

  const save = async () => {
    if (!draft || !selected || !templatesData) return
    setBusy(true)
    setSaveError('')
    try {
      await api(`${root}/templates/${encodeURIComponent(selected.id)}`, {
        method: 'PATCH',
        body: jsonBody({
          channelId: slot.channelId === '*' ? undefined : slot.channelId,
          locale: slot.locale,
          subject: slot.channelId === 'email' ? (draft.subject || null) : undefined,
          body: draft.body,
        }),
      })
      toast.notify('模板已保存为新版本')
      setStatus('模板已保存为新版本；已排队的投递仍使用保存前固定的版本')
      reloadTemplates()
    } catch (cause) {
      setSaveError(failure(cause, '保存模板失败'))
    } finally {
      setBusy(false)
    }
  }
  const runPreview = async () => {
    if (!draft || !selected || !templatesData) return
    setBusy(true)
    try {
      const result = await api<{ ok: boolean; errors: string[]; rendered: { subject: string | null; text: string } | null }>(
        `${root}/templates/${encodeURIComponent(selected.id)}/preview`, {
          method: 'POST',
          body: jsonBody({
            channelId: slot.channelId === '*' ? undefined : slot.channelId,
            locale: slot.locale,
            subject: slot.channelId === 'email' ? (draft.subject || null) : undefined,
            body: draft.body,
          }),
        })
      setPreview(result)
    } catch (cause) {
      setSaveError(failure(cause, '预览失败'))
    } finally {
      setBusy(false)
    }
  }
  const reset = async () => {
    if (!selected) return
    setBusy(true)
    try {
      await api(`${root}/templates/${encodeURIComponent(selected.id)}/reset`, {
        method: 'POST',
        body: jsonBody({ channelId: slot.channelId, locale: slot.locale }),
      })
      toast.notify('模板已恢复为初始版本')
      reloadTemplates()
    } catch (cause) {
      toast.notifyError(failure(cause, '重置模板失败'))
    } finally {
      setBusy(false)
    }
  }

  return <>
    <Section title="通知模板" actions={<>
      <HintTip text="每个事件一份主模板，可选渠道覆盖与语言版本。解析顺序：目标语言渠道覆盖 → 目标语言主模板 → 默认语言模板；未知变量与非法链接会被拒绝；已排队的投递使用固定版本" />
      {selected && templatesData && draft ? <Button variant="primary" loading={busy} onClick={() => { void save() }}>保存新版本</Button> : null}
    </>}>
      {eventsError ? <ErrorState message={eventsError} onRetry={reloadEvents} /> : null}
      <FormGroup id="template-target" title="选择事件与版本槽">
        <FormField label="事件" htmlFor="template-event">
          <FormSelect id="template-event" value={eventId} onChange={e => setEventId(e.currentTarget.value)}>
            {events.map(event => <option key={event.id} value={event.id}>{event.title}</option>)}
          </FormSelect>
        </FormField>
        <FormField label="渠道" htmlFor="template-channel">
          <FormSelect id="template-channel" value={slot.channelId}
            onChange={e => setSlot(current => ({ ...current, channelId: e.currentTarget.value }))}>
            <option value="*">主模板（全部渠道）</option>
            {(selected?.supportedChannels ?? []).map(channelId =>
              <option key={channelId} value={channelId}>渠道覆盖：{channelLabel(channelId)}</option>)}
          </FormSelect>
        </FormField>
        <FormField label="语言" htmlFor="template-locale">
          <FormSelect id="template-locale" value={slot.locale}
            onChange={e => setSlot(current => ({ ...current, locale: e.currentTarget.value }))}>
            <option value="zh-CN">简体中文（zh-CN）</option>
            <option value="en-US">English（en-US）</option>
          </FormSelect>
        </FormField>
      </FormGroup>
      {selected ? <p className="sys-hint">可用变量：{selected.variables.map(v => `{{${v}}}`).join('、')}</p> : null}
      {templatesError ? <ErrorState message={templatesError} onRetry={reloadTemplates} /> : null}
      {!templatesData && !templatesError ? <LoadingState label="正在加载模板" /> : null}
      {templatesData && draft ? (
        <form className="sys-form" onSubmit={e => { e.preventDefault(); void save() }}>
          {slot.channelId === 'email' ? (
            <FormField label="主题" htmlFor="template-subject">
              <Input id="template-subject" value={draft.subject} maxLength={200} disabled={busy}
                onChange={e => { const subject = e.currentTarget.value; setDraft(current => current ? { ...current, subject } : current) }} />
            </FormField>
          ) : null}
          <FormField label="正文（受限 Markdown：粗体、斜体、行内代码、https 链接）" htmlFor="template-body">
            <Textarea id="template-body" value={draft.body} rows={6} maxLength={8000} disabled={busy}
              onChange={e => { const body = e.currentTarget.value; setDraft(current => current ? { ...current, body } : current) }} />
          </FormField>
          <div className="sys-test-row">
            <Button variant="secondary" disabled={busy} onClick={() => { void runPreview() }}>预览</Button>
            <Button variant="secondary" disabled={busy} onClick={() => { void reset() }}>恢复初始版本</Button>
          </div>
          {saveError ? <StatusMessage tone="error">{saveError}</StatusMessage> : null}
          {status ? <StatusMessage tone="success">{status}</StatusMessage> : null}
          {preview ? (preview.ok
            ? <div className="sys-hint">预览：{preview.rendered?.subject ? `${preview.rendered.subject} — ` : ''}{preview.rendered?.text}</div>
            : <StatusMessage tone="error">{`校验未通过：${preview.errors.join('；')}`}</StatusMessage>) : null}
        </form>
      ) : templatesData ? (
        <div className="sys-test-row">
          <Button variant="primary" disabled={busy || !selected} onClick={() => setDraft({ subject: '', body: '' })}>在此槽位新建模板</Button>
        </div>
      ) : null}
    </Section>
    {templatesData ? <Section title="版本记录">
      <DataTable
        rows={templatesData.templates}
        rowKey={t => t.id}
        empty="暂无模板版本"
        flat
        columns={[
          { key: 'channel', header: '渠道', render: t => t.channel_id === '*' ? '主模板' : channelLabel(t.channel_id) },
          { key: 'locale', header: '语言', render: t => t.locale },
          { key: 'version', header: '版本', render: t => t.version },
          { key: 'subject', header: '主题', render: t => t.subject ?? '—' },
          { key: 'body', header: '正文', render: t => <span title={t.body}>{t.body.slice(0, 60)}</span> },
        ]}
        toolbar={<div className="sys-hint">当前槽位：{slotRows.length ? `主模板/覆盖各槽位以最新版本生效` : ''}</div>}
      />
    </Section> : null}
  </>
}

function DeliveriesTab() {
  const [page, setPage] = useState(1)
  const [status, setStatus] = useState('')
  const [channelId, setChannelId] = useState('')
  const query = new URLSearchParams({ page: String(page), pageSize: '20' })
  if (status) query.set('status', status)
  if (channelId) query.set('channelId', channelId)
  const { data, error, reload } = useApiData<{ items: DeliveryRow[]; total: number; page: number; pageSize: number }>(
    `${root}/deliveries?${query}`)
  const [retrying, setRetrying] = useState('')
  const toast = useToast()

  const retry = async (id: string) => {
    setRetrying(id)
    try {
      await api(`${root}/deliveries/${id}/retry`, { method: 'POST', body: jsonBody({}) })
      toast.notify('已重新排队')
      reload()
    } catch (cause) {
      toast.notifyError(failure(cause, '重新排队失败'))
    } finally {
      setRetrying('')
    }
  }

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1
  return <Section title="投递记录" actions={<Button variant="secondary" onClick={reload}>刷新</Button>}>
    {error ? <ErrorState message={error} onRetry={reload} /> : null}
    {!data && !error ? <LoadingState label="正在加载投递记录" /> : null}
    {data ? (
      <DataTable
        rows={data.items}
        rowKey={row => row.id}
        empty="暂无投递记录"
        flat
        columns={[
          { key: 'event', header: '事件', render: row => row.event_key },
          { key: 'channel', header: '渠道', render: row => channelLabel(row.channel_id) },
          { key: 'status', header: '状态', render: row => deliveryStatusLabels[row.status] ?? row.status },
          { key: 'attempts', header: '尝试', render: row => `${row.attempts}/${row.max_attempts}` },
          { key: 'recipient', header: '接收人', render: row => row.recipient_id },
          { key: 'error', header: '错误', render: row => row.error ?? '—' },
        ]}
        rowActions={row => row.status === 'failed' || row.status === 'cancelled' || row.status === 'retry_wait' ? (
          <Button variant="secondary" loading={retrying === row.id} onClick={() => { void retry(row.id) }}>重试</Button>
        ) : null}
        toolbar={<div className="sys-test-row">
          <FormField label="状态" htmlFor="delivery-status">
            <FormSelect id="delivery-status" value={status} onChange={e => { setStatus(e.currentTarget.value); setPage(1) }}>
              <option value="">全部</option>
              {Object.entries(deliveryStatusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </FormSelect>
          </FormField>
          <FormField label="渠道" htmlFor="delivery-channel">
            <FormSelect id="delivery-channel" value={channelId} onChange={e => { setChannelId(e.currentTarget.value); setPage(1) }}>
              <option value="">全部</option>
              <option value="inapp">站内</option>
              <option value="email">邮件</option>
              <option value="telegram">Telegram</option>
            </FormSelect>
          </FormField>
        </div>}
        pagination={{
          page: data.page,
          pageCount: totalPages,
          onPageChange: next => setPage(next),
        }}
        summary={`共 ${data.total} 条`}
      />
    ) : null}
  </Section>
}

const deliveriesPath = '/notifications/deliveries'
const settingsTabs = [
  { to: '/notifications/policies', label: '策略' },
  { to: '/notifications/channels', label: '渠道' },
  { to: '/notifications/templates', label: '模板' },
]

export function NotificationCenterPage() {
  const { tab } = useParams()
  const navigate = useNavigate()
  const settingsButton = useRef<HTMLButtonElement>(null)
  const settingsOpen = settingsTabs.some(item => item.to === `/notifications/${tab}`)
  if (tab && tab !== 'deliveries' && !settingsOpen) return <Navigate replace to={deliveriesPath} />

  return (
    <PageContainer width="list" className="system-settings-page">
      <PageHeader title="通知中心" trailing={
        <Button ref={settingsButton} size="page" aria-haspopup="dialog" aria-expanded={settingsOpen}
          onClick={() => { void navigate(settingsTabs[0].to, { replace: true }) }}>
          <Settings size={16} aria-hidden="true" />通知设置
        </Button>
      } />
      <DeliveriesTab />
      <Dialog title="通知设置" open={settingsOpen} appearance="content" placement="end"
        className="notification-settings-panel system-settings-page" returnFocusRef={settingsButton} readReturnFocusOnClose
        onClose={() => { void navigate(deliveriesPath, { replace: true }) }}>
        {settingsOpen && <>
          <SettingsTabs label="通知设置分区" tabs={settingsTabs} replace />
          <div className="content-stack" key={tab}>
            {tab === 'policies' && <PoliciesTab />}
            {tab === 'channels' && <ChannelsTab />}
            {tab === 'templates' && <TemplatesTab />}
          </div>
        </>}
      </Dialog>
    </PageContainer>
  )
}
