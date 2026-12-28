import { maxAttempts, retryDelayMs } from '../job-retry.js'
import { commit, requireInBatch } from '../../plans/service.js'
import type { PublicNumber } from '../mitce/types.js'
import { conflict, readPool, readSlot, reserved, type Pool, type Slot } from './model.js'

export type SlotOperation = 'pause_slot' | 'resume_slot' | 'release_slot' | 'migrate_slot' | 'rotate_slot'
type ProvisionJobKind = 'create_pool' | 'provision_slot'
type PoolJobKind = ProvisionJobKind | SlotOperation

type Payload = {
  request: string
  region?: string
  protocolId?: string
  speedOptionId?: string
  ipOptionId?: string
  poolBudgetCents?: number
  userPlanInstanceId?: string | null
}

type Job = {
  id: string
  kind: PoolJobKind
  slot_id: string | null
  pool_id: string
  idempotency_key: string
  status: 'queued' | 'running' | 'done' | 'failed'
  attempts: number
  payload: string
  updated_at: string
}

export function insertJob(db: D1Database, job: {
  id: string; kind: PoolJobKind; slotId?: string; poolId: string; key: string; payload: Payload; now: string
}) {
  return db.prepare(`INSERT INTO provider_jobs (id, kind, slot_id, pool_id, idempotency_key, payload, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(job.id, job.kind, job.slotId ?? null, job.poolId, job.key,
    JSON.stringify(job.payload), job.now, job.now)
}

export async function findJob(db: D1Database, key: string, request: string) {
  const job = await db.prepare('SELECT * FROM provider_jobs WHERE idempotency_key=?').bind(key).first<Job>()
  if (job && (JSON.parse(job.payload) as Payload).request !== request) throw conflict()
  return job
}

// The adapter is injected by tests in Phase 3. Each operation receives the same
// upstream request id on retries and must reconcile duplicate requests itself.
export type ProviderUpstream = {
  createPool(pool: Pool, budgetCents: number, requestId: string): Promise<{
    workspaceNumber: PublicNumber; allowanceBytes: number; cycleStartAt?: string; cycleEndAt?: string; monthlyCostCents?: number
  }>
  provisionSlot(pool: Pool, slot: Slot, options: {
    protocolId: string; speedOptionId: string; ipOptionId: string
  }, requestId: string): Promise<PublicNumber>
}

export type ResolveProviderUpstream = (accountId: string) => Promise<ProviderUpstream | null>

const leaseMs = 5 * 60_000
const runnableKinds = "'create_pool', 'provision_slot'"
const newSlot = "status IN ('pending', 'provisioning')"
const runnablePool = `(kind='create_pool' AND p.status='provisioning'
  OR kind='provision_slot' AND p.status='active' AND p.workspace_number IS NOT NULL)`
const gate = `EXISTS (SELECT 1 FROM provider_pools p JOIN provider_accounts a ON a.id=p.provider_account_id
  WHERE p.id=provider_jobs.pool_id AND a.auto_provision_enabled=1 AND trim(a.api_key_encrypted)<>'' AND ${runnablePool})`

function ownedJob(db: D1Database, job: Job) {
  return requireInBatch(db, "EXISTS (SELECT 1 FROM provider_jobs WHERE id=? AND status='running' AND attempts=? AND updated_at=?)",
    job.id, job.attempts, job.updated_at)
}

async function finish(db: D1Database, job: Job, statements: D1PreparedStatement[], status: Job['status'], now: string, error: string | null) {
  await commit(db, [
    ownedJob(db, job), ...statements,
    db.prepare('UPDATE provider_jobs SET status=?, last_error=?, updated_at=? WHERE id=?').bind(status, error, now, job.id),
  ], conflict)
}

async function failJob(db: D1Database, job: Job, now: string, error: string, terminal = job.attempts >= maxAttempts) {
  const statements: D1PreparedStatement[] = []
  if (job.kind === 'provision_slot') {
    statements.push(db.prepare(`UPDATE provider_slots SET status=?, updated_at=? WHERE id=? AND ${newSlot}`)
      .bind(terminal ? 'failed' : 'pending', now, job.slot_id))
  }
  if (job.kind === 'create_pool' && terminal) {
    statements.push(db.prepare("UPDATE provider_pools SET status='failed', updated_at=? WHERE id=? AND status='provisioning'")
      .bind(now, job.pool_id))
    statements.push(db.prepare(`UPDATE provider_slots SET status='failed', updated_at=? WHERE pool_id=? AND ${newSlot}`)
      .bind(now, job.pool_id))
    statements.push(db.prepare(`UPDATE provider_jobs SET status='failed', last_error='POOL_CREATION_FAILED', updated_at=?
      WHERE pool_id=? AND kind='provision_slot' AND status='queued'`).bind(now, job.pool_id))
  }
  await finish(db, job, statements, terminal ? 'failed' : 'queued', now, error)
}

async function execute(db: D1Database, job: Job, pool: Pool, upstream: ProviderUpstream, now: () => string) {
  const payload = JSON.parse(job.payload) as Payload
  if (job.kind === 'create_pool') {
    const created = await upstream.createPool(pool, payload.poolBudgetCents!, job.id)
    if (!created.workspaceNumber || !Number.isSafeInteger(created.allowanceBytes) || created.allowanceBytes <= 0) {
      throw new Error('Invalid workspace result')
    }
    const stamp = now()
    // The adapter reports the final allowance. Never activate a pool if the
    // allowance discovered during provisioning cannot cover reserved slots.
    await finish(db, job, [
      requireInBatch(db, `(SELECT COALESCE(sum(traffic_quota_bytes), 0) FROM provider_slots WHERE pool_id=?2 AND ${reserved})
        <= ?1 - (?1 / 20 + (?1 % 20 <> 0))`, created.allowanceBytes, pool.id),
      db.prepare(`UPDATE provider_pools SET status='active', workspace_number=?, allowance_bytes=?, cycle_start_at=?,
        cycle_end_at=?, monthly_cost_cents=?, updated_at=? WHERE id=?`)
        .bind(created.workspaceNumber, created.allowanceBytes, created.cycleStartAt ?? null, created.cycleEndAt ?? null,
          created.monthlyCostCents ?? pool.monthly_cost_cents, stamp, pool.id),
    ], 'done', stamp, null)
    return
  }

  const slot = job.slot_id && await readSlot(db, job.slot_id)
  if (!slot) throw new Error('Missing slot')
  const eligible = await db.prepare(`SELECT 1 FROM users u WHERE u.id=? AND u.enabled=1 AND u.deleted_at IS NULL
    AND (? IS NULL OR EXISTS (SELECT 1 FROM user_plans i WHERE i.id=? AND i.user_id=u.id AND i.status<>'revoked'
      AND (i.expires_at IS NULL OR i.expires_at>?)))`)
    .bind(slot.user_id, payload.userPlanInstanceId ?? null, payload.userPlanInstanceId ?? null, Date.parse(now())).first()
  if (!eligible) return failJob(db, job, now(), 'SLOT_USER_UNAVAILABLE', true)
  const number = await upstream.provisionSlot(pool, slot, {
    protocolId: payload.protocolId!, speedOptionId: payload.speedOptionId!, ipOptionId: payload.ipOptionId!,
  }, job.id)
  if (!number) throw new Error('Invalid network result')
  const stamp = now()
  await finish(db, job, [
    db.prepare("UPDATE provider_slots SET network_number=?, status='active', updated_at=? WHERE id=?").bind(number, stamp, slot.id),
  ], 'done', stamp, null)
}

export async function runProviderJob(db: D1Database, id: string, resolve: ResolveProviderUpstream, clock = Date.now) {
  const now = () => new Date(clock()).toISOString()
  const pool = await db.prepare(`SELECT p.* FROM provider_jobs j JOIN provider_pools p ON p.id=j.pool_id
    JOIN provider_accounts a ON a.id=p.provider_account_id WHERE j.id=? AND j.status IN ('queued', 'running')
    AND j.kind IN (${runnableKinds}) AND a.auto_provision_enabled=1 AND trim(a.api_key_encrypted)<>'' AND ${runnablePool}`)
    .bind(id).first<Pool>()
  if (!pool) return
  const upstream = await resolve(pool.provider_account_id)
  if (!upstream) return

  const stamp = now()
  const stale = new Date(clock() - leaseMs).toISOString()
  const retry = new Date(clock() - retryDelayMs).toISOString()
  const job = await db.prepare(`UPDATE provider_jobs SET status='running', attempts=attempts+1, updated_at=?
    WHERE id=? AND ${gate} AND (
      (status='queued' AND (attempts=0 OR updated_at<=?)) OR (status='running' AND updated_at<=?)
    ) RETURNING *`).bind(stamp, id, retry, stale).first<Job>()
  if (!job) return

  try {
    if (job.attempts > maxAttempts) return await failJob(db, job, now(), 'PROVIDER_JOB_INTERRUPTED', true)
    const currentPool = await readPool(db, pool.id)
    if (!currentPool) throw new Error('Missing pool')
    if (job.kind === 'provision_slot') {
      await commit(db, [
        ownedJob(db, job),
        requireInBatch(db, `EXISTS (SELECT 1 FROM provider_slots WHERE id=? AND ${newSlot})`, job.slot_id),
        db.prepare("UPDATE provider_slots SET status='provisioning', updated_at=? WHERE id=?").bind(stamp, job.slot_id),
      ], conflict)
    }
    await execute(db, job, currentPool, upstream, now)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'PROVIDER_CONFLICT') {
      const current = await db.prepare("SELECT 1 FROM provider_jobs WHERE id=? AND status='running' AND attempts=? AND updated_at=?")
        .bind(job.id, job.attempts, job.updated_at).first()
      if (!current) return
    }
    // Persist a fixed error code because upstream errors may contain secrets.
    await failJob(db, job, now(), 'PROVIDER_JOB_FAILED')
  }
}

export async function drainProviderJobs(db: D1Database, resolve: ResolveProviderUpstream, clock = Date.now) {
  // Provision jobs in a new workspace become eligible after the create pass.
  for (const kind of ['create_pool', 'provision_slot']) {
    const { results } = await db.prepare(`SELECT id FROM provider_jobs WHERE kind=?
      AND ${gate} AND ((status='queued' AND (attempts=0 OR updated_at<=?)) OR (status='running' AND updated_at<=?))
      ORDER BY updated_at, id LIMIT 50`)
      .bind(kind, new Date(clock() - retryDelayMs).toISOString(), new Date(clock() - leaseMs).toISOString()).all<{ id: string }>()
    for (const { id } of results) await runProviderJob(db, id, resolve, clock)
  }
}
