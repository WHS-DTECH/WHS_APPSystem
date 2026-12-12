CREATE TABLE international_students (
  id uuid PRIMARY KEY,
  kamar_id text NOT NULL CHECK (length(trim(kamar_id)) > 0),
  core_user_id uuid UNIQUE,
  first_name text NOT NULL,
  last_name text NOT NULL,
  school_email text,
  personal_email text,
  timetable jsonb,
  kamar_status text NOT NULL,
  kamar_refreshed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX international_students_kamar_id
  ON international_students (lower(trim(kamar_id)));

CREATE TABLE international_student_legacy_ids (
  legacy_uid text PRIMARY KEY,
  student_id uuid NOT NULL REFERENCES international_students(id),
  linked_by uuid NOT NULL,
  linked_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE international_profile_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  student_id uuid NOT NULL REFERENCES international_students(id),
  actor_id uuid NOT NULL,
  action text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
