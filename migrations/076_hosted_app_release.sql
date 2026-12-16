ALTER TABLE student_apps ADD COLUMN hosted_module_released_at timestamptz;

CREATE TABLE hosted_app_release_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  app_id uuid REFERENCES student_apps(id) ON DELETE SET NULL,
  app_slug text NOT NULL,
  app_name text NOT NULL,
  module_key text NOT NULL,
  action text NOT NULL CHECK (action IN ('release', 'rollback')),
  access_review text,
  workflow_review text,
  backup_review text,
  rollback_review text,
  actor_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX hosted_app_release_events_history ON hosted_app_release_events (created_at DESC);
