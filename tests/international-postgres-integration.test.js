const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const express = require('express');
const { Client } = require('pg');
const { databaseOptions, requireCutover } = require('../src/internationalDatabase');
const { createInternationalReportingService } = require('../src/internationalReporting');
const { createInternationalDraftsService } = require('../src/internationalDrafts');
const { stageUnassignedDraft } = require('../src/internationalUnassignedDraft');
const { reconcileSource } = require('../src/internationalLegacyReconcile');
const { createInternationalContentStore } = require('../src/internationalContentStore');
const { createInternationalParentLinkService } = require('../src/internationalParentLinks');
const { createInternationalPendingParentService } = require('../src/internationalPendingParents');
const { createInternationalTestStudentService } = require('../src/internationalTestStudents');
const { createInternationalParentViewProfiles } = require('../src/internationalParentViewProfiles');
const { reviewDigest } = require('../src/internationalParent');
const { captureSource, captureDigest } = require('../src/internationalLegacyCapture');
const { prepareCutover } = require('../src/internationalCutover');
const { createInternationalProfilesRouter, legacySuggestions } = require('../src/internationalProfiles');
const { sendPendingNotifications } = require('../src/internationalPendingNotifications');
const { createInternationalGoogleFormsReader, createInternationalGoogleFormsService } = require('../src/internationalGoogleForms');

