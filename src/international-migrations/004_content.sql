CREATE TABLE international_content (
  kind text PRIMARY KEY CHECK (kind IN ('information', 'activities', 'calendar')),
  payload jsonb NOT NULL,
  revision bigint NOT NULL DEFAULT 0
);

INSERT INTO international_content(kind,payload) VALUES
  ('information', '{"paragraphs":[]}'),
  ('activities', '{"paragraphs":[]}'),
  ('calendar', '{"events":[]}');
