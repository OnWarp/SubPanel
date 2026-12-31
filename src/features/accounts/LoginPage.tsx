import { accountServerIssue } from './useAccountValidation'
import { FormField } from '../../ui/FormField'
import { Input } from '../../ui/Controls'
import { PasswordInput } from '../../ui/PasswordInput'
import { LogIn } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api, ApiClientError, errorMessage } from '../../app/api'
import { useSession } from '../../app/session'
import { Button } from '../../ui/Button'
import { useToast } from '../../ui/Toast'
import { PasswordRecovery } from './PasswordRecovery'
import { AuthFormError, AuthLayout, validateAuthFields, type AuthErrors } from './AuthLayout'

export function LoginPage() {
  const navigate = useNavigate()
  const { login, mailConfigured } = useSession()
  const { notifyError } = useToast()
  const username = useRef<HTMLInputElement>(null)
  const [fieldErrors, setFieldErrors] = useState<AuthErrors>({})
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [registrationOpen, setRegistrationOpen] = useState(false)

  useEffect(() => {
    if (document.activeElement === document.body && window.matchMedia('(pointer: fine) and (min-width: 768px)').matches) {
      username.current?.focus({ preventScroll: true })
    }
  }, [])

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
    const element = event.currentTarget
    if (submitting) return
    setError('')
    const errors = validateAuthFields(element)
    setFieldErrors(errors)
    if (Object.keys(errors).length) return
    setSubmitting(true)
    const form = new FormData(element)
    try {
      await login(String(form.get('username')), String(form.get('password')))
      navigate('/', { replace: true })
    } catch (cause) {
      if (cause instanceof ApiClientError && cause.code === 'INVALID_CREDENTIALS') {
        setError(cause.message)
        document.getElementById('login-password')?.focus()
      } else {
        const issue = accountServerIssue(cause, element)
        if (issue) {
          setFieldErrors({ [issue.input.name]: issue.message })
          issue.input.focus()
          return
        }
        notifyError(errorMessage(cause, '登录失败'))
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <AuthLayout className="upd-auth login-page" title="登录">
      <form className="form-stack content-scope" noValidate onSubmit={submit}>
        <FormField label="用户名" htmlFor="login-username" error={fieldErrors.username}>
          {control => <Input {...control} ref={username} name="username" autoComplete="username" maxLength={320} required />}
        </FormField>
        <FormField label="密码" htmlFor="login-password" error={fieldErrors.password}>
          {control => <PasswordInput {...control} name="password" autoComplete="current-password"
            aria-describedby={error ? 'login-error' : control['aria-describedby']} minLength={12} maxLength={128} required />}
        </FormField>
        <AuthFormError id="login-error" message={error} />
        <Button variant="primary" type="submit" loading={submitting}>
          {!submitting && <LogIn aria-hidden="true" size={16} />}
          登录
        </Button>
      </form>
      <div className="auth-links">
        {registrationOpen && <p>没有账号？<Link to="/register">注册</Link></p>}
        <PasswordRecovery mailConfigured={mailConfigured} loginInput={username} />
      </div>
    </AuthLayout>
  )
}
