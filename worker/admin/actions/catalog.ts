import * as domainConfigurationActions from '../../domains/configuration-admin-actions.js'
import * as siteSettingsActions from '../../site/settings-admin-actions.js'
import * as accountActions from '../../accounts/admin-actions.js'
import * as catalogActions from '../../catalog/admin-actions.js'
import * as planActions from '../../plans/admin-actions.js'
import { buildAdminActionRegistry } from './registry.js'

export const adminActionRegistry = buildAdminActionRegistry([
  ...Object.values(accountActions),
  ...Object.values(domainConfigurationActions),
  ...Object.values(siteSettingsActions),
  ...Object.values(catalogActions),
  ...Object.values(planActions),
])
