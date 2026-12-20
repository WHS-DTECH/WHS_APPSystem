CREATE TABLE guidance_recovery_control (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  paused boolean NOT NULL DEFAULT true,
  generation bigint NOT NULL DEFAULT 0 CHECK (generation >= 0),
  encryption_key_fingerprint text
);

INSERT INTO guidance_recovery_control (singleton) VALUES (true);

CREATE FUNCTION guidance_recovery_require_active() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  state guidance_recovery_control%ROWTYPE;
BEGIN
  IF current_setting('whs.guidance_recovery', true) = 'enabled' THEN
    RETURN NULL;
  END IF;
  SELECT * INTO STRICT state FROM guidance_recovery_control WHERE singleton FOR SHARE;
  IF state.paused THEN
    RAISE EXCEPTION 'Guidance changes are paused for recovery' USING ERRCODE = '55000';
  END IF;
  IF current_setting('whs.guidance_generation', true) IS DISTINCT FROM state.generation::text THEN
    RAISE EXCEPTION 'The Guidance view has changed; reload before saving' USING ERRCODE = '55000';
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER students_recovery_guard BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
  ON students FOR EACH STATEMENT EXECUTE FUNCTION guidance_recovery_require_active();
CREATE TRIGGER custom_options_recovery_guard BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
  ON custom_options FOR EACH STATEMENT EXECUTE FUNCTION guidance_recovery_require_active();
CREATE TRIGGER users_recovery_guard BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
  ON users FOR EACH STATEMENT EXECUTE FUNCTION guidance_recovery_require_active();
CREATE TRIGGER user_roles_recovery_guard BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
  ON user_roles FOR EACH STATEMENT EXECUTE FUNCTION guidance_recovery_require_active();
CREATE TRIGGER spreadsheet_sync_config_recovery_guard BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
  ON spreadsheet_sync_config FOR EACH STATEMENT EXECUTE FUNCTION guidance_recovery_require_active();
CREATE TRIGGER spreadsheet_uploads_recovery_guard BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
  ON spreadsheet_uploads FOR EACH STATEMENT EXECUTE FUNCTION guidance_recovery_require_active();
