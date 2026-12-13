import { Input } from '../../ui/Controls'
import { PasswordInput } from '../../ui/PasswordInput'
import { UserPlus } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { api, ApiClientError, jsonBody } from '../../app/api'
import { useSession } from '../../app/session'
import { FormField } from '../../ui/FormField'
import { AuthLayout } from './AuthLayout'
import { readRegistrationConfig, registrationErrorField, type RegistrationField, type RegistrationMode } from './registration-api'

export function RegisterPage({ initialMode = null }: { initialMode?: RegistrationMode | null } = {}) {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const [inviteCode, setInviteCode] = useState(params.get('inviteCode') ?? '')
  const { refresh } = useSession()
  const [mode, setMode] = useState<RegistrationMode | null>(initialMode)
  const invited = mode === 'invite' || inviteCode.trim() !== ''
  const [configError, setConfigError] = useState('')
  const [email, setEmail] = useState('')
  const [countdown, setCountdown] = useState(0)
  const [sending, setSending] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [errorField, setErrorField] = useState<RegistrationField | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const [configAttempt, setConfigAttempt] = useState(0)
  const loadConfig = () => {
    setConfigError('')
    setMode(null)
    setConfigAttempt(attempt => attempt + 1)
  }

  useEffect(() => {
    const controller = new AbortController()
    void readRegistrationConfig(controller.signal).then(result => {
      if (controller.signal.aborted) return
      if (result.mode === null) setConfigError('注册状态读取失败')
      else setMode(result.mode)
    })
    return () => controller.abort()
  }, [configAttempt])

  function showError(cause: unknown, action: 'submit' | 'sendCode') {
    const field = registrationErrorField(cause, action)
    const input = field ? document.querySelector<HTMLInputElement>(`[name="${field}"]`) : null
    setErrorField(input ? field : null)
    setError(cause instanceof ApiClientError ? cause.message : action === 'submit' ? '注册失败' : '验证码发送失败')
    input?.focus()
  }

  useEffect(() => {
    if (countdown <= 0) return
    const timer = setTimeout(() => setCountdown((value) => value - 1), 1_000)
    return () => clearTimeout(timer)
  }, [countdown])

  const sendCode = async () => {
    setError('')
    setNotice('')
    setSending(true)
    try {
      await api('/api/register/send-code', { method: 'POST', body: jsonBody({ email }) })
      setNotice('验证码已发送，请查看邮箱')
      setCountdown(60)
    } catch (cause) {
      showError(cause, 'sendCode')
    } finally {
      setSending(false)
    }
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError('')
    const form = new FormData(event.currentTarget)
    const password = String(form.get('password'))
    if (password !== String(form.get('confirmPassword'))) {
      setErrorField('confirmPassword')
      setError('两次输入的密码不一致')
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
      showError(cause, 'submit')
    } finally {
      setSubmitting(false)
    }
  }

  if (configError) {
    return (
      <AuthLayout className="upd-auth" title="注册">
        <div className="content-scope">
          <p className="form-message error" role="alert">{configError}</p>
          <button className="button" type="button" onClick={loadConfig}>重新加载</button>
          <p className="form-message"><Link to="/login">返回登录</Link></p>
        </div>
      </AuthLayout>
    )
  }
  if (mode === null) {
    return (
      <AuthLayout className="upd-auth" title="注册">
        <p className="content-scope form-message" role="status">正在加载</p>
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
      <form className="form-stack content-scope" onSubmit={submit}>
        {error && !errorField && <p className="form-message error" role="alert">{error}</p>}
        <FormField label="用户名" htmlFor="register-username" error={errorField === 'username' ? error : undefined}>
          {control => <>
            <Input {...control} name="username" autoComplete="username" minLength={3} maxLength={32} pattern="[A-Za-z0-9._-]+" autoFocus required />
            <p className="profile-hint">3 至 32 位字母、数字或 . _ -</p>
          </>}
        </FormField>
        <FormField label="邮箱" htmlFor="register-email" error={errorField === 'email' ? error : undefined}>
          {control => <Input {...control} name="email" type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} />}
        </FormField>
        <FormField label="验证码" htmlFor="register-code" error={errorField === 'code' ? error : undefined}>
          {control => <Input {...control} name="code" inputMode="numeric" autoComplete="one-time-code" required />}
        </FormField>
        <button className="button" type="button" disabled={sending || countdown > 0 || email === ''} onClick={sendCode}>
          {countdown > 0 ? `${countdown} 秒后可重新发送` : sending ? '正在发送' : '发送验证码'}
        </button>
        <FormField label={mode === 'invite' ? "邀请码" : "邀请码（选填）"} htmlFor="register-invite-code" error={errorField === 'inviteCode' ? error : undefined}>
          {control => <Input {...control} name="inviteCode" autoComplete="off" required={mode === 'invite'} value={inviteCode} onChange={(event) => setInviteCode(event.target.value)} />}
        </FormField>
        {invited ? <p className="profile-hint">邀请码仅用于验证注册资格，邮箱仍需通过验证码确认</p> : null}
        <FormField label="密码" htmlFor="register-password" error={errorField === 'password' ? error : undefined}>
          {control => <>
            <PasswordInput {...control} name="password" autoComplete="new-password" minLength={12} maxLength={128} required />
            <p className="profile-hint">密码长度为 12 至 128 个字符</p>
          </>}
        </FormField>
        <FormField label="确认密码" htmlFor="register-confirm-password" error={errorField === 'confirmPassword' ? error : undefined}>
          {control => <PasswordInput {...control} name="confirmPassword" autoComplete="new-password" minLength={12} maxLength={128} required />}
        </FormField>
        {notice ? <p className="form-message" role="status">{notice}</p> : null}
        <button className="button primary" type="submit" disabled={submitting}>
          <UserPlus aria-hidden="true" size={17} />
          {submitting ? '正在注册' : '注册'}
        </button>
        <p className="form-message">已有账号？<Link to="/login">直接登录</Link></p>
      </form>
    </AuthLayout>
  )
}
