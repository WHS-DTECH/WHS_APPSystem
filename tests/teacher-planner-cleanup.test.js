const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Pool } = require('pg');
const pdf = require('pdf-parse');
const { createTeacherPlannerCleanupClient, cleanedGroups } = require('../src/teacherPlannerCleanup');

test('Attendance cleanup retains tab configuration and rejects invalid stored lists', () => {
  const content = { groups: [{ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Class', classes: ['10DTECH'],
    periods: ['p1'], students: [{ id: 'k:1', name: 'Private student' }] }],
  imports: { week: { recorded: 1 } }, driveSync: { folderId: 'folder', enabled: true, processed: { file: {} } } };
  assert.deepEqual(cleanedGroups(content), {
    groups: [{ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Class', classes: ['10DTECH'], periods: ['p1'], students: [] }],
    imports: {}, driveSync: { folderId: 'folder', enabled: true, processed: {} }
  });
  assert.equal(content.groups[0].students.length, 1);
  assert.throws(() => cleanedGroups({ groups: [{ students: null }] }), /invalid/);
});

test('PostgreSQL Attendance cleanup pauses writes, rejects stale reviews and preserves other data', {
  skip: !process.env.PLANNER_CLEANUP_TEST_DATABASE_URL
}, async t => {
  const address = new URL(process.env.PLANNER_CLEANUP_TEST_DATABASE_URL);
  assert.ok(['127.0.0.1', 'localhost', '::1'].includes(address.hostname));
  assert.equal(address.pathname, '/planner_cleanup_test');
  const schema = 'planner_cleanup_' + crypto.randomBytes(8).toString('hex');
  const admin = new Pool({ connectionString: address.href });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new Pool({ connectionString: address.href, max: 8, options: `-c search_path=${schema}` });
  t.after(async () => {
    await pool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  });
  const directory = path.join(__dirname, '..', 'src', 'legacy', 'teacher-planner', 'db', 'migrations');
  for (const name of ['012_attendance.sql', '014_admin_attendance_sync.sql', '019_attendance_cleanup.sql']) {
    await pool.query(await fs.readFile(path.join(directory, name), 'utf8'));
  }
  await pool.query('CREATE TABLE other_planner_data (content text NOT NULL)');
  await pool.query("INSERT INTO other_planner_data VALUES ('preserved')");
  const owner = '01234567-89ab-cdef-0123-456789abcdef';
  const another = '11234567-89ab-cdef-0123-456789abcdef';
  const content = { groups: [{ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: '10DTECH', classes: ['10DTECH'], periods: ['p1'],
    students: [{ id: 'k:1', name: 'Private student' }] }],
  imports: { week: { recorded: 1 } }, driveSync: { folderId: 'personal-folder', enabled: true, processed: { file: {} } } };
  await pool.query(`INSERT INTO planner_attendance_groups(owner_id,year,content) VALUES
    ($1,2025,$3),($1,2026,$3),($2,2026,$3)`, [owner, another, content]);
  await pool.query(`INSERT INTO planner_attendance_admin_sync(admin_id,year,folder_id,enabled,processed)
    VALUES ($1,2026,'admin-folder',true,$2),($1,2025,'prior-folder',true,$2)`,
  [owner, { [owner]: { file: { version: 'v1' } } }]);
  const writer = await pool.connect();
  await writer.query('BEGIN');
  await writer.query(`INSERT INTO planner_attendance_marks(owner_id,year,student_id,student_name,lesson_date,period,mark)
    VALUES ($1,2026,'k:1','Private student','2026-03-02','p1','P')`, [owner]);
  const cleanup = createTeacherPlannerCleanupClient({ pool });
  let paused = false;
  const pause = cleanup({ operation: 'pause-sync', actor: owner }).then(result => { paused = true; return result; });
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(paused, false, 'pause waits for an in-flight attendance write');
  await writer.query('COMMIT');
  writer.release();
  assert.equal((await pause).paused, true);
  await assert.rejects(pool.query(`INSERT INTO planner_attendance_marks(owner_id,year,student_id,student_name,lesson_date,period,mark)
    VALUES ($1,2025,'k:1','Private student','2025-03-03','p1','P')`, [owner]), /paused/);
  await assert.rejects(pool.query("UPDATE planner_attendance_groups SET content='{}'"), /paused/);
  await assert.rejects(pool.query("UPDATE planner_attendance_admin_sync SET enabled=false"), /paused/);

  const first = await cleanup({ operation: 'prepare', actor: owner, year: 2026 });
  const report = Buffer.from(first.report, 'base64');
  assert.equal(report.subarray(0, 5).toString(), '%PDF-');
  const text = (await pdf(report)).text;
  assert.match(text, /Attendance marks: 2026: 1/);
  assert.match(text, /Saved student roster entries: 2026: 2/);
  assert.doesNotMatch(text, /Private student|k:1/);
  await cleanup({ operation: 'resume-sync', actor: owner });
  await cleanup({ operation: 'pause-sync', actor: owner });
  await assert.rejects(cleanup({ operation: 'delete', actor: owner, year: 2026, token: first.token }), /changed/);
  const staleData = await cleanup({ operation: 'prepare', actor: owner, year: 2026 });
  const override = await pool.connect();
  try {
    await override.query('BEGIN');
    await override.query("SELECT set_config('whs.attendance_cleanup', 'enabled', true)");
    await override.query(`UPDATE planner_attendance_groups SET content=jsonb_set(content,'{imports,extra}','{}'::jsonb)
      WHERE owner_id=$1 AND year=2026`, [owner]);
    await override.query('COMMIT');
  } finally { override.release(); }
  await assert.rejects(cleanup({ operation: 'delete', actor: owner, year: 2026, token: staleData.token }), /changed/);
  const reviewed = await cleanup({ operation: 'prepare', actor: owner, year: 2026 });
  await assert.rejects(cleanup({ operation: 'delete', actor: 'invalid', year: 2026, token: reviewed.token }));
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM planner_attendance_marks')).rows[0].n, 1);
  assert.equal((await pool.query("SELECT content FROM planner_attendance_groups WHERE owner_id=$1 AND year=2026", [owner])).rows[0].content.groups[0].students.length, 1);
  const result = await cleanup({ operation: 'delete', actor: owner, year: 2026, token: reviewed.token });
  assert.equal(result.deleted.find(item => item.label === 'Saved student roster entries').count, 2);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM planner_attendance_marks')).rows[0].n, 0);
  const rows = await pool.query('SELECT year,content,revision FROM planner_attendance_groups ORDER BY year,owner_id');
  assert.deepEqual(rows.rows[0].content, content);
  for (const row of rows.rows.slice(1)) {
    assert.deepEqual(row.content.groups[0].students, []);
    assert.equal(row.content.groups[0].name, '10DTECH');
    assert.deepEqual(row.content.imports, {});
    assert.equal(row.content.driveSync.folderId, 'personal-folder');
    assert.deepEqual(row.content.driveSync.processed, {});
    assert.equal(row.revision, 2);
  }
  const configs = await pool.query('SELECT year,folder_id,enabled,processed FROM planner_attendance_admin_sync ORDER BY year');
  assert.equal(Object.keys(configs.rows[0].processed).length, 1);
  assert.equal(configs.rows[1].folder_id, 'admin-folder');
  assert.equal(configs.rows[1].enabled, true);
  assert.deepEqual(configs.rows[1].processed, {});
  assert.equal((await pool.query('SELECT content FROM other_planner_data')).rows[0].content, 'preserved');
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM planner_attendance_cleanup_receipts')).rows[0].n, 1);
  assert.equal((await cleanup({ operation: 'sync-status', actor: owner })).paused, true);
  const all = await cleanup({ operation: 'prepare', actor: owner, year: null });
  await cleanup({ operation: 'delete', actor: owner, year: null, token: all.token });
  assert.deepEqual((await pool.query('SELECT content FROM planner_attendance_groups WHERE year=2025')).rows[0].content.groups[0].students, []);
  await cleanup({ operation: 'resume-sync', actor: owner });
  await pool.query("UPDATE planner_attendance_admin_sync SET enabled=false WHERE year=2026");
});
