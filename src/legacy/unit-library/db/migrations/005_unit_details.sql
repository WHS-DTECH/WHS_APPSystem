CREATE TABLE library_unit_details (
  source_id TEXT PRIMARY KEY REFERENCES library_unit_index(source_id),
  details JSONB NOT NULL,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE library_spreadsheet_connection (
  singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
  owner_id UUID NOT NULL,
  connection_id UUID NOT NULL,
  encrypted_token TEXT NOT NULL,
  last_attempt TIMESTAMPTZ,
  last_success TIMESTAMPTZ,
  last_error TEXT
);
