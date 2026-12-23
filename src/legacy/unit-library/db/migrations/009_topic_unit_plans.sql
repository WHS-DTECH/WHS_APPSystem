CREATE TABLE library_topic_unit_plans (
  singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
  topics JSONB,
  synced_at TIMESTAMPTZ
);

INSERT INTO library_topic_unit_plans (singleton) VALUES (TRUE);
