const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { Pool } = require('pg');
const express = require('express');
const session = require('express-session');
const { createGuidanceRecoveryDatabase } = require('../src/guidanceRecoveryDatabase');
const { installGuidanceRecoveryGuard } = require('../src/guidanceRecoverySetup');
const { createGuidanceRecoveryRouter } = require('../src/guidanceRecovery');
const { createStudentDataCleanupRouter } = require('../src/studentDataCleanup');

const rootUrl = process.env.GUIDANCE_RECOVERY_TEST_DATABASE_URL;
const pgBinDir = process.env.GUIDANCE_RECOVERY_TEST_PG_BIN;
const pythonBin = process.env.GUIDANCE_RECOVERY_TEST_PYTHON;
const verifyScript = path.join(__dirname, '..', 'hosted-apps', 'guidance-counsellor-app', 'verify_recovery.py');

test('database backups restore dummy Guidance data only after isolated verification', {
  skip: !(rootUrl && pgBinDir && pythonBin) && 'Set the isolated Guidance PostgreSQL, client and Python test paths.'
}, async () => {
  const suffix = crypto.randomBytes(6).toString('hex');
  const names = ['source', 'stage', 'core'].map(name => `guidance_${name}_${suffix}`);
  const admin = new Pool({ connectionString: rootUrl });
  const urls = names.map(name => { const url = new URL(rootUrl); url.pathname = `/${name}`; return url.toString(); });
  const pools = [];
  try {
    for (const name of names) await admin.query(`CREATE DATABASE "${name}"`);
    pools.push(...urls.map(connectionString => new Pool({ connectionString })));
    const [source, stage, core] = pools;
    await source.query(`CREATE TABLE students(student_id text PRIMARY KEY, encrypted_data bytea);
      CREATE TABLE custom_options(category text, encrypted_value bytea, PRIMARY KEY(category, encrypted_value));
      CREATE TABLE users(username text PRIMARY KEY, password_hash bytea, salt bytea);
      CREATE TABLE user_roles(username text PRIMARY KEY, role text NOT NULL);
      CREATE TABLE spreadsheet_sync_config(config_key text PRIMARY KEY, config_value text, updated_at text);
      CREATE TABLE spreadsheet_uploads(original_name text, stored_name text, folder_label text, uploaded_at text)`);
    const encryptionKey = crypto.randomBytes(32).toString('base64url') + '=';
    const recoveryKey = crypto.randomBytes(32).toString('base64url');
    const generated = JSON.parse(execFileSync(pythonBin, ['-c',
      'from cryptography.fernet import Fernet; import os,json; f=Fernet(os.environ["DUMMY_KEY"]); print(json.dumps([f.encrypt(b\'{"student_id":"dummy","notes":"private fixture"}\').decode(), f.encrypt(b"dummy option").decode()]))'],
    { env: { ...process.env, DUMMY_KEY: encryptionKey }, encoding: 'utf8' }));
    await source.query('INSERT INTO students VALUES ($1,$2)', ['dummy', Buffer.from(generated[0])]);
    await source.query('INSERT INTO custom_options VALUES ($1,$2)', ['dummy', Buffer.from(generated[1])]);
    await assert.rejects(installGuidanceRecoveryGuard({ pool: source, protectedPools: [source] }),
      /Core or other protected database/);
    await installGuidanceRecoveryGuard({ pool: source, protectedPools: [core] });
    await assert.rejects(installGuidanceRecoveryGuard({ pool: source, protectedPools: [core] }),
      /unsupported objects or recovery is already installed/);
    await source.query('UPDATE guidance_recovery_control SET encryption_key_fingerprint=$1 WHERE singleton',
      [crypto.createHash('sha256').update(encryptionKey).digest('hex')]);
    const options = { pool: source, connectionString: urls[0], stagingPool: stage, stagingConnectionString: urls[1],
      protectedPools: [core], encryptionKey, pgBinDir, sslMode: 'disable', pythonBin, verifyScript };
    const recovery = createGuidanceRecoveryDatabase(options);
    const archive = await recovery.createBackup(recoveryKey);
    assert.equal(archive.includes(Buffer.from('private fixture')), false);
    const tested = await recovery.testBackup(archive, recoveryKey);
    assert.deepEqual(tested.counts, { students: 1, custom_options: 1, users: 0, user_roles: 0,
      spreadsheet_sync_config: 0, spreadsheet_uploads: 0 });
    assert.equal(tested.generation, '0');
    assert.equal((await stage.query("SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r'")).rows[0].n, 0);
    const connection = await source.connect();
    try {
      await connection.query('BEGIN');
      await connection.query("SELECT set_config('whs.guidance_recovery','enabled',true)");
      await connection.query('DELETE FROM students');
      await connection.query('COMMIT');
    } finally { connection.release(); }
    await assert.rejects(recovery.restoreBackup(archive, recoveryKey, tested.generation,
      { ...tested.counts, students: 2 }), /completion could not be confirmed/);
    assert.equal((await source.query('SELECT count(*)::int AS n FROM students')).rows[0].n, 0);
    assert.equal((await source.query('SELECT generation::text AS n FROM guidance_recovery_control')).rows[0].n, '0');
    await recovery.restoreBackup(archive, recoveryKey, tested.generation, tested.counts);
    assert.equal((await source.query('SELECT count(*)::int AS n FROM students')).rows[0].n, 1);
    assert.equal((await source.query('SELECT paused FROM guidance_recovery_control')).rows[0].paused, true);
    await assert.rejects(recovery.restoreBackup(archive, crypto.randomBytes(32).toString('base64url'), tested.generation, tested.counts),
      /incorrect or the backup has been damaged/);
    await assert.rejects(recovery.restoreBackup(archive, recoveryKey, tested.generation, tested.counts), /changed after the isolated test/);
    const cleanupTest = await recovery.testBackup(archive, recoveryKey);
    await assert.rejects(recovery.reviewStudentCleanup(cleanupTest.generation, 2), /differ from the tested backup/);
    await assert.rejects(recovery.deleteStudents(cleanupTest.generation, 2), /differ from the tested backup/);
    assert.equal((await source.query('SELECT count(*)::int AS n FROM students')).rows[0].n, 1);
    assert.equal((await recovery.reviewStudentCleanup(cleanupTest.generation, 1)).count, 1);
    assert.equal((await recovery.deleteStudents(cleanupTest.generation, 1)).count, 1);
    assert.equal((await source.query('SELECT count(*)::int AS n FROM students')).rows[0].n, 0);
    assert.equal((await source.query('SELECT count(*)::int AS n FROM custom_options')).rows[0].n, 1);
    assert.equal((await source.query('SELECT paused FROM guidance_recovery_control')).rows[0].paused, true);
    await assert.rejects(recovery.deleteStudents(cleanupTest.generation, 1), /Guidance changed/);
    const retested = await recovery.testBackup(archive, recoveryKey);
    await recovery.restoreBackup(archive, recoveryKey, retested.generation, retested.counts);
    assert.equal((await source.query('SELECT count(*)::int AS n FROM students')).rows[0].n, 1);
    await stage.query('CREATE TABLE must_not_remove (value text)');
    await assert.rejects(recovery.testBackup(archive, recoveryKey), /must be empty/);
    assert.equal((await stage.query("SELECT to_regclass('public.must_not_remove') AS name")).rows[0].name, 'must_not_remove');
    await stage.query('DROP TABLE must_not_remove');
    const sameStage = createGuidanceRecoveryDatabase({ ...options, stagingPool: source, stagingConnectionString: urls[0] });
    await assert.rejects(sameStage.testBackup(archive, recoveryKey), /must be separate/);
    const coreAsSource = createGuidanceRecoveryDatabase({ ...options, protectedPools: [source] });
    await assert.rejects(coreAsSource.createBackup(recoveryKey), /Core or other protected database/);
    await recovery.setPaused(false);
    await assert.rejects(recovery.createBackup(recoveryKey), /Pause Guidance/);
    await recovery.setPaused(true);
    const auditSql = await fs.readFile(path.join(__dirname, '..', 'migrations', '078_guidance_recovery_audit.sql'), 'utf8');
    await core.query(auditSql);
    await core.query(await fs.readFile(path.join(__dirname, '..', 'migrations', '079_guidance_cleanup_audit.sql'), 'utf8'));
    await core.query(`INSERT INTO guidance_recovery_audit(actor_id,action,phase)
      VALUES ('01234567-89ab-cdef-0123-456789abcdef','cleanup','requested')`);
    await core.query("DELETE FROM guidance_recovery_audit WHERE action='cleanup'");
    const app = express();
    app.set('view engine', 'ejs');
    app.set('views', path.join(__dirname, '..', 'views'));
    app.use(express.urlencoded({ extended: false }));
    app.use(session({ secret: 'dummy-session-secret', resave: false, saveUninitialized: false }));
    app.use((req, res, next) => {
      req.isAuthenticated = () => true;
      req.user = { id: '01234567-89ab-cdef-0123-456789abcdef', roles: ['ADMIN'], is_active: true };
      res.locals.activeRole = 'ADMIN';
      next();
    });
    app.use('/admin/guidance-recovery', createGuidanceRecoveryRouter({ recovery, audit: async ({ actor, action, phase, counts }) => {
      await core.query('INSERT INTO guidance_recovery_audit(actor_id,action,phase,counts) VALUES ($1,$2,$3,$4)',
        [actor, action, phase, counts || null]);
    } }));
    app.use('/admin/student-data-cleanup', createStudentDataCleanupRouter({ guidanceRecovery: recovery,
      guidanceAudit: async ({ actor, action, phase, counts }) => {
        await core.query('INSERT INTO guidance_recovery_audit(actor_id,action,phase,counts) VALUES ($1,$2,$3,$4)',
          [actor, action, phase, counts || null]);
      }
    }));
    const server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
    try {
      const base = `http://127.0.0.1:${server.address().port}/admin/guidance-recovery`;
      const first = await fetch(base);
      const cookie = first.headers.get('set-cookie').split(';')[0];
      const csrf = (await first.text()).match(/name="csrf" value="([^"]+)"/)[1];
      const download = await fetch(base + '/download', { method: 'POST', headers: {
        cookie, 'content-type': 'application/x-www-form-urlencoded'
      }, body: new URLSearchParams({ csrf, recoveryKey, saved: 'yes' }) });
      assert.equal(download.status, 200);
      const realArchive = Buffer.from(await download.arrayBuffer());
      const upload = (route, fields = {}, contents = realArchive) => {
        const body = new FormData();
        body.append('backup', new Blob([contents]), 'dummy.whsgba');
        for (const [key, value] of Object.entries({ csrf, recoveryKey, ...fields })) body.append(key, value);
        return fetch(base + route, { method: 'POST', redirect: 'manual', headers: { cookie }, body });
      };
      assert.equal((await upload('/test')).status, 302);
      const updated = await source.connect();
      try {
        await updated.query('BEGIN');
        await updated.query("SELECT set_config('whs.guidance_recovery','enabled',true)");
        await updated.query('DELETE FROM students');
        await updated.query('COMMIT');
      } finally { updated.release(); }
      assert.equal((await upload('/restore', { confirm: 'REPLACE GUIDANCE DATA', understood: 'yes' })).status, 302);
      assert.equal((await source.query('SELECT count(*)::int AS n FROM students')).rows[0].n, 1);
      const events = await core.query('SELECT action,phase FROM guidance_recovery_audit ORDER BY id');
      assert.deepEqual(events.rows.map(item => `${item.action}:${item.phase}`),
        ['backup:requested', 'backup:completed', 'test:requested', 'test:completed', 'restore:requested', 'restore:completed']);
      const freshDownload = await fetch(base + '/download', { method: 'POST', headers: {
        cookie, 'content-type': 'application/x-www-form-urlencoded'
      }, body: new URLSearchParams({ csrf, recoveryKey, saved: 'yes' }) });
      assert.equal(freshDownload.status, 200);
      const freshArchive = Buffer.from(await freshDownload.arrayBuffer());
      assert.equal((await upload('/test', {}, freshArchive)).status, 302);
      const cleanupBase = `http://127.0.0.1:${server.address().port}/admin/student-data-cleanup`;
      const cleanupPage = await fetch(cleanupBase + '?module=guidance', { headers: { cookie } });
      const cleanupCsrf = (await cleanupPage.text()).match(/name="csrf" value="([^"]+)"/)[1];
      const cleanupPost = (route, fields) => fetch(cleanupBase + route, { method: 'POST', redirect: 'manual',
        headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ csrf: cleanupCsrf, ...fields }) });
      assert.equal((await cleanupPost('/guidance-review', {})).status, 302);
      assert.equal((await cleanupPost('/guidance-delete', { confirm: 'DELETE STUDENT DATA', reviewed: 'yes' })).status, 302);
      assert.equal((await source.query('SELECT count(*)::int AS n FROM students')).rows[0].n, 0);
      assert.equal((await source.query('SELECT count(*)::int AS n FROM custom_options')).rows[0].n, 1);
      const cleanupAudit = await core.query("SELECT phase,counts FROM guidance_recovery_audit WHERE action='cleanup' ORDER BY id");
      assert.deepEqual(cleanupAudit.rows.map(item => item.phase), ['requested', 'completed']);
      assert.equal(cleanupAudit.rows[1].counts.students, 1);
      const postCleanupTest = await recovery.testBackup(freshArchive, recoveryKey);
      await recovery.restoreBackup(freshArchive, recoveryKey, postCleanupTest.generation, postCleanupTest.counts);
    } finally { server.close(); }
    await source.query(`CREATE FUNCTION public.dummy_guard() RETURNS trigger LANGUAGE plpgsql AS
      'BEGIN RETURN NULL; END'`);
    await source.query('DROP TRIGGER users_recovery_guard ON public.users');
    await source.query(`CREATE TRIGGER users_recovery_guard BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
      ON public.users FOR EACH STATEMENT EXECUTE FUNCTION public.dummy_guard()`);
    await assert.rejects(recovery.createBackup(recoveryKey), /write safeguards/);
    await source.query('DROP TRIGGER users_recovery_guard ON public.users');
    await source.query(`CREATE TRIGGER users_recovery_guard BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
      ON public.users FOR EACH STATEMENT EXECUTE FUNCTION public.guidance_recovery_require_active()`);
    await source.query('DROP FUNCTION public.dummy_guard()');
    await source.query('CREATE TABLE unsupported_extra (value text)');
    await assert.rejects(recovery.createBackup(recoveryKey), /unsupported tables/);
    assert.equal((await source.query('SELECT count(*)::int AS n FROM students')).rows[0].n, 1);
  } finally {
    await Promise.all(pools.map(pool => pool.end()));
    for (const name of names) await admin.query(`DROP DATABASE IF EXISTS "${name}"`);
    await admin.end();
  }
});
