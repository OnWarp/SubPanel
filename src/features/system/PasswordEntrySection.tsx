import { useState, type FormEvent } from 'react'
import { api, jsonBody } from '../../app/api'
import { copyToClipboard } from '../../app/clipboard'
import { Button } from '../../ui/Button'
import { FormSelect, FormStack, Input } from '../../ui/Controls'
import { FormField } from '../../ui/FormField'
import { Section } from '../../ui/Section'
import { StatusMessage } from '../../ui/StatusMessage'

type ActionId = 'users_password' | 'users_reset_password' | 'shares_create'
type Staged = { passwordRef: string; passwordHash: string; expiresAt: number; userId: string; actionId: ActionId }

export function PasswordEntrySection() {
  const [userId, setUserId] = useState('')
  const [actionId, setActionId] = useState<ActionId>('users_password')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [staged, setStaged] = useState<Staged | null>(null)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const password = String(form.get('newPassword') ?? '')
    const confirm = String(form.get('confirmPassword') ?? '')
    if (password !== confirm) {
      setNotice('两次输入的密码不一致')
      setStaged(null)
      return
    }
    setBusy(true)
    setNotice('')
    try {
      const result = await api<Staged>('/api/admin/system/password-materials', {
        method: 'POST',
        body: jsonBody({ userId: userId.trim(), actionId, newPassword: password }),
      })
      event.currentTarget.reset()
      setStaged(result)
    } catch (error) {
      setStaged(null)
      setNotice(error instanceof Error ? error.message.replace(/[。.]$/, '') : '录入失败')
    } finally {
      setBusy(false)
    }
  }

  async function copy(value: string, label: string) {
    try {
      await copyToClipboard(value)
      setNotice(`${label}已复制`)
    } catch {
      setNotice(`无法复制${label}`)
    }
  }

  return <Section title="一次性密码录入">
    <p>明文只在这次提交中换成短时引用。把引用和摘要交给 Agent，不要把密码发给 Agent。分享访问密码的用户 ID 填分享所有者；按旧订阅创建时填写 subscription: 加订阅 ID。</p>
    <form className="form-stack" onSubmit={submit}>
      <FormStack>
        <FormField label="用户 ID" htmlFor="password-entry-user">
          <Input id="password-entry-user" name="userId" value={userId} required maxLength={512} disabled={busy} autoComplete="off" onChange={event => setUserId(event.currentTarget.value)} />
        </FormField>
        <FormField label="用途" htmlFor="password-entry-action">
          <FormSelect id="password-entry-action" name="actionId" value={actionId} disabled={busy} required onChange={event => {
            const value = event.currentTarget.value
            setActionId(value === 'users_reset_password' || value === 'shares_create' ? value : 'users_password')
          }}>
            <option value="users_password">设置密码</option>
            <option value="users_reset_password">重置密码</option>
            <option value="shares_create">分享访问密码</option>
          </FormSelect>
        </FormField>
        <FormField label="新密码" htmlFor="password-entry-password">
          <Input id="password-entry-password" name="newPassword" type="password" autoComplete="new-password" minLength={actionId === 'shares_create' ? 8 : 12} maxLength={128} required disabled={busy} />
        </FormField>
        <FormField label="确认新密码" htmlFor="password-entry-confirm">
          <Input id="password-entry-confirm" name="confirmPassword" type="password" autoComplete="new-password" minLength={actionId === 'shares_create' ? 8 : 12} maxLength={128} required disabled={busy} />
        </FormField>
        <Button type="submit" variant="primary" loading={busy}>生成引用</Button>
      </FormStack>
    </form>
    {notice ? <StatusMessage tone={staged ? 'success' : 'error'}>{notice}</StatusMessage> : null}
    {staged ? <dl>
      <div><dt>引用</dt><dd><code>{staged.passwordRef}</code> <Button type="button" onClick={() => void copy(staged.passwordRef, '引用')}>复制引用</Button></dd></div>
      <div><dt>摘要</dt><dd><code>{staged.passwordHash}</code> <Button type="button" onClick={() => void copy(staged.passwordHash, '摘要')}>复制摘要</Button></dd></div>
      <div><dt>失效时间</dt><dd>{new Date(staged.expiresAt).toLocaleString()}</dd></div>
    </dl> : null}
  </Section>
}
