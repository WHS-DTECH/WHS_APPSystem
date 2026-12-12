const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const express = require('express');
const { Client } = require('pg');
const { databaseOptions, requireCutover } = require('../src/internationalDatabase');
const { createInternationalReportingService } = require('../src/internationalReporting');
const { createInternationalContentStore } = require('../src/internationalContentStore');
const { createInternationalParentLinkService } = require('../src/internationalParentLinks');
const { reviewDigest } = require('../src/internationalParent');
const { captureSource, captureDigest } = require('../src/internationalLegacyCapture');
const { prepareCutover } = require('../src/internationalCutover');
const { createInternationalProfilesRouter, legacySuggestions } = require('../src/internationalProfiles');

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
    const app = express();
    app.use((req, res, next) => { req.user = { id: core, is_active: true }; next(); });
    app.use('/international-school', createInternationalProfilesRouter({
      env: { INTERNATIONAL_POSTGRES_PROFILES_ENABLED: 'true' },
      authorise: async () => ({ roles: ['ADMIN'] }), pool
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
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
    await client.query("DELETE FROM international_student_legacy_ids WHERE legacy_uid IN ('already-linked','other-link')");
    await client.query("DELETE FROM international_legacy_documents WHERE collection='users'");
    await client.query('DELETE FROM international_students WHERE id=$1', [other]);
    const reporting = createInternationalReportingService(pool);
    const before = await reporting.reportingPeriod();
    await reporting.changeReportingPeriod('open', { month: 'May', year: '2026' }, before.revision, core);
    await assert.rejects(() => reporting.changeReportingPeriod('open', { month: 'June', year: '2026' }, before.revision, core),
      { code: 'link-review-conflict' });
    assert.deepEqual(await reporting.submitStudentReport(core, { month: 'May', year: '2026' }, 'Synthetic report'), { submitted: true });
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
    assert.equal((await reporting.parentReports('synthetic-parent'))[0].report, 'Synthetic report');
    assert.equal(await reporting.parentReports('synthetic-parent', '33333333-3333-4333-8333-333333333333'), null);

    const content = createInternationalContentStore(pool);
    const initial = await content.content('information');
    await content.changeContent('information', {
      action: 'add', title: 'Synthetic title', text: 'Synthetic text',
      revision: initial.revision, confirmed: true
    }, core);
    await assert.rejects(() => content.changeContent('information', {
      action: 'add', title: 'Stale', text: 'Stale', revision: initial.revision, confirmed: true
    }, core), { code: 'link-review-conflict' });
    assert.equal((await content.audienceContent('parent', 'synthetic-parent', 'information', 'en')).entries[0].title,
      'Synthetic title');
    assert.equal(await content.audienceContent('parent', 'unlinked-parent', 'information', 'en'), null);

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
    await assert.rejects(() => prepareCutover(source, pool), /"parent_links":1/);
    version = 2;
    await assert.rejects(() => prepareCutover(source, pool), /changed/);
    parentLink = { active: false, studentIds: [] };
    await client.query("UPDATE international_legacy_documents SET payload=$1 WHERE document_id='legacy-parent'",
      [JSON.stringify(parentLink)]);
    await client.query('UPDATE international_legacy_capture SET source_digest=$1',
      [captureDigest(await captureSource(source))]);
    assert.deepEqual(await prepareCutover(source, pool), { ready: true });
  } finally {
    await client.query('ROLLBACK');
    await client.end();
  }
});
