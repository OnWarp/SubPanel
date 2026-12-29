import { useToast } from '../../ui/Toast'
import { useEffect, useState } from 'react'
import { api, ApiClientError, jsonBody, type AdminUserDetail, type AdminUserPermissions, type PermissionOverride } from '../../app/api'
import { Button } from '../../ui/Button'
import { FormSelect, Input, Textarea } from '../../ui/Controls'
import { FormField } from '../../ui/FormField'
import { DetailList } from '../../ui/DetailList'
import { Dialog } from '../../ui/Dialog'
import { formatProfileDate } from './profile'

const effects = { inherit: '继承默认', allow: '允许', deny: '拒绝' } as const
const renameKey = 'profile.change_username'

function RenamePermission({ path }: { path: string }) {
  const toast = useToast()
  const [data, setData] = useState<AdminUserPermissions>()
  const [effect, setEffect] = useState<PermissionOverride>('inherit')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const accept = (result: AdminUserPermissions) => {
    setData(result)
    setEffect(result.permissions.find(item => item.permission_key === renameKey)?.override ?? 'inherit')
  }
  useEffect(() => {
    const controller = new AbortController()
    void api<AdminUserPermissions>(path, { signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return
      accept(result)
      setError('')
    }).catch(() => {
      if (!controller.signal.aborted) setError('加载权限失败')
    })
    return () => controller.abort()
  }, [path, revision])
  const permission = data?.permissions.find(item => item.permission_key === renameKey)
  const save = async () => {
    if (!data) return
    setBusy(true)
    setError('')
    try {
      accept(await api<AdminUserPermissions>(path, {
        method: 'PATCH', body: jsonBody({ version: data.version, changes: { [renameKey]: effect } }),
      }))
      toast.notify('权限已保存')
    } catch (cause) {
      toast.notifyError(cause instanceof ApiClientError ? cause.message : '保存权限失败')
    } finally {
      setBusy(false)
    }
  }
  return <section className="data-section">
    <h2>修改用户名权限</h2>
    {permission && <form className="page-stack" onSubmit={event => { event.preventDefault(); void save() }}>
      <FormField label="权限覆盖">
        {control => <FormSelect id={control.id} value={effect} disabled={busy} onChange={event => setEffect(event.target.value as PermissionOverride)}>
          {Object.entries(effects).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </FormSelect>}
      </FormField>
      <p>有效结果 {effects[permission.effective]} · {permission.source === 'default' ? '默认策略' : '用户覆盖'}</p>
      <div><Button type="submit" variant="primary" loading={busy} disabled={effect === permission.override}>保存权限</Button></div>
    </form>}
    {error && <div><p role="alert">{error}</p><Button onClick={() => setRevision(value => value + 1)}>重试</Button></div>}
  </section>
}

export function UserProfileSettings({ user, onSaved }: {
  user: AdminUserDetail['user']
  onSaved: (user: AdminUserDetail['user']) => void
}) {
  const toast = useToast()
  const [draft, setDraft] = useState<{ username: string; display_name: string; admin_note: string }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const path = `/api/admin/users/${encodeURIComponent(user.id)}`
  const save = async () => {
    if (!draft) return
    setBusy(true)
    setError('')
    try {
      const result = await api<{ user: AdminUserDetail['user'] }>(path, { method: 'PATCH', body: jsonBody(draft) })
      toast.notify('资料已保存')
      onSaved({ ...user, ...result.user })
      setDraft(undefined)
    } catch (cause) {
      if (cause instanceof ApiClientError && [400, 409, 422].includes(cause.status)) setError(cause.message)
      else toast.notifyError('保存资料失败')
    } finally {
      setBusy(false)
    }
  }
  return <>
    <DetailList items={[
      { id: 'username', label: '用户名', value: user.username },
      { id: 'email', label: '邮箱', value: user.email || '—' },
      { id: 'display-name', label: '显示名称', value: user.display_name || '—' },
      { id: 'admin-note', label: '管理员备注', value: user.admin_note || '—' },
      { id: 'last-login', label: '上次登录', value: formatProfileDate(user.last_login_at) },
    ]} />
    <div><Button disabled={Boolean(user.deletedAt)} onClick={() => {
      setError('')
      setDraft({ username: user.username, display_name: user.display_name ?? '', admin_note: user.admin_note ?? '' })
    }}>编辑资料</Button></div>
    <RenamePermission path={`${path}/permissions`} />
    <Dialog open={draft !== undefined} onClose={() => setDraft(undefined)} title="编辑用户资料" busy={busy}
      footer={<Button type="submit" form="admin-profile-form" variant="primary" loading={busy}>保存</Button>}>
      {draft && <form id="admin-profile-form" className="page-stack" onSubmit={event => { event.preventDefault(); void save() }}>
        <FormField label="用户名">{control => <Input {...control} required maxLength={32} aria-describedby="profile-error" aria-invalid={!!error} value={draft.username} onChange={event => setDraft({ ...draft, username: event.target.value })} />}</FormField>
        <FormField label="显示名称">{control => <Input {...control} maxLength={80} value={draft.display_name} onChange={event => setDraft({ ...draft, display_name: event.target.value })} />}</FormField>
        <FormField label="管理员备注">{control => <Textarea {...control} maxLength={2000} value={draft.admin_note} onChange={event => setDraft({ ...draft, admin_note: event.target.value })} />}</FormField>
        <div id="profile-error" style={{height: '2lh', overflow: 'auto'}} role={error ? 'alert' : undefined}>{error}</div>
      </form>}
    </Dialog>
  </>
}
