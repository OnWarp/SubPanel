export type ActivationFields = {
  deadline_at?: number | null
  activated_at?: number | null
  expires_at?: number | null
}

export function activationView(row: ActivationFields, now: number) {
  if (row.deadline_at == null) return {}
  const deadline = Math.min(row.deadline_at, row.expires_at ?? Infinity)
  return {
    activationDeadline: deadline,
    activatedAt: row.activated_at ?? null,
    activationStatus: row.activated_at != null ? 'activated' as const :
      now >= deadline ? 'activationExpired' as const : 'pending' as const,
  }
}

export const hasOnlyActivationGatedPlans = async (db: D1Database, userId: string) =>
  Boolean(await db.prepare(`SELECT count(*) AS gated
    FROM user_plans i JOIN plan_definitions p ON p.id=i.plan_id
    WHERE i.user_id=? AND i.status<>'revoked' AND (p.owner_user_id IS NULL OR p.owner_user_id=i.user_id)
    HAVING count(*)>0 AND sum(CASE WHEN ${activationAllowed('i.id')} THEN 1 ELSE 0 END)=0`).bind(userId).first())

export const activationAllowed = (instanceId: string) => `NOT EXISTS (
  SELECT 1 FROM p5_instance_activations a WHERE a.instance_id=${instanceId} AND a.activated_at IS NULL)`
