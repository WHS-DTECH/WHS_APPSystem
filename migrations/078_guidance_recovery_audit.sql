CREATE TABLE guidance_recovery_audit (
  id bigserial PRIMARY KEY,
  actor_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('pause', 'resume', 'backup', 'test', 'restore')),
  phase text NOT NULL CHECK (phase IN ('requested', 'completed', 'failed')),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  counts jsonb
);
