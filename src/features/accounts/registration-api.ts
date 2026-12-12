import { api, ApiClientError } from '../../app/api'

export type RegistrationMode = 'closed' | 'invite' | 'open'

export type RegistrationField = 'username' | 'email' | 'code' | 'inviteCode' | 'password' | 'confirmPassword'

const registrationFields = {
  USERNAME_TAKEN: 'username',
  EMAIL_TAKEN: 'email',
  INVALID_EMAIL: 'email',
  EMAIL_DOMAIN_NOT_ALLOWED: 'email',
  INVITE_CODE_REQUIRED: 'inviteCode',
  INVALID_INVITE_CODE: 'inviteCode',
  INVITE_CODE_DISABLED: 'inviteCode',
  INVITE_CODE_EXPIRED: 'inviteCode',
  INVITE_CODE_EXHAUSTED: 'inviteCode',
  NO_PENDING_CODE: 'code',
  CODE_EXPIRED: 'code',
  INVALID_CODE: 'code',
} satisfies Record<string, RegistrationField>

export function registrationErrorField(cause: unknown, action: 'submit' | 'sendCode'): RegistrationField | null {
  if (!(cause instanceof ApiClientError)) return null
  if (cause.code === 'TOO_MANY_ATTEMPTS') return action === 'submit' ? 'code' : null
  // F12: the conflict response is deliberately non-distinguishing, so it is
  // shown as a form-level message instead of a field error.
  if (cause.code === 'REGISTRATION_CONFLICT') return null
  if (cause.code === 'VALIDATION_FAILED') {
    const errors = (cause.details as { fieldErrors?: Record<string, unknown> } | undefined)?.fieldErrors
    const fields = ['username', 'email', 'code', 'inviteCode', 'password'] as const
    return fields.find(field => Array.isArray(errors?.[field]) && errors[field].length > 0) ?? null
  }
  return Object.hasOwn(registrationFields, cause.code)
    ? registrationFields[cause.code as keyof typeof registrationFields] : null
}

export async function readRegistrationConfig(signal: AbortSignal) {
  try {
    return await api<{ mode: RegistrationMode }>('/api/register/config', { signal })
  } catch {
    return { mode: null }
  }
}
