const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { databaseOptions } = require('../src/internationalDatabase');
const { createInternationalProfilesRouter, kamarStudent } = require('../src/internationalProfiles');
const { createInternationalReportingService, periodState } = require('../src/internationalReporting');
const { captureSource, captureDigest } = require('../src/internationalLegacyCapture');

test('International database must be separate from Core and KAMAR', () => {
  const international = 'postgresql://user:password@db.example/international';
  assert.throws(() => databaseOptions({}), /INTERNATIONAL_DATABASE_URL/);
  assert.throws(() => databaseOptions({
    INTERNATIONAL_DATABASE_URL: international,
    INTEGRATION_KAMAR_DATABASE_URL: 'postgresql://other:other@DB.example:5432/international'
  }), /separate/);
  assert.equal(databaseOptions({
    INTERNATIONAL_DATABASE_URL: international,
    DATABASE_URL: 'postgresql://user:password@db.example/core'
  }).connectionString, international);
});

test('Historical suggestions appear after school linking and require individual verification', async () => {
  function element() {
    return {
      children: [], events: {}, textContent: '', value: '', hidden: false, checked: false,
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = items; },
      addEventListener(name, listener) { this.events[name] = listener; }
    };
  }
  const ids = ['international-profiles', 'profiles-status', 'profile-details', 'personal-email',
    'profile-name', 'profile-school-email', 'profile-kamar-id', 'profile-international-id', 'profile-refreshed',
    'profile-school-account', 'school-account-link', 'profile-legacy', 'legacy-link-section',
    'legacy-suggestions-section', 'legacy-suggestions', 'profile-timetable', 'profile-reports',
    'personal-email-form', 'link-school-account', 'school-account-verified', 'legacy-search-form',
    'legacy-results', 'legacy-verified', 'legacy-search', 'refresh-kamar'];
  const nodes = Object.fromEntries(ids.map(id => [id, element()]));
  nodes['international-profiles'].dataset = { profile: 'true' };
  let linked = false;
  const writes = [];
  const student = {
    id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', first_name: 'Synthetic', last_name: 'Student',
    kamar_status: 'Current', kamar_refreshed_at: '2026-01-01', core_user_id: 'core', legacy_uids: [], timetable: null
  };
  const fetch = async (url, options) => {
    if (options.method === 'POST') {
      writes.push(JSON.parse(options.body));
      linked = true;
      return { ok: true, json: async () => ({ reports: 1, parents: 0 }) };
    }
    if (url.endsWith('/legacy-suggestions')) return { ok: true, json: async () => ({
      students: [{ uid: 'history', name: 'Synthetic Student', email: 'person@example.test',
        active: true, link_status: linked ? 'this-student' : 'unlinked' }]
    }) };
    if (url.endsWith('/reports')) return { ok: true, json: async () => ({ reports: [] }) };
    return { ok: true, json: async () => ({ student }) };
  };
  const document = {
    getElementById: id => nodes[id], createElement: element,
    createTextNode: text => ({ textContent: text })
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'international-profiles.js'), 'utf8'), {
    document, fetch, window: { location: { search: `?id=${student.id}` } }, URLSearchParams, encodeURIComponent
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(nodes['legacy-suggestions-section'].hidden, false);
  const [label, , button] = nodes['legacy-suggestions'].children[0].children;
  await button.events.click();
  assert.equal(writes.length, 0);
  assert.match(nodes['profiles-status'].textContent, /Verify/);
  label.children[0].checked = true;
  await button.events.click();
  assert.deepEqual(writes, [{ legacyUid: 'history', confirmed: true, identityVerified: true }]);
  assert.match(nodes['legacy-suggestions'].children[0].children[0].textContent, /Already linked/);
});

test('KAMAR refresh rejects missing and ambiguous records and permits a missing timetable', async () => {
  const row = { id_number: '123', first_name: 'Student', last_name: 'One',
    email_school: 'student@example.test', status: 'Current' };
  const directory = async sql => ({ rows: sql.includes('student_details_upload') ? [row] : [] });
  assert.equal((await kamarStudent(directory, '123')).timetable, null);
  await assert.rejects(() => kamarStudent(async () => ({ rows: [] }), '123'), /not found/);
  await assert.rejects(() => kamarStudent(async () => ({ rows: [row, row] }), '123'), /ambiguous/);
  await assert.rejects(() => kamarStudent(async sql => ({
    rows: sql.includes('student_details_upload') ? [row] : [{}, {}]
  }), '123'), /multiple current/);
});

