CREATE TABLE library_theme_guides (
  singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
  guides JSONB,
  synced_at TIMESTAMPTZ,
  last_error TEXT
);

INSERT INTO library_theme_guides (singleton) VALUES (TRUE);
