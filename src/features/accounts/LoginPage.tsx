import { Input } from '../../ui/Controls'
import { PasswordInput } from '../../ui/PasswordInput'
import { LogIn } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api, ApiClientError } from '../../app/api'
import { useSession } from '../../app/session'
import { Button } from '../../ui/Button'
import { FormField } from '../../ui/FormField'
import { PasswordRecovery } from './PasswordRecovery'
import { AuthLayout } from './AuthLayout'

export function LoginPage() {
  const navigate = useNavigate()
  const { login, mailConfigured } = useSession()
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [registrationOpen, setRegistrationOpen] = useState(false)

  useEffect(() => {
    api<{ mode: string }>('/api/register/config')
      .then(({ mode }) => setRegistrationOpen(mode !== 'closed'))
      .catch(() => setRegistrationOpen(false))
  }, [])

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
      setError(cause instanceof ApiClientError ? cause.message : '登录失败')
      document.getElementById('login-password')?.focus()
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <AuthLayout className="upd-auth login-page" title="登录">
      <form className="form-stack content-scope" onSubmit={submit}>
        <FormField label="用户名" htmlFor="login-username">
          <Input id="login-username" name="username" autoComplete="username" autoFocus required />
        </FormField>
        <FormField label="密码" htmlFor="login-password" error={error}>
          <PasswordInput id="login-password" name="password" autoComplete="current-password" required />
        </FormField>
        <Button variant="primary" type="submit" loading={submitting}>
          {!submitting && <LogIn aria-hidden="true" size={16} />}
          {submitting ? '正在登录' : '登录'}
        </Button>
        {registrationOpen ? <p className="form-message">没有账号？<Link to="/register">注册</Link></p> : null}
      </form>
      <PasswordRecovery mailConfigured={mailConfigured} />
    </AuthLayout>
  )
}
