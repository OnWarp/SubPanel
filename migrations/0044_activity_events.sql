CREATE TABLE activity_events (
  id TEXT PRIMARY KEY NOT NULL,
  occurred_at INTEGER NOT NULL,
  type TEXT NOT NULL,
  outcome TEXT NOT NULL,
  schema_version INTEGER NOT NULL,
  trace_id TEXT NOT NULL,
  subject_user_id TEXT,
  actor_id TEXT,
  actor_type TEXT NOT NULL,
  resource_type TEXT,
  resource_id TEXT,
  request_host TEXT,
  http_status INTEGER,
  output_format TEXT,
  client_name TEXT,
  country_code TEXT,
  details_json TEXT NOT NULL CHECK (json_valid(details_json))
);

CREATE TABLE activity_event_ips (
  event_id TEXT PRIMARY KEY NOT NULL REFERENCES activity_events(id) ON DELETE CASCADE,
  ip TEXT NOT NULL,
  collected_at INTEGER NOT NULL
);

CREATE INDEX activity_events_time ON activity_events(occurred_at, id);
CREATE INDEX activity_events_subject ON activity_events(subject_user_id, occurred_at, id);
CREATE INDEX activity_events_type ON activity_events(type, occurred_at, id);
CREATE INDEX activity_events_actor ON activity_events(actor_id);
CREATE INDEX activity_events_member ON activity_events(json_extract(details_json, '$.memberId'));
CREATE INDEX activity_event_ips_collected ON activity_event_ips(collected_at, event_id);

-- A durable insertion watermark prevents late asynchronous writes from
-- appearing in subsequent pages, even after retention removes rows.
CREATE TABLE activity_event_watermark (sequence INTEGER NOT NULL);
INSERT INTO activity_event_watermark VALUES (0);
CREATE TRIGGER activity_event_advance_watermark AFTER INSERT ON activity_events
BEGIN
  UPDATE activity_event_watermark SET sequence = max(sequence, NEW.rowid);
END;

-- The view gives both account storage paths the same atomic redaction without
-- creating a table of deleted identities.
CREATE VIEW activity_event_user_redaction AS SELECT CAST(NULL AS TEXT) AS user_id WHERE 0;
CREATE TRIGGER activity_events_redact_user INSTEAD OF INSERT ON activity_event_user_redaction
BEGIN
  DELETE FROM activity_event_ips WHERE event_id IN (
    SELECT id FROM activity_events
    WHERE subject_user_id = NEW.user_id OR actor_id = NEW.user_id OR json_extract(details_json, '$.memberId') = NEW.user_id
  );
  UPDATE activity_events SET subject_user_id = NULL, actor_id = NULL, actor_type = 'anonymous',
    resource_id = NULL, request_host = NULL, client_name = NULL, country_code = NULL, details_json = '{}'
  WHERE subject_user_id = NEW.user_id OR actor_id = NEW.user_id OR json_extract(details_json, '$.memberId') = NEW.user_id;
END;

CREATE TRIGGER activity_events_user_deleted BEFORE DELETE ON users
BEGIN
  INSERT INTO activity_event_user_redaction(user_id) VALUES (OLD.id);
END;

CREATE TRIGGER activity_events_user_trashed AFTER UPDATE OF deleted_at ON users
WHEN OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL
BEGIN
  INSERT INTO activity_event_user_redaction(user_id) VALUES (NEW.id);
END;
