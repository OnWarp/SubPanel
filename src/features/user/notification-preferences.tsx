import { HintTip } from '../../ui/HintTip'
import { useRef, useCallback, useEffect, useState } from 'react'
import { errorMessage as failure, api, jsonBody } from '../../app/api'
import { Button } from '../../ui/Button'
import { FormField } from '../../ui/FormField'
import { FormSelect } from '../../ui/Controls'
import { LoadingState } from '../../ui/LoadingState'
import { StatusMessage } from '../../ui/StatusMessage'
import { SwitchRow } from '../../ui/Switch'
import { useToast } from '../../ui/Toast'

// User notification preferences: external channel binding status on top, the
// administrator-allowed event × channel matrix below, the notification
// and language.
// Required items are locked on; optional items default off and are the
// user's own choice; disabled combinations never appear here.

const root = '/api/me/notifications'

type Binding = { channelId: string; title: string; bound: boolean; address: string | null; enabled: boolean }
type PreferenceItem = {
  eventId: string
  title: string
  channelId: string
  priority: 'required' | 'optional'
  userMode: 'opt_in' | 'opt_out' | null
  effective: string
  canEdit: boolean
}

const channelLabels: Record<string, string> = { email: '邮件', telegram: 'Telegram' }

type TelegramBinding = { configured: boolean; bound: boolean; chatId: string | null; username: string | null; boundAt: string | null }

// Telegram channel binding (P3, plan §10): the user generates a short-lived
// one-time bind link, sends it to the site Bot (/start <token>), and the
// webhook binds the chat. Unbind cancels all pending Telegram deliveries.
function TelegramBindingPanel({ binding, onChanged }: { binding: Binding; onChanged: () => void }) {
  const [detail, setDetail] = useState<TelegramBinding>()
  const [link, setLink] = useState<{ token: string; url: string | null; expiresAt: number }>()
  const [busy, setBusy] = useState('')
  const toast = useToast()

  const load = useCallback(async () => {
    try {
      setDetail(await api<TelegramBinding>(`${root}/telegram/binding`))
    } catch (cause) {
      toast.notifyError(failure(cause, '加载 Telegram 绑定状态失败'))
    }
  }, [toast])
  useEffect(() => { void load() }, [load])

  const generate = async () => {
    setBusy('bind')
    try {
      const result = await api<{ token: string; expiresAt: number; url: string | null }>(`${root}/telegram/bind-token`, {
        method: 'POST', body: jsonBody({}),
      })
      setLink(result)
      toast.notify('绑定凭证已生成，10 分钟内有效')
    } catch (cause) {
      toast.notifyError(failure(cause, '生成绑定链接失败'))
    } finally {
      setBusy('')
    }
  }

  const unbind = async () => {
    setBusy('unbind')
    try {
      const result = await api<{ ok: boolean; cancelled: number }>(`${root}/telegram/unbind`, { method: 'POST', body: jsonBody({}) })
      toast.notify(result.cancelled > 0 ? `已解绑，并取消 ${result.cancelled} 条待发送的 Telegram 通知` : 'Telegram 已解绑')
      setLink(undefined)
      await load()
      onChanged()
    } catch (cause) {
      toast.notifyError(failure(cause, '解绑失败'))
    } finally {
      setBusy('')
    }
  }

  const bound = detail?.bound ?? binding.bound
  return <div key="telegram" className="profile-hint">
    <p>
      Telegram：{bound
        ? `已绑定${detail?.username ? ` @${detail.username}` : ''}`
        : '未绑定'}
      {!binding.enabled ? '（管理员未启用该渠道）' : ''}
    </p>
    {detail?.configured === false && <StatusMessage tone="warning">Telegram 暂未开放</StatusMessage>}
    {detail?.configured && link ? (
      <p role="status">
        一次性绑定凭证
        {link.url ? <a href={link.url} target="_blank" rel="noreferrer">打开 Telegram</a> : <>请向站点 Bot 发送 <code translate="no">/start {link.token}</code></>}
        <br />有效期至 {new Date(link.expiresAt).toLocaleString()}
      </p>
    ) : null}
    <div className="sys-test-row">
      <Button variant="secondary" loading={busy === 'bind'} disabled={!detail?.configured || busy !== ''} onClick={() => { void generate() }}>生成绑定凭证</Button>
      {bound ? <Button variant="secondary" loading={busy === 'unbind'} disabled={busy !== ''} onClick={() => { void unbind() }}>解绑</Button> : null}
    </div>
  </div>
}

