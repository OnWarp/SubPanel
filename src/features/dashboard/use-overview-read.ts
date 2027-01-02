import { useEffect, useState } from 'react'
import { api } from '../../app/api'
import { useToast } from '../../ui/Toast'

export function useOverviewRead<T>(path: string | undefined, revision: number, failure: string) {
  const toast = useToast()
  const [result, setResult] = useState<{ path: string; value: T | null }>()
  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    void api<T>(path, { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) setResult({ path, value })
    }).catch(() => {
      if (controller.signal.aborted) return
      setResult(previous => previous?.path === path ? previous : { path, value: null })
      if (revision > 0) toast.notifyError(failure)
    })
    return () => controller.abort()
  }, [path, revision, failure, toast])
  return result?.path === path ? result?.value : undefined
}
