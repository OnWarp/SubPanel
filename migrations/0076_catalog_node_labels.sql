-- Stage A of the node-model refactor: plans contain nodes directly.
-- Legacy group tables (groups/group_sources/group_nodes/group_node_order and
-- plan_node_groups) stay in place for one compatibility release; stage C
-- removes them after the member backfill has been verified in production.

-- Node region label: filled from the existing name classifier at sync time,
-- manually correctable (region_label_manual = 1 stops auto overwrite).
-- original_name keeps the pre-rename inbound name for inspection.
ALTER TABLE nodes ADD COLUMN region_label TEXT
  CHECK (region_label IS NULL OR region_label IN ('jp', 'sg', 'us', 'tw', 'hk', 'eu', 'apac', 'other'));
ALTER TABLE nodes ADD COLUMN region_label_manual INTEGER NOT NULL DEFAULT 0
  CHECK (region_label_manual IN (0, 1));
ALTER TABLE nodes ADD COLUMN original_name TEXT;

-- Per-source inbound pipeline: information-node filter + rename rules as
-- JSON, plus the last sync's filtered count/names so filtering is visible
-- instead of silently dropping nodes.
ALTER TABLE sources ADD COLUMN inbound_filter TEXT
  CHECK (inbound_filter IS NULL OR json_type(inbound_filter) = 'object');
ALTER TABLE sources ADD COLUMN inbound_rename TEXT
  CHECK (inbound_rename IS NULL OR json_type(inbound_rename) = 'object');
ALTER TABLE sources ADD COLUMN last_filtered_count INTEGER
  CHECK (last_filtered_count IS NULL OR last_filtered_count >= 0);
ALTER TABLE sources ADD COLUMN last_filtered_names TEXT
  CHECK (last_filtered_names IS NULL OR json_type(last_filtered_names) = 'array');
