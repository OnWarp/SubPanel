import { Skeleton } from '../../ui/LoadingState'
import { Input } from '../../ui/Controls'
import { PasswordInput } from '../../ui/PasswordInput'
import { UserPlus } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { api, ApiClientError, jsonBody } from '../../app/api'
import { useSession } from '../../app/session'
import { AccountField } from './AccountField'
import { useAccountValidation } from './useAccountValidation'
import { useToast } from '../../ui/Toast'
import { AuthLayout } from './AuthLayout'
import { readRegistrationConfig, registrationErrorField, type RegistrationMode } from './registration-api'

export function RegisterPage({ initialMode = null }: { initialMode?: RegistrationMode | null } = {}) {
  const toast = useToast()
  const validation = useAccountValidation()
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
    const message = (cause instanceof ApiClientError && cause.message) ||
      (field === 'inviteCode' ? '邀请码无效或已失效' : action === 'submit' ? '注册失败' : '验证码发送失败')
    if (input) {
      if (action === 'sendCode' && toast.start) toast.dismiss('register-code')
      validation.report(input.id, message)
    } else if (action === 'sendCode' && toast.fail) toast.fail('register-code', message)
    else toast.notifyError(message)
  }

  useEffect(() => {
    if (countdown <= 0) return
    const timer = setTimeout(() => setCountdown((value) => value - 1), 1_000)
    return () => clearTimeout(timer)
  }, [countdown])

  const sendCode = async () => {
    const form = document.getElementById('register-email')?.closest('form')
    if (!form || !validation.validate(form, 'register-email')) return
    toast.start?.('register-code', '正在发送验证码')
    setSending(true)
    try {
      await api('/api/register/send-code', { method: 'POST', body: jsonBody({ email }) })
      if (toast.succeed) toast.succeed('register-code', '验证码已发送')
      else toast.notify('验证码已发送')
      setCountdown(60)
    } catch (cause) {
      showError(cause, 'sendCode')
    } finally {
      setSending(false)
    }
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!validation.validate(event.currentTarget)) return
    const form = new FormData(event.currentTarget)
    const password = String(form.get('password'))
    if (password !== String(form.get('confirmPassword'))) {
      validation.report('register-confirm-password', '两次输入的密码不一致')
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
      <form noValidate className="form-stack content-scope" onSubmit={submit}>
        <AccountField label="用户名" htmlFor="register-username" error={validation.errorFor('register-username')}>
          {control => <>
            <Input {...control} name="username" autoComplete="username" minLength={3} maxLength={32} pattern="[A-Za-z0-9._-]+" autoFocus required />
            <p className="profile-hint">3 至 32 位字母、数字或 . _ -</p>
          </>}
        </AccountField>
        <AccountField label="邮箱" htmlFor="register-email" error={validation.errorFor('register-email')}>
          {control => <Input {...control} name="email" type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} />}
        </AccountField>
        <AccountField label="验证码" htmlFor="register-code" error={validation.errorFor('register-code')}>
          {control => <Input {...control} name="code" inputMode="numeric" autoComplete="one-time-code" required />}
        </AccountField>
        <button className="button" type="button" style={{ width: '100%' }} disabled={sending || countdown > 0 || email === ''} onClick={sendCode}>
          {countdown > 0 ? `${countdown} 秒后可重新发送` : '发送验证码'}
        </button>
        <AccountField label={mode === 'invite' ? "邀请码" : "邀请码（选填）"} htmlFor="register-invite-code" error={validation.errorFor('register-invite-code')}>
          {control => <Input {...control} name="inviteCode" autoComplete="off" required={mode === 'invite'} value={inviteCode} onChange={(event) => setInviteCode(event.target.value)} />}
        </AccountField>
        <p className="profile-hint" style={{ visibility: invited ? 'visible' : 'hidden' }}>邮箱仍需验证码确认</p>
        <AccountField label="密码" htmlFor="register-password" error={validation.errorFor('register-password')}>
          {control => <>
            <PasswordInput {...control} name="password" autoComplete="new-password" minLength={12} maxLength={128} required />
            <p className="profile-hint">密码长度为 12 至 128 个字符</p>
          </>}
        </AccountField>
        <AccountField label="确认密码" htmlFor="register-confirm-password" error={validation.errorFor('register-confirm-password')}>
          {control => <PasswordInput {...control} name="confirmPassword" autoComplete="new-password" minLength={12} maxLength={128} required />}
        </AccountField>
        <button className="button primary" type="submit" disabled={submitting}>
          <UserPlus aria-hidden="true" size={17} />
          {submitting ? '正在注册' : '注册'}
        </button>
        <p className="form-message">已有账号？<Link to="/login">直接登录</Link></p>
      </form>
    </AuthLayout>
  )
}
