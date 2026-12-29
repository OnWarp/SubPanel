import { Input } from '../../ui/Controls'
import { PasswordInput } from '../../ui/PasswordInput'
import { LogIn } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api, ApiClientError, errorMessage } from '../../app/api'
import { useSession } from '../../app/session'
import { Button } from '../../ui/Button'
import { FormField } from '../../ui/FormField'
import { PasswordRecovery } from './PasswordRecovery'
import { useToast } from '../../ui/Toast'
import { AuthFormError, AuthLayout } from './AuthLayout'

export function LoginPage() {
  const navigate = useNavigate()
  const { login, mailConfigured } = useSession()
  const { notifyError } = useToast()
  const username = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [registrationOpen, setRegistrationOpen] = useState(false)

  useEffect(() => {
    api<{ mode: string }>('/api/register/config')
      .then(({ mode }) => setRegistrationOpen(mode !== 'closed'))
      .catch(cause => {
        setRegistrationOpen(false)
        notifyError(errorMessage(cause, '注册状态读取失败'))
      })
  }, [notifyError])

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (submitting) return
    setError('')
    setSubmitting(true)
    const form = new FormData(event.currentTarget)
    try {
      await login(String(form.get('username')), String(form.get('password')))
      navigate('/', { replace: true })
    } catch (cause) {
      if (cause instanceof ApiClientError && cause.code === 'INVALID_CREDENTIALS') {
        setError(cause.message)
        document.getElementById('login-password')?.focus()
      } else {
        notifyError(errorMessage(cause, '登录失败'))
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <AuthLayout className="upd-auth login-page" title="登录">
      <form className="form-stack content-scope" onSubmit={submit}>
        <FormField label="用户名" htmlFor="login-username">
          <Input id="login-username" ref={username} name="username" autoComplete="username" maxLength={320} required />
        </FormField>
        <FormField label="密码" htmlFor="login-password">
          <PasswordInput id="login-password" name="password" autoComplete="current-password" aria-describedby={error ? 'login-error' : undefined} required />
        </FormField>
        <div id="login-error"><AuthFormError message={error} /></div>
        <Button variant="primary" type="submit" loading={submitting}>
          {!submitting && <LogIn aria-hidden="true" size={16} />}
          {submitting ? '正在登录' : '登录'}
        </Button>
      </form>
      <div className="auth-links">
        {registrationOpen && <p>没有账号？<Link to="/register">注册</Link></p>}
        <PasswordRecovery mailConfigured={mailConfigured} loginInput={username} />
      </div>
    </AuthLayout>
  )
}
