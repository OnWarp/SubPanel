export const DAY_MS = 86_400_000

// Both the overview count and the user drill-down use currently effective instances.
export const expiringPlanInstances = `SELECT b.user_id, b.id, p.name, b.expires_at FROM user_plans b
  JOIN plan_definitions p ON p.id=b.plan_id
  WHERE b.status='active' AND p.enabled=1 AND p.archived_at IS NULL
    AND (p.owner_user_id IS NULL OR p.owner_user_id=b.user_id)
    AND b.starts_at<=? AND b.expires_at>? AND b.expires_at<=?`
