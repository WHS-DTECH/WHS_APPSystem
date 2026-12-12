CREATE TABLE student_app_transitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  app_slug text NOT NULL,
  app_name text NOT NULL,
  student_app_id uuid REFERENCES student_apps(id) ON DELETE SET NULL,
  project_id uuid REFERENCES module_builder_projects(id) ON DELETE SET NULL,
  builder_id uuid REFERENCES student_builders(id) ON DELETE SET NULL,
  credit_name text NOT NULL,
  actor_id uuid NOT NULL REFERENCES users(id),
  transitioned_at timestamptz NOT NULL DEFAULT NOW()
);
CREATE INDEX student_app_transition_history ON student_app_transitions (transitioned_at DESC);
CREATE INDEX student_app_transition_project ON student_app_transitions (project_id);
