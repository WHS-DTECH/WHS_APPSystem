CREATE TABLE international_pending_students (
  id uuid PRIMARY KEY,
  first_name text NOT NULL CHECK (length(trim(first_name)) > 0),
  last_name text NOT NULL CHECK (length(trim(last_name)) > 0),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  matched_student_id uuid UNIQUE REFERENCES international_students(id),
  matched_at timestamptz,
  matched_by uuid,
  removed_at timestamptz,
  removed_by uuid,
  CHECK ((matched_student_id IS NULL AND matched_at IS NULL AND matched_by IS NULL)
    OR (matched_student_id IS NOT NULL AND matched_at IS NOT NULL AND matched_by IS NOT NULL)),
  CHECK ((removed_at IS NULL AND removed_by IS NULL)
    OR (removed_at IS NOT NULL AND removed_by IS NOT NULL AND matched_student_id IS NULL))
);
