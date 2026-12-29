import { Input } from '../../ui/Controls'
import { PasswordInput } from '../../ui/PasswordInput'
import { LogIn } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api, ApiClientError } from '../../app/api'
import { useSession } from '../../app/session'
import { Button } from '../../ui/Button'
import { AccountField } from './AccountField'
import { useAccountValidation } from './useAccountValidation'
import { useToast } from '../../ui/Toast'
import { PasswordRecovery } from './PasswordRecovery'
import { AuthLayout } from './AuthLayout'

export function LoginPage() {
  const toast = useToast()
  const validation = useAccountValidation()
  const navigate = useNavigate()
  const { login, mailConfigured } = useSession()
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
    const target = event.currentTarget
    if (!validation.validate(target)) return
    setSubmitting(true)
    const form = new FormData(event.currentTarget)
    try {
      await login(String(form.get('username')), String(form.get('password')))
      navigate('/', { replace: true })
    } catch (cause) {
      if (cause instanceof ApiClientError && cause.code === 'INVALID_CREDENTIALS') {
        validation.report('login-password', cause.message)
      } else if (!validation.serverIssue(cause, target)) {
        toast.notifyError(cause instanceof ApiClientError ? cause.message : '登录失败')
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <AuthLayout className="upd-auth login-page" title="登录">
      <form noValidate className="form-stack content-scope" onSubmit={submit}>
        <AccountField label="用户名" htmlFor="login-username" error={validation.errorFor('login-username')}>
          {control => <Input {...control} name="username" autoComplete="username" autoFocus required />}
        </AccountField>
        <AccountField label="密码" htmlFor="login-password" error={validation.errorFor('login-password')}>
          {control => <PasswordInput {...control} name="password" autoComplete="current-password" required />}
        </AccountField>
        <Button variant="primary" type="submit" loading={submitting}>
          {!submitting && <LogIn aria-hidden="true" size={16} />}
          登录
        </Button>
        {registrationOpen ? <p className="form-message">没有账号？<Link to="/register">注册</Link></p> : null}
      </form>
      <PasswordRecovery mailConfigured={mailConfigured} />
    </AuthLayout>
  )
}
