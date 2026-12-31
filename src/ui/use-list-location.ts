import { useCallback } from 'react'
import { useSearchParams } from 'react-router-dom'

// Share only non-sensitive list state. Search terms may contain account details.
export function useListLocation<T extends string>(statuses: readonly T[]) {
  const [params, navigate] = useSearchParams()
  const status: T | 'all' = statuses.find(value => value === params.get('status')) ?? 'all'
  const requested = Number(params.get('page'))
  const page = Number.isSafeInteger(requested) && requested > 0 && requested <= 1_000_000 ? requested : 1

  const update = useCallback((nextPage: number, nextStatus: string, replace: boolean) => {
    const next = new URLSearchParams(params)
    if (nextPage === 1) next.delete('page')
    else next.set('page', String(nextPage))
    if (nextStatus === 'all') next.delete('status')
    else next.set('status', nextStatus)
    if (next.toString() !== params.toString()) navigate(next, { replace })
  }, [params, navigate])

  const setPage = useCallback((value: number, replace = false) => update(value, status, replace), [update, status])
  const setStatus = (value: string) => {
    if (value === 'all' || statuses.some(item => item === value)) update(1, value, false)
  }
  return { page, setPage, status, setStatus } as const
}
