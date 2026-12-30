import { accountServerIssue } from './useAccountValidation'
import { Input } from '../../ui/Controls'
import { KeyRound } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, ApiClientError, errorMessage, jsonBody } from '../../app/api'
import { useSession } from '../../app/session'
import { FormField } from '../../ui/FormField'
import { PasswordInput } from '../../ui/PasswordInput'
import { useToast } from '../../ui/Toast'
import { AuthLayout, validateAuthFields, type AuthErrors } from './AuthLayout'

export function SetupPage() {
  const navigate = useNavigate()
  const { refresh } = useSession()
  const { notify, notifyError } = useToast()
  const [errors, setErrors] = useState<AuthErrors>({})
  const [submitting, setSubmitting] = useState(false)

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (submitting) return
    const element = event.currentTarget
    const invalid = validateAuthFields(element)
    setErrors(invalid)
    if (Object.keys(invalid).length) return
    setSubmitting(true)
    const form = new FormData(element)
    try {
      await api('/api/setup', {
        method: 'POST',
        body: jsonBody({
          username: form.get('username'),
          password: form.get('password'),
          setupSecret: form.get('setupSecret'),
        }),
      })
      await refresh()
      navigate('/login', { replace: true })
      notify('管理员已创建')
    } catch (cause) {
      const message = errorMessage(cause, '初始化失败')
      if (cause instanceof ApiClientError && cause.code === 'SETUP_FORBIDDEN') {
        setErrors({ setupSecret: message })
        document.getElementById('setup-secret')?.focus()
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
      setSubmitting(false)
    }
  }

  return (
    <AuthLayout title="初始化管理员">
      <form className="form-stack content-scope" noValidate onSubmit={submit}>
        <FormField label="管理员用户名" htmlFor="setup-username" error={errors.username}>
          {control => <Input {...control} name="username" autoComplete="username" pattern="[A-Za-z0-9._\-]+" minLength={3} maxLength={32} required />}
        </FormField>
        <FormField label="管理员密码" htmlFor="setup-password" error={errors.password}>
          {control => <PasswordInput {...control} name="password" autoComplete="new-password" minLength={12} maxLength={128} required />}
        </FormField>
        <FormField label="初始化密钥" htmlFor="setup-secret" error={errors.setupSecret}>
          {control => <Input {...control} name="setupSecret" type="password" autoComplete="off" maxLength={512} required />}
        </FormField>
        <button className="button primary" type="submit" disabled={submitting}>
          <KeyRound aria-hidden="true" size={17} />
          {submitting ? '正在创建' : '创建'}
        </button>
      </form>
    </AuthLayout>
  )
}
