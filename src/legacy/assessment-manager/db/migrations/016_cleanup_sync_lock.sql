CREATE TABLE assessment_cleanup_sync_lock (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  paused boolean NOT NULL DEFAULT false,
  generation bigint NOT NULL DEFAULT 0 CHECK (generation >= 0)
);

INSERT INTO assessment_cleanup_sync_lock (singleton) VALUES (true);

CREATE TABLE assessment_cleanup_receipts (
  id bigserial PRIMARY KEY,
  actor_id uuid NOT NULL,
  assessment_year integer,
  completed_at timestamptz NOT NULL DEFAULT now(),
  counts jsonb NOT NULL
);

CREATE FUNCTION assessment_require_sync_lease() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  state assessment_cleanup_sync_lock%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('whs.assessment_cleanup', true) = 'enabled' THEN
    RETURN OLD;
  END IF;
  SELECT * INTO STRICT state FROM assessment_cleanup_sync_lock WHERE singleton;
  IF state.paused OR current_setting('whs.assessment_sync_generation', true)
      IS DISTINCT FROM state.generation::text THEN
    RAISE EXCEPTION 'Assessment audit sync is paused or its lease expired' USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER senior_audit_reports_sync_guard BEFORE INSERT OR UPDATE OR DELETE ON senior_audit_reports
  FOR EACH ROW EXECUTE FUNCTION assessment_require_sync_lease();
CREATE TRIGGER senior_audit_sync_guard BEFORE INSERT OR UPDATE OR DELETE ON senior_audit_sync
  FOR EACH ROW EXECUTE FUNCTION assessment_require_sync_lease();
CREATE TRIGGER senior_audit_jobs_sync_guard BEFORE INSERT OR UPDATE OR DELETE ON senior_audit_sync_jobs
  FOR EACH ROW EXECUTE FUNCTION assessment_require_sync_lease();
CREATE TRIGGER students_audit_sync_guard BEFORE INSERT OR UPDATE OR DELETE ON students_audit_sync
  FOR EACH ROW EXECUTE FUNCTION assessment_require_sync_lease();
