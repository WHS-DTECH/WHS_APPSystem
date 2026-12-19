const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Pool } = require('pg');
const pdf = require('pdf-parse');
const { createAssessmentCleanupClient, cleanedParent } = require('../src/assessmentManagerCleanup');
const { withAuditSync } = require('../src/legacy/assessment-manager/auditSyncLock');

test('parent cleanup removes student data and documents while retaining standard metadata', () => {
  const result = cleanedParent({ title: 'Standard', standardNumber: '92004', course: '11DTECH',
    studentName: 'Student', studentId: '123', markingStudents: '[]',
    internal: '{"consent":"Yes","evaluationComments":"notes","samples":[]}', schedule: '{"instructions":"text"}',
    feedback: '{}', coversheet: '{}', resourceLibrary: '{"source":"notes"}', driveDocuments: '{}' });
  assert.deepEqual(result, { standardNumber: '92004', course: '11DTECH', internal: '{"consent":"Yes"}' });
  assert.throws(() => cleanedParent(null), /invalid/);
});

test('PostgreSQL cleanup locks sync, rejects stale reviews and removes only selected data', {
  skip: !process.env.ASSESSMENT_CLEANUP_TEST_DATABASE_URL
}, async t => {
  const address = new URL(process.env.ASSESSMENT_CLEANUP_TEST_DATABASE_URL);
  assert.ok(['127.0.0.1', 'localhost', '::1'].includes(address.hostname));
  assert.equal(address.pathname, '/assessment_cleanup_test');
  const schema = 'cleanup_test_' + crypto.randomBytes(8).toString('hex');
  const admin = new Pool({ connectionString: address.href });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new Pool({ connectionString: address.href, max: 8, options: `-c search_path=${schema}` });
  t.after(async () => {
    await pool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  });
  const directory = path.join(__dirname, '..', 'src', 'legacy', 'assessment-manager', 'db', 'migrations');
  for (const name of (await fs.readdir(directory)).filter(name => name.endsWith('.sql')).sort()) {
    await pool.query(await fs.readFile(path.join(directory, name), 'utf8'));
  }
  const owner = '01234567-89ab-cdef-0123-456789abcdef';
  const parent = '11111111-1111-1111-1111-111111111111';
  const child = '22222222-2222-2222-2222-222222222222';
  const record = { standardNumber: '92004', standardTitle: 'Digital', internal: JSON.stringify({
    samples: [{ student: 'Private student' }], evaluationComments: 'Private notes'
  }), markingStudents: '[{"name":"Private student"}]', schedule: '{"instructions":"Private instructions"}' };
  await pool.query(`INSERT INTO assessment_records(owner_id,year,entry_key,parent_record,content) VALUES
    ($1,2026,$2,NULL,$4),($1,2026,$3,$2,$5),($1,2025,$2,NULL,$4)`,
  [owner, parent, child, record, { parentRecord: parent, studentName: 'Private student' }]);
  await pool.query("INSERT INTO assessment_settings(owner_id,year,content) VALUES ($1,2026,'{}')", [owner]);
  await pool.query(`INSERT INTO senior_audit_enrolment(assessment_year,student_id,standard_number,standard_version,not_enrolled,updated_by)
    VALUES (2026,'student','92004','1',false,$1),(2025,'student','92004','1',false,$1)`, [owner]);
  await assert.rejects(pool.query(`INSERT INTO senior_audit_reports(assessment_year,report_key,modified_at,source,report)
    VALUES (2026,'unguarded',now(),'{}','{}')`), /lease expired/);
  let releaseWork;
  const waiting = new Promise(resolve => { releaseWork = resolve; });
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  const work = withAuditSync(pool, async query => {
    await query(`INSERT INTO senior_audit_reports(assessment_year,report_key,modified_at,source,report)
      VALUES (2026,'source',now(),'{}','{}')`);
    started();
    await waiting;
  });
  await ready;
  const cleanup = createAssessmentCleanupClient({ pool });
  let paused = false;
  const pause = cleanup({ operation: 'pause-sync', actor: owner }).then(result => { paused = true; return result; });
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(paused, false);
  releaseWork();
  await work;
  assert.equal((await pause).paused, true);
  await assert.rejects(withAuditSync(pool, async () => {}), /paused/);
  await assert.rejects(pool.query('DELETE FROM senior_audit_reports'), /paused or its lease expired/);
  const first = await cleanup({ operation: 'prepare', actor: owner, year: 2026 });
  assert.equal(Buffer.from(first.report, 'base64').subarray(0, 5).toString(), '%PDF-');
  const reportText = (await pdf(Buffer.from(first.report, 'base64'))).text;
  assert.match(reportText, /Individual student marking records: 2026: 1/);
  assert.doesNotMatch(reportText, /Private student|Private notes|Private instructions/);
  await pool.query("UPDATE assessment_records SET content=jsonb_set(content,'{course}','\"changed\"') WHERE year=2026 AND entry_key=$1", [parent]);
  await assert.rejects(cleanup({ operation: 'delete', actor: owner, year: 2026, token: first.token }), /changed/);
  const second = await cleanup({ operation: 'prepare', actor: owner, year: 2026 });
  await cleanup({ operation: 'resume-sync', actor: owner });
  await cleanup({ operation: 'pause-sync', actor: owner });
  await assert.rejects(cleanup({ operation: 'delete', actor: owner, year: 2026, token: second.token }), /changed/);
  const finalReview = await cleanup({ operation: 'prepare', actor: owner, year: 2026 });
  await assert.rejects(cleanup({ operation: 'delete', actor: 'invalid-uuid', year: 2026, token: finalReview.token }));
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM assessment_records WHERE year=2026')).rows[0].count, 2);
  const result = await cleanup({ operation: 'delete', actor: owner, year: 2026, token: finalReview.token });
  assert.equal(result.deleted.find(item => item.label === 'Individual student marking records').count, 1);
  const remaining = await pool.query('SELECT year,content,revision FROM assessment_records ORDER BY year');
  assert.equal(remaining.rows.length, 2);
  assert.equal(remaining.rows[0].year, 2025);
  assert.equal(remaining.rows[0].content.internal, record.internal);
  assert.deepEqual(remaining.rows[1].content, { standardNumber: '92004', standardTitle: 'Digital', course: 'changed', internal: '{}' });
  assert.equal(remaining.rows[1].revision, 2);
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM senior_audit_enrolment')).rows[0].count, 1);
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM assessment_settings')).rows[0].count, 1);
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM assessment_cleanup_receipts')).rows[0].count, 1);
  assert.equal((await cleanup({ operation: 'sync-status', actor: owner })).paused, true);
  const allYears = await cleanup({ operation: 'prepare', actor: owner, year: null });
  await cleanup({ operation: 'delete', actor: owner, year: null, token: allYears.token });
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM senior_audit_enrolment')).rows[0].count, 0);
  const prior = (await pool.query('SELECT content FROM assessment_records WHERE year=2025')).rows[0].content;
  assert.equal(prior.internal, '{}');
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM assessment_settings')).rows[0].count, 1);
});
