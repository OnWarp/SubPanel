import { useCallback, useEffect, useRef, useState } from 'react'
import { api, ApiClientError, jsonBody, type AccountProfile, type UserSummary } from '../../app/api'

// Mine can show its last profile during SPA navigation. The session user
// object is replaced on a new login, so snapshots never cross sessions.
const snapshots = new WeakMap<UserSummary, AccountProfile>()

export function useAccountProfile(snapshotUser?: UserSummary | null) {
  const [profile, setProfile] = useState(() => snapshotUser ? snapshots.get(snapshotUser) ?? null : null)
  const [error, setError] = useState('')
  const pendingRead = useRef<AbortController | null>(null)

  const reload = useCallback(async () => {
    pendingRead.current?.abort()
    const controller = new AbortController()
    pendingRead.current = controller
    try {
      const result = await api<AccountProfile>('/api/account/profile', { signal: controller.signal })
      if (controller.signal.aborted) return
      if (snapshotUser) snapshots.set(snapshotUser, result)
      setProfile(result)
      setError('')
    } catch (cause) {
      if (controller.signal.aborted) return
      if (snapshotUser && cause instanceof ApiClientError && cause.status === 401) {
        snapshots.delete(snapshotUser)
        setProfile(null)
      }
      setError(cause instanceof ApiClientError ? cause.message : '账户资料加载失败')
    }
  }, [snapshotUser])

  useEffect(() => {
    reload().catch(() => undefined)
    return () => pendingRead.current?.abort()
  }, [reload])

  const update = async (fields: { username?: string; display_name?: string }) => {
    const result = await api<AccountProfile>('/api/account/profile', { method: 'PATCH', body: jsonBody(fields) })
    pendingRead.current?.abort()
    if (snapshotUser) snapshots.set(snapshotUser, result)
    setProfile(result)
    setError('')
  }

  return { profile, error, reload, update }
}

export function formatProfileDate(value?: string | null): string {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('zh-CN')
}
