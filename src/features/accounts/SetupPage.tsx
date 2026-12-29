import { Input } from '../../ui/Controls'
import { KeyRound } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, ApiClientError, jsonBody } from '../../app/api'
import { useSession } from '../../app/session'
import { AccountField } from './AccountField'
import { useAccountValidation } from './useAccountValidation'
import { useToast } from '../../ui/Toast'
import { AuthLayout } from './AuthLayout'

export function SetupPage() {
  const toast = useToast()
  const validation = useAccountValidation()
  const navigate = useNavigate()
  const { refresh } = useSession()
  const [submitting, setSubmitting] = useState(false)

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const target = event.currentTarget
    if (!validation.validate(target)) return
    setSubmitting(true)
    const form = new FormData(event.currentTarget)
    try {
      await api('/api/setup', {
        method: 'POST',
        body: jsonBody({
          username: form.get('username'),
          password: form.get('password'),
          setupSecret: form.get('setupSecret'),
        }),
      })
      toast.notify('管理员已创建')
      await refresh()
      navigate('/login', { replace: true })
    } catch (cause) {
      if (!validation.serverIssue(cause, target)) toast.notifyError(cause instanceof ApiClientError ? cause.message : '初始化失败，请检查输入后重试')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <AuthLayout title="初始化管理员">
      <form noValidate className="form-stack content-scope" onSubmit={submit}>
        <AccountField label="管理员用户名" htmlFor="setup-username" error={validation.errorFor('setup-username')}>
          {control => <Input {...control} name="username" autoComplete="username" minLength={3} maxLength={32} required />}
        </AccountField>
        <AccountField label="管理员密码" htmlFor="setup-password" error={validation.errorFor('setup-password')}>
          {control => <Input {...control} name="password" type="password" autoComplete="new-password" minLength={12} maxLength={128} required />}
        </AccountField>
        <AccountField label="初始化密钥" htmlFor="setup-secret" error={validation.errorFor('setup-secret')}>
          {control => <Input {...control} name="setupSecret" type="password" autoComplete="off" required />}
        </AccountField>
        <button className="button primary" type="submit" disabled={submitting}>
          <KeyRound aria-hidden="true" size={17} />
          创建
        </button>
      </form>
    </AuthLayout>
  )
}
