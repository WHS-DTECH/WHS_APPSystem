CREATE TABLE library_lesson_activities (
  singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
  activities JSONB,
  synced_at TIMESTAMPTZ,
  last_error TEXT
);

INSERT INTO library_lesson_activities (singleton) VALUES (TRUE);
