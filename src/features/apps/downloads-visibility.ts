import { useEffect, useState } from 'react'
import { api } from '../../app/api'

type AppsVisibilityResponse = {
  downloadsEnabled: boolean
}

export function useDownloadsEnabledState(sessionKey: string | null = 'page'): { enabled: boolean; known: boolean } {
  const [enabled, setEnabled] = useState<{ sessionKey: string; enabled: boolean } | null>(null)

  useEffect(() => {
    if (sessionKey === null) return
    const controller = new AbortController()
    void api<AppsVisibilityResponse>('/api/apps', { signal: controller.signal }).then((response) => {
      if (!controller.signal.aborted) setEnabled({ sessionKey, enabled: response.downloadsEnabled })
    }).catch(() => undefined)
    return () => controller.abort()
  }, [sessionKey])

  const known = enabled?.sessionKey === sessionKey
  return { enabled: known && enabled.enabled, known }
}

export function useDownloadsEnabled(sessionKey: string | null = 'page'): boolean {
  return useDownloadsEnabledState(sessionKey).enabled
}
