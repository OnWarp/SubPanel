-- Roye 2026-12-27 整删用户端设置快照回滚机制。生产盘点为 0 行。
-- 删前备份。此迁移幂等，可重跑。
DROP INDEX IF EXISTS user_settings_snapshots_revision;
DROP TABLE IF EXISTS user_settings_snapshots;
