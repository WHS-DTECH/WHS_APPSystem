CREATE TABLE international_student_cleanup_lock (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  paused boolean NOT NULL DEFAULT false,
  generation bigint NOT NULL DEFAULT 0 CHECK (generation >= 0)
);

INSERT INTO international_student_cleanup_lock (singleton) VALUES (true);

CREATE TABLE international_student_cleanup_receipts (
  id bigserial PRIMARY KEY,
  actor_id uuid NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT now(),
  counts jsonb NOT NULL
);

CREATE FUNCTION international_student_cleanup_require_active() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  is_paused boolean;
BEGIN
  IF current_setting('whs.international_student_cleanup', true) = 'enabled' THEN
    RETURN NULL;
  END IF;
  SELECT paused INTO STRICT is_paused FROM international_student_cleanup_lock
    WHERE singleton FOR SHARE;
  IF is_paused THEN
    RAISE EXCEPTION 'International student changes are paused for student data cleanup' USING ERRCODE = '55000';
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER international_students_cleanup_guard BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
  ON international_students FOR EACH STATEMENT EXECUTE FUNCTION international_student_cleanup_require_active();
CREATE TRIGGER international_student_legacy_ids_cleanup_guard BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
  ON international_student_legacy_ids FOR EACH STATEMENT EXECUTE FUNCTION international_student_cleanup_require_active();
CREATE TRIGGER international_profile_audit_cleanup_guard BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
  ON international_profile_audit FOR EACH STATEMENT EXECUTE FUNCTION international_student_cleanup_require_active();
CREATE TRIGGER international_reports_cleanup_guard BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
  ON international_reports FOR EACH STATEMENT EXECUTE FUNCTION international_student_cleanup_require_active();
CREATE TRIGGER international_parent_students_cleanup_guard BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
  ON international_parent_students FOR EACH STATEMENT EXECUTE FUNCTION international_student_cleanup_require_active();
CREATE TRIGGER international_reporting_audit_cleanup_guard BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
  ON international_reporting_audit FOR EACH STATEMENT EXECUTE FUNCTION international_student_cleanup_require_active();
CREATE TRIGGER international_legacy_documents_cleanup_guard BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
  ON international_legacy_documents FOR EACH STATEMENT EXECUTE FUNCTION international_student_cleanup_require_active();
CREATE TRIGGER international_account_reviews_cleanup_guard BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
  ON international_account_reviews FOR EACH STATEMENT EXECUTE FUNCTION international_student_cleanup_require_active();
CREATE TRIGGER international_pending_students_cleanup_guard BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
  ON international_pending_students FOR EACH STATEMENT EXECUTE FUNCTION international_student_cleanup_require_active();
CREATE TRIGGER international_pending_parent_registrations_cleanup_guard BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
  ON international_pending_parent_registrations FOR EACH STATEMENT EXECUTE FUNCTION international_student_cleanup_require_active();
CREATE TRIGGER international_pending_parent_audit_cleanup_guard BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
  ON international_pending_parent_audit FOR EACH STATEMENT EXECUTE FUNCTION international_student_cleanup_require_active();
CREATE TRIGGER international_test_students_cleanup_guard BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
  ON international_test_students FOR EACH STATEMENT EXECUTE FUNCTION international_student_cleanup_require_active();
CREATE TRIGGER international_draft_heads_cleanup_guard BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
  ON international_draft_heads FOR EACH STATEMENT EXECUTE FUNCTION international_student_cleanup_require_active();
CREATE TRIGGER international_draft_versions_cleanup_guard BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
  ON international_draft_versions FOR EACH STATEMENT EXECUTE FUNCTION international_student_cleanup_require_active();
