import type { DataEnv } from '../db/module-switch.js'
import { getRefreshJob, refreshStepSize, runRefreshStep } from './refresh-jobs.js'

export type RefreshMessage = { requestId: string } | { jobId: string; completed: number }

export async function consumeRefreshMessage(
  env: DataEnv, queue: Pick<Queue<RefreshMessage>, 'send'>, body: RefreshMessage, fetcher?: typeof fetch,
) {
  let job
  let completed
  if ('requestId' in body) {
    const id = await env.DB.prepare('SELECT job_id FROM catalog_refresh_requests WHERE id=?')
      .bind(body.requestId).first<string>('job_id')
    if (!id) return false
    job = await getRefreshJob(env.DB, id)
    completed = 0
  } else {
    job = await getRefreshJob(env.DB, body.jobId)
    completed = body.completed
  }
  if ((job.status !== 'queued' && job.status !== 'running') || job.completed < completed || job.completed > completed + refreshStepSize) return true

  if (job.completed === completed) {
    if (job.busy) return false
    job = await runRefreshStep(env, job.id, fetcher, completed)
  }
  if (job.status !== 'queued' && job.status !== 'running') return true
  if (job.completed === completed || job.busy) return false

  // Redelivery can republish a successor if the previous send failed or its acknowledgement was lost.
  await queue.send({ jobId: job.id, completed: job.completed })
  return true
}

export async function handleRefreshQueue(batch: MessageBatch<RefreshMessage>, env: Env) {
  if (batch.queue !== 'subpanel-catalog-refresh' || !env.CATALOG_REFRESH_QUEUE) {
    throw new Error('Catalog refresh queue binding is missing or unexpected')
  }
  const queue = env.CATALOG_REFRESH_QUEUE
  for (const message of batch.messages) {
    try {
      if (await consumeRefreshMessage(env, queue, message.body)) {
        message.ack()
        continue
      }
    } catch {
      console.warn('catalog_refresh_queue_step_failed')
    }
    if (message.attempts >= 7) {
      console.warn('catalog_refresh_queue_retries_exhausted')
      message.ack()
    } else {
      message.retry({ delaySeconds: 30 })
    }
  }
}
