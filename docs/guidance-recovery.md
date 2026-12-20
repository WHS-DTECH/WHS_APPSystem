# Guidance database backup and recovery

Only active Global ADMINs can use Administration > Guidance Backup and Restore.
The encrypted archive contains the separate Guidance database, including
profiles, sessions and notes. It does not contain uploaded spreadsheet files,
Core accounts or Global Control role assignments; protect and back those up
separately. Database owners, grants and comments are not restored.

## Initial rollout

The safeguards must be installed before the protected key is enabled. Schedule
the change when Guidance users can be interrupted. Do not copy database URLs,
keys or counselling records into chat, source control or logs.

1. Stop Guidance access for the entire migration window. Deploy the application
   with `GUIDANCE_COUNSELLOR_RECOVERY_ENABLED` unset and confirm the Core
   migration ran. The Guidance app requires an explicitly configured key and
   must not be used against unrotated data.
2. In the deployed service shell, with its normal Core and separate Guidance
   database settings, run
   `GUIDANCE_RECOVERY_SETUP_CONFIRM='PAUSE GUIDANCE FOR RECOVERY' node src/guidanceRecoverySetup.js`.
   This installs database write guards and pauses Guidance changes. Do not
   proceed if it fails or if the database schema needs review.
3. Generate a new Fernet key securely and retain it in the school's approved
   secret manager, separately from backups. Configure it as
   `GUIDANCE_COUNSELLOR_ENCRYPTION_KEY`. Set
   `GUIDANCE_COUNSELLOR_RECOVERY_ENABLED=true` and set
   `GUIDANCE_COUNSELLOR_RECOVERY_TEST_DATABASE_URL` to a dedicated, empty,
   separately secured PostgreSQL database. The test database must not be used by
   any other service. Free Render test databases expire; check their expiry and
   replace or upgrade them before relying on future tests.
4. Restart the service with those settings. Supply the previous key securely to
   the one-off rotation command as `GUIDANCE_COUNSELLOR_LEGACY_ENCRYPTION_KEY`;
   do not save it in source, shell history, chat or the service's persistent
   environment. While Guidance remains paused, run
   `PGSSLMODE=require /opt/pyenv/bin/python hosted-apps/guidance-counsellor-app/key_rotation.py`
   in the service shell. Remove the temporary legacy-key environment value after
   the command. Confirm it succeeds and all instances run the new code.
   The command rotates the existing encrypted records and updates the guarded
   key fingerprint. The app will not start with the safeguards enabled until
   the fingerprint matches. If rotation fails, keep Guidance paused and investigate.
5. Test a backup and isolated restore using dummy data, check the permissions
   and audit records, and only then resume Guidance changes. Do not replace
   production data merely to test the workflow once real data exists.

The application key is distinct from each download's recovery key; retain both.
Old backups require the application key that authenticated them. Losing either
required key makes a backup unusable. A new application-key rotation requires
an explicit plan for retaining and recovering old backups. Historical backups
made before the rotation may require the legacy key and a separate, controlled
migration; removing the key from current source does not remove it from Git
history or existing clones. Protect those backups accordingly.
Treat the legacy application key as exposed. Restrict access to historical
backups and store each archive recovery key separately. Do not discard an old
backup or its required keys until a replacement has been verified through an
isolated restore and the retention policy permits removal.

## Regular backup and test

Pause Guidance changes, generate and securely save a new recovery key, then
download the encrypted file. Store the key separately from the file. Test that
file in the isolated database, check the displayed counts, and resume Guidance
when finished. Set an appropriate retention schedule and periodically test
older backups and access to both keys. Maintain independent provider-level
backups and verify their retention and recovery procedures.

The PostgreSQL dump is limited to 64 MiB. The installed PostgreSQL 18 tools
cannot back up a newer PostgreSQL server. Schema changes or unsupported
objects cause recovery to stop for review rather than silently omit data.
Server major-version differences can also prevent the isolated schema check.

## Replacement restore and failure handling

Pause Guidance and make a fresh backup if possible. Test the exact file and key
in the isolated database. Within 30 minutes, select the same file, enter its
key, acknowledge replacement and type `REPLACE GUIDANCE DATA`. This replaces all
current Guidance data and leaves Guidance paused; verify the result before
resuming. Resuming invalidates the test and old editing forms.

If a test fails or its cleanup is interrupted, the test database may contain
confidential records. Restrict access, inspect it and securely remove the test
data before reuse. The workflow refuses to clear an unverified nonempty test
database. If a replacement times out, disconnects, or its audit completion
fails, its outcome may be uncertain: keep Guidance paused, inspect the database
and audit records, and do not blindly retry. Audit records contain the actor,
operation and optional table counts, not counselling content.

## Student data cleanup

Student Data Cleanup offers an all-years Guidance cleanup for active Global
ADMINs. It removes all student profiles, including their sessions and notes,
but retains Guidance settings, users, options and spreadsheet upload records.
Uploaded spreadsheets are separate files and are not removed; handle them
separately because they may contain student information. Other databases and
provider-managed backups are not changed.

Pause Guidance and, in the same browser session, download a fresh encrypted
backup and test that exact file in isolation. Review the student count, confirm
that the backup and both keys are securely retained, and type the confirmation
to delete. The review expires after 30 minutes or when Guidance changes.
Cleanup is audited and leaves Guidance paused. If its result or audit cannot
be confirmed, keep it paused and check before retrying.
