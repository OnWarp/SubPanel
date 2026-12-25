
import * as domainConfigurationActions from '../../domains/configuration-admin-actions.js'
import * as siteSettingsActions from '../../site/settings-admin-actions.js'
import * as mcpActions from '../../mcp/admin-actions.js'
import * as activityActions from '../../activity/admin-actions.js'
import * as mailActions from '../admin-actions.js'
import * as notificationActions from '../../notifications/admin-actions.js'
import * as notificationCenterActions from '../../notifications/center-admin-actions.js'
import * as systemActions from '../../system/admin-actions.js'
import * as appActions from '../../apps/admin-actions.js'
import * as kbActions from '../../kb/admin-actions.js'
import * as noticeActions from '../../tickets/admin-actions.js'
import * as domainActions from '../../domains/admin-actions.js'
import * as siteActions from '../../site/admin-actions.js'
import * as shareActions from '../../shares/admin-actions.js'
import * as accountActions from '../../accounts/admin-actions.js'
import * as catalogActions from '../../catalog/admin-actions.js'
import * as planActions from '../../plans/admin-actions.js'
import * as planNodeActions from '../../plans/plan-node-admin-actions.js'
import { buildAdminActionRegistry } from './registry.js'

export const adminActionRegistry = buildAdminActionRegistry([
  ...Object.values(accountActions),
  ...Object.values(domainConfigurationActions),
  ...Object.values(siteSettingsActions),
  ...Object.values(shareActions),
  ...Object.values(catalogActions),
  ...Object.values(planActions),
  ...Object.values(planNodeActions),
  ...Object.values(domainActions),
  ...Object.values(siteActions),
  ...Object.values(systemActions),
  ...Object.values(noticeActions),
  ...Object.values(kbActions),
  ...Object.values(appActions),
  ...Object.values(mailActions),
  ...Object.values(notificationActions),
  ...Object.values(notificationCenterActions),
  ...Object.values(activityActions),
  ...Object.values(mcpActions),
])
