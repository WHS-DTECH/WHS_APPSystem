CREATE TABLE international_pending_parent_registrations (
  pending_student_id uuid NOT NULL REFERENCES international_pending_students(id),
  parent_uid text NOT NULL,
  authorised_email text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (pending_student_id, parent_uid)
);

CREATE TABLE international_pending_parent_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pending_student_id uuid NOT NULL REFERENCES international_pending_students(id),
  parent_uid text NOT NULL,
  actor_id text NOT NULL,
  action text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
