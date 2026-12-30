import { accountServerIssue } from './useAccountValidation'
import { FormField } from '../../ui/FormField'
import { useRef, useState, type FormEvent, type RefObject } from 'react'
import { api, ApiClientError, errorMessage, jsonBody } from '../../app/api'
import { Button } from '../../ui/Button'
import { Input } from '../../ui/Controls'
import { Dialog } from '../../ui/Dialog'
import { useToast } from '../../ui/Toast'
import { PasswordInput } from '../../ui/PasswordInput'
import { StatusMessage } from '../../ui/StatusMessage'
import { AuthBrand, validateAuthFields, type AuthErrors } from './AuthLayout'

export function PasswordRecovery({ mailConfigured, loginInput }: {
  mailConfigured: boolean
  loginInput?: RefObject<HTMLInputElement | null>
}) {
  const { notify, notifyError } = useToast()
  const returnFocus = useRef<HTMLInputElement | null>(null)
  const [open, setOpen] = useState(false)
  const [email, setEmail] = useState('')
  const [codeSent, setCodeSent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [errors, setErrors] = useState<AuthErrors>({})

  const start = () => {
    returnFocus.current = null
    setEmail('')
    setCodeSent(false)
    setErrors({})
    setOpen(true)
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const element = event.currentTarget
    if (!mailConfigured || busy) return
    const invalid = validateAuthFields(element)
    setErrors(invalid)
    if (Object.keys(invalid).length) return
    setBusy(true)
    const data = new FormData(element)
    const path = codeSent ? 'reset' : 'forgot'
    const body = codeSent
      ? { email, code: data.get('code'), newPassword: data.get('newPassword') }
      : { email }
    try {
      await api(`/api/password/${path}`, { method: 'POST', body: jsonBody(body) })
      if (codeSent) {
        returnFocus.current = loginInput?.current ?? null
        setOpen(false)
        notify('密码已重置')
      } else {
        setCodeSent(true)
        notify('若邮箱已绑定，验证码将发送至该邮箱')
      }
    } catch (cause) {
      const message = errorMessage(cause, codeSent ? '重置失败，请重试' : '发送失败，请重试')
      if (codeSent && cause instanceof ApiClientError && ['INVALID_CODE', 'CODE_EXPIRED', 'TOO_MANY_ATTEMPTS'].includes(cause.code)) {
        setErrors({ code: message })
        document.getElementById('recovery-code')?.focus()
      } else {
        const issue = accountServerIssue(cause, element)
        if (issue) {
          setErrors({ [issue.input.name]: issue.message })
          issue.input.focus()
          return
        }
        notifyError(message)
      }
    } finally {
      setBusy(false)
    }
  }

  return <>
    <Button className="forgot-password" onClick={start}>忘记密码</Button>
    <Dialog title="找回密码" headerStatus={<AuthBrand />} className="auth-recovery" size="s" open={open}
      onClose={() => setOpen(false)} busy={busy} focusStep={codeSent ? 'code' : 'email'}
      returnFocusRef={returnFocus} readReturnFocusOnClose>
      {!mailConfigured ? <StatusMessage tone="warning">邮件服务未配置，请联系管理员</StatusMessage>
        : <form className="form-stack" noValidate onSubmit={submit}>
          {codeSent ? <>
            <FormField label="验证码" htmlFor="recovery-code" error={errors.code}>
              {control => <Input {...control} name="code" inputMode="numeric" autoComplete="one-time-code"
                pattern="[0-9]{6}" maxLength={6} required />}
            </FormField>
            <FormField label="新密码（至少 12 字符）" htmlFor="recovery-password" error={errors.newPassword}>
              {control => <PasswordInput {...control} name="newPassword" autoComplete="new-password"
                minLength={12} maxLength={128} required />}
            </FormField>
          </> : <FormField label="已绑定邮箱" htmlFor="recovery-email" error={errors.email}>
            {control => <Input {...control} name="email" type="email" autoComplete="email" value={email}
              onChange={event => setEmail(event.currentTarget.value)} maxLength={320} required />}
          </FormField>}
          <Button variant="primary" type="submit" loading={busy}>{codeSent ? '重置密码' : '发送验证码'}</Button>
          {codeSent && <Button disabled={busy} onClick={() => {
            setCodeSent(false)
            setErrors({})
          }}>返回邮箱</Button>}
        </form>}
    </Dialog>
  </>
}
