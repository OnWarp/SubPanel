import { maxAttempts, retryDelayMs } from './job-retry.js'
import { z } from 'zod'
import { deliveryStorageMissing, providerNodesSchema } from './delivery-cache.js'
import { recordProviderUsage } from './usage.js'
import { planBatchAborted, requireInBatch } from '../plans/service.js'
import { activationAllowed } from '../plans/activation-state.js'

const kinds = [
  'pause_slot', 'resume_slot', 'release_slot', 'migrate_slot', 'rotate_slot', 'refresh_nodes', 'refresh_usage',
] as const
type Kind = typeof kinds[number]
type Job = { id: string; kind: Kind; idempotency_key: string; attempts: number; payload: string }
type Slot = {
  id: string; pool_id: string; template_id: string; region: string; network_number: string | null
  status: string; pool_status: string; workspace_number: string | null; provider_account_id: string
  traffic_quota_bytes: number; device_limit: number; instance_status: string | null
  instance_expires_at: number | null; expires_at: string | null; eligible: number
}
type Target = {
  accountId: string; workspaceNumber: string; networkNumber: string; slotId: string
  templateId: string; trafficQuotaBytes: number; deviceLimit: number
}
type Nodes = z.infer<typeof providerNodesSchema>
type Replacement = { networkNumber: string; nodes: Nodes }

// The transport must scope reads and writes to one network, even in a shared workspace.
export type ProviderLifecycleTransport = {
  pause(target: Target, key: string): Promise<void>
  resume(target: Target, key: string): Promise<void>
  release(target: Target, key: string): Promise<void>
  migrate(target: Target, region: string, key: string): Promise<Replacement>
  rotate(target: Target, key: string): Promise<Nodes>
  nodes(target: Target): Promise<Nodes>
  usage(target: Target): Promise<{ usedBytes: number; actualCostCents: number }>
}

const slotSelect = `SELECT s.*, p.workspace_number, p.provider_account_id, p.status AS pool_status,
  i.status AS instance_status, i.expires_at AS instance_expires_at,
  COALESCE(i.status='active' AND i.starts_at<=?1 AND (i.expires_at IS NULL OR i.expires_at>?1)
    AND ${activationAllowed('i.id')}, 0) AS eligible
  FROM provider_slots s JOIN provider_pools p ON p.id=s.pool_id
  JOIN provider_accounts a ON a.id=p.provider_account_id
  LEFT JOIN user_plans i ON i.id=s.user_plan_instance_id AND i.user_id=s.user_id`

async function enqueueProviderLifecycle(db: D1Database, now: number, scheduleRefresh: boolean) {
  const stamp = new Date(now).toISOString()
  const hour = Math.floor(now / 3_600_000)
  try {
    // Resolve renewal and revocation from the same instance records used by delivery and redemption.
    await db.batch([
      db.prepare(`UPDATE provider_slots AS s SET expires_at=(
        SELECT CASE WHEN i.expires_at IS NOT NULL THEN strftime('%Y-%m-%dT%H:%M:%fZ', i.expires_at / 1000.0, 'unixepoch') END
        FROM user_plans i WHERE i.id=s.user_plan_instance_id
      ) WHERE s.status='active' AND s.user_plan_instance_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM user_plans i WHERE i.id=s.user_plan_instance_id AND i.user_id=s.user_id
        AND (i.expires_at IS NULL OR i.expires_at>?))`).bind(now),
      db.prepare(`WITH candidates AS (
        SELECT *, CASE
          WHEN instance_status='revoked' AND status<>'released' THEN 'release_slot'
          WHEN status='active' AND (
            instance_expires_at<=?1 OR (user_plan_instance_id IS NULL AND julianday(expires_at)<=julianday(?2))
          ) THEN 'pause_slot'
          WHEN status='expired' AND eligible=1 AND pool_status='active' AND NOT EXISTS (
            SELECT 1 FROM provider_slots other WHERE other.user_plan_instance_id=c.user_plan_instance_id
              AND other.status IN ('pending','provisioning','active','paused')
          ) AND id=(
            SELECT old.id FROM provider_slots old JOIN provider_pools p ON p.id=old.pool_id
            JOIN provider_accounts a ON a.id=p.provider_account_id
            WHERE old.user_plan_instance_id=c.user_plan_instance_id AND old.status='expired'
              AND old.network_number IS NOT NULL AND p.workspace_number IS NOT NULL AND p.status='active'
              AND (p.cycle_end_at IS NULL OR p.cycle_end_at>?2)
              AND a.auto_provision_enabled=1 AND trim(a.api_key_encrypted)<>''
            ORDER BY old.expires_at DESC, old.updated_at DESC, old.id LIMIT 1
          ) THEN 'resume_slot' END AS kind
        FROM (${slotSelect}) c
      )
      INSERT OR IGNORE INTO provider_jobs(id,kind,slot_id,pool_id,idempotency_key,payload,created_at,updated_at)
      SELECT 'lifecycle:'||key,kind,id,pool_id,'lifecycle:'||key,json_object('automatic',1),?2,?2
      FROM (SELECT *, id||':'||kind||':'||updated_at||':'||COALESCE(instance_expires_at,'permanent') AS key
        FROM candidates WHERE kind IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM provider_jobs j WHERE j.slot_id=candidates.id AND j.status IN ('queued','running')
        ))`).bind(now, stamp),
      ...(scheduleRefresh ? (['refresh_nodes','refresh_usage'] as const) : []).map(kind => db.prepare(`
        INSERT OR IGNORE INTO provider_jobs(id,kind,slot_id,pool_id,idempotency_key,payload,created_at,updated_at)
        SELECT ?1||':'||s.id||':'||?2,?1,s.id,s.pool_id,?1||':'||s.id||':'||?2,'{}',?3,?3
        FROM provider_slots s JOIN provider_pools p ON p.id=s.pool_id
        JOIN provider_accounts a ON a.id=p.provider_account_id
        WHERE s.status='active' AND s.network_number IS NOT NULL AND p.status='active' AND a.auto_provision_enabled=1
          AND NOT EXISTS (SELECT 1 FROM provider_jobs j WHERE j.slot_id=s.id AND j.status IN ('queued','running'))`)
        .bind(kind, hour, stamp)),
    ])
  } catch (error) {
    if (!deliveryStorageMissing(error)) throw error
  }
}