export function NotificationPreferences() {
  const [bindings, setBindings] = useState<Binding[]>()
  const [locale, setLocale] = useState('')
  const [localeOptions, setLocaleOptions] = useState<string[]>([])
  const [items, setItems] = useState<PreferenceItem[]>()
  // Optimistic toggles: the switch reflects the user's click immediately and
  // reconciles with the server response.
  const [drafts, setDrafts] = useState<Record<string, boolean>>({})
  const [error, setError] = useState('')
  const toast = useToast()
  const [busy, setBusy] = useState('')

  const loaded = useRef(false)
  const load = useCallback(async () => {
    setError('')
    try {
      const [bindingResponse, localeResponse, preferenceResponse] = await Promise.all([
        api<{ items: Binding[] }>(`${root}/bindings`),
        api<{ locale: string; options: string[] }>(`${root}/locale`),
        api<{ items: PreferenceItem[] }>(`${root}/preferences`),
      ])
      setBindings(bindingResponse.items)
      setLocale(localeResponse.locale)
      setLocaleOptions(localeResponse.options)
      loaded.current = true
      setItems(preferenceResponse.items)
    } catch (cause) {
      if (loaded.current) toast.notifyError(failure(cause, '加载通知偏好失败'))
      else setError(failure(cause, '加载通知偏好失败'))
    }
  }, [toast])

  useEffect(() => { void load() }, [load])

  const changePreference = async (item: PreferenceItem, on: boolean) => {
    if (!item.canEdit) return
    const key = `${item.eventId}:${item.channelId}`
    setBusy(key)
    setDrafts(current => ({ ...current, [key]: on }))
    try {
      await api(`${root}/preferences`, {
        method: 'PUT',
        body: jsonBody({ eventId: item.eventId, channelId: item.channelId, mode: on ? 'opt_in' : 'opt_out' }),
      })
      await load()
      setDrafts(current => {
        const next = { ...current }
        delete next[key]
        return next
      })
      toast.notify('偏好已保存')
    } catch (cause) {
      setDrafts(current => {
        const next = { ...current }
        delete next[key]
        return next
      })
      toast.notifyError(failure(cause, '保存通知偏好失败'))
    } finally {
      setBusy('')
    }
  }

  const changeLocale = async (next: string) => {
    setBusy('locale')
    try {
      await api(`${root}/locale`, { method: 'PUT', body: jsonBody({ locale: next }) })
      setLocale(next)
      toast.notify('语言已更新')
    } catch (cause) {
      toast.notifyError(failure(cause, '保存语言偏好失败'))
    } finally {
      setBusy('')
    }
  }

  if (error && !items) {
    return <>
      <StatusMessage tone="error">{error}</StatusMessage>
      <Button variant="secondary" onClick={() => { void load() }}>重试</Button>
    </>
  }
  if (!bindings || !items) return <LoadingState label="正在加载通知偏好" />

  return <>
    <h3>通知渠道</h3>
    {bindings.map(binding => binding.channelId === 'telegram'
      ? <TelegramBindingPanel key={binding.channelId} binding={binding} onChanged={load} />
      : (
        <p key={binding.channelId} className="profile-hint">
          {channelLabels[binding.channelId] ?? '其他渠道'}：
          {binding.bound ? `已绑定 ${binding.address}` : '未绑定'}
          {!binding.enabled ? '（管理员未启用该渠道）' : ''}
        </p>
      ))}
    {items.some(item => item.effective === 'required') && <HintTip text="必达通知无法关闭" />}
    {items.length === 0 ? <p className="profile-hint">暂无可设置的通知</p> : null}
    {items.map(item => {
      const key = `${item.eventId}:${item.channelId}`
      const serverChecked = item.effective === 'on' || item.effective === 'required'
      return (
        <SwitchRow
          key={key}
          label={`${item.title} · ${channelLabels[item.channelId] ?? '其他渠道'}`}
          checked={key in drafts ? drafts[key] : serverChecked}
          disabled={!item.canEdit || busy === key}
          onChange={checked => { void changePreference(item, checked) }}
        />
      )
    })}
    <FormField label="通知语言" htmlFor="notification-locale">
      <FormSelect id="notification-locale" value={locale} disabled={busy === 'locale'}
        onChange={event => { void changeLocale(event.currentTarget.value) }}>
        {localeOptions.map(option => <option key={option} value={option}>{option === 'zh-CN' ? '简体中文' : option}</option>)}
      </FormSelect>
    </FormField>
  </>
}
