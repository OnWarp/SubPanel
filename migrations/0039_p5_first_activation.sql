-- P5 0039: first activation window.
-- A create batch may require the redeemer to activate the instance before its
-- nodes are served. The window is between 1 hour and 30 days.

ALTER TABLE p5_redeem_batches ADD COLUMN activation_window_seconds INTEGER
  CHECK (activation_window_seconds IS NULL OR (typeof(activation_window_seconds)='integer'
    AND activation_window_seconds BETWEEN 3600 AND 2592000));

CREATE TRIGGER p5_redeem_batches_activation_insert BEFORE INSERT ON p5_redeem_batches
WHEN NEW.activation_window_seconds IS NOT NULL AND NEW.purpose<>'create'
BEGIN
  SELECT RAISE(ABORT, 'activation window applies to create batches only');
END;
CREATE TRIGGER p5_redeem_batches_activation_update BEFORE UPDATE OF purpose, activation_window_seconds ON p5_redeem_batches
WHEN NEW.activation_window_seconds IS NOT NULL AND NEW.purpose<>'create'
BEGIN
  SELECT RAISE(ABORT, 'activation window applies to create batches only');
END;

CREATE TABLE p5_instance_activations (
  instance_id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  redemption_id TEXT NOT NULL UNIQUE REFERENCES redemptions(id) ON DELETE RESTRICT,
  deadline_at INTEGER NOT NULL CHECK (typeof(deadline_at)='integer'),
  activated_at INTEGER CHECK (activated_at IS NULL OR typeof(activated_at)='integer'),
  activation_request_id TEXT,
  created_at INTEGER NOT NULL CHECK (typeof(created_at)='integer'),
  FOREIGN KEY (instance_id, user_id) REFERENCES user_plans(id, user_id) ON DELETE RESTRICT,
  CHECK (deadline_at>created_at),
  CHECK ((activated_at IS NULL AND activation_request_id IS NULL)
    OR (activated_at IS NOT NULL AND activation_request_id IS NOT NULL
      AND activated_at>=created_at AND activated_at<deadline_at)),
  UNIQUE (user_id, activation_request_id)
);
-- Pending deadlines, left-closed and right-open ([created_at, deadline_at)).
CREATE INDEX p5_instance_activations_pending ON p5_instance_activations(deadline_at) WHERE activated_at IS NULL;
CREATE INDEX p5_instance_activations_user ON p5_instance_activations(user_id);

-- Activation is a one-time fact; only the NULL -> activated transition is
-- allowed, and an activated row can never be cleared or re-timed.
CREATE TRIGGER p5_instance_activations_once BEFORE UPDATE ON p5_instance_activations
WHEN OLD.activated_at IS NOT NULL OR NEW.deadline_at<>OLD.deadline_at OR NEW.created_at<>OLD.created_at
  OR NEW.instance_id<>OLD.instance_id OR NEW.user_id<>OLD.user_id OR NEW.redemption_id<>OLD.redemption_id
BEGIN
  SELECT RAISE(ABORT, 'activation is recorded once');
END;
CREATE TRIGGER p5_instance_activations_no_delete BEFORE DELETE ON p5_instance_activations
BEGIN
  SELECT RAISE(ABORT, 'activation records are retained');
END;
