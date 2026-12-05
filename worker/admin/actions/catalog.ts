import * as domainActions from '../../domains/admin-actions.js'
import * as siteActions from '../../site/admin-actions.js'
import * as accountActions from '../../accounts/admin-actions.js'
import * as catalogActions from '../../catalog/admin-actions.js'
import * as planActions from '../../plans/admin-actions.js'
import { buildAdminActionRegistry } from './registry.js'

export const adminActionRegistry = buildAdminActionRegistry([
  ...Object.values(accountActions),
  ...Object.values(domainActions),
  ...Object.values(siteActions),
  ...Object.values(catalogActions),
  ...Object.values(planActions),
])
