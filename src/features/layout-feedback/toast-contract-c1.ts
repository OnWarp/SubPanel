// Remove the legacy fallback when line A's Toast API is integrated.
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

export function useContractToast(): ContractToastApi {
  const toast: Partial<ContractToastApi> & ReturnType<typeof useToast> = useToast()
  return useMemo(() => {
    if (toast.start && toast.update && toast.succeed && toast.fail) return toast as ContractToastApi

    return {
      notify: toast.notify,
      notifyError: toast.notifyError,
      start: (_id, message) => toast.notify(message),
      update: (_id, message) => toast.notify(message),
      succeed: (_id, message) => toast.notify(message),
      fail: (_id, message) => toast.notifyError(message),
      dismiss: id => { if (id === undefined) toast.dismiss() },
    }
  }, [toast])
}
