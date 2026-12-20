const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Pool } = require('pg');
const { createInternationalStudentCleanupClient } = require('../src/internationalStudentCleanup');

const connectionString = process.env.INTERNATIONAL_CLEANUP_TEST_DATABASE_URL;

test('International cleanup pauses writes, reviews all years and deletes only reviewed student data', {
  skip: !connectionString && 'Set INTERNATIONAL_CLEANUP_TEST_DATABASE_URL to an isolated test database.'
}, async () => {
  const admin = new Pool({ connectionString });
  const schema = `cleanup_test_${process.pid}_${Date.now()}`;
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new Pool({ connectionString, options: `-c search_path=${schema}` });
  try {
    const directory = path.join(__dirname, '..', 'src', 'international-migrations');
    const migrations = (await fs.readdir(directory)).filter(name => name.endsWith('.sql')).sort();
    for (const migration of migrations) await pool.query(await fs.readFile(path.join(directory, migration), 'utf8'));
    const student = '11111111-1111-4111-8111-111111111111';
    const pending = '22222222-2222-4222-8222-222222222222';
    const report = '33333333-3333-4333-8333-333333333333';
    const actor = '44444444-4444-4444-8444-444444444444';
    await pool.query(`INSERT INTO international_students
      (id,kamar_id,first_name,last_name,school_email,kamar_status,kamar_refreshed_at,arrival_date,leaving_date)
      VALUES ($1,'123','Sample','Student','student@example.test','Current',now(),'2026-09-01','2027-04-30')`, [student]);
    await pool.query(`INSERT INTO international_student_legacy_ids(legacy_uid,student_id,linked_by)
      VALUES ('legacy-student',$1,$2)`, [student, actor]);
    await pool.query(`INSERT INTO international_profile_audit(student_id,actor_id,action) VALUES ($1,$2,'test')`, [student, actor]);
    await pool.query(`INSERT INTO international_reports(id,student_id,month,year,report,submitted)
      VALUES ($1,$2,'September','2026','Draft',false)`, [report, student]);
    await pool.query(`INSERT INTO international_draft_heads(report_id,student_id,month,year,revision)
      VALUES ($1,$2,'September','2026',1)`, [report, student]);
    await pool.query(`INSERT INTO international_draft_versions(report_id,revision,fields,report)
      VALUES ($1,1,'{}','Draft')`, [report]);
    await pool.query(`INSERT INTO international_parent_students(parent_uid,student_id,authorised_email)
      VALUES ('parent',$1,'parent@example.test')`, [student]);
    await pool.query(`INSERT INTO international_pending_students(id,first_name,last_name,created_by,matched_student_id,matched_at,matched_by)
      VALUES ($1,'Waiting','Student',$2,$3,now(),$2)`, [pending, actor, student]);
    await pool.query(`INSERT INTO international_pending_parent_registrations(pending_student_id,parent_uid,authorised_email)
      VALUES ($1,'parent','parent@example.test')`, [pending]);
    await pool.query(`INSERT INTO international_pending_parent_audit(pending_student_id,parent_uid,actor_id,action)
      VALUES ($1,'parent',$2,'test')`, [pending, actor]);
    await pool.query(`INSERT INTO international_reporting_audit(actor_id,action,student_id) VALUES ($1,'student',$2)`, [actor, student]);
    await pool.query(`INSERT INTO international_reporting_audit(actor_id,action,details)
      VALUES ($1,'general','{"note":"retained"}')`, [actor]);
    await pool.query(`INSERT INTO international_legacy_documents(collection,document_id,payload,source_version) VALUES
      ('users','legacy-student','{"role":"student"}','1'),
      ('users','legacy-parent','{"role":"parent"}','1'),
      ('users','unknown','{}','1'),
      ('reports','legacy-report','{"studentId":"legacy-student"}','1'),
      ('international_parent_links','parent','{"studentIds":["legacy-student"]}','1')`);
    await pool.query(`INSERT INTO international_account_reviews(uid,decision) VALUES
      ('legacy-student','former-student'),('legacy-parent','parent-caregiver')`);
    const call = createInternationalStudentCleanupClient({ pool });
    assert.deepEqual(await call({ operation: 'sync-status', actor }), { paused: false });
    await assert.rejects(call({ operation: 'prepare', actor, year: null }), /Pause International/);
    await assert.rejects(call({ operation: 'prepare', actor, year: 2026 }), /all years only/);
    assert.deepEqual(await call({ operation: 'pause-sync', actor }), { paused: true });
    await assert.rejects(pool.query(`INSERT INTO international_students
      (id,kamar_id,first_name,last_name,kamar_status,kamar_refreshed_at)
      VALUES ('55555555-5555-4555-8555-555555555555','234','New','Student','Current',now())`),
    error => error.code === '55000');
    const reviewed = await call({ operation: 'prepare', actor, year: null });
    const pdf = Buffer.from(reviewed.report, 'base64');
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const document = await pdfjs.getDocument({ data: new Uint8Array(pdf), useSystemFonts: true }).promise;
    const pages = await Promise.all(Array.from({ length: document.numPages }, (_, index) =>
      document.getPage(index + 1).then(page => page.getTextContent())));
    const text = pages.flatMap(page => page.items.map(item => item.str)).join(' ');
    assert.match(text, /Sample Student/);
    assert.match(text, /Waiting Student/);
    assert.match(text, /reports: legacy-report/);
    assert.match(text, /users: unknown/);
    assert.match(text, /Audit entry: 2/);
    assert.ok(reviewed.counts.some(item => item.label === 'Student profiles' && item.years[0].count === 1));
    assert.ok(reviewed.counts.some(item => item.label === 'Identifiable historical documents' && item.years[0].count === 3));
    await call({ operation: 'resume-sync', actor });
    await call({ operation: 'pause-sync', actor });
    await assert.rejects(call({ operation: 'delete', actor, year: null, token: reviewed.token }), /changed/);
    const beforeChange = await call({ operation: 'prepare', actor, year: null });
    const privileged = await pool.connect();
    try {
      await privileged.query('BEGIN');
      await privileged.query("SELECT set_config('whs.international_student_cleanup', 'enabled', true)");
      await privileged.query("UPDATE international_students SET first_name='Changed' WHERE id=$1", [student]);
      await privileged.query('COMMIT');
    } finally { privileged.release(); }
    await assert.rejects(call({ operation: 'delete', actor, year: null, token: beforeChange.token }), /changed/);
    const latest = await call({ operation: 'prepare', actor, year: null });
    await pool.query('CREATE TABLE blocking_reference (student_id uuid REFERENCES international_students(id))');
    await pool.query('INSERT INTO blocking_reference VALUES ($1)', [student]);
    await assert.rejects(call({ operation: 'delete', actor, year: null, token: latest.token }), error => error.code === '23503');
    assert.equal((await pool.query('SELECT count(*)::integer AS n FROM international_reports')).rows[0].n, 1);
    await pool.query('DROP TABLE blocking_reference');
    const result = await call({ operation: 'delete', actor, year: null, token: latest.token });
    assert.ok(result.deleted.some(item => item.label === 'Student profiles' && item.count === 1));
    for (const table of ['international_students', 'international_reports', 'international_pending_students',
      'international_parent_students', 'international_draft_heads', 'international_draft_versions']) {
      assert.equal((await pool.query(`SELECT count(*)::integer AS n FROM ${table}`)).rows[0].n, 0, table);
    }
    assert.deepEqual((await pool.query('SELECT collection,document_id FROM international_legacy_documents ORDER BY document_id')).rows,
      [{ collection: 'users', document_id: 'legacy-parent' }, { collection: 'users', document_id: 'unknown' }]);
    assert.deepEqual((await pool.query('SELECT uid FROM international_account_reviews')).rows, [{ uid: 'legacy-parent' }]);
    assert.equal((await pool.query('SELECT count(*)::integer AS n FROM international_reporting_audit')).rows[0].n, 1);
    assert.equal((await pool.query('SELECT count(*)::integer AS n FROM international_student_cleanup_receipts')).rows[0].n, 1);
    assert.equal((await pool.query('SELECT count(*)::integer AS n FROM international_content')).rows[0].n, 3);
    assert.deepEqual(await call({ operation: 'sync-status', actor }), { paused: true });
    await call({ operation: 'resume-sync', actor });
  } finally {
    await pool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  }
});
