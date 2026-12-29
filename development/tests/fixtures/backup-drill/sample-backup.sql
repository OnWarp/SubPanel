-- CREATE TABLE phantom(id);
PRAGMA foreign_keys=OFF;
/* CREATE TABLE hidden(id); */
CREATE TABLE IF NOT EXISTS "users"(id TEXT);
CREATE TABLE [sources](id TEXT);
CREATE TABLE `nodes`(id TEXT);
CREATE TABLE plan_definitions(id TEXT);
CREATE TABLE user_plans(id TEXT);
CREATE TABLE audit_logs(id TEXT);
CREATE TABLE provider_accounts(id TEXT);
CREATE TABLE provider_templates(id TEXT);
CREATE TABLE provider_pools(id TEXT);
CREATE TABLE provider_slots(id TEXT);
CREATE TABLE provider_jobs(id TEXT);
CREATE TABLE provider_node_cache(id TEXT);
CREATE TABLE provider_usage_snapshots(id TEXT);
CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY, name TEXT, applied_at TEXT);
CREATE INDEX by_user ON users(id);
CREATE VIEW sample AS SELECT * FROM users;
INSERT OR IGNORE INTO users VALUES ('fake,one'),
 ('it''s ); (--'), (printf('%s,%s','a','b'));
INSERT OR REPLACE INTO [sources] VALUES ('dummy');
INSERT INTO nodes VALUES ('mock');
INSERT INTO nodes VALUES ('mock2');
INSERT INTO d1_migrations VALUES(1,'0001_init.sql','fake');
INSERT INTO d1_migrations(name,id) VALUES ('0083_provider_delivery.sql',2);
CREATE TRIGGER fake AFTER INSERT ON users BEGIN
 INSERT INTO audit_logs VALUES ('first');
 INSERT INTO audit_logs VALUES ('second');
END;
