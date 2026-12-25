-- Stage A of the node-model refactor (plan side): plans contain nodes
-- directly. Legacy group tables stay for one compatibility release; stage C
-- removes them after the member backfill is verified in production.

-- Per-plan outbound rename rules (applied at subscription render time only;
-- stored node names are never rewritten by this layer).
ALTER TABLE plan_definitions ADD COLUMN outbound_rename TEXT
  CHECK (outbound_rename IS NULL OR json_type(outbound_rename) = 'object');

-- Plan -> node membership. relation 'excluded' is the per-node opt-out that
-- also blocks source auto-include. node_id is DEFERRABLE INITIALLY DEFERRED
-- (same pattern as subscription_nodes) because catalog persistence deletes
-- and reinserts node rows inside one batch; orphan members are cleaned in
-- the same batch.
CREATE TABLE IF NOT EXISTS plan_node_members (
  plan_id TEXT NOT NULL REFERENCES plan_definitions(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL REFERENCES nodes(id) DEFERRABLE INITIALLY DEFERRED,
  relation TEXT NOT NULL CHECK (relation IN ('included', 'excluded')),
  position INTEGER NOT NULL DEFAULT 0 CHECK (position >= 0),
  origin TEXT NOT NULL DEFAULT 'manual' CHECK (origin IN ('manual', 'backfill', 'auto')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (plan_id, node_id)
);
CREATE INDEX IF NOT EXISTS plan_node_members_node ON plan_node_members(node_id);
CREATE INDEX IF NOT EXISTS plan_node_members_plan_relation
  ON plan_node_members(plan_id, relation, position);

-- Plan inclusion rules by source: when auto_include is on, nodes arriving
-- from that source (optionally restricted to region labels) join the plan
-- automatically unless individually excluded in plan_node_members.
CREATE TABLE IF NOT EXISTS plan_source_rules (
  plan_id TEXT NOT NULL REFERENCES plan_definitions(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  auto_include INTEGER NOT NULL DEFAULT 1 CHECK (auto_include IN (0, 1)),
  regions TEXT CHECK (regions IS NULL OR json_type(regions) = 'array'),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (plan_id, source_id)
);
CREATE INDEX IF NOT EXISTS plan_source_rules_source ON plan_source_rules(source_id);
