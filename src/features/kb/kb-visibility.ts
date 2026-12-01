import { useEffect, useState } from 'react'
import { api, ApiClientError } from '../../app/api'
import type { UserKbCategory } from './types'

type KnowledgeAccess = { categories: UserKbCategory[] } | { error: string }

export function useKnowledgeAccess(sessionKey: string | null = 'page') {
  const [access, setAccess] = useState<{ sessionKey: string; access: KnowledgeAccess } | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (sessionKey === null) return
    const controller = new AbortController()
    void api<{ categories: UserKbCategory[] }>('/api/kb', { signal: controller.signal }).then((response) => {
      if (!controller.signal.aborted) setAccess({ sessionKey, access: response })
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) {
        setAccess({ sessionKey, access: { error: cause instanceof ApiClientError ? cause.message : '加载知识库失败' } })
      }
    })
    return () => controller.abort()
  }, [attempt, sessionKey])

  return {
    access: access?.sessionKey === sessionKey ? access.access : null,
    retry: () => {
      setAccess(null)
      setAttempt((value) => value + 1)
    },
  }
}
