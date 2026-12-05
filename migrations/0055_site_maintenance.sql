ALTER TABLE site_settings ADD COLUMN maintenance_enabled INTEGER NOT NULL DEFAULT 0
  CHECK (maintenance_enabled IN (0, 1));
ALTER TABLE site_settings ADD COLUMN maintenance_message TEXT NOT NULL DEFAULT '站点正在维护，请稍后再试。'
  CHECK (length(maintenance_message) BETWEEN 1 AND 500);
