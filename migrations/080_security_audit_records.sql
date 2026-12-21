CREATE TABLE security_audit_records (
  record_key TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('control', 'recovery')),
  details JSONB NOT NULL,
  history JSONB NOT NULL DEFAULT '[]'::jsonb,
  version INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
