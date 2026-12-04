import { purgeRecycledUser, searchUsers } from '../../accounts/admin-actions.js'
import { assignUserPlan } from '../../plans/admin-actions.js'
import { buildAdminActionRegistry } from './registry.js'

export const adminActionRegistry = buildAdminActionRegistry([purgeRecycledUser, searchUsers, assignUserPlan])
