CREATE TABLE provider_node_cache (
  slot_id TEXT PRIMARY KEY NOT NULL REFERENCES provider_slots(id) ON DELETE CASCADE,
  nodes_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(nodes_json) AND json_type(nodes_json) = 'array'),
  fetched_at INTEGER,
  last_error TEXT
);

CREATE TABLE provider_usage_snapshots (
  id TEXT PRIMARY KEY NOT NULL,
  slot_id TEXT NOT NULL REFERENCES provider_slots(id),
  pool_id TEXT NOT NULL REFERENCES provider_pools(id),
  used_bytes INTEGER NOT NULL CHECK (used_bytes >= 0),
  cost_cents REAL NOT NULL CHECK (cost_cents >= 0),
  captured_at INTEGER NOT NULL
);

CREATE INDEX provider_usage_snapshots_slot_capture ON provider_usage_snapshots(slot_id, captured_at);
CREATE INDEX provider_usage_snapshots_pool_capture ON provider_usage_snapshots(pool_id, captured_at);
