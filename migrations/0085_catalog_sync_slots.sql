-- Preserve in-flight leases while expanding the outbound limit.
CREATE TABLE catalog_sync_leases_new (
  slot INTEGER PRIMARY KEY CHECK (slot BETWEEN 1 AND 4),
  source_id TEXT NOT NULL UNIQUE,
  operation_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  cancelled INTEGER NOT NULL DEFAULT 0 CHECK (cancelled IN (0, 1))
);
INSERT INTO catalog_sync_leases_new SELECT * FROM catalog_sync_leases;
DROP TABLE catalog_sync_leases;
ALTER TABLE catalog_sync_leases_new RENAME TO catalog_sync_leases;
