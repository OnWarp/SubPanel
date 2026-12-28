import { runProviderLifecycle } from './providers/lifecycle.js'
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
import { cleanActivity } from './activity/events.js'
import { cleanRetentionRecords } from './operations/retention.js'
import { readReadiness } from './operations/readiness.js'
import { alertOnReadiness } from './operations/readiness-alerts.js'
import { trackCronTask } from './operations/cron-task-status.js'

const worker = {
  fetch: app.fetch,
  queue: handleRefreshQueue,
  scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): void {
    const scheduledAt = controller.scheduledTime
    const track = (task: Parameters<typeof trackCronTask>[1], run: Parameters<typeof trackCronTask>[3]) =>
      trackCronTask(env.DB, task, scheduledAt, run).catch(() => console.error('cron_task_status_write_failed', task))
    // Observe the previous tick before a new task start can mask a missed run.
    const now = Date.now()
    ctx.waitUntil(readReadiness(env, now).then(snapshot => Promise.all([
      alertOnReadiness(env, snapshot, now).catch(() => console.warn('readiness_alert_check_failed')),
      track('mail_dispatch', () => processMailJobs(env.DB)),
      track('notification_dispatch', () => deliverNotifications(env)),
      track('notification_center_dispatch', async () => {
        const { failed, retry } = await processNotificationDeliveries(env)
        if (failed || retry) return { status: 'failed', errorCode: 'NOTIFICATION_DELIVERIES_FAILED' }
      }),
      track('user_mail_scan', () => runUserMailExpiryScan(env)),
      track('membership_expiry', async () => { await expireInvitations(env.DB) }),
      track('plan_assignments', async () => { await runAssignments(env) }),
      track('provider_lifecycle', () => runProviderLifecycle(env.DB, scheduledAt)),
      track('plan_revokes', async () => { await runPlanRevokes(env) }),
      track('asset_cleanup', async () => { await new AssetService(env.DB, env.DATA).cleanup() }),
      track('mcp_cleanup', async () => { await runMcpCleanup(env) }),
      track('activity_cleanup', async () => { await cleanActivity(env.DB, scheduledAt) }),
      track('retention_cleanup', async () => { await cleanRetentionRecords(env.DB, scheduledAt) }),
      track('source_refresh', async () => {
        const result = await runCron(env, { now: new Date(scheduledAt).toISOString(), skipCleanup: true })
        await env.DB.batch([
          env.DB.prepare(`INSERT INTO cron_runs(schema_version,status,ran_at,finished_at,source_id,error_code,catalog_revision)
            VALUES(1,?,?,?,(SELECT id FROM sources WHERE id=?),?,?)`)
            .bind(result.status, result.ranAt, new Date().toISOString(), result.sourceId ?? null,
              result.errorCode ?? null, result.catalogRevision ?? null),
          env.DB.prepare('DELETE FROM cron_runs WHERE ran_at < ?')
            .bind(new Date(scheduledAt - 30 * 86_400_000).toISOString()),
        ])
        return result
      }),
    ])))
  },
}

export default worker
