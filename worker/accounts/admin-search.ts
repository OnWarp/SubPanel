import { countAdminUsers, listAdminUsers, type AdminUserFilters } from './d1-repository.js'
import { accountsUseD1, readAccounts } from './repository.js'
import { toPublicAccountUser, toPublicUser } from './schema.js'

const parseAdminUserFilters = (query: Record<string, string | undefined>): AdminUserFilters => {
  const needle = query.q?.trim().toLowerCase()
  return {
    query: needle ? needle : null,
    role: query.role === 'admin' || query.role === 'user' ? query.role : null,
    enabled: query.status === 'enabled' ? true : query.status === 'disabled' ? false : null,
    deleted: query.deleted === 'only' || query.deleted === 'all' ? query.deleted : 'active',
    expirySoon: query.expiry === 'soon',
    planExpiryDays: query.expiry === 'plans-24h' ? 1 : query.expiry === 'plans-7d' ? 7 : undefined,
  }
}

const parsePagination = (query: Record<string, string | undefined>): { page: number, pageSize: number } => {
  const page = Number.parseInt(query.page ?? '', 10)
  const pageSize = Number.parseInt(query.pageSize ?? '', 10)
  return {
    page: Number.isFinite(page) && page > 0 ? page : 1,
    pageSize: Number.isFinite(pageSize) && pageSize > 0 ? Math.min(pageSize, 100) : 20,
  }
}

export async function searchAdminUsers(env: Env, query: Record<string, string | undefined>, scope?: { ids?: readonly string[]; searchEmail: boolean }) {
  const filters = parseAdminUserFilters(query)
  filters.allowedIds = scope?.ids
  filters.searchEmail = scope?.searchEmail
  const { page, pageSize } = parsePagination(query)
  if (await accountsUseD1(env)) {
    const [listed, total] = await Promise.all([
      listAdminUsers(env.DB, filters, pageSize, (page - 1) * pageSize),
      countAdminUsers(env.DB, filters),
    ])
    return {
      users: listed.map((user) => ({ ...toPublicAccountUser(user), subscriptionCount: user.subscriptionCount, expiringPlans: user.expiringPlans })),
      total,
      page,
      pageSize,
    }
  }
  const accounts = await readAccounts(env)
  const filtered = (filters.expirySoon || filters.planExpiryDays) ? [] : accounts.users.filter((user) => {
    if (scope?.ids && !scope.ids.includes(user.id)) return false
    if (filters.deleted === 'active' && user.deletedAt) return false
    if (filters.deleted === 'only' && !user.deletedAt) return false
    if (filters.role !== null && user.role !== filters.role) return false
    if (filters.enabled !== null && user.enabled !== filters.enabled) return false
    if (filters.query !== null && !user.username.toLowerCase().includes(filters.query)) return false
    return true
  })
  return {
    users: filtered
      .slice((page - 1) * pageSize, page * pageSize)
      .map((user) => ({ ...toPublicUser(user), subscriptionCount: 0 })),
    total: filtered.length,
    page,
    pageSize,
  }
}
