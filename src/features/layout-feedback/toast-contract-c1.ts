import { useMemo } from 'react'
import { useToast } from '../../ui/Toast'

export type ContractToastApi = {
  notify(message: string): void
  notifyError(message: string): void
  start(id: string, message: string): void
  update(id: string, message: string): void
  succeed(id: string, message: string): void
  fail(id: string, message: string, options?: { retry?: () => void; persistent?: boolean }): void
  dismiss(id?: string): void
}

type CompatibleToast = Pick<ContractToastApi, 'notify' | 'notifyError' | 'dismiss'> & Partial<ContractToastApi>

export function adaptContractToast(toast: CompatibleToast): ContractToastApi {
  if (toast.start && toast.update && toast.succeed && toast.fail) return toast as ContractToastApi

  return {
    notify: toast.notify,
    notifyError: toast.notifyError,
    start: (_id, message) => toast.notify(message),
    update: (_id, message) => toast.notify(message),
    succeed: (_id, message) => toast.notify(message),
    fail: (_id, message) => toast.notifyError(message),
    // The legacy API can only clear the whole viewport.
    dismiss: id => { if (id === undefined) toast.dismiss() },
  }
}

export function useContractToast(): ContractToastApi {
  const toast = useToast()
  return useMemo(() => adaptContractToast(toast), [toast])
}
