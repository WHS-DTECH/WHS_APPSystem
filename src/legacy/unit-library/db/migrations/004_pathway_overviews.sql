CREATE TABLE library_pathway_overviews (
  name TEXT PRIMARY KEY,
  headings JSONB NOT NULL,
  rows JSONB NOT NULL,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
