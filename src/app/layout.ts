import { useSyncExternalStore } from 'react'

export const MOBILE_MEDIA_QUERY = '(width < 768px)'

function viewportQuery(media: string) {
  function subscribe(onChange: () => void) {
    const query = window.matchMedia(media)
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }
  const matches = () => window.matchMedia(media).matches
  return function useViewportQuery() {
    return useSyncExternalStore(subscribe, matches, () => false)
  }
}

export const useMobileViewport = viewportQuery(MOBILE_MEDIA_QUERY)
export const useTabletSidebar = viewportQuery('(768px <= width <= 1024px)')
