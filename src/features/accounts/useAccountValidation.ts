import { useState } from 'react'
import { ApiClientError } from '../../app/api'

export function useAccountValidation() {
  const [issue, setIssue] = useState({ id: '', message: '' })
  function report(id: string, message: string) {
    setIssue({ id, message })
    document.getElementById(id)?.focus()
  }
  function validate(form: HTMLFormElement, only?: string) {
    setIssue({ id: '', message: '' })
    for (const input of form.querySelectorAll('input')) {
      if (only && input.id !== only) continue
      if (!input.validity.valid || (input.required && !input.value.trim() && input.type !== 'password')) {
        report(input.id, input.validationMessage || '请填写此项')
        return false
      }
    }
    return true
  }
  function serverIssue(cause: unknown, form: HTMLFormElement) {
    const issue = accountServerIssue(cause, form)
    if (!issue) return false
    report(issue.input.id, issue.message)
    return true
  }
  return { validate, report, serverIssue, clear: () => setIssue({ id: '', message: '' }),
    errorFor: (id: string) => issue.id === id ? issue.message : '' }
}

export function accountServerIssue(cause: unknown, form: HTMLFormElement) {
  if (!(cause instanceof ApiClientError) || cause.status >= 500) return
  const fields = (cause.details as { fieldErrors?: Record<string, string[]> } | undefined)?.fieldErrors
  const names: Record<string, string> = {
    INVALID_PASSWORD: 'currentPassword', SETUP_FORBIDDEN: 'setupSecret',
    INVALID_EMAIL: 'email', EMAIL_TAKEN: 'email', EMAIL_DOMAIN_NOT_ALLOWED: 'email',
    INVALID_CODE: 'code', CODE_EXPIRED: 'code', NO_PENDING_CODE: 'code',
  }
  for (const input of form.querySelectorAll('input')) {
    const detail = fields?.[input.name]?.[0]
    if (detail || input.name === names[cause.code]) return { input, message: detail || cause.message }
  }
}