test('Profile routes require staff access and same-origin writes', async () => {
  let user = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', is_active: true };
  let roles = { roles: [], module_roles: ['teacher'] };
  let coreUserId = null;
  const statements = [];
  const client = {
    query: async (sql, params) => {
      statements.push({ sql, params });
      return { rows: [{ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }], rowCount: 1 };
    },
    release() {}
  };
  const pool = {
    query: async sql => {
      if (sql.includes('personal_email,core_user_id')) return { rows: [{
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', first_name: 'Synthetic',
        last_name: 'Student', school_email: 'student@example.test', core_user_id: coreUserId
      }] };
      if (sql.includes('FROM international_legacy_documents d')) {
        return { rows: [{ uid: 'history', link_status: 'unlinked' }] };
      }
      return { rows: [] };
    },
    connect: async () => client
  };
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = user; next(); });
  app.use('/international-school', createInternationalProfilesRouter({
    env: { INTERNATIONAL_POSTGRES_PROFILES_ENABLED: 'true', APP_BASE_URL: 'https://school.example' },
    authorise: async () => roles, pool
  }));
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });

  test('Parent reports require an active matching student link and never request drafts', async () => {
    const statements = [];
    let links = [{ student_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }];
    const client = {
      async query(sql) {
        statements.push(sql);
        if (sql.includes('FROM international_parent_students')) return { rows: links };
        if (sql.includes('FROM international_reports')) return { rows: [{
          student_id: links[0].student_id, student_name: 'Student', month: 'May',
          year: '2026', report: 'Submitted report', reported_at: '1'
        }] };
        return { rows: [] };
      },
      release() {}
    };
    const reports = createInternationalReportingService({ connect: async () => client });
    assert.equal(await reports.parentReports('parent', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'), null);
    assert.equal(statements.some(sql => sql.includes('FROM international_reports')), false);
    assert.equal((await reports.parentReports('parent'))[0].report, 'Submitted report');
    assert.ok(statements.some(sql => /submitted=true/.test(sql)));
    links = [];
    assert.equal(await reports.parentReports('parent'), null);
  });

  test('Reporting period state rejects invalid settings and produces a versioned revision', () => {
    const first = periodState({ month: null, year: null, revision: '1' });
    const next = periodState({ month: null, year: null, revision: '2' });
    assert.notEqual(first.revision, next.revision);
    assert.throws(() => periodState({ month: 'Not a month', year: '2026', revision: '2' }), /Invalid/);
  });

  test('Legacy capture excludes password fields and detects a changed source version', async () => {
    let version = 1;
    const document = () => ({
      id: 'legacy-student', exists: true, updateTime: { seconds: version, nanoseconds: 0 },
      data: () => ({ name: 'Student', role: 'student', password: 'must-not-be-copied' })
    });
    const db = {
      collection(name) {
        return {
          select: () => ({ name, query: true }),
          doc: id => ({ name, id })
        };
      },
      async runTransaction(callback, options) {
        assert.equal(options.readOnly, true);
        return callback({ async get(ref) {
          if (ref.query) return { docs: ref.name === 'users' ? [document()] : [] };
          return { exists: false };
        } });
      }
    };
    const initial = await captureSource(db);
    assert.equal(initial.find(item => item.collection === 'users').payload.password, undefined);
    const digest = captureDigest(initial);
    version = 2;
    assert.notEqual(captureDigest(await captureSource(db)), digest);
  });
  const base = `http://127.0.0.1:${server.address().port}/international-school/profiles`;
  const target = `${base}/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/personal-email`;
  const suggestions = `${base}/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/legacy-suggestions`;
  const post = origin => fetch(target, { method: 'POST', headers: {
    'content-type': 'application/json', origin
  }, body: JSON.stringify({ personalEmail: 'personal@example.test' }) });
  try {
    assert.equal((await fetch(base)).status, 200);
    assert.equal((await fetch(suggestions)).status, 409);
    coreUserId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    assert.equal((await (await fetch(suggestions)).json()).students[0].uid, 'history');
    roles = { roles: [], module_roles: [] };
    assert.equal((await fetch(base)).status, 403);
    assert.equal((await fetch(suggestions)).status, 403);
    roles = { roles: [], module_roles: ['teacher'] };
    assert.equal((await post('https://other.example')).status, 403);
    assert.equal(statements.length, 0);
    assert.equal((await post('https://school.example')).status, 200);
    assert.ok(statements.some(item => /SET personal_email/.test(item.sql)));
    assert.ok(statements.some(item => /international_profile_audit/.test(item.sql)));
    user = null;
    assert.equal((await fetch(base)).status, 401);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
