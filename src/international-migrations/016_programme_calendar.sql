CREATE TABLE international_programme_calendar_events (
  id uuid PRIMARY KEY,
  source_row integer NOT NULL CHECK (source_row > 0),
  source_fingerprint text NOT NULL,
  source_date text NOT NULL,
  source_session text NOT NULL,
  source_activity text NOT NULL,
  calendar_id text NOT NULL,
  google_event_id text NOT NULL,
  title text NOT NULL,
  start_date date NOT NULL,
  end_date date NOT NULL,
  state text NOT NULL CHECK (state IN ('pending', 'published', 'removed')),
  approved_by text NOT NULL,
  removed_by text,
  removed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (calendar_id, google_event_id)
);

CREATE UNIQUE INDEX international_programme_calendar_active_source
  ON international_programme_calendar_events(source_fingerprint)
  WHERE state <> 'removed';
