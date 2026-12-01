import { createContext, useContext } from 'react'
import { matchPath } from 'react-router-dom'
import { useDownloadsEnabled } from '../features/apps/downloads-visibility'
import { useKnowledgeAccess } from '../features/kb/kb-visibility'
import { resolveUserNavigation } from './user-destinations'

type UserNavigation = ReturnType<typeof resolveUserNavigation>
export const UserNavigationContext = createContext<UserNavigation['directory']>([])

export function useUserDirectory() {
  return useContext(UserNavigationContext)
}

export function useUserNavigation(userId: string | undefined, path: string) {
  // Stage B uses the default dock. Conditional modules need checking when
  // the user opens the directory or its existing support page.
  const needsDirectory = matchPath('/me', path) || matchPath('/me/support', path)
  const directorySession = needsDirectory ? (userId ?? null) : null
  const { access } = useKnowledgeAccess(directorySession)
  const downloads = useDownloadsEnabled(directorySession)
  return resolveUserNavigation(undefined, { downloads, knowledge: !!access && 'categories' in access })
}
