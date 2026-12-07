import { AssetService } from './site/asset-service.js'
import { processMailJobs } from './admin/mail-jobs.js'
import { runMcpCleanup } from './mcp/cleanup.js'
import { handleRefreshQueue } from './catalog/refresh-queue.js'
import { deliverNotifications } from './notifications/delivery.js'
import { processNotificationDeliveries } from './notifications/core/delivery.js'
import { runUserMailExpiryScan } from './notifications/user-mail.js'
import { expireInvitations } from './plans/memberships.js'
import { runAssignments } from './plans/assignments.js'
import { runPlanRevokes } from './plans/batch-revoke.js'
import { app } from './app.js'
import { runCron } from './operations/cron.js'

const worker = {
  fetch: app.fetch,
  queue: handleRefreshQueue,
  scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): void {
    ctx.waitUntil(processMailJobs(env.DB).catch(() => console.warn('admin_mail_dispatch_failed')))
    ctx.waitUntil(deliverNotifications(env).catch(() => console.warn('notification_dispatch_failed')))
    ctx.waitUntil(processNotificationDeliveries(env).catch(() => console.warn('notification_center_dispatch_failed')))
    ctx.waitUntil(runUserMailExpiryScan(env).catch(() => console.warn('user_mail_scan_failed')))
    ctx.waitUntil(expireInvitations(env.DB).catch(() => console.warn('plan_membership_expiry_failed')))
    ctx.waitUntil(runAssignments(env).catch(() => console.warn('plan_assignment_runner_failed')))
    ctx.waitUntil(runPlanRevokes(env).catch(() => console.warn('plan_revoke_runner_failed')))
    ctx.waitUntil(new AssetService(env.DB, env.DATA).cleanup().catch(() => console.warn('site_asset_cleanup_failed')))
    ctx.waitUntil(runMcpCleanup(env).catch(() => console.warn('mcp_cleanup_runner_failed')))
    ctx.waitUntil(runCron(env, { now: new Date(controller.scheduledTime).toISOString() }).then(result => {
      if (result.status === 'failed') console.warn(JSON.stringify({ event: 'cron_failed', code: result.errorCode }))
    }).catch(() => console.error(JSON.stringify({ event: 'cron_status_write_failed' }))))
  },
}

export default worker
