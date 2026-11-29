import { useEffect, useState } from 'react'
import { api, type AdminUsersResponse, type UserSummary } from '../../app/api'

export function useAssignmentUserSearch(query: string, enabled = true) {
  const [users, setUsers] = useState<UserSummary[]>([])
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({ page: '1', pageSize: '20', deleted: 'active' })
      if (query.trim()) params.set('q', query.trim())
      void api<AdminUsersResponse>(`/api/admin/users?${params}`, { signal: controller.signal })
        .then(result => { if (!controller.signal.aborted) setUsers(result.users) })
        .catch(() => { if (!controller.signal.aborted) setUsers([]) })
    }, 250)
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [query, enabled])
  return users
}
