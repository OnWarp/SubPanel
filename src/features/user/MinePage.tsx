import { useToast } from '../../ui/Toast'
import { ArrowLeft, Pencil } from 'lucide-react'
import { useState } from 'react'
import { Link, Navigate, useParams } from 'react-router-dom'
import { useSession } from '../../app/session'
import { SettingsPage } from '../../ui/patterns/SettingsPage'
import { SwitchRow } from '../../ui/Switch'
import { ApiClientError } from '../../app/api'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { AccountField } from '../accounts/AccountField'
import { HintTip } from '../../ui/HintTip'
import { formatProfileDate, useAccountProfile } from '../accounts/profile'
import { AccountPage } from '../accounts/AccountPage'
import { NotificationInbox, NotificationPreferences } from './notification-preferences'
import { reminderEnabled, reminderKey } from './reminder'

function NotificationSettings() {
  const { user } = useSession()
  const [reminder, setReminder] = useState(() => reminderEnabled(user?.id))
  const toast = useToast()
  const updateReminder = (checked: boolean) => {
    try {
      localStorage.setItem(reminderKey(user?.id), checked ? '1' : '0')
      setReminder(checked)
      toast.notify('偏好已保存')
    } catch {
      toast.notifyError('浏览器无法保存提醒设置')
    }
  }
  return <section className="data-section user-account-card">
    <NotificationPreferences />
    <NotificationInbox />

    <div className="upd-plan-actions"><SwitchRow label="到期提醒" checked={reminder} onChange={updateReminder} /><HintTip text="到期前 7 天提醒" /></div>
  </section>
}

function SecuritySettings() {
  return <AccountPage embedded />
}

export function MineSettingsPage() {
  const { section } = useParams()
  if (section !== 'security' && section !== 'notifications') return <Navigate to="/me/plans" replace />
  const security = section === 'security'
  return <SettingsPage title={security ? '安全设置' : '通知偏好'}
    leading={<Link className="upd-mine-back" to="/me/plans"><ArrowLeft size={16} aria-hidden="true" />我的套餐</Link>}>
    <div className="page-stack upd-page upd-mine">
      {security ? <><ProfileHeader /><SecuritySettings /><Link to="/me/notifications">通知偏好</Link></> : <NotificationSettings />}
    </div>
  </SettingsPage>
}

function ProfileHeader() {
  const { user, refresh } = useSession()
  const { profile, update } = useAccountProfile(user)
  const [editing, setEditing] = useState<'display_name' | 'username' | null>(null)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const [error, setError] = useState('')
  const profileUsername = profile?.user?.username
  const username = (typeof profileUsername === 'string' && profileUsername.trim()) || '用户名未设置'
  const displayName = profile?.user.display_name
  const profileEmail = profile?.user?.email
  const email = (typeof profileEmail === 'string' && profileEmail) || null
  const avatar = profile?.avatar?.url
  const begin = (field: 'display_name' | 'username') => {
    setValue(field === 'username' ? username : displayName ?? '')
    setError('')
    setEditing(field)
  }
  const save = async () => {
    if (!editing) return
    setBusy(true)
    setError('')
    try {
      await update({ [editing]: value })
      toast.notify('资料已更新')
      setEditing(null)
      if (editing === 'username') void refresh().catch(() => undefined)
    } catch (cause) {
      if (cause instanceof ApiClientError && ['USERNAME_TAKEN', 'VALIDATION_FAILED', 'INVALID_USERNAME'].includes(cause.code)) {
        setError(cause.message)
        requestAnimationFrame(() => document.getElementById('mine-name')?.focus())
      } else toast.notifyError(cause instanceof ApiClientError ? cause.message : '保存资料失败')
    } finally {
      setBusy(false)
    }
  }
  const label = editing === 'username' ? '用户名' : '显示名称'
  const renameUsername = profile?.canChangeUsername && <Button variant="secondary" onClick={() => begin('username')}>改名</Button>
  return <section className="upd-mine-profile" aria-label="账户信息">
    {avatar
      ? <img className="profile-avatar" src={avatar} alt="" width={48} height={48} />
      : <span className="upd-mine-avatar-fallback" aria-hidden="true" />}
    <div className="upd-mine-profile-text">
      <div className="upd-mine-display-name">
        <strong title={displayName || username}>{displayName || username}</strong>
        {profile && (
          <button className="icon-button upd-mine-edit-name" type="button" aria-label="编辑显示名称"
            onClick={() => begin('display_name')}>
            <Pencil size={16} aria-hidden="true" />
          </button>
        )}
        {!displayName && renameUsername}
      </div>
      {displayName && <div className="upd-mine-username"><span title={username}>{username}</span>{renameUsername}</div>}
      <span title={email ?? undefined}>{email ?? '未绑定'}</span>
      {profile?.user?.last_login_at && <span>上次登录 {formatProfileDate(profile.user.last_login_at)}</span>}
    </div>
    <Dialog open={editing !== null} title={`编辑${label}`} onClose={() => setEditing(null)} busy={busy} size="s"
      className={editing === 'display_name' ? 'upd-mine-display-dialog' : undefined}
      footer={<Button type="submit" form="mine-profile-form" variant="primary" loading={busy}>保存</Button>}>
      <form id="mine-profile-form" className="page-stack" onSubmit={event => { event.preventDefault(); void save() }}>
        <AccountField label={label} error={error} htmlFor="mine-name">
          {control => <input {...control} className="sp-input" value={value}
            maxLength={editing === 'display_name' ? 80 : 32} required={editing === 'username'}
            onChange={event => setValue(event.target.value)} />}
        </AccountField>
      </form>
    </Dialog>
  </section>
}
