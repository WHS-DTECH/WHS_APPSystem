CREATE TABLE library_unit_index (
  source_id TEXT PRIMARY KEY,
  years TEXT NOT NULL,
  unit_name TEXT NOT NULL,
  pathway TEXT NOT NULL,
  missing_from_source BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE library_unit_index_state (
  singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
  revision INTEGER NOT NULL DEFAULT 0,
  synced_at TIMESTAMPTZ,
  synced_by UUID
);

INSERT INTO library_unit_index_state (singleton) VALUES (TRUE);