const RUN_LEASE_MS = 5 * 60_000
const payloadSchema = z.object({
  request: z.string().optional(),
  automatic: z.literal(1).optional(), region: z.string().trim().min(1).max(64).optional(),
  oldNetwork: z.string().min(1).optional(), newNetwork: z.string().min(1).optional(),
})
const usageSchema = z.object({ usedBytes: z.number().int().nonnegative(), actualCostCents: z.number().finite().nonnegative() })

function cachedNodes(db: D1Database, slotId: string, nodes: Nodes, now: number) {
  return db.prepare(`INSERT INTO provider_node_cache(slot_id,nodes_json,fetched_at,last_error) VALUES(?,?,?,NULL)
    ON CONFLICT(slot_id) DO UPDATE SET nodes_json=excluded.nodes_json,fetched_at=excluded.fetched_at,last_error=NULL`)
    .bind(slotId, JSON.stringify(providerNodesSchema.parse(nodes)), now)
}

async function execute(db: D1Database, job: Job, slot: Slot, transport: ProviderLifecycleTransport, now: number) {
  const stamp = new Date(now).toISOString()
  const payload = payloadSchema.parse(JSON.parse(job.payload))
  const key = job.idempotency_key
  const target = (networkNumber: string): Target => ({
    accountId: slot.provider_account_id, workspaceNumber: slot.workspace_number!, networkNumber,
    slotId: slot.id, templateId: slot.template_id, trafficQuotaBytes: slot.traffic_quota_bytes, deviceLimit: slot.device_limit,
  })
  const status = (next: string) => db.prepare('UPDATE provider_slots SET status=?, updated_at=? WHERE id=?')
    .bind(next, stamp, slot.id)
  const network = slot.network_number
  if (network !== null && slot.workspace_number === null) throw new Error('Missing workspace')
  const live = network !== null && slot.workspace_number !== null
  const synced = () => db.prepare('UPDATE provider_slots SET last_synced_at=? WHERE id=?').bind(stamp, slot.id)
  const active = live && slot.status === 'active' && slot.pool_status === 'active'
    && (slot.instance_status === null ? slot.expires_at === null || Date.parse(slot.expires_at) > now : Boolean(slot.eligible))
  switch (job.kind) {
    case 'pause_slot':
      if (slot.status !== 'active') return []
      if (payload.automatic && (slot.instance_status === 'revoked' ||
        (slot.instance_status === null ? Date.parse(slot.expires_at ?? '') > now :
          slot.instance_expires_at === null || slot.instance_expires_at > now))) return []
      if (live) await transport.pause(target(network), key)
      return [status(payload.automatic ? 'expired' : 'paused')]
    case 'resume_slot':
      if (!live || slot.pool_status !== 'active' || !['paused','expired'].includes(slot.status)) return []
      if (slot.instance_status !== null && !slot.eligible) return []
      await transport.resume(target(network), key)
      return [db.prepare('UPDATE provider_slots SET status=\'active\',expires_at=?,updated_at=? WHERE id=?')
        .bind(slot.instance_status === null ? slot.expires_at :
          slot.instance_expires_at === null ? null : new Date(slot.instance_expires_at).toISOString(), stamp, slot.id)]
    case 'release_slot':
      if (slot.status === 'released') return []
      if (live) await transport.release(target(network), key)
      return [
        db.prepare("UPDATE provider_slots SET status='released',network_number=NULL,updated_at=? WHERE id=?").bind(stamp, slot.id),
        db.prepare('DELETE FROM provider_node_cache WHERE slot_id=?').bind(slot.id),
      ]
    case 'rotate_slot': {
      if (!active) return []
      const nodes = await transport.rotate(target(network), key)
      if (!nodes.some(node => node.enabled)) throw new Error('Missing rotated credentials')
      return [cachedNodes(db, slot.id, nodes, now), synced()]
    }
    case 'migrate_slot': {
      if (payload.oldNetwork && payload.newNetwork) {
        if (network === payload.newNetwork) await transport.release(target(payload.oldNetwork), `${key}:cleanup`)
        return []
      }
      if (!active || !payload.region || payload.region === slot.region) return []
      const next = await transport.migrate(target(network), payload.region, key)
      if (!next.networkNumber || next.networkNumber === network || !next.nodes.some(node => node.enabled)) {
        throw new Error('Invalid migration replacement')
      }
      await db.batch([
        ownAttempt(db, job),
        db.prepare('UPDATE provider_slots SET network_number=?,region=?,updated_at=? WHERE id=?')
          .bind(next.networkNumber, payload.region, stamp, slot.id),
        cachedNodes(db, slot.id, next.nodes, now), synced(),
        db.prepare('UPDATE provider_jobs SET payload=? WHERE id=?')
          .bind(JSON.stringify({ ...payload, oldNetwork: network, newNetwork: next.networkNumber }), job.id),
      ])
      await transport.release(target(network), `${key}:cleanup`)
      return []
    }
    case 'refresh_nodes':
      return active ? [cachedNodes(db, slot.id, await transport.nodes(target(network)), now), synced()] : []
    case 'refresh_usage': {
      if (!active) return []
      const usage = usageSchema.parse(await transport.usage(target(network)))
      return recordProviderUsage(db, job.id, slot.id, usage.usedBytes, usage.actualCostCents, now)
    }
  }
}

