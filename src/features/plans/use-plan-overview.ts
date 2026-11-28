import { useCallback, useEffect, useState } from 'react'
import { peekApi, watchApi } from '../../app/api'
import { errorText, type PlanOverview } from './my-plan-model'

type State<T> = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready'; data: T }
const requestOptions = { cache: 'no-store' } satisfies RequestInit

export function usePlanResource<T>(path: string, fallbackError: string) {
  const [result, setResult] = useState<{ path: string; state: State<T> }>()
  const [revision, setRevision] = useState(0)
  const reload = useCallback(() => setRevision(value => value + 1), [])
  const cached = result?.path === path ? undefined : peekApi<T>(path, requestOptions)
  const state: State<T> = result?.path === path ? result.state
    : cached === undefined ? { kind: 'loading' } : { kind: 'ready', data: cached }

  useEffect(() => {
    const controller = new AbortController()
    void watchApi<T>(path, data => setResult({ path, state: { kind: 'ready', data } }),
      { ...requestOptions, signal: controller.signal })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setResult({ path, state: { kind: 'error', message: errorText(cause, fallbackError) } })
        }
      })
    return () => controller.abort()
  }, [path, fallbackError, revision])

  return { state, reload }
}

export function usePlanOverview() {
  return usePlanResource<PlanOverview>('/api/me/overview', '无法加载套餐')
}
