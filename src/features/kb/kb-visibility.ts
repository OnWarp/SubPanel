import { useEffect, useState } from 'react'
import { api, ApiClientError } from '../../app/api'
import type { UserKbCategory } from './types'

type KnowledgeAccess = { categories: UserKbCategory[] } | { error: string }

export function useKnowledgeAccess() {
  const [access, setAccess] = useState<KnowledgeAccess | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    void api<{ categories: UserKbCategory[] }>('/api/kb', { signal: controller.signal }).then((response) => {
      if (!controller.signal.aborted) setAccess(response)
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) {
        setAccess({ error: cause instanceof ApiClientError ? cause.message : '加载知识库失败' })
      }
    })
    return () => controller.abort()
  }, [attempt])

  return {
    access,
    retry: () => {
      setAccess(null)
      setAttempt((value) => value + 1)
    },
  }
}
