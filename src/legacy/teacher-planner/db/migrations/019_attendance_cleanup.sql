CREATE TABLE planner_attendance_cleanup_lock (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  paused boolean NOT NULL DEFAULT false,
  generation bigint NOT NULL DEFAULT 0 CHECK (generation >= 0)
);

INSERT INTO planner_attendance_cleanup_lock (singleton) VALUES (true);

CREATE TABLE planner_attendance_cleanup_receipts (
  id bigserial PRIMARY KEY,
  actor_id uuid NOT NULL,
  attendance_year integer,
  completed_at timestamptz NOT NULL DEFAULT now(),
  counts jsonb NOT NULL
);

CREATE FUNCTION planner_attendance_require_active() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  is_paused boolean;
BEGIN
  IF current_setting('whs.attendance_cleanup', true) = 'enabled' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  SELECT paused INTO STRICT is_paused FROM planner_attendance_cleanup_lock
    WHERE singleton FOR SHARE;
  IF is_paused THEN
    RAISE EXCEPTION 'Attendance changes are paused for student data cleanup' USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER planner_attendance_groups_cleanup_guard BEFORE INSERT OR UPDATE OR DELETE
  ON planner_attendance_groups FOR EACH ROW EXECUTE FUNCTION planner_attendance_require_active();
CREATE TRIGGER planner_attendance_marks_cleanup_guard BEFORE INSERT OR UPDATE OR DELETE
  ON planner_attendance_marks FOR EACH ROW EXECUTE FUNCTION planner_attendance_require_active();
CREATE TRIGGER planner_attendance_admin_cleanup_guard BEFORE INSERT OR UPDATE OR DELETE
  ON planner_attendance_admin_sync FOR EACH ROW EXECUTE FUNCTION planner_attendance_require_active();
