import { useEffect, useState } from 'react'
import { api } from '../../app/api'

type AppsVisibilityResponse = {
  downloadsEnabled: boolean
}

export function useDownloadsEnabled(): boolean {
  const [enabled, setEnabled] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    void api<AppsVisibilityResponse>('/api/apps', { signal: controller.signal }).then((response) => {
      if (!controller.signal.aborted) setEnabled(response.downloadsEnabled)
    }).catch(() => undefined)
    return () => controller.abort()
  }, [])

  return enabled
}
