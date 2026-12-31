import { useCallback, useEffect, useState } from 'react'
import { api, ApiClientError } from '../../app/api'
import { Button } from '../../ui/Button'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { ErrorState } from '../../ui/ErrorState'
import { LoadingState } from '../../ui/LoadingState'
import { Section } from '../../ui/Section'
import { useToast } from '../../ui/Toast'
import { formatProfileDate } from './profile'

type Session = { id: string | null; issuedAt: string; expiresAt: string }

export function AdminAccountSecurity({ revision }: { revision: number }) {
  const [sessions, setSessions] = useState<Session[]>()
  const [logins, setLogins] = useState<string[]>()
  const [error, setError] = useState('')
  const [selected, setSelected] = useState<Session | null>(null)
  const [busy, setBusy] = useState(false)
  const toast = useToast()

  const load = useCallback(async (signal?: AbortSignal) => {
    setError('')
    try {
      const [devices, history] = await Promise.all([
        api<{ sessions: Session[] }>('/api/account/sessions', { signal }),
        api<{ logins: string[] }>('/api/account/login-history', { signal }),
      ])
      if (signal?.aborted) return
      setSessions(devices.sessions)
      setLogins(history.logins)
    } catch (cause) {
      if (!signal?.aborted) setError(cause instanceof ApiClientError ? cause.message : '加载账户安全信息失败')
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal)
    return () => controller.abort()
  }, [load, revision])

  async function revoke() {
    if (!selected?.id || busy) return
    setBusy(true)
    try {
      await api(`/api/account/sessions/${encodeURIComponent(selected.id)}`, { method: 'DELETE' })
      setSessions(current => current?.filter(session => session.id !== selected.id))
      setSelected(null)
      toast.notify('会话已撤销')
    } catch (cause) {
      toast.notifyError(cause instanceof ApiClientError ? cause.message : '撤销会话失败')
    } finally {
      setBusy(false)
    }
  }

  return <>
    <Section title="登录会话">
      {error ? <ErrorState message={error} onRetry={() => load()} /> : null}
      {!error && !sessions ? <LoadingState label="正在加载登录会话" /> : null}
      {sessions?.map(session => <div className="settings-inline-row" key={session.id ?? 'current'}>
        <div>
          <strong>{session.id ? '其他设备' : '当前会话'}</strong>
          <p className="profile-hint">登录于 {formatProfileDate(session.issuedAt)} · 到期于 {formatProfileDate(session.expiresAt)}</p>
        </div>
        {session.id ? <Button onClick={() => setSelected(session)}>撤销会话</Button> : null}
      </div>)}
    </Section>
    <Section title="最近登录">
      {logins?.length === 0 ? <p className="profile-hint">暂无登录记录</p> : null}
      {logins?.map((time, index) => <p key={`${time}-${index}`}><time dateTime={time}>{formatProfileDate(time)}</time></p>)}
    </Section>
    <ConfirmDialog open={selected !== null} title="撤销会话" description="此设备需要重新登录"
      confirmLabel="撤销会话" danger busy={busy} onClose={() => setSelected(null)}
      onConfirm={() => { void revoke() }} />
  </>
}
