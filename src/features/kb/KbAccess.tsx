import type { ReactNode } from 'react'
import { ErrorState } from '../../ui/ErrorState'
import { LoadingState } from '../../ui/LoadingState'
import { useKnowledgeAccess } from './kb-visibility'
import type { UserKbCategory } from './types'

export function KbAccess({ children }: { children: (categories: UserKbCategory[]) => ReactNode }) {
  const { access, retry } = useKnowledgeAccess()
  if (!access) return <LoadingState label="正在加载知识库" />
  if ('error' in access) return <ErrorState message={access.error} onRetry={retry} />
  return children(access.categories)
}
