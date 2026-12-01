import { useEffect, useState } from 'react'
import { api } from '../../app/api'

type AppsVisibilityResponse = {
  downloadsEnabled: boolean
}

export function useDownloadsEnabled(sessionKey: string | null = 'page'): boolean {
  const [enabled, setEnabled] = useState<{ sessionKey: string; enabled: boolean } | null>(null)

  useEffect(() => {
    if (sessionKey === null) return
    const controller = new AbortController()
    void api<AppsVisibilityResponse>('/api/apps', { signal: controller.signal }).then((response) => {
      if (!controller.signal.aborted) setEnabled({ sessionKey, enabled: response.downloadsEnabled })
    }).catch(() => undefined)
    return () => controller.abort()
  }, [sessionKey])

  return enabled?.sessionKey === sessionKey && enabled.enabled
}
