import { useEffect, useState } from 'react'
import { api, ApiClientError, jsonBody } from '../../app/api'
import { Button } from '../../ui/Button'
import { StatusMessage } from '../../ui/StatusMessage'
import { Switch } from '../../ui/Switch'

type MailItem = { key: string; label: string; subscribed: boolean }
type MailPreferencesResponse = { enabled: boolean; items: MailItem[] }

const path = '/api/me/mail-preferences'

// User notification mail preferences (plan §3). The list only shows the
// items the admin currently allows; the user's stored choice for an item the
// admin has closed is kept server-side and resurfaces when it is allowed
// again. Verification and password-reset mail never appear here.
export function MailPreferences() {
  const [data, setData] = useState<MailPreferencesResponse>()
  const [draft, setDraft] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    void api<MailPreferencesResponse>(path, { signal: controller.signal }).then(response => {
      if (controller.signal.aborted) return
      setData(response)
      setDraft(Object.fromEntries(response.items.map(item => [item.key, item.subscribed])))
      setError('')
    }).catch(() => {
      if (!controller.signal.aborted) setError('加载通知偏好失败')
    })
    return () => controller.abort()
  }, [attempt])

  if (error) {
    return <>
      <h3>通知邮件</h3>
      <StatusMessage tone="error">{error}</StatusMessage>
      <Button variant="secondary" onClick={() => { setError(''); setAttempt(value => value + 1) }}>重试</Button>
    </>
  }
  if (!data) return null
  if (!data.enabled) return <p className="profile-hint">管理员未启用通知邮件</p>
  if (data.items.length === 0) return <p className="profile-hint">管理员未开放任何通知项</p>

  const dirty = data.items.some(item => draft[item.key] !== item.subscribed)

  async function save() {
    setBusy(true)
    setStatus('')
    try {
      const optOut = data!.items.filter(item => draft[item.key] === false).map(item => item.key)
      const saved = await api<MailPreferencesResponse>(path, { method: 'PUT', body: jsonBody({ optOut }) })
      setData(saved)
      setDraft(Object.fromEntries(saved.items.map(item => [item.key, item.subscribed])))
      setStatus('通知偏好已保存')
    } catch (cause) {
      setError(cause instanceof ApiClientError ? cause.message : '保存通知偏好失败')
    } finally {
      setBusy(false)
    }
  }

  return <>
    <h3>通知邮件</h3>
    {data.items.map(item => (
      <Switch key={item.key} label={item.label} checked={draft[item.key] === true}
        disabled={busy} onChange={checked => setDraft(current => ({ ...current, [item.key]: checked }))} />
    ))}
    <p className="profile-hint">关闭的项不再向你投递该类通知；管理员关闭的项不会出现在此处</p>
    {status ? <p role="status">{status}</p> : null}
    {dirty ? <Button variant="primary" loading={busy} onClick={() => void save()}>保存更改</Button> : null}
  </>
}
