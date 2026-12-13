CREATE TABLE international_test_students (
  student_id uuid PRIMARY KEY REFERENCES international_students(id),
  enabled boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
