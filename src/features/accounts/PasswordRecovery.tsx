import { useState, type FormEvent } from 'react'
import { api, errorMessage, jsonBody } from '../../app/api'
import { Button } from '../../ui/Button'
import { Input } from '../../ui/Controls'
import { Dialog } from '../../ui/Dialog'
import { FormField } from '../../ui/FormField'
import { PasswordInput } from '../../ui/PasswordInput'
import { StatusMessage } from '../../ui/StatusMessage'

export function PasswordRecovery({ mailConfigured }: { mailConfigured: boolean }) {
  const [open, setOpen] = useState(false)
  const [email, setEmail] = useState('')
  const [codeSent, setCodeSent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [reset, setReset] = useState(false)

  const start = () => {
    setEmail('')
    setCodeSent(false)
    setError('')
    setReset(false)
    setOpen(true)
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!mailConfigured || busy) return
    setBusy(true)
    setError('')
    const data = new FormData(event.currentTarget)
    const path = codeSent ? 'reset' : 'forgot'
    const body = codeSent
      ? { email, code: data.get('code'), newPassword: data.get('newPassword') }
      : { email }
    try {
      await api(`/api/password/${path}`, { method: 'POST', body: jsonBody(body) })
      if (codeSent) setReset(true)
      else setCodeSent(true)
    } catch (cause) {
      setError(errorMessage(cause, codeSent ? '重置失败，请重试' : '发送失败，请重试'))
    } finally {
      setBusy(false)
    }
  }

  return <>
    <Button className="forgot-password" onClick={start}>忘记密码</Button>
    <Dialog title="找回密码" size="s" open={open} onClose={() => setOpen(false)} busy={busy}
      focusStep={reset ? 'done' : codeSent ? 'code' : 'email'}>
      {!mailConfigured ? <StatusMessage tone="warning">邮件未配置，请联系管理员重置密码</StatusMessage>
        : reset ? <StatusMessage tone="success">密码已重置，请登录</StatusMessage>
        : <form className="form-stack" onSubmit={submit}>
          {codeSent ? <>
            <StatusMessage tone="success">{`若邮箱已绑定，验证码将发送至 ${email}`}</StatusMessage>
            <FormField label="验证码" htmlFor="recovery-code">
              <Input id="recovery-code" name="code" inputMode="numeric" autoComplete="one-time-code"
                pattern="[0-9]{6}" maxLength={6} required />
            </FormField>
            <FormField label="新密码（至少 12 字符）" htmlFor="recovery-password">
              <PasswordInput id="recovery-password" name="newPassword" autoComplete="new-password"
                minLength={12} maxLength={128} required />
            </FormField>
          </> : <FormField label="已绑定邮箱" htmlFor="recovery-email">
            <Input id="recovery-email" type="email" autoComplete="email" value={email}
              onChange={event => setEmail(event.currentTarget.value)} maxLength={320} required />
          </FormField>}
          {error && <StatusMessage tone="error">{error}</StatusMessage>}
          <Button variant="primary" type="submit" loading={busy}>{codeSent ? '重置密码' : '发送验证码'}</Button>
          {codeSent && <Button disabled={busy} onClick={() => {
            setCodeSent(false)
            setError('')
          }}>返回邮箱</Button>}
        </form>}
    </Dialog>
  </>
}
