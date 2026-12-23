CREATE TABLE library_sync_sources (
  learning_site_code TEXT NOT NULL CHECK (learning_site_code ~ '^[A-Z0-9-]{1,20}$'),
  source_type TEXT NOT NULL CHECK (source_type IN ('junior-units', 'senior-standards')),
  items JSONB NOT NULL CHECK (jsonb_typeof(items) = 'array'),
  source_year INTEGER NOT NULL CHECK (source_year BETWEEN 2000 AND 2100),
  updated_by UUID NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (learning_site_code, source_type)
);

CREATE TABLE library_sync_activity (
  id BIGSERIAL PRIMARY KEY,
  learning_site_code TEXT NOT NULL CHECK (learning_site_code ~ '^[A-Z0-9-]{1,20}$'),
  source_type TEXT NOT NULL CHECK (source_type IN ('junior-units', 'senior-standards')),
  source_year INTEGER NOT NULL CHECK (source_year BETWEEN 2000 AND 2100),
  actor_id UUID NOT NULL,
  action TEXT NOT NULL CHECK (action = 'source-save'),
  item_count INTEGER NOT NULL CHECK (item_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX library_sync_activity_recent
  ON library_sync_activity (learning_site_code, created_at DESC, id DESC);
