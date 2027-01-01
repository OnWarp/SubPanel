import { Dialog } from '../../ui/Dialog'
import { Input } from '../../ui/Controls'
import { KeyRound, LogOut } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { api, ApiClientError, jsonBody } from '../../app/api'
import { Button } from '../../ui/Button'
import { useSession } from '../../app/session'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { DetailList } from '../../ui/DetailList'
import { ErrorState } from '../../ui/ErrorState'
import { AccountField } from './AccountField'
import { useAccountValidation } from './useAccountValidation'
import { useToast } from '../../ui/Toast'
import { StatusBadge } from '../../ui/StatusBadge'
import { Skeleton } from '../../ui/LoadingState'
import { SettingsPage } from '../../ui/patterns/SettingsPage'
import { Section } from '../../ui/Section'
import { EmailBindChangeForm } from './EmailBindChangeForm'
import { AdminAccountSecurity } from './AdminAccountSecurity'
import { ProfileCard } from './ProfileCard'
import { formatProfileDate, useAccountProfile } from './profile'

export function AccountPage({
  embedded = false,
  initialPasswordOpen = false,
}: { embedded?: boolean; initialPasswordOpen?: boolean }) {
  const toast = useToast()
  const validation = useAccountValidation()
  const { refresh, user } = useSession()
  const admin = user?.role === 'admin' && !embedded
  const { profile, error: profileError, reload, update } = useAccountProfile()
  const [passwordOpen, setPasswordOpen] = useState(initialPasswordOpen)
  const [passwordBusy, setPasswordBusy] = useState(false)
  const [passwordDirty, setPasswordDirty] = useState(false)
  const [confirmLogoutAll, setConfirmLogoutAll] = useState(false)
  const [logoutBusy, setLogoutBusy] = useState(false)
  const [sessionRevision, setSessionRevision] = useState(0)
  const [displayName, setDisplayName] = useState<string | null>(null)
  const [profileBusy, setProfileBusy] = useState(false)

  const saveProfile = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (displayName === null || profileBusy) return
    setProfileBusy(true)
    try {
      await update({ display_name: displayName })
      await refresh()
      setDisplayName(null)
      toast.notify('个人资料已更新')
    } catch (cause) {
      toast.notifyError(cause instanceof ApiClientError ? cause.message : '保存个人资料失败')
    } finally {
      setProfileBusy(false)
    }
  }

  const changePassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (passwordBusy) return
    if (!validation.validate(event.currentTarget)) return
    const formElement = event.currentTarget
    const form = new FormData(formElement)
    const newPassword = String(form.get('newPassword'))
    if (newPassword !== String(form.get('confirmPassword'))) {
      validation.report('account-confirm-password', '两次输入的新密码不一致')
      return
    }
    setPasswordBusy(true)
    try {
      await api('/api/account/password', {
        method: 'POST',
        body: jsonBody({ currentPassword: form.get('currentPassword'), newPassword }),
      })
      await refresh()
      await reload()
      setSessionRevision(current => current + 1)
      formElement.reset()
      setPasswordDirty(false)
      setPasswordOpen(false)
      toast.notify('密码已更新，其他设备已退出')
    } catch (cause) {
      validation.serverIssue(cause, formElement)
      toast.notifyError(cause instanceof ApiClientError ? cause.message : '密码更新失败')
    } finally {
      setPasswordBusy(false)
    }
  }

  const logoutAll = async () => {
    setLogoutBusy(true)
    try {
      await api('/api/account/logout-all', { method: 'POST', body: '{}' })
      window.location.assign('/login')
    } catch (cause) {
      toast.notifyError(cause instanceof ApiClientError ? cause.message : '退出全部设备失败')
      setLogoutBusy(false)
      setConfirmLogoutAll(false)
    }
  }

  const body = (
    <>
      {!embedded && profile ? (
        <>
          <ProfileCard profile={profile} actions={admin && <Button onClick={() => setDisplayName(profile.user.display_name ?? '')}>编辑显示名称</Button>} />
          {admin && <Dialog className="account-editor" open={displayName !== null} title="编辑显示名称" appearance="content" sensitive
              dirty={displayName !== (profile.user.display_name ?? '')} busy={profileBusy}
              onClose={() => setDisplayName(null)} footer={cancel => <>
                <Button onClick={cancel}>取消</Button>
                <Button variant="primary" type="submit" form="admin-profile-editor" loading={profileBusy}>保存</Button>
              </>}>
              <form id="admin-profile-editor" className="form-stack content-scope" onSubmit={saveProfile}>
                <p className="profile-hint">显示名称用于头像菜单，留空时显示用户名</p>
                <AccountField label="显示名称" htmlFor="admin-display-name">
                  {control => <Input {...control} value={displayName ?? ''} maxLength={80}
                    onChange={event => setDisplayName(event.currentTarget.value)} />}
                </AccountField>
              </form>
            </Dialog>}
        </>
      ) : profileError ? (
        <ErrorState message={profileError} onRetry={() => { reload().catch(() => undefined) }} />
      ) : !embedded ? (
        <div role="status" aria-label="正在加载账户资料" style={{ minHeight: 160 }}><Skeleton /><Skeleton /><Skeleton /></div>
      ) : null}
      <Section title="密码" actions={<Button onClick={() => { validation.clear(); setPasswordOpen(true) }}>修改密码</Button>}>
        {admin && <div className="account-setting-line">
          <div><strong>登录密码</strong><p className="profile-hint">修改密码后，其他会话会退出</p></div>
          <StatusBadge tone="success" size="sm">已设置</StatusBadge>
        </div>}
        <Dialog className="account-editor" open={passwordOpen} appearance="content" title="修改密码" size="m" busy={passwordBusy} dirty={passwordDirty} sensitive
          onClose={() => { setPasswordDirty(false); setPasswordOpen(false); validation.clear() }}
          footer={(cancel) => <>
            <Button onClick={cancel} disabled={passwordBusy}>取消</Button>
            <Button variant="primary" type="submit" form="account-password-editor" loading={passwordBusy}><KeyRound aria-hidden="true" size={17} />更新密码</Button>
          </>}>
          {passwordOpen && <>
            <p>新密码 12 至 128 个字符</p>
            <form noValidate id="account-password-editor" onChange={(event) => setPasswordDirty([...new FormData(event.currentTarget).values()].some(Boolean))} className="form-stack content-scope" onSubmit={changePassword}>
              <AccountField label="当前密码" htmlFor="account-current-password" error={validation.errorFor('account-current-password')}>
                {control => <Input {...control} name="currentPassword" type="password" autoComplete="current-password" required />}
              </AccountField>
              <AccountField label="新密码" htmlFor="account-new-password" error={validation.errorFor('account-new-password')}>
                {control => <Input {...control} name="newPassword" type="password" autoComplete="new-password" minLength={12} maxLength={128} required />}
              </AccountField>
              <AccountField label="确认新密码" htmlFor="account-confirm-password" error={validation.errorFor('account-confirm-password')}>
                {control => <Input {...control} name="confirmPassword" type="password" autoComplete="new-password" minLength={12} maxLength={128} required />}
              </AccountField>
            </form>
          </>}
        </Dialog>
      </Section>
      {profile ? (
        <Section title="邮箱">
          <div className={admin ? 'account-setting-line' : undefined}>
            {admin && <div>
              <strong>登录与找回密码</strong>
              <p className="profile-hint">{profile.emailBound ? '更换邮箱需要当前密码和新邮箱的验证码' : '绑定邮箱后可用邮箱登录和找回密码'}</p>
            </div>}
            <EmailBindChangeForm
              profile={profile}
              onUpdated={async () => {
                await reload()
                await refresh()
                setSessionRevision(current => current + 1)
              }}
            />
          </div>
        </Section>
      ) : null}
      {admin && <AdminAccountSecurity revision={sessionRevision} onRotate={refresh} />}
      <Section title={admin ? "账户安全" : "会话与安全"}>
        {admin ? <p className="profile-hint">退出后，所有设备都需要重新登录</p> : profile?.session ? (
          <DetailList items={[
            { id: 'issued', label: '本次登录', value: formatProfileDate(profile.session.issuedAt) },
            { id: 'expires', label: '会话过期', value: formatProfileDate(profile.session.expiresAt) },
          ]} />
        ) : (
          <p className="profile-hint">会话信息加载中</p>
        )}
        <Button variant="danger" onClick={() => setConfirmLogoutAll(true)}>
          <LogOut aria-hidden="true" size={17} />
          退出全部设备
        </Button>
      </Section>
      <ConfirmDialog
        open={confirmLogoutAll}
        appearance="content"
        title="退出全部设备"
        description="全部会话失效，须重新登录"
        confirmLabel="退出全部设备"
        danger
        busy={logoutBusy}
        onClose={() => setConfirmLogoutAll(false)}
        onConfirm={() => { logoutAll().catch(() => undefined) }}
      />
    </>
  )

  if (embedded) return <div className="page-stack">{body}</div>
  return <SettingsPage title="个人中心" width={admin ? 'list' : 'form'} className={admin ? 'admin-profile-page' : undefined}>{body}</SettingsPage>
}
