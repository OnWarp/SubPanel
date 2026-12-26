import { createContext, useContext, useEffect, useState } from 'react'
import { matchPath } from 'react-router-dom'
import { isValidUserMobileNavigation, readUserMobileNavigation, type UserMobileDestinationId } from '../../shared/user-mobile-navigation'
import { useDownloadsEnabledState } from '../features/apps/downloads-visibility'
import { useKnowledgeAccess } from '../features/kb/kb-visibility'
import { api } from './api'
import { resolveUserNavigation, type UserNavigationCapabilities } from './user-destinations'
import { useUserEffectiveSettings } from './user-effective-settings'

type UserNavigation = ReturnType<typeof resolveUserNavigation>
export const UserNavigationContext = createContext<UserNavigation['directory']>([])

export function useUserDirectory() {
  return useContext(UserNavigationContext)
}

// Release rollback switch for the user dock. The admin editor and stored record remain usable.
const publishedUserNavigationEnabled = true
const refreshInterval = 60_000

// The published dock configuration lives on the server, so the first frame
// used to render the default buttons and swap in the custom ones once the
// fetch landed. Cache the last known configuration per account (items plus
// the capability flags that filter them) and render from the cache on the
// first frame; the server response then corrects and re-syncs the cache.
// Without a cache the dock reports not-ready so the shell shows a skeleton
// instead of flashing the defaults.
type CachedNavigation = {
  items: UserMobileDestinationId[]
  capabilities: Required<UserNavigationCapabilities>
}

function cacheKey(userId: string) {
  return `subpanel:user-navigation:${encodeURIComponent(userId)}`
}

function readCache(userId: string | undefined): CachedNavigation | undefined {
  if (!userId) return undefined
  try {
    const raw = localStorage.getItem(cacheKey(userId))
    if (!raw) return undefined
    const value = JSON.parse(raw) as Partial<CachedNavigation>
    if (!isValidUserMobileNavigation(value.items)) return undefined
    const capabilities = value.capabilities
    return {
      items: [...value.items],
      capabilities: {
        knowledge: capabilities?.knowledge === true,
        downloads: capabilities?.downloads === true,
        nodes: capabilities?.nodes !== false,
        subscriptions: capabilities?.subscriptions !== false,
      },
    }
  } catch {
    return undefined
  }
}

function writeCache(userId: string, cached: CachedNavigation) {
  try {
    localStorage.setItem(cacheKey(userId), JSON.stringify(cached))
  } catch { /* storage unavailable */ }
}

function usePublishedItems(userId: string | undefined) {
  const [loaded, setLoaded] = useState<{ userId: string; items: UserMobileDestinationId[] | undefined }>()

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
        if (!controller.signal.aborted && userId) {
          setLoaded({ userId, items: isValidUserMobileNavigation(items) ? items : undefined })
        }
      } catch {
        // Keep the most recent successful configuration for this account.
        // A failed first fetch still settles, so the dock falls back to the
        // defaults instead of holding the skeleton forever.
        if (!controller.signal.aborted && userId) {
          setLoaded(previous => previous?.userId === userId ? previous : { userId, items: undefined })
        }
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

  // Keyed by account: switching accounts never shows the previous dock, the
  // new account renders from its own cache on the first frame.
  const fromServer = loaded?.userId === userId ? loaded?.items : undefined
  return { items: fromServer, settled: loaded?.userId === userId }
}

export function useUserNavigation(userId: string | undefined, path: string, isMobile: boolean) {
  const enabledUserId = publishedUserNavigationEnabled ? userId : undefined
  const { items: serverItems, settled } = usePublishedItems(enabledUserId)
  const cached = readCache(enabledUserId)
  const items = serverItems ?? cached?.items
  const needsDirectory = matchPath('/me', path)
  const knowledgeSession = needsDirectory || (isMobile && items?.includes('knowledge')) ? (userId ?? null) : null
  const downloadsSession = needsDirectory || (isMobile && items?.includes('downloads')) ? (userId ?? null) : null
  const { access } = useKnowledgeAccess(knowledgeSession)
  const downloadsState = useDownloadsEnabledState(downloadsSession)
  const { settings: effective, failed: effectiveFailed } = useUserEffectiveSettings(userId)

  // Capability flags the server has not answered yet fall back to the cached
  // values, so a custom knowledge/downloads entry does not pop in late.
  const capabilities: Required<UserNavigationCapabilities> = {
    knowledge: access ? 'categories' in access : cached?.capabilities.knowledge ?? false,
    downloads: downloadsState.known ? downloadsState.enabled : cached?.capabilities.downloads ?? false,
    nodes: effective || effectiveFailed
      ? effective?.nodes.pageEnabled !== false
      : cached?.capabilities.nodes ?? true,
    subscriptions: effective || effectiveFailed
      ? effective?.subscriptions.pageEnabled !== false
      : cached?.capabilities.subscriptions ?? true,
  }

  useEffect(() => {
    if (!enabledUserId || !settled || !serverItems) return
    writeCache(enabledUserId, { items: serverItems, capabilities })
    // capabilities is rebuilt each render; its fields are the real inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabledUserId, settled, serverItems, capabilities.knowledge, capabilities.downloads, capabilities.nodes, capabilities.subscriptions])

  const resolved = resolveUserNavigation(items, capabilities, isMobile)
  // Ready once the server answered or a cache painted the first frame. Until
  // then the shell shows a dock skeleton and the mobile directory stays
  // empty rather than flashing the default buttons.
  const ready = !enabledUserId || settled || cached !== undefined
  return {
    ...resolved,
    directory: ready || !isMobile ? resolved.directory : [],
    ready,
  }
}
