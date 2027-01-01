import { useCallback, useEffect, useState } from 'react'
import { api, ApiClientError } from '../../app/api'
import { Button } from '../../ui/Button'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { ErrorState } from '../../ui/ErrorState'
import { LoadingState } from '../../ui/LoadingState'
import { Section } from '../../ui/Section'
import { StatusBadge } from '../../ui/StatusBadge'
import { useToast } from '../../ui/Toast'
import { formatProfileDate } from './profile'

type Client = { device: string | null; browser: string | null; os: string | null; ip: string | null; country: string | null; city: string | null }
type Session = Client & { id: string | null; current: boolean; issuedAt: string; expiresAt: string; lastActiveAt: string | null }
type Login = Client & { id: string; occurredAt: string; result: keyof typeof loginResults }

const missing = '未记录'
const loginResults = {
  success: '登录成功',
  invalid_credentials: '密码验证失败',
  disabled: '账户已停用',
  rate_limited: '尝试次数过多',
}
const countries = new Intl.DisplayNames(['zh-CN'], { type: 'region', fallback: 'none' })

function ClientDetails({ client, dates }: { client: Client; dates?: Array<[string, string | null]> }) {
  const location = [client.country && (countries.of(client.country) ?? client.country), client.city].filter(Boolean).join(' · ')
  const fields = [
    ['设备', client.device], ['浏览器', client.browser], ['操作系统', client.os],
    ['IP 地址', client.ip], ['地点', location], ...(dates ?? []),
  ]
  return <dl className="account-security-details">
    {fields.map(([label, value]) => <div key={label}>
      <dt>{label}</dt><dd>{value || missing}</dd>
    </div>)}
  </dl>
}

export function AdminAccountSecurity({ revision, onRotate }: { revision: number; onRotate: () => Promise<unknown> }) {
  const [data, setData] = useState<{ sessions: Session[]; logins: Login[] }>()
  const [error, setError] = useState('')
  const [selected, setSelected] = useState<string | 'others' | null>(null)
  const [busy, setBusy] = useState(false)
  const toast = useToast()

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const [devices, history] = await Promise.all([
        api<{ sessions: Session[] }>('/api/account/sessions', { signal }),
        api<{ logins: Login[] }>('/api/account/login-history', { signal }),
      ])
      if (signal?.aborted) return
      setData({ ...devices, ...history })
      setError('')
    } catch (cause) {
      if (!signal?.aborted) setError(cause instanceof ApiClientError ? cause.message : '加载账户安全信息失败')
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal)
    return () => controller.abort()
  }, [load, revision])

  const otherSessions = selected === 'others'
  async function revoke() {
    if (!selected || busy) return
    setBusy(true)
    try {
      if (otherSessions) {
        await api('/api/account/sessions/revoke-others', { method: 'POST', body: '{}' })
        await onRotate()
      } else {
        await api(`/api/account/sessions/${encodeURIComponent(selected)}`, { method: 'DELETE' })
      }
      setSelected(null)
      toast.notify(otherSessions ? '其他会话已撤销' : '会话已撤销')
      await load()
    } catch (cause) {
      toast.notifyError(cause instanceof ApiClientError ? cause.message : '撤销会话失败')
    } finally {
      setBusy(false)
    }
  }

  return <>
    <Section title="登录会话" actions={data && <Button onClick={() => setSelected('others')}>撤销其他会话</Button>}>
      {error ? <ErrorState message={error} onRetry={() => load()} /> : null}
      {!error && !data ? <LoadingState label="正在加载登录会话" /> : null}
      {data && <ul className="account-security-list">
        {data.sessions.map(session => <li key={session.id ?? 'current'}>
          <div className="account-security-heading">
            <strong>{session.current ? '此设备' : '其他设备'}</strong>
            {session.current && <StatusBadge tone="success" size="sm">当前会话</StatusBadge>}
            {session.id && <Button onClick={() => setSelected(session.id)}>撤销会话</Button>}
          </div>
          <ClientDetails client={session} dates={[
            ['会话开始', formatProfileDate(session.issuedAt)],
            ['最近活动', session.lastActiveAt && formatProfileDate(session.lastActiveAt)],
            ['到期时间', formatProfileDate(session.expiresAt)],
          ]} />
        </li>)}
      </ul>}
    </Section>
    <Section title="最近登录">
      {data?.logins.length === 0 && <p className="profile-hint">暂无登录记录</p>}
      {data && data.logins.length > 0 && <>
        <p className="profile-hint">近 30 天内的最近 20 条记录</p>
        <ul className="account-security-list">
          {data.logins.map(login => <li key={login.id}>
            <div className="account-security-heading">
              <time dateTime={login.occurredAt}>{formatProfileDate(login.occurredAt)}</time>
              <StatusBadge tone={login.result === 'success' ? 'success' : 'warning'} size="sm">{loginResults[login.result]}</StatusBadge>
            </div>
            <ClientDetails client={login} />
          </li>)}
        </ul>
      </>}
    </Section>
    <ConfirmDialog open={selected !== null} appearance="content"
      title={otherSessions ? '撤销其他会话' : '撤销会话'}
      description={otherSessions ? '其他设备需要重新登录' : '此设备需要重新登录'}
      confirmLabel={otherSessions ? '撤销其他会话' : '撤销会话'} danger busy={busy} onClose={() => setSelected(null)}
      onConfirm={() => { void revoke() }} />
  </>
}
