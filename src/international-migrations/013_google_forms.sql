CREATE TABLE international_google_forms (
  form_id text PRIMARY KEY,
  title text NOT NULL,
  sheet_id text NOT NULL,
  question_fingerprint text NOT NULL,
  period_month text,
  period_year text,
  active boolean NOT NULL DEFAULT false,
  registered_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  registered_by text NOT NULL,
  CHECK ((period_month IS NULL AND period_year IS NULL) OR
         (period_month IS NOT NULL AND period_year IS NOT NULL))
);

CREATE UNIQUE INDEX international_google_forms_one_active
  ON international_google_forms(active) WHERE active;
