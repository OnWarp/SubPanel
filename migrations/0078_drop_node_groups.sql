-- Stage C of the node-model refactor: plans contain nodes directly
-- (plan_node_members / plan_source_rules, migrations 0076/0077) and the
-- legacy node-group model is removed. This migration only drops group
-- structure; users, plans, sources, nodes and plan members are untouched.
--
-- Before applying in production, verify (see the stage C report):
--   1. every plan's member set matches its legacy group-visible set
--      (stage A backfill already verified this for the production plan);
--   2. no group that is still referenced (plan_node_groups,
--      delivery_group_order, or a p5_plan_snapshots config groupIds entry)
--      relies on dynamic match_rules (tags/protocols/region/namePattern/
--      sourceRegions). The conversions below materialize the static
--      membership (source bindings + included - excluded, enabled
--      groups/nodes/sources only); dynamic rules have no SQL equivalent
--      and such a group must be frozen into plan members first.
--
-- Idempotency: wrangler records applied migrations, so this file runs
-- once. The DROP statements use IF EXISTS; the conversion statements
-- reference the group tables and must not be re-run manually after the
-- drops. Re-running the whole file after a successful apply will fail on
-- the conversions, which is intentional: it cannot silently re-convert.

-- Legacy delivery subscriptions selected groups through
-- delivery_group_order; freeze their static group membership into the
-- direct subscription_nodes selection.
INSERT OR IGNORE INTO subscription_nodes (subscription_id, node_id, position)
SELECT d.subscription_id, n.id, 10000 + d.position * 1000 + n.sort_order
FROM delivery_group_order d
JOIN groups g ON g.id = d.group_id AND g.enabled = 1
JOIN nodes n ON n.enabled = 1
WHERE NOT EXISTS (
    SELECT 1 FROM group_nodes x
    WHERE x.group_id = g.id AND x.node_id = n.id AND x.relation = 'excluded'
  )
  AND (
    EXISTS (
      SELECT 1 FROM group_nodes i
      WHERE i.group_id = g.id AND i.node_id = n.id AND i.relation = 'included'
    )
    OR EXISTS (
      SELECT 1 FROM group_sources gs
      JOIN sources s ON s.id = gs.source_id AND s.enabled = 1
      WHERE gs.group_id = g.id
        AND EXISTS (SELECT 1 FROM json_each(n.source_ids) WHERE value = gs.source_id)
    )
  );

-- Snapshot plans froze groupIds + nodeIds at issue time. Freeze the static
-- group membership into nodeIds and remove the groupIds key, so existing
-- snapshots keep resolving to the same nodes through the member/direct
-- path. Snapshots are immutable, so the guard trigger is dropped for this
-- one rewrite and recreated verbatim.
DROP TRIGGER IF EXISTS p5_plan_snapshots_no_update;
UPDATE p5_plan_snapshots
SET config_json = json_set(
  json_remove(config_json, '$.groupIds'),
  '$.nodeIds',
  (
    SELECT json_group_array(node_id) FROM (
      SELECT value AS node_id FROM json_each(p5_plan_snapshots.config_json, '$.nodeIds')
      UNION
      SELECT n.id
      FROM json_each(p5_plan_snapshots.config_json, '$.groupIds') selected
      JOIN groups g ON g.id = selected.value AND g.enabled = 1
      JOIN nodes n ON n.enabled = 1
      WHERE NOT EXISTS (
          SELECT 1 FROM group_nodes x
          WHERE x.group_id = g.id AND x.node_id = n.id AND x.relation = 'excluded'
        )
        AND (
          EXISTS (
            SELECT 1 FROM group_nodes i
            WHERE i.group_id = g.id AND i.node_id = n.id AND i.relation = 'included'
          )
          OR EXISTS (
            SELECT 1 FROM group_sources gs
            JOIN sources s ON s.id = gs.source_id AND s.enabled = 1
            WHERE gs.group_id = g.id
              AND EXISTS (SELECT 1 FROM json_each(n.source_ids) WHERE value = gs.source_id)
          )
        )
    )
  )
)
WHERE json_type(config_json, '$.groupIds') = 'array';
CREATE TRIGGER p5_plan_snapshots_no_update BEFORE UPDATE ON p5_plan_snapshots
BEGIN
  SELECT RAISE(ABORT, 'P5 snapshots are immutable');
END;

-- Triggers that reference the group tables.
DROP TRIGGER IF EXISTS entitlement_group_in_use;
DROP TRIGGER IF EXISTS redemption_group_in_use;
DROP TRIGGER IF EXISTS entitlement_version_groups_exist;

-- Compile jobs carried a group target column; recreate the audit trigger
-- without it, then drop the column.
DROP TRIGGER IF EXISTS compile_job_created;
CREATE TRIGGER compile_job_created AFTER INSERT ON compile_jobs
WHEN NEW.operation_json IS NULL
BEGIN
  INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, detail, created_at)
  VALUES (lower(hex(randomblob(16))), NEW.actor_user_id, 'compile_job.created', 'compile_job', NEW.id,
    json_object('platform', NEW.platform, 'planId', NEW.plan_id, 'total', NEW.total), NEW.created_at);
END;
ALTER TABLE compile_jobs DROP COLUMN group_id;

-- Group structure, children first. subscription_groups / plan_groups are
-- pre-plan-model tables that may still exist on long-lived databases.
DROP TABLE IF EXISTS delivery_group_order;
DROP TABLE IF EXISTS plan_node_groups;
DROP TABLE IF EXISTS group_node_order;
DROP TABLE IF EXISTS group_nodes;
DROP TABLE IF EXISTS group_sources;
DROP TABLE IF EXISTS subscription_groups;
DROP TABLE IF EXISTS plan_groups;
DROP TABLE IF EXISTS groups;

DELETE FROM system_settings WHERE key = 'next_group_id';
