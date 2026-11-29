CREATE TABLE system_diagnostic_snapshots (
  id bigserial PRIMARY KEY,
  recorded_at timestamptz NOT NULL DEFAULT NOW(),
  kind text NOT NULL CHECK (kind IN ('startup', 'sample', 'manual')),
  instance_id uuid NOT NULL,
  details jsonb NOT NULL
);
CREATE INDEX system_diagnostic_snapshots_recorded_idx ON system_diagnostic_snapshots(recorded_at DESC);

CREATE TABLE system_incidents (
  id bigserial PRIMARY KEY,
  details jsonb NOT NULL,
  version integer NOT NULL DEFAULT 1,
  history jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by text NOT NULL,
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT NOW()
);
