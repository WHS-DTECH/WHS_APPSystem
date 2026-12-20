CREATE TABLE international_google_calendar (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  connection_id uuid NOT NULL,
  google_subject text NOT NULL,
  email text NOT NULL,
  encrypted_tokens text NOT NULL,
  selected_calendars jsonb NOT NULL DEFAULT '[]'::jsonb,
  writable_calendar text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (jsonb_typeof(selected_calendars) = 'array')
);