test('International PostgreSQL reporting, content and parent links use isolated transactional data', {
  skip: process.env.INTERNATIONAL_POSTGRES_TEST !== 'true'
}, async () => {
  const client = new Client(databaseOptions());
  await client.connect();
  let savepoint = 0;
  const pool = {
    query: (...args) => client.query(...args),
    async connect() {
      const name = `international_test_${++savepoint}`;
      return {
        async query(sql, params) {
          if (sql === 'BEGIN') return client.query(`SAVEPOINT ${name}`);
          if (sql === 'COMMIT') return client.query(`RELEASE SAVEPOINT ${name}`);
          if (sql === 'ROLLBACK') {
            await client.query(`ROLLBACK TO SAVEPOINT ${name}`);
            return client.query(`RELEASE SAVEPOINT ${name}`);
          }
          return client.query(sql, params);
        },
        release() {}
      };
    }
  };
  try {
    await client.query('BEGIN');
    await client.query('CREATE TEMP TABLE international_test_probe(id integer)');
    await client.query('SET LOCAL search_path TO pg_temp');
    const directory = path.join(__dirname, '..', 'src', 'international-migrations');
    for (const file of (await fs.readdir(directory)).filter(name => name.endsWith('.sql')).sort()) {
      await client.query(await fs.readFile(path.join(directory, file), 'utf8'));
    }
    const relation = await client.query(`SELECT relpersistence FROM pg_class
      WHERE oid='international_students'::regclass AND relnamespace=pg_my_temp_schema()`);
    assert.equal(relation.rows[0]?.relpersistence, 't');
    await assert.rejects(() => requireCutover(pool).query('SELECT 1'), /not been verified/);
    await client.query("INSERT INTO international_cutover_ready(source_digest) VALUES ('test')");

    const student = '11111111-1111-4111-8111-111111111111';
    const core = '22222222-2222-4222-8222-222222222222';
    await client.query(`INSERT INTO international_students
      (id,kamar_id,core_user_id,first_name,last_name,school_email,kamar_status,kamar_refreshed_at)
      VALUES ($1,'synthetic-kamar',$2,'Synthetic','Student','student@example.test','Current',now())`, [student, core]);
    const other = '33333333-3333-4333-8333-333333333333';
    await client.query(`INSERT INTO international_students
      (id,kamar_id,first_name,last_name,kamar_status,kamar_refreshed_at)
      VALUES ($1,'other-kamar','Other','Student','Current',now())`, [other]);
    for (const [uid, payload] of [
      ['same-name', { role: 'student', name: '  SYNTHETIC   student  ', email: 'personal@example.test' }],
      ['same-email', { role: 'student', name: 'Different name', email: ' STUDENT@example.test ' }],
      ['already-linked', { role: 'student', name: 'Synthetic Student' }],
      ['other-link', { role: 'student', name: 'Synthetic Student' }],
      ['partial-name', { role: 'student', name: 'Synthetic Student Jr' }],
      ['first-name', { role: 'student', name: 'Synthetic Different' }],
      ['wrong-role', { role: 'parent', name: 'Synthetic Student' }]
    ]) {
      await client.query(`INSERT INTO international_legacy_documents(collection,document_id,payload,source_version)
        VALUES ('users',$1,$2,'1:0')`, [uid, JSON.stringify(payload)]);
    }
    await client.query(`INSERT INTO international_student_legacy_ids(legacy_uid,student_id,linked_by)
      VALUES ('already-linked',$1,$2),('other-link',$3,$2)`, [student, core, other]);
    const matches = await legacySuggestions(pool.query, {
      id: student, first_name: 'Synthetic', last_name: 'Student', school_email: 'student@example.test'
    });

    assert.deepEqual(Object.fromEntries(matches.map(match => [match.uid, match.link_status])), {
      'same-email': 'unlinked', 'already-linked': 'this-student', 'other-link': 'other-student',
      'same-name': 'unlinked', 'first-name': 'unlinked', 'partial-name': 'unlinked'
    });
    await client.query(`CREATE TEMP TABLE users (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text UNIQUE NOT NULL,
      display_name text NOT NULL, is_active boolean NOT NULL DEFAULT true, google_id text
    )`);
    await client.query('CREATE TEMP TABLE roles (id uuid PRIMARY KEY, name text NOT NULL)');
    await client.query('CREATE TEMP TABLE user_roles (user_id uuid NOT NULL, role_id uuid NOT NULL)');
    await client.query("UPDATE international_students SET school_email='other@westlandhigh.school.nz' WHERE id=$1", [other]);
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => { req.user = { id: core, is_active: true }; next(); });
    app.use('/international-school', createInternationalProfilesRouter({
      env: { INTERNATIONAL_POSTGRES_PROFILES_ENABLED: 'true', APP_BASE_URL: 'https://school.example' },
      authorise: async () => ({ roles: ['ADMIN'] }), pool, dbQuery: (...args) => client.query(...args),
      directoryQuery: async sql => {
        if (sql.includes('SELECT id_number FROM')) return { rows: [{ id_number: 'other-kamar' }] };
        if (sql.includes('student_details_upload')) return { rows: [{
          id_number: 'other-kamar', first_name: 'Other', last_name: 'Student',
          email_school: 'other@westlandhigh.school.nz', status: 'Current'
        }] };
        return { rows: [] };
      }
    }));
    const server = await new Promise(resolve => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    try {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/international-school/profiles/legacy-search?q=synthetic&profileId=${student}`);
      assert.equal(response.status, 200);
      const results = (await response.json()).students;
      assert.equal(results.find(item => item.uid === 'already-linked').link_status, 'this-student');
      assert.equal(results.find(item => item.uid === 'other-link').link_status, 'other-student');
      assert.equal(results.find(item => item.uid === 'same-name').link_status, 'unlinked');
      const auto = await fetch(`http://127.0.0.1:${server.address().port}/international-school/profiles/${other}/school-account/auto`, {
        method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://school.example' }, body: '{}'
      });
      assert.equal(auto.status, 200);
      const linked = await client.query('SELECT core_user_id FROM international_students WHERE id=$1', [other]);
      const login = await client.query(`INSERT INTO users (google_id,email,display_name) VALUES ('google-test',$1,'Other Student')
        ON CONFLICT (email) DO UPDATE SET google_id=EXCLUDED.google_id RETURNING id`, ['other@westlandhigh.school.nz']);
      assert.equal(login.rows[0].id, linked.rows[0].core_user_id);

      await client.query('SAVEPOINT test_student_fixture');
      const testId = '44444444-4444-4444-8444-444444444444';
      const testCore = '55555555-5555-4555-8555-555555555555';
      await client.query(`INSERT INTO international_students
        (id,kamar_id,core_user_id,first_name,last_name,school_email,kamar_status,kamar_refreshed_at)
        VALUES ($1,'synthetic-test',$2,'Test','Student','test@school.example','Test',now())`, [testId, testCore]);
      await client.query('INSERT INTO international_test_students(student_id,created_by) VALUES ($1,$2)', [testId, core]);
      await client.query(`INSERT INTO international_parent_students(parent_uid,student_id,authorised_email)
        VALUES ('test-parent',$1,'parent@example.test')`, [testId]);
      const refresh = await fetch(`http://127.0.0.1:${server.address().port}/international-school/profiles/${testId}/refresh`, {
        method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://school.example' }, body: '{}'
      });
      assert.equal(refresh.status, 409);
      const testStudents = createInternationalTestStudentService(pool);
      const reporting = createInternationalReportingService(pool);
      const parentView = createInternationalParentViewProfiles({
        pool, auth: { getUser: async uid => ({ uid, email: 'parent@example.test', emailVerified: true }) },
        legacyCandidates: async id => id === 'already-linked' ? [{ uid: 'legacy-parent', email: 'legacy@example.test' }] : [],
        legacyReports: async (uid, id) => uid === 'legacy-parent' && id === 'already-linked' ? [{ report: 'Legacy report' }] : null,
        postgresCandidates: id => createInternationalParentLinkService(pool, {}).parentViewCandidates(id),
        postgresReports: (uid, id, email) => reporting.parentReports(uid, id, email),
        testReports: (uid, email, id) => testStudents.parentReports(uid, email, id),
        cutover: false, testEnabled: true, testCoreId: testCore, testParentUid: 'test-parent'
      });
      assert.ok((await parentView.students()).some(item => item.uid === testId && item.name.includes('test student')));
      assert.deepEqual(await parentView.candidates(student), [{ uid: 'legacy-parent', email: 'legacy@example.test' }]);
      assert.deepEqual(await parentView.reports('legacy-parent', student, 'legacy@example.test'), [{ report: 'Legacy report' }]);
      assert.deepEqual(await parentView.candidates(testId), [{ uid: 'test-parent', email: 'parent@example.test' }]);
      const march = { month: 'March', year: '2026' };
      assert.equal(await testStudents.isStudent(testCore), true);
      assert.equal(await testStudents.isStudent(core), false);
      assert.equal(await testStudents.parentReports('other-parent', 'parent@example.test'), null);
      assert.equal(await testStudents.parentReports('test-parent', 'changed@example.test'), null);
      assert.deepEqual(await testStudents.parentReports('test-parent', 'parent@example.test'), []);
      assert.equal(await reporting.parentReports('test-parent', null, 'parent@example.test'), null);
      await assert.rejects(() => testStudents.submitStudentReport(testCore, march, 'Test', true),
        { code: 'link-review-conflict' });
      await client.query("UPDATE international_reporting_period SET month='March',year='2026' WHERE singleton=true");
      const testDrafts = createInternationalDraftsService(pool);
      const testFields = { hostFamily: '', hostSiblings: '', happiness: '', school: 'Test draft',
        activities: '', friends: '', concerns: '' };
      assert.deepEqual(await testDrafts.saveDraft(testCore, march, testFields, 0, true), { saved: true, revision: 1 });
      assert.equal(await testDrafts.studentDrafts(testCore, false), null);
      await client.query(`INSERT INTO international_reports(id,student_id,month,year,report,submitted)
        VALUES ('11111111-1111-4111-8111-111111111112',$1,'March','2026','Earlier draft',false),
          ('11111111-1111-4111-8111-111111111113',$1,'March','2026','Later draft',false)`, [testId]);
      assert.deepEqual(await testStudents.submitStudentReport(testCore, march, 'Test report', true), { submitted: true });
      assert.equal((await client.query(`SELECT count(*)::int AS count FROM international_reports
        WHERE student_id=$1 AND submitted=false`, [testId])).rows[0].count, 3);
      await assert.rejects(() => testStudents.submitStudentReport(testCore, march, 'Duplicate', true),
        { code: 'link-review-conflict' });
      assert.equal((await testStudents.studentReports(testCore, march)).submitted, true);
      assert.equal((await testStudents.parentReports('test-parent', 'parent@example.test'))[0].report, 'Test report');
      assert.equal(await testStudents.parentReports('test-parent', 'parent@example.test', student), null);
      assert.equal((await testStudents.parentStudents('test-parent', 'parent@example.test'))[0].id, testId);
      await client.query("UPDATE international_parent_students SET active=false WHERE parent_uid='test-parent'");
      assert.equal(await testStudents.parentReports('test-parent', 'parent@example.test'), null);
      assert.equal(await testStudents.parentStudents('test-parent', 'parent@example.test'), null);
      assert.equal(await parentView.linked('test-parent', testId, 'parent@example.test'), false);
      await client.query("UPDATE international_parent_students SET active=true WHERE parent_uid='test-parent'");
      await client.query('UPDATE international_test_students SET enabled=false WHERE student_id=$1', [testId]);
      assert.equal(await testStudents.isStudent(testCore), false);
      assert.equal(await testDrafts.studentDrafts(testCore, true), null);
      assert.equal(await testStudents.studentReports(testCore, march), null);
      assert.equal(await testStudents.parentReports('test-parent', 'parent@example.test'), null);
      await client.query('ROLLBACK TO SAVEPOINT test_student_fixture');
      await client.query('RELEASE SAVEPOINT test_student_fixture');

      await client.query('SAVEPOINT provision_fixture');
      const pendingId = '66666666-6666-4666-8666-666666666666';
      await client.query(`INSERT INTO international_pending_students(id,first_name,last_name,created_by)
        VALUES ($1,'Test','Admin',$2)`, [pendingId, core]);
      await client.query(`INSERT INTO international_pending_parent_registrations(pending_student_id,parent_uid,authorised_email)
        VALUES ($1,'test-parent','parent@example.test')`, [pendingId]);
      const input = { coreUserId: testCore, schoolEmail: 'test@school.example', firstName: 'Test',
        lastName: 'Admin', parentUid: 'test-parent', parentEmail: 'parent@example.test' };
      await assert.rejects(() => testStudents.provision({ ...input, parentEmail: 'changed@example.test' }), /registration/);
      await assert.rejects(() => testStudents.provision(input, { INTERNATIONAL_POSTGRES_REPORTS_ENABLED: 'true' }), /disabled/);
      const provisioned = await testStudents.provision(input, {});
      assert.equal(await testStudents.isStudent(testCore), true);
      assert.deepEqual(await testStudents.parentReports('test-parent', 'parent@example.test'), []);
      const archived = (await client.query(`SELECT matched_student_id,removed_at
        FROM international_pending_students WHERE id=$1`, [pendingId])).rows[0];
      assert.equal(archived.matched_student_id, null);
      assert.ok(archived.removed_at);
      assert.equal((await client.query('SELECT 1 FROM international_cutover_ready')).rowCount, 0);
      assert.equal((await client.query('SELECT 1 FROM international_profile_audit WHERE student_id=$1', [provisioned.studentId])).rowCount, 1);
      await assert.rejects(() => testStudents.provision(input, {}), /waiting student/);
      await client.query('ROLLBACK TO SAVEPOINT provision_fixture');
      await client.query('RELEASE SAVEPOINT provision_fixture');
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
    const directoryRows = [
      { id_number: 'k1', first_name: 'TAYLOR', last_name: '  Example ', status: 'Current', email_school: 'taylor@example.test' },
      { id_number: 'k2', first_name: 'Twin', last_name: 'Student', status: 'Current' },
      { id_number: 'k3', first_name: 'Ambiguous', last_name: 'Student', status: 'Current' },
      { id_number: 'k4', first_name: 'Ambiguous', last_name: 'Student', status: 'Current' },
      { id_number: 'other-kamar', first_name: 'Other', last_name: 'Student', status: 'Current' }
    ];
    let directoryUnavailable = false;
    const pendingApp = express();
    pendingApp.use(express.json());
    pendingApp.use((req, res, next) => { req.user = { id: core, is_active: true }; next(); });
    pendingApp.use('/international-school', createInternationalProfilesRouter({
      env: { INTERNATIONAL_POSTGRES_PROFILES_ENABLED: 'true', APP_BASE_URL: 'https://school.example' },
      authorise: async () => ({ roles: ['ADMIN'] }), pool,
      directoryQuery: async (sql, params) => {
        if (directoryUnavailable) throw new Error('Synthetic KAMAR outage');
        if (sql.includes('student_upload')) return { rows: [] };
        if (sql.includes('WHERE lower(trim(id_number))')) {
          return { rows: directoryRows.filter(row => row.id_number === params[0]) };
        }
        return { rows: directoryRows };
      }
    }));
    const pendingServer = await new Promise(resolve => {
      const listener = pendingApp.listen(0, '127.0.0.1', () => resolve(listener));
    });
    const pendingBase = `http://127.0.0.1:${pendingServer.address().port}/international-school/profiles/pending`;
    const postPending = (url, body) => fetch(url, { method: 'POST', headers: {
      'content-type': 'application/json', origin: 'https://school.example'
    }, body: JSON.stringify(body) });
    let pendingAccount;
    let pendingDelivery = false;
    const pendingMail = [];
    const pendingParents = createInternationalPendingParentService(pool, {
      async getUserByEmail() {
        if (!pendingAccount) throw Object.assign(new Error('Missing'), { code: 'auth/user-not-found' });
        return pendingAccount;
      },
      async createUser(input) {
        pendingAccount = { uid: 'waiting-parent', email: input.email, emailVerified: false, disabled: false };
        return pendingAccount;
      },
      async getUser() { return pendingAccount; },
      async generatePasswordResetLink() { return 'https://auth.example.test/reset?secret=test'; }
    }, { baseUrl: 'https://school.example', mail: async message => {
      pendingMail.push(message);
      return { ok: pendingDelivery };
    } });
    try {
      assert.equal((await postPending(pendingBase, { firstName: ' ', lastName: 'Student' })).status, 400);
      for (const [firstName, lastName] of [
        [' Taylor ', 'Example'], ['Twin', 'Student'], ['Twin', 'Student'],
        ['Ambiguous', 'Student'], ['Future', 'Student'], ['Other', 'Student']
      ]) assert.equal((await postPending(pendingBase, { firstName, lastName })).status, 201);
      const taylor = (await (await fetch(pendingBase)).json()).students.find(row => row.first_name === 'Taylor');
      await assert.rejects(() => pendingParents.invite(taylor.id, 'parent@example.test', core), /link was saved/);
      assert.equal((await pendingParents.parents(taylor.id))[0].authorised_email, 'parent@example.test');
      assert.match(pendingMail[0].text, /after school staff complete/);
      assert.doesNotMatch(pendingMail[0].logText, /secret/);
      assert.equal(await createInternationalReportingService(pool).parentReports('waiting-parent'), null);
      await assert.rejects(() => pendingParents.linkMatched(taylor.id, 'waiting-parent', core), /changed/);
      pendingDelivery = true;
      assert.deepEqual(await pendingParents.invite(taylor.id, 'parent@example.test', core), { invited: true });
      directoryUnavailable = true;
      assert.equal((await postPending(`${pendingBase}/sync`, {})).status, 503);
      assert.equal((await (await fetch(pendingBase)).json()).students.length, 6);
      directoryUnavailable = false;
      const firstSync = await (await postPending(`${pendingBase}/sync`, {})).json();
      assert.equal(firstSync.matched, 2);
      assert.equal(firstSync.ambiguous, 3);
      let waiting = (await (await fetch(pendingBase)).json()).students;
      assert.equal(waiting.length, 4);
      assert.deepEqual(new Set(firstSync.ambiguousIds), new Set(waiting.filter(row => row.first_name !== 'Future').map(row => row.id)));
      const linked = await client.query(`SELECT p.first_name,s.kamar_id,s.core_user_id
        FROM international_pending_students p JOIN international_students s ON s.id=p.matched_student_id
        ORDER BY p.first_name`);
      assert.deepEqual(linked.rows.map(row => row.kamar_id), ['other-kamar', 'k1']);
      assert.equal(linked.rows[1].core_user_id, null);
      assert.equal((await pendingParents.parents(taylor.id)).length, 1);
      pendingAccount.email = 'changed@example.test';
      await assert.rejects(() => pendingParents.linkMatched(taylor.id, 'waiting-parent', core), /changed/);
      pendingAccount.email = 'parent@example.test';
      await pendingParents.linkMatched(taylor.id, 'waiting-parent', core);
      assert.equal((await pendingParents.parents(taylor.id)).length, 0);
      assert.equal((await client.query(`SELECT authorised_email FROM international_parent_students
        WHERE parent_uid='waiting-parent'`)).rows[0].authorised_email, 'parent@example.test');
      const twin = waiting.find(row => row.first_name === 'Twin');
      assert.equal((await postPending(`${pendingBase}/${twin.id}/remove`, { confirmed: true })).status, 200);
      const secondSync = await (await postPending(`${pendingBase}/sync`, {})).json();
      assert.equal(secondSync.matched, 1);
      assert.equal(secondSync.ambiguous, 1);
      waiting = (await (await fetch(pendingBase)).json()).students;
      assert.equal(waiting.length, 2);
      assert.equal((await client.query('SELECT count(*)::int AS count FROM international_pending_students WHERE removed_at IS NOT NULL')).rows[0].count, 1);
      assert.equal((await client.query("SELECT count(*)::int AS count FROM international_profile_audit WHERE action='auto-match-pending'")).rows[0].count, 3);
    } finally {
      await new Promise(resolve => pendingServer.close(resolve));
    }
    const adminRole = '44444444-4444-4444-8444-444444444444';
    const admin = '55555555-5555-4555-8555-555555555555';
    const inactiveAdmin = '66666666-6666-4666-8666-666666666666';
    await client.query("INSERT INTO roles(id,name) VALUES ($1,'ADMIN')", [adminRole]);
    await client.query(`INSERT INTO users(id,email,display_name,is_active) VALUES
      ($1,'admin@example.test','Admin',true),($2,'inactive@example.test','Inactive',false)`, [admin, inactiveAdmin]);
    await client.query('INSERT INTO user_roles(user_id,role_id) VALUES ($1,$3),($2,$3)', [admin, inactiveAdmin, adminRole]);
    await client.query("UPDATE international_pending_students SET first_name='<Future>' WHERE first_name='Future'");
    const sent = [];
    let deliveryOk = false;
    const notifications = {
      pool, dbQuery: (...args) => client.query(...args), baseUrl: 'https://school.example',
      mail: async message => { sent.push(message); return deliveryOk ? { ok: true } : { ok: false, error: 'Test failure' }; }
    };
    await client.query("UPDATE international_pending_students SET created_at=now()-interval '61 minutes'");
    await client.query("UPDATE international_pending_students SET created_at=now()-interval '59 minutes' WHERE first_name='<Future>'");
    await sendPendingNotifications(notifications);
    assert.equal(sent.length, 0);
    await client.query("UPDATE international_pending_students SET created_at=now()-interval '61 minutes'");
    const rival = new Client(databaseOptions());
    await rival.connect();
    try {
      await rival.query("SELECT pg_advisory_lock(hashtext('international-pending-notifications'))");
      await sendPendingNotifications(notifications);
      assert.equal(sent.length, 0);
    } finally {
      await rival.end();
    }
    await client.query('UPDATE users SET is_active=false WHERE id=$1', [admin]);
    await assert.rejects(() => sendPendingNotifications(notifications), /No active Global Admin/);
    assert.equal(sent.length, 0);
    await client.query('UPDATE users SET is_active=true WHERE id=$1', [admin]);
    await assert.rejects(() => sendPendingNotifications(notifications), /Test failure/);
    assert.equal((await client.query('SELECT count(*)::int AS count FROM international_pending_students WHERE notification_sent_at IS NOT NULL')).rows[0].count, 0);
    deliveryOk = true;
    await sendPendingNotifications(notifications);
    assert.equal(sent.length, 2);
    assert.deepEqual(sent[1].to, ['admin@example.test']);
    assert.match(sent[1].text, /<Future> Student/);
    assert.match(sent[1].html, /&lt;Future&gt; Student/);
    assert.doesNotMatch(sent[1].text, /Taylor|Twin|Other/);
    assert.doesNotMatch(sent[1].logText, /Future|Ambiguous/);
    assert.equal((await client.query('SELECT count(*)::int AS count FROM international_pending_students WHERE notification_sent_at IS NOT NULL')).rows[0].count, 2);
    await sendPendingNotifications(notifications);
    assert.equal(sent.length, 2);
    await client.query("DELETE FROM international_reporting_audit WHERE action='parent-link-matched'");
    await client.query("DELETE FROM international_parent_students WHERE parent_uid='waiting-parent'");
    await client.query('DELETE FROM international_pending_parent_audit');
    await client.query('DELETE FROM international_pending_parent_registrations');
    await client.query(`DELETE FROM international_profile_audit WHERE student_id IN
      (SELECT matched_student_id FROM international_pending_students WHERE matched_student_id IS NOT NULL)`);
    const promoted = (await client.query(`SELECT matched_student_id FROM international_pending_students
      WHERE matched_student_id IS NOT NULL AND matched_student_id<>$1`, [other])).rows.map(row => row.matched_student_id);
    await client.query('DELETE FROM international_pending_students');
    await client.query('DELETE FROM international_students WHERE id=ANY($1::uuid[])', [promoted]);
    await client.query("DELETE FROM international_student_legacy_ids WHERE legacy_uid IN ('already-linked','other-link')");
    await client.query("DELETE FROM international_legacy_documents WHERE collection='users'");
    await client.query('DELETE FROM international_profile_audit WHERE student_id=$1', [other]);
    await client.query('DELETE FROM international_students WHERE id=$1', [other]);
    const reporting = createInternationalReportingService(pool);
    const before = await reporting.reportingPeriod();
    await reporting.changeReportingPeriod('open', { month: 'May', year: '2026' }, before.revision, core);
    await assert.rejects(() => reporting.changeReportingPeriod('open', { month: 'June', year: '2026' }, before.revision, core),
      { code: 'link-review-conflict' });
    await client.query(`INSERT INTO international_reports(id,student_id,month,year,report,submitted)
      VALUES ('11111111-1111-4111-8111-111111111112',$1,'May','2026','First draft',false),
        ('11111111-1111-4111-8111-111111111113',$1,'May','2026','Second draft',false)`, [student]);
    const drafts = createInternationalDraftsService(pool);
    const fields = { hostFamily: 'Good', hostSiblings: '', happiness: '', school: 'First',
      activities: '', friends: '', concerns: '' };
    const may = { month: 'May', year: '2026' };
    assert.deepEqual(await drafts.saveDraft(core, may, fields, 0), { saved: true, revision: 1 });
    assert.deepEqual(await drafts.saveDraft(core, may, { ...fields, school: 'Second' }, 1),
      { saved: true, revision: 2 });
    await assert.rejects(() => drafts.saveDraft(core, may, fields, 1), { code: 'link-review-conflict' });
    assert.equal(await drafts.studentDrafts('99999999-9999-4999-8999-999999999999'), null);
    const savedDrafts = await drafts.studentDrafts(core);
    assert.equal(savedDrafts.length, 3);
    assert.equal(savedDrafts.filter(row => row.revision === null).length, 2);
    const savedDraft = savedDrafts.find(row => row.revision === 2);
    assert.equal(savedDraft.fields.school, 'Second');
    assert.match(savedDraft.versions[1].report, /First/);
    assert.equal((await reporting.staffReports(student)).find(row => row.versions.length).versions.length, 2);
    assert.equal((await reporting.reportingTracker()).students.find(row => row.uid === student).status, 'not-submitted');
    assert.deepEqual(await reporting.submitStudentReport(core, { month: 'May', year: '2026' }, 'Synthetic report'), { submitted: true });
    assert.deepEqual((await client.query(`SELECT report FROM international_reports WHERE student_id=$1
      AND submitted=false AND id<>$2 ORDER BY report`, [student, savedDraft.id])).rows.map(row => row.report),
    ['First draft', 'Second draft']);
    await assert.rejects(() => drafts.saveDraft(core, may, fields, 2), { code: 'link-review-conflict' });
    assert.equal((await reporting.reportingTracker()).students.find(row => row.uid === student).status, 'submitted');
    await client.query('SAVEPOINT duplicate_submissions');
    await client.query(`INSERT INTO international_reports(id,student_id,month,year,report,submitted)
      VALUES ('11111111-1111-4111-8111-111111111114',$1,'May','2026','Conflicting submission',true)`, [student]);
    assert.equal((await reporting.reportingTracker()).students.find(row => row.uid === student).status, 'needs-review');
    await client.query('ROLLBACK TO SAVEPOINT duplicate_submissions');
    await client.query('RELEASE SAVEPOINT duplicate_submissions');
    await assert.rejects(() => reporting.submitStudentReport(core, { month: 'May', year: '2026' }, 'Duplicate'),
      { code: 'link-review-conflict' });
    assert.equal((await reporting.studentReports(core)).reports.length, 1);
    assert.equal(await reporting.parentReports('unlinked-parent'), null);

    const auth = { getUser: async uid => ({ uid, email: 'parent@example.test', emailVerified: true, disabled: false }) };
    const links = createInternationalParentLinkService(pool, auth);
    const review = await links.reviewParentLink('synthetic-parent', student);
    await links.changeParentLink({
      parentUid: 'synthetic-parent', studentUid: student,
      parentHash: reviewDigest(review.parent), parentRecordHash: reviewDigest(review.parentRecord),
      studentHash: reviewDigest(review.student), linkHash: reviewDigest(review.currentLink)
    }, 'approve', core, 'synthetic-audit');
    assert.equal((await reporting.parentReports('synthetic-parent', null, 'parent@example.test'))[0].report, 'Synthetic report');
    assert.equal(await reporting.parentReports('synthetic-parent', null, 'changed@example.test'), null);
    assert.equal(await reporting.parentReports('synthetic-parent', '33333333-3333-4333-8333-333333333333', 'parent@example.test'), null);
    assert.equal((await reporting.parentStudents('synthetic-parent', null, 'parent@example.test'))[0].id, student);
    assert.equal(await reporting.parentStudents('synthetic-parent', null, 'changed@example.test'), null);
    assert.equal(await reporting.parentStudents('synthetic-parent', other, 'parent@example.test'), null);
    assert.equal(await links.parentViewLinked('synthetic-parent', student, 'changed@example.test'), false);
    assert.equal(await links.parentViewLinked('synthetic-parent', student, 'parent@example.test'), true);
    await client.query(`INSERT INTO international_parent_students(parent_uid,student_id,active)
      VALUES ('legacy-parent',$1,true)`, [student]);
    assert.equal((await reporting.parentStudents('legacy-parent', null, 'legacy@example.test'))[0].id, student);

    const content = createInternationalContentStore(pool);
    const initial = await content.content('information');
    await content.changeContent('information', {
      action: 'add', title: 'Synthetic title', text: 'Synthetic text',
      revision: initial.revision, confirmed: true
    }, core);
    await assert.rejects(() => content.changeContent('information', {
      action: 'add', title: 'Stale', text: 'Stale', revision: initial.revision, confirmed: true
    }, core), { code: 'link-review-conflict' });
    assert.equal((await content.audienceContent('parent', 'synthetic-parent', 'information', 'en', 'parent@example.test')).entries[0].title,
      'Synthetic title');
    assert.equal(await content.audienceContent('parent', 'synthetic-parent', 'information', 'en', 'changed@example.test'), null);
    assert.equal(await content.audienceContent('parent', 'unlinked-parent', 'information', 'en'), null);

    let account;
    let delivery = false;
    const messages = [];
    const inviteAuth = {
      async getUserByEmail() {
        if (!account) throw Object.assign(new Error('Missing'), { code: 'auth/user-not-found' });
        return account;
      },
      async createUser(input) {
        account = { uid: 'new-parent', email: input.email, emailVerified: false, disabled: false };
        assert.ok(input.password.length >= 32);
        return account;
      },
      async getUser() { return account; },
      async generatePasswordResetLink() { return 'https://auth.example.test/reset?secret=test'; }
    };
    const inviteLinks = createInternationalParentLinkService(pool, inviteAuth, {
      baseUrl: 'https://school.example',
      mail: async message => { messages.push(message); return { ok: delivery }; }
    });
    await assert.rejects(() => inviteLinks.inviteParent(student, 'student@westlandhigh.school.nz', core), /external parent/);
    await assert.rejects(() => inviteLinks.inviteParent(student, 'PARENT@example.test', core), /link was saved/);
    assert.equal(await reporting.parentReports('new-parent', null, 'changed@example.test'), null);
    assert.equal((await inviteLinks.profileParents(student)).find(row => row.uid === 'new-parent').verified, false);
    assert.doesNotMatch(messages[0].logText, /secret/);
    assert.equal(messages[0].redactErrors, true);
    delivery = true;
    assert.deepEqual(await inviteLinks.inviteParent(student, 'parent@example.test', core), { invited: true });
    assert.equal((await reporting.parentReports('new-parent', null, 'parent@example.test'))[0].report, 'Synthetic report');
    account.disabled = true;
    await assert.rejects(() => inviteLinks.inviteParent(student, 'parent@example.test', core), /disabled/);
    account.disabled = false;
    const throwingMail = createInternationalParentLinkService(pool, inviteAuth, {
      baseUrl: 'https://school.example', mail: async () => { throw new Error('Delivery unavailable'); }
    });
    await assert.rejects(() => throwingMail.inviteParent(student, 'parent@example.test', core), /link was saved/);
    await inviteLinks.revokeProfileParent(student, 'new-parent', core);
    assert.equal(await reporting.parentStudents('new-parent', null, 'parent@example.test'), null);

    await client.query("UPDATE international_parent_students SET active=false WHERE parent_uid='legacy-parent'");
    await client.query('DELETE FROM international_cutover_ready');
    let version = 1;
    let parentLink = { active: true, studentIds: [] };
    const source = {
      collection: name => ({ select: () => ({ name, query: true }), doc: id => ({ name, id }) }),
      runTransaction: callback => callback({
        async get(ref) {
          if (!ref.query) return { exists: false };
          return { docs: ref.name === 'international_parent_links' ? [{
            id: 'legacy-parent', updateTime: { seconds: version, nanoseconds: 0 }, data: () => parentLink
          }] : [] };
        }
      })
    };
    const digest = captureDigest(await captureSource(source));
    await client.query('INSERT INTO international_legacy_capture(source_digest) VALUES ($1)', [digest]);
    await client.query('INSERT INTO international_legacy_import DEFAULT VALUES');
    await client.query(`INSERT INTO international_legacy_documents(collection,document_id,payload,source_version)
      VALUES ('international_parent_links','legacy-parent',$1,'1:0')`, [JSON.stringify(parentLink)]);
    await client.query('SAVEPOINT cutover_report_fixture');
    await client.query(`INSERT INTO international_student_legacy_ids(legacy_uid,student_id,linked_by)
      VALUES ('source-student',$1,$2)`, [student, core]);
    const historicalReport = { studentId: 'source-student', report: 'Original', abgegeben: false };
    await client.query(`INSERT INTO international_legacy_documents(collection,document_id,payload,source_version)
      VALUES ('reports','source-report',$1,'1:0')`, [JSON.stringify(historicalReport)]);
    await client.query(`INSERT INTO international_reports
      (id,student_id,legacy_student_uid,legacy_report_id,legacy_payload,report,submitted)
      VALUES ('77777777-7777-4777-8777-777777777777',$1,'source-student','source-report',$2,'Altered',false)`,
    [student, JSON.stringify(historicalReport)]);
    await assert.rejects(() => prepareCutover(source, pool), /"reports":1/);
    await client.query("UPDATE international_reports SET report='Original' WHERE legacy_report_id='source-report'");
    await assert.rejects(() => prepareCutover(source, pool), /"parent_links":1/);
    await client.query('ROLLBACK TO SAVEPOINT cutover_report_fixture');
    await client.query('RELEASE SAVEPOINT cutover_report_fixture');
    await client.query('SAVEPOINT unassigned_draft_fixture');
    await client.query(`INSERT INTO international_legacy_documents(collection,document_id,payload,source_version)
      VALUES ('reports','orphan-report',$1,'1:0')`,
    [JSON.stringify({ studentId: 'missing-student', report: 'Unassigned draft', abgegeben: false })]);
    assert.deepEqual(await stageUnassignedDraft(pool, 'orphan-report', core, {}), { staged: true });
    const orphan = await client.query("SELECT student_id,submitted,report FROM international_reports WHERE legacy_report_id='orphan-report'");
    assert.equal(orphan.rows[0].student_id, null);
    assert.equal(orphan.rows[0].submitted, false);
    assert.equal(orphan.rows[0].report, 'Unassigned draft');
    await assert.rejects(() => prepareCutover(source, pool), /"parent_links":1/);
    await client.query(`INSERT INTO international_legacy_documents(collection,document_id,payload,source_version)
      VALUES ('users','missing-student',$1,'1:0')`, [JSON.stringify({ role: 'student' })]);
    await assert.rejects(() => prepareCutover(source, pool), /"reports":1/);
    await assert.rejects(() => stageUnassignedDraft(pool, 'orphan-report', core, {
      INTERNATIONAL_POSTGRES_REPORTS_ENABLED: 'true'
    }), /after cutover/);
    await client.query('ROLLBACK TO SAVEPOINT unassigned_draft_fixture');
    await client.query('RELEASE SAVEPOINT unassigned_draft_fixture');
    await assert.rejects(() => prepareCutover(source, pool), /"parent_links":1/);
    version = 2;
    await assert.rejects(() => prepareCutover(source, pool), /changed/);
    parentLink = { active: false, studentIds: [] };
    await client.query("UPDATE international_legacy_documents SET payload=$1 WHERE document_id='legacy-parent'",
      [JSON.stringify(parentLink)]);
    await client.query('UPDATE international_legacy_capture SET source_digest=$1',
      [captureDigest(await captureSource(source))]);
    await client.query("UPDATE international_parent_students SET active=true WHERE parent_uid='legacy-parent'");
    await assert.rejects(() => prepareCutover(source, pool), /"parent_links":1/);
    await client.query("UPDATE international_parent_students SET active=false WHERE parent_uid='legacy-parent'");
    await client.query('SAVEPOINT cutover_review_fixture');
    await client.query(`INSERT INTO international_legacy_documents(collection,document_id,payload,source_version)
      VALUES ('international_account_reviews','review-user',$1,'1:0')`, [JSON.stringify({ decision: 'former-student' })]);
    await client.query("INSERT INTO international_account_reviews(uid,decision) VALUES ('review-user','current-student')");
    await assert.rejects(() => prepareCutover(source, pool), /"account_reviews":1/);
    await client.query('ROLLBACK TO SAVEPOINT cutover_review_fixture');
    await client.query('RELEASE SAVEPOINT cutover_review_fixture');
    assert.deepEqual(await prepareCutover(source, pool), { ready: true });

    await client.query('SAVEPOINT reconcile_fixture');
    await client.query('DELETE FROM international_legacy_documents');
    await client.query('DELETE FROM international_account_reviews');
    let reportingConfig = { id: 'reports_config', version: 1, data: { reports_active: false } };
    let captured = {
      international_account_reviews: [{ id: 'review-user', version: 1, data: { decision: 'pending' } }]
    };
    const changingSource = {
      collection: name => ({ select: () => ({ name, query: true }), doc: id => ({ name, id }) }),
      runTransaction: callback => callback({
        async get(ref) {
          if (!ref.query) {
            if (ref.name !== 'system_settings') return { exists: false };
            return { exists: true, updateTime: { seconds: reportingConfig.version, nanoseconds: 0 },
              data: () => reportingConfig.data };
          }
          return { docs: (captured[ref.name] || []).map(item => ({
            id: item.id, updateTime: { seconds: item.version, nanoseconds: 0 }, data: () => item.data
          })) };
        }
      })
    };
    const initialCapture = await captureSource(changingSource);
    for (const item of initialCapture.filter(item => item.payload !== null)) {
      await client.query(`INSERT INTO international_legacy_documents(collection,document_id,payload,source_version)
        VALUES ($1,$2,$3,$4)`, [item.collection, item.id, JSON.stringify(item.payload), item.version]);
    }
    await client.query('UPDATE international_legacy_capture SET source_digest=$1', [captureDigest(initialCapture)]);
    await client.query("INSERT INTO international_account_reviews(uid,decision) VALUES ('review-user','pending')");
    captured = {
      international_account_reviews: [{ id: 'review-user', version: 2, data: { decision: 'current-student' } }],
      international_parent_view_audit: [{ id: 'audit-1', version: 1, data: { action: 'select' } }]
    };
    assert.deepEqual(await reconcileSource(changingSource, pool, core, {}), { audits: 1, reviews: 1, unchanged: 0 });
    assert.equal((await client.query("SELECT decision FROM international_account_reviews WHERE uid='review-user'")).rows[0].decision,
      'current-student');
    assert.equal((await client.query('SELECT source_digest FROM international_legacy_capture')).rows[0].source_digest,
      captureDigest(await captureSource(changingSource)));
    captured.reports = [{ id: 'new-report', version: 1, data: { studentId: 'unknown' } }];
    await assert.rejects(() => reconcileSource(changingSource, pool, core, {}), /reports.*manual review/);
    assert.equal((await client.query("SELECT count(*)::int AS count FROM international_legacy_documents WHERE collection='reports'")).rows[0].count, 0);
    delete captured.reports;
    reportingConfig.version = 2;
    assert.deepEqual(await reconcileSource(changingSource, pool, core, {}), { audits: 0, reviews: 0, unchanged: 1 });
    const history = await client.query(`SELECT details FROM international_reporting_audit
      WHERE action='reconcile-source' ORDER BY id DESC LIMIT 1`);
    assert.deepEqual(history.rows[0].details.unchangedSettings,
      [{ previousVersion: '1:0', sourceVersion: '2:0' }]);
    reportingConfig = { id: 'reports_config', version: 3, data: { reports_active: true } };
    await assert.rejects(() => reconcileSource(changingSource, pool, core, {}), /system_settings.*manual review/);
    reportingConfig = { id: 'reports_config', version: 2, data: { reports_active: false } };
    captured.international_parent_view_audit.push({ id: 'audit-2', version: 1, data: { action: 'record' } });
    let captures = 0;
    const racingSource = {
      collection: changingSource.collection,
      runTransaction: callback => {
        captures++;
        if (captures === 2) captured.international_parent_view_audit[1].version = 2;
        return changingSource.runTransaction(callback);
      }
    };
    await assert.rejects(() => reconcileSource(racingSource, pool, core, {}), /changed during reconciliation/);
    assert.equal((await client.query("SELECT count(*)::int AS count FROM international_legacy_documents WHERE document_id='audit-2'")).rows[0].count, 0);
    await client.query('ROLLBACK TO SAVEPOINT reconcile_fixture');
    await client.query('RELEASE SAVEPOINT reconcile_fixture');
  } finally {
    await client.query('ROLLBACK');
    await client.end();
  }
});

