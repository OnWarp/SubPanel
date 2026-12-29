import { useState, type FormEvent } from 'react'
import { api, errorMessage, jsonBody } from '../../app/api'
import { Button } from '../../ui/Button'
import { Input } from '../../ui/Controls'
import { Dialog } from '../../ui/Dialog'
import { AccountField } from './AccountField'
import { useAccountValidation } from './useAccountValidation'
import { useToast } from '../../ui/Toast'
import { PasswordInput } from '../../ui/PasswordInput'
import { StatusMessage } from '../../ui/StatusMessage'

export function PasswordRecovery({ mailConfigured }: { mailConfigured: boolean }) {
  const toast = useToast()
  const validation = useAccountValidation()
  const [open, setOpen] = useState(false)
  const [email, setEmail] = useState('')
  const [codeSent, setCodeSent] = useState(false)
  const [busy, setBusy] = useState(false)

  const start = () => {
    setEmail('')
    setCodeSent(false)
    validation.clear()

    setOpen(true)
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!mailConfigured || busy) return
    const target = event.currentTarget
    if (!validation.validate(target)) return
    setBusy(true)
    validation.clear()
    const data = new FormData(event.currentTarget)
    const path = codeSent ? 'reset' : 'forgot'
    const body = codeSent
      ? { email, code: data.get('code'), newPassword: data.get('newPassword') }
      : { email }
    try {
      await api(`/api/password/${path}`, { method: 'POST', body: jsonBody(body) })
      if (codeSent) {
        setOpen(false)
        toast.notify('密码已重置')
        requestAnimationFrame(() => document.getElementById('login-username')?.focus())
      }
      else setCodeSent(true)
    } catch (cause) {
      if (!validation.serverIssue(cause, target)) toast.notifyError(errorMessage(cause, codeSent ? '重置失败，请重试' : '发送失败，请重试'))
    } finally {
      setBusy(false)
    }
  }

  return <>
    <Button className="forgot-password" onClick={start}>忘记密码</Button>
    <Dialog title="找回密码" size="s" open={open} onClose={() => setOpen(false)} busy={busy}
      focusStep={codeSent ? 'code' : 'email'}>
      {!mailConfigured ? <StatusMessage tone="warning">邮件服务未配置，请联系管理员</StatusMessage>
        : <form noValidate style={{ minHeight: 380, alignContent: 'start' }} className="form-stack" onSubmit={submit}>
          {codeSent ? <>
            <StatusMessage tone="success">{`若邮箱已绑定，验证码将发送至 ${email}`}</StatusMessage>
            <AccountField label="验证码" htmlFor="recovery-code" error={validation.errorFor('recovery-code')}>
              {control => <Input {...control} name="code" inputMode="numeric" autoComplete="one-time-code"
                pattern="[0-9]{6}" maxLength={6} required />}
            </AccountField>
            <AccountField label="新密码（至少 12 字符）" htmlFor="recovery-password" error={validation.errorFor('recovery-password')}>
              {control => <PasswordInput {...control} name="newPassword" autoComplete="new-password"
                minLength={12} maxLength={128} required />}
            </AccountField>
          </> : <AccountField label="已绑定邮箱" htmlFor="recovery-email" error={validation.errorFor('recovery-email')}>
            {control => <Input {...control} name="email" type="email" autoComplete="email" value={email}
              onChange={event => setEmail(event.currentTarget.value)} maxLength={320} required />}
          </AccountField>}
          <Button variant="primary" type="submit" loading={busy}>{codeSent ? '重置密码' : '发送验证码'}</Button>
          {codeSent && <Button disabled={busy} onClick={() => {
            setCodeSent(false)
            validation.clear()
          }}>返回邮箱</Button>}
        </form>}
    </Dialog>
  </>
}