function ownAttempt(db: D1Database, job: Job) {
  return requireInBatch(db, "EXISTS (SELECT 1 FROM provider_jobs WHERE id=? AND status='running' AND attempts=?)",
    job.id, job.attempts)
}

export async function runProviderLifecycle(db: D1Database, now: number, transport?: ProviderLifecycleTransport) {
  await enqueueProviderLifecycle(db, now, Boolean(transport))
  // Phase 3 uses an explicitly supplied mock transport. Scheduled runs can enqueue safely.
  if (!transport) return
  const stamp = new Date(now).toISOString()
  const stale = new Date(now - RUN_LEASE_MS).toISOString()
  const retry = new Date(now - retryDelayMs).toISOString()
  const jobs = await db.prepare(`SELECT j.* FROM provider_jobs j JOIN provider_slots s ON s.id=j.slot_id
    JOIN provider_pools p ON p.id=s.pool_id JOIN provider_accounts a ON a.id=p.provider_account_id
    WHERE a.auto_provision_enabled=1 AND trim(a.api_key_encrypted)<>''
    AND j.kind IN (${kinds.map(kind => `'${kind}'`).join(',')})
    AND ((j.status='queued' AND (j.attempts=0 OR j.updated_at<=?)) OR (j.status='running' AND j.updated_at<=?))
    ORDER BY j.kind IN ('refresh_nodes','refresh_usage'), j.updated_at, j.id LIMIT 8`).bind(retry, stale).all<Job>()

  for (const job of jobs.results) {
    const claimed = await db.prepare(`UPDATE provider_jobs SET
      status=CASE WHEN attempts>=? THEN 'failed' ELSE 'running' END,
      attempts=min(attempts+1,?),updated_at=?
      WHERE id=? AND attempts=? AND ((status='queued' AND (attempts=0 OR updated_at<=?)) OR (status='running' AND updated_at<=?))
      AND EXISTS (SELECT 1 FROM provider_slots s JOIN provider_pools p ON p.id=s.pool_id
        JOIN provider_accounts a ON a.id=p.provider_account_id WHERE s.id=provider_jobs.slot_id
        AND a.auto_provision_enabled=1 AND trim(a.api_key_encrypted)<>'') RETURNING *`)
      .bind(maxAttempts, maxAttempts, stamp, job.id, job.attempts, retry, stale).first<Job>()
    if (!claimed || job.attempts >= maxAttempts) continue
    const slot = await db.prepare(`${slotSelect} WHERE s.id=(SELECT slot_id FROM provider_jobs WHERE id=?2)`)
      .bind(now, job.id).first<Slot>()
    if (!slot) continue
    try {
      const updates = await execute(db, claimed, slot, transport, now)
      await db.batch([ownAttempt(db, claimed), ...updates,
        db.prepare("UPDATE provider_jobs SET status='done', last_error=NULL WHERE id=? AND status='running'")
          .bind(job.id),
      ])
    } catch (cause) {
      if (planBatchAborted(cause)) continue
      const error = 'PROVIDER_JOB_FAILED'
      const updates = job.kind === 'refresh_nodes' ? [db.prepare(`
        INSERT INTO provider_node_cache(slot_id,last_error) VALUES(?,?)
        ON CONFLICT(slot_id) DO UPDATE SET last_error=excluded.last_error`).bind(slot.id, error)] : []
      await db.batch([ownAttempt(db, claimed), ...updates, db.prepare('UPDATE provider_jobs SET status=?,last_error=? WHERE id=?')
        .bind(claimed.attempts >= maxAttempts ? 'failed' : 'queued', error, job.id)])
        .catch(cause => { if (!planBatchAborted(cause)) throw cause })
    }
  }
}