test('Google Forms registration and reports keep the parent archive separate in PostgreSQL', {
  skip: process.env.INTERNATIONAL_POSTGRES_TEST !== 'true'
}, async () => {
  const client = new Client(databaseOptions());
  await client.connect();
  let savepoint = 0;
  const pool = {
    query: (...args) => client.query(...args),
    async connect() {
      const name = `google_forms_test_${++savepoint}`;
      return {
        async query(sql, params) {
          if (sql === 'BEGIN') return client.query(`SAVEPOINT ${name}`);
          if (sql === 'COMMIT') return client.query(`RELEASE SAVEPOINT ${name}`);
          if (sql === 'ROLLBACK') {
            await client.query(`ROLLBACK TO SAVEPOINT ${name}`);
            return client.query(`RELEASE SAVEPOINT ${name}`);
          }
          return client.query(sql, params);
        },
        release() {}
      };
    }
  };
  try {
    await client.query('BEGIN');
    await client.query('CREATE TEMP TABLE international_test_probe(id integer)');
    await client.query('SET LOCAL search_path TO pg_temp');
    const directory = path.join(__dirname, '..', 'src', 'international-migrations');
    for (const file of (await fs.readdir(directory)).filter(name => name.endsWith('.sql')).sort()) {
      await client.query(await fs.readFile(path.join(directory, file), 'utf8'));
    }
    const student = '11111111-1111-4111-8111-111111111111';
    const core = '22222222-2222-4222-8222-222222222222';
    await client.query(`INSERT INTO international_students
      (id,kamar_id,core_user_id,first_name,last_name,school_email,kamar_status,kamar_refreshed_at)
      VALUES ($1,'synthetic',$2,'Synthetic','Student','student@westlandhigh.school.nz','Current',now())`, [student, core]);
    await client.query(`INSERT INTO international_parent_students(parent_uid,student_id,active)
      VALUES ('parent-1',$1,true)`, [student]);
    await client.query(`INSERT INTO international_reports
      (id,student_id,student_name,month,year,report,submitted,reported_at)
      VALUES ('33333333-3333-4333-8333-333333333333',$1,'Synthetic Student','March','2026','Legacy report',true,1)`, [student]);
    const id = 'test-google-form-id-123456789';
    const form = {
      formId: id, info: { title: 'Monthly' }, settings: { emailCollectionType: 'VERIFIED' }, linkedSheetId: 'sheet',
      publishSettings: { publishState: { isPublished: false, isAcceptingResponses: false } },
      items: [{ title: 'Question', questionItem: { question: { questionId: 'q1' } } }]
    };
    let responses = [];
    const reader = createInternationalGoogleFormsReader({
      forms: {
        get: async () => ({ data: form }),
        responses: { list: async () => ({ data: { responses } }) }
      }
    });
    const googleForms = createInternationalGoogleFormsService({ pool, reader });
    const period = { month: 'March', year: '2026' };
    await googleForms.register(id, period, core);
    await assert.rejects(googleForms.register(id, period, core), { code: '23505' });
    assert.equal((await googleForms.registrations())[0].active, true);
    form.publishSettings.publishState = { isPublished: true, isAcceptingResponses: true };
    form.responderUri = 'https://docs.google.com/forms/d/e/test_form/viewform';
    responses = [
      { respondentEmail: 'student@westlandhigh.school.nz', createTime: new Date(Date.now() + 1000).toISOString(),
        answers: { q1: { textAnswers: { answers: [{ value: 'Private Google response' }] } } } },
      { respondentEmail: 'other@westlandhigh.school.nz', createTime: new Date(Date.now() + 1000).toISOString(),
        answers: { q1: { textAnswers: { answers: [{ value: 'Other response' }] } } } }
    ];
    const result = await googleForms.studentReports('student@westlandhigh.school.nz', core);
    assert.equal(result.reports.length, 1);
    assert.match(result.reports[0].report, /Private Google response/);
    assert.equal((await googleForms.staffReports()).length, 2);
    const reporting = createInternationalReportingService(pool, { blockGoogleForms: true });
    assert.deepEqual((await reporting.parentReports('parent-1')).map(report => report.report), ['Legacy report']);
    await assert.rejects(reporting.submitStudentReport(core, period, 'Should not save'), { code: 'google-forms-active' });
    await googleForms.setActive(id, false, core);
    assert.equal((await googleForms.studentReports('student@westlandhigh.school.nz', core)).activeForm, null);
    await googleForms.setActive(id, true, core);
    assert.equal((await googleForms.registrations())[0].active, true);
    assert.equal((await client.query(`SELECT count(*)::int AS count FROM international_reporting_audit
      WHERE action LIKE 'google-form-%'`)).rows[0].count, 3);
  } finally {
    await client.query('ROLLBACK');
    await client.end();
  }
});
