-- Subscription batch jobs write their source-aware audit in the enqueue transaction.
DROP TRIGGER IF EXISTS compile_job_created;

CREATE TRIGGER compile_job_created AFTER INSERT ON compile_jobs
WHEN NEW.operation_json IS NULL
BEGIN
  INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, detail, created_at)
  VALUES (lower(hex(randomblob(16))), NEW.actor_user_id, 'compile_job.created', 'compile_job', NEW.id,
    json_object('platform', NEW.platform, 'planId', NEW.plan_id, 'groupId', NEW.group_id, 'total', NEW.total), NEW.created_at);
END;

-- Run and cancel record one source-aware audit with their conditional update.
DROP TRIGGER IF EXISTS compile_job_progress;
