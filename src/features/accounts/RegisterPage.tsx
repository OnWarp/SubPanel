import { Skeleton } from '../../ui/LoadingState'
import { Input } from '../../ui/Controls'
import { PasswordInput } from '../../ui/PasswordInput'
import { UserPlus } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { api, ApiClientError, errorMessage, jsonBody } from '../../app/api'
import { useSession } from '../../app/session'
import { FormField } from '../../ui/FormField'
import { useToast } from '../../ui/Toast'
import { AuthFormError, AuthLayout, validateAuthFields, type AuthErrors } from './AuthLayout'
import { readRegistrationConfig, registrationErrorField, type RegistrationMode } from './registration-api'

export function RegisterPage({ initialMode = null }: { initialMode?: RegistrationMode | null } = {}) {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const [inviteCode, setInviteCode] = useState(params.get('inviteCode') ?? '')
  const { refresh } = useSession()
  const { notify, notifyError } = useToast()
  const [mode, setMode] = useState<RegistrationMode | null>(initialMode)
  const invited = mode === 'invite' || inviteCode.trim() !== ''
  const [configFailed, setConfigFailed] = useState(false)
  const [email, setEmail] = useState('')
  const [countdown, setCountdown] = useState(0)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [fieldErrors, setFieldErrors] = useState<AuthErrors>({})
  const [submitting, setSubmitting] = useState(false)

  const [configAttempt, setConfigAttempt] = useState(0)
  const loadConfig = () => {
    setConfigFailed(false)
    setMode(null)
    setConfigAttempt(attempt => attempt + 1)
  }

  useEffect(() => {
    const controller = new AbortController()
    void readRegistrationConfig(controller.signal).then(result => {
      if (controller.signal.aborted) return
      if (result.mode === null) {
        setConfigFailed(true)
        notifyError('注册状态读取失败')
      } else setMode(result.mode)
    })
    return () => controller.abort()
  }, [configAttempt, notifyError])

  function showError(cause: unknown, action: 'submit' | 'sendCode', form: HTMLFormElement) {
    const field = registrationErrorField(cause, action)
    const input = field ? form.elements.namedItem(field) : null
    const message = errorMessage(cause, action === 'submit' ? '注册失败' : '验证码发送失败')
    if (field && input instanceof HTMLInputElement) {
      setFieldErrors(errors => ({ ...errors, [field]: message }))
      input.focus()
    } else if (cause instanceof ApiClientError && cause.code === 'REGISTRATION_CONFLICT') {
      setError(message)
    } else {
      notifyError(message)
    }
  }

  useEffect(() => {
    if (countdown <= 0) return
    const timer = setTimeout(() => setCountdown((value) => value - 1), 1_000)
    return () => clearTimeout(timer)
  }, [countdown])

  const sendCode = async (form: HTMLFormElement) => {
    if (sending || countdown > 0) return
    const { email: emailError } = validateAuthFields(form, 'email')
    setFieldErrors(errors => ({ ...errors, email: emailError }))
    if (emailError) return
    setSending(true)
    try {
      await api('/api/register/send-code', { method: 'POST', body: jsonBody({ email }) })
      notify('验证码已发送')
      setCountdown(60)
    } catch (cause) {
      showError(cause, 'sendCode', form)
    } finally {
      setSending(false)
    }
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (submitting) return
    setError('')
    const element = event.currentTarget
    const errors = validateAuthFields(element)
    setFieldErrors(errors)
    if (Object.keys(errors).length) return
    const form = new FormData(element)
    const password = String(form.get('password'))
    if (password !== String(form.get('confirmPassword'))) {
      setFieldErrors({ confirmPassword: '两次输入的密码不一致' })
      document.getElementById('register-confirm-password')?.focus()
      return
    }
    setSubmitting(true)
    try {
      await api('/api/register', {
        method: 'POST',
        body: jsonBody({
          username: String(form.get('username')),
          password,
          email,
          // N05: an invite code only proves registration qualification; the
          // email verification code is always required.
          code: String(form.get('code')),
          inviteCode: invited ? inviteCode.trim() : undefined,
        }),
      })
      await refresh()
      navigate('/', { replace: true })
    } catch (cause) {
      showError(cause, 'submit', element)
    } finally {
      setSubmitting(false)
    }
  }

  if (configFailed) {
    return (
      <AuthLayout className="upd-auth" title="注册">
        <div className="content-scope">
          <button className="button" type="button" onClick={loadConfig}>重新加载</button>
          <p className="form-message"><Link to="/login">返回登录</Link></p>
        </div>
      </AuthLayout>
    )
  }
  if (mode === null) {
    return (
      <AuthLayout className="upd-auth" title="注册">
        <div className="form-stack content-scope" role="status" aria-label="正在加载注册配置">{Array.from({ length: 6 }, (_, index) => <div key={index} style={{ minHeight: 88 }}><Skeleton /></div>)}</div>
      </AuthLayout>
    )
  }
  if (mode === 'closed') {
    return (
      <AuthLayout className="upd-auth" title="注册">
        <div className="content-scope">
          <p className="form-message">当前未开放注册，请联系管理员</p>
          <p className="form-message"><Link to="/login">返回登录</Link></p>
        </div>
      </AuthLayout>
    )
  }

  return (
    <AuthLayout className="upd-auth" title="注册">
      <form className="form-stack content-scope" noValidate onSubmit={submit}>
        <FormField label="用户名" htmlFor="register-username" error={fieldErrors.username} hint="3 至 32 位字母、数字或 . _ -">
          {control => <Input {...control} name="username" autoComplete="username" minLength={3} maxLength={32} pattern="[A-Za-z0-9._\-]+" required />}
        </FormField>
        <FormField label="邮箱" htmlFor="register-email" error={fieldErrors.email}>
          {control => <Input {...control} name="email" type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} />}
        </FormField>
        <FormField label="验证码" htmlFor="register-code" error={fieldErrors.code}>
          {control => <Input {...control} name="code" pattern="[0-9]{6}" maxLength={6} inputMode="numeric" autoComplete="one-time-code" required />}
        </FormField>
        <button className="button auth-send-code" type="button" disabled={sending || countdown > 0} onClick={event => {
          if (event.currentTarget.form) void sendCode(event.currentTarget.form)
        }}>
          {countdown > 0 ? `${countdown} 秒后可重新发送` : sending ? '正在发送' : '发送验证码'}
        </button>
        <FormField label={mode === 'invite' ? "邀请码" : "邀请码（选填）"} htmlFor="register-invite-code" error={fieldErrors.inviteCode}>
          {control => <Input {...control} name="inviteCode" autoComplete="off" maxLength={128} required={mode === 'invite'} value={inviteCode} onChange={(event) => setInviteCode(event.target.value)} />}
        </FormField>
        <FormField label="密码" htmlFor="register-password" error={fieldErrors.password} hint="密码长度为 12 至 128 个字符">
          {control => <PasswordInput {...control} name="password" autoComplete="new-password" minLength={12} maxLength={128} required />}
        </FormField>
        <FormField label="确认密码" htmlFor="register-confirm-password" error={fieldErrors.confirmPassword}>
          {control => <PasswordInput {...control} name="confirmPassword" autoComplete="new-password" minLength={12} maxLength={128} required />}
        </FormField>
        <AuthFormError message={error} />
        <button className="button primary" type="submit" disabled={submitting}>
          <UserPlus aria-hidden="true" size={17} />
          {submitting ? '正在注册' : '注册'}
        </button>
      </form>
      <div className="auth-links"><p>已有账号？<Link to="/login">直接登录</Link></p></div>
    </AuthLayout>
  )
}
