CREATE TABLE p5_assignment_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  actor_id TEXT NOT NULL REFERENCES users(id),
  snapshot_id TEXT NOT NULL REFERENCES p5_plan_snapshots(id),
  request_key TEXT NOT NULL,
  input_fingerprint TEXT NOT NULL,
  remark TEXT,
  created_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('queued','running','completed','cancelled')),
  UNIQUE (actor_id,request_key)
);
CREATE INDEX p5_assignment_jobs_queue ON p5_assignment_jobs(state,created_at,id);
CREATE INDEX p5_assignment_jobs_actor_created ON p5_assignment_jobs(actor_id,created_at);
CREATE UNIQUE INDEX p5_assignment_jobs_running ON p5_assignment_jobs(state) WHERE state='running';

CREATE TABLE p5_assignment_items (
  job_id TEXT NOT NULL REFERENCES p5_assignment_jobs(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  state TEXT NOT NULL CHECK (state IN ('queued','success','failed','cancelled')),
  target_session_version INTEGER,
  instance_id TEXT UNIQUE,
  error_code TEXT,
  finished_at INTEGER,
  PRIMARY KEY (job_id,user_id),
  FOREIGN KEY (instance_id,user_id) REFERENCES user_plans(id,user_id),
  CHECK ((state='success')=(instance_id IS NOT NULL)),
  CHECK ((state='failed')=(error_code IS NOT NULL)),
  CHECK ((state<>'queued')=(finished_at IS NOT NULL))
);
CREATE INDEX p5_assignment_items_queue ON p5_assignment_items(job_id,state,user_id);
