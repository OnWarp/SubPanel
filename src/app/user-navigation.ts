import { createContext, useContext, useEffect, useState } from 'react'
import { matchPath } from 'react-router-dom'
import { isValidUserMobileNavigation, readUserMobileNavigation, type UserMobileDestinationId } from '../../shared/user-mobile-navigation'
import { useDownloadsEnabled } from '../features/apps/downloads-visibility'
import { useKnowledgeAccess } from '../features/kb/kb-visibility'
import { api } from './api'
import { resolveUserNavigation } from './user-destinations'
import { useUserEffectiveSettings } from './user-effective-settings'

type UserNavigation = ReturnType<typeof resolveUserNavigation>
export const UserNavigationContext = createContext<UserNavigation['directory']>([])

export function useUserDirectory() {
  return useContext(UserNavigationContext)
}

// Release rollback switch for the user dock. The admin editor and stored record remain usable.
const publishedUserNavigationEnabled = true
const refreshInterval = 60_000

function usePublishedItems(userId: string | undefined) {
  const [items, setItems] = useState<UserMobileDestinationId[]>()

  useEffect(() => {
    if (!userId) return
    const controller = new AbortController()
    let pending = false
    async function refresh() {
      if (pending) return
      pending = true
      try {
        const config = await api<{ items: unknown }>('/api/user/navigation', { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]) })
        const items = readUserMobileNavigation(config.items)
        if (!controller.signal.aborted) {
          setItems(isValidUserMobileNavigation(items) ? items : undefined)
        }
      } catch {
        // Keep the most recent successful configuration for this account.
      } finally {
        pending = false
      }
    }
    void refresh()
    const timer = window.setInterval(refresh, refreshInterval)
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
    }
  }, [userId])

  return userId ? items : undefined
}

export function useUserNavigation(userId: string | undefined, path: string, isMobile: boolean) {
  const items = usePublishedItems(publishedUserNavigationEnabled ? userId : undefined)
  const needsDirectory = matchPath('/me', path)
  const knowledgeSession = needsDirectory || (isMobile && items?.includes('knowledge')) ? (userId ?? null) : null
  const downloadsSession = needsDirectory || (isMobile && items?.includes('downloads')) ? (userId ?? null) : null
  const { access } = useKnowledgeAccess(knowledgeSession)
  const downloads = useDownloadsEnabled(downloadsSession)
  const { settings: effective } = useUserEffectiveSettings(userId)
  return resolveUserNavigation(items, {
    downloads,
    knowledge: !!access && 'categories' in access,
    nodes: effective?.nodes.pageEnabled !== false,
    subscriptions: effective?.subscriptions.pageEnabled !== false,
  }, isMobile)
}
