CREATE TABLE international_draft_heads (
  report_id uuid PRIMARY KEY REFERENCES international_reports(id),
  student_id uuid NOT NULL REFERENCES international_students(id),
  month text NOT NULL,
  year text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  UNIQUE (student_id, month, year)
);

CREATE TABLE international_draft_versions (
  report_id uuid NOT NULL REFERENCES international_draft_heads(report_id),
  revision integer NOT NULL CHECK (revision > 0),
  fields jsonb NOT NULL,
  report text NOT NULL,
  saved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (report_id, revision)
);
