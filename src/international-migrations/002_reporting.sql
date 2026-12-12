CREATE TABLE international_reporting_period (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  month text,
  year text,
  revision bigint NOT NULL DEFAULT 0,
  CHECK ((month IS NULL AND year IS NULL) OR (month IS NOT NULL AND year IS NOT NULL))
);

INSERT INTO international_reporting_period (singleton) VALUES (true);

CREATE TABLE international_reports (
  id uuid PRIMARY KEY,
  student_id uuid REFERENCES international_students(id),
  legacy_student_uid text,
  legacy_report_id text UNIQUE,
  legacy_payload jsonb,
  student_name text,
  month text,
  year text,
  report text,
  submitted boolean NOT NULL,
  reported_at bigint,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (student_id IS NOT NULL OR legacy_student_uid IS NOT NULL)
);

CREATE INDEX international_reports_student ON international_reports(student_id, month, year);

CREATE TABLE international_parent_students (
  parent_uid text NOT NULL,
  student_id uuid NOT NULL REFERENCES international_students(id),
  active boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (parent_uid, student_id)
);

CREATE TABLE international_reporting_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_key text UNIQUE,
  actor_id text NOT NULL,
  action text NOT NULL,
  student_id uuid REFERENCES international_students(id),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
