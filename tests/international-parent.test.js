const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createInternationalParentRouter, createFirebaseService, readParentReports, readStaffReports, reviewParentLink } = require('../src/internationalParent');
const { createInternationalSchoolRouter } = require('../src/internationalSchool');

async function withRouter(options, run) {
  const app = express();
  app.use('/international-parent', createInternationalParentRouter(options));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  try {
    await run(`http://127.0.0.1:${server.address().port}/international-parent/reports`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const parent = { uid: 'parent-1', email: 'parent@example.org', email_verified: true };
const enabled = { INTERNATIONAL_PARENT_API_ENABLED: 'true' };
const get = (url, token) => fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} });

test('parent endpoint is disabled by default and requires a Firebase token', async () => {
  await withRouter({ env: {}, service: {} }, async (url) => {
    assert.equal((await get(url, 'token')).status, 503);
  });
  await withRouter({ env: enabled, service: {} }, async (url) => {
    const response = await get(url);
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('cache-control'), 'no-store');
  });
});

test('parent endpoint rejects revoked, unverified, school and unlinked accounts', async () => {
  let user = parent;
  const service = {
    verifyToken: async () => {
      if (user === null) throw Object.assign(new Error('revoked'), { code: 'auth/id-token-revoked' });
      return user;
    },
    reports: async () => null
  };
  await withRouter({ env: enabled, service }, async (url) => {
    user = null;
    assert.equal((await get(url, 'token')).status, 401);
    user = { ...parent, email_verified: false };
    assert.equal((await get(url, 'token')).status, 403);
    user = { ...parent, email: 'staff@westlandhigh.school.nz' };
    assert.equal((await get(url, 'token')).status, 403);
    user = parent;
    assert.equal((await get(url, 'token')).status, 403);
  });
});

test('parent endpoint returns only the reports supplied for the verified parent', async () => {
  const reports = [{ studentId: 'student-1', report: 'Synthetic report' }];
  const service = {
    verifyToken: async (token) => { assert.equal(token, 'valid'); return parent; },
    reports: async (uid) => { assert.equal(uid, parent.uid); return reports; }
  };
  await withRouter({ env: enabled, service }, async (url) => {
    const response = await get(url, 'valid');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { reports });
  });
});

test('Firebase failures do not expose credentials or return success', async () => {
  const service = {
    verifyToken: async () => parent,
    reports: async () => { throw new Error('sensitive backend details'); }
  };
  await withRouter({ env: enabled, service }, async (url) => {
    const response = await get(url, 'valid');
    assert.equal(response.status, 503);
    assert.doesNotMatch(await response.text(), /sensitive backend details/);
  });
});

test('Firestore report lookup requires an active link and excludes other or unsubmitted reports', async () => {
  let link = { active: true, studentIds: ['student-1', 'student-1'] };
  const queries = [];
  const db = {
    collection(name) {
      if (name === 'international_parent_links') return {
        doc(uid) {
          assert.equal(uid, 'parent-1');
          return { get: async () => ({ exists: Boolean(link), data: () => link }) };
        }
      };
      assert.equal(name, 'reports');
      return {
        where(field, operator, value) {
          queries.push([field, operator, value]);
          return { get: async () => ({ docs: [
            { data: () => ({ studentId: 'student-1', abgegeben: true, report: 'Allowed', password: 'not returned' }) },
            { data: () => ({ studentId: 'student-1', abgegeben: false, report: 'Draft' }) },
            { data: () => ({ studentId: 'student-2', abgegeben: true, report: 'Other' }) }
          ] }) };
        }
      };
    }
  };
  const reports = await readParentReports(db, 'parent-1');
  assert.deepEqual(queries, [['studentId', '==', 'student-1']]);
  assert.equal(reports.length, 1);
  assert.equal(reports[0].report, 'Allowed');
  assert.equal('password' in reports[0], false);
  link = { active: false, studentIds: ['student-1'] };
  assert.equal(await readParentReports(db, 'parent-1'), null);
  link = { active: true, studentIds: 'student-1' };
  await assert.rejects(readParentReports(db, 'parent-1'), /Invalid International parent link/);
});

test('Firebase setup does not allow the live project or a mismatched account', () => {
  assert.throws(() => createFirebaseService({
    INTERNATIONAL_FIREBASE_PROJECT_ID: 'whsinternational',
    INTERNATIONAL_FIREBASE_SERVICE_ACCOUNT: '{}'
  }), /not configured/);
  assert.throws(() => createFirebaseService({
    INTERNATIONAL_FIREBASE_PROJECT_ID: 'whs-international-test',
    INTERNATIONAL_FIREBASE_SERVICE_ACCOUNT: '{"project_id":"other","client_email":"x","private_key":"x"}'
  }), /does not match/);
});

test('staff report lookup includes drafts but excludes unrelated document fields', async () => {
  const db = {
    collection(name) {
      assert.equal(name, 'reports');
      return { get: async () => ({ docs: [
        { data: () => ({ studentId: 'student-1', abgegeben: true, report: 'Submitted', password: 'secret' }) },
        { data: () => ({ studentId: 'student-2', abgegeben: false, report: 'Draft', password: 'secret' }) }
      ] }) };
    }
  };
  const reports = await readStaffReports(db);
  assert.deepEqual(reports.map(({ studentId, report, submitted }) => ({ studentId, report, submitted })), [
    { studentId: 'student-1', report: 'Submitted', submitted: true },
    { studentId: 'student-2', report: 'Draft', submitted: false }
  ]);
  assert.ok(reports.every((report) => !('password' in report)));
});

test('school report endpoint rechecks staff roles and stays restricted to the test project', async () => {
  let user = { id: 'school-user' };
  let authorised = { roles: [], module_roles: ['teacher'] };
  let lookups = 0;
  let authorizationFails = false;
  let reportsFail = false;
  const env = {
    INTERNATIONAL_SCHOOL_API_ENABLED: 'true',
    INTERNATIONAL_FIREBASE_PROJECT_ID: 'whs-international-test'
  };
  const app = express();
  app.use((req, res, next) => { req.user = user; next(); });
  app.use('/international-school', createInternationalSchoolRouter({
    env,
    authorise: async (id, module) => {
      lookups += 1;
      assert.equal(id, 'school-user');
      assert.equal(module, 'international-app');
      if (authorizationFails) throw new Error('Synthetic database failure');
      return authorised;
    },
    service: { staffReports: async () => {
      if (reportsFail) throw new Error('Synthetic Firebase failure');
      return [{ report: 'Synthetic draft', submitted: false }];
    } }
  }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const url = `http://127.0.0.1:${server.address().port}/international-school/reports`;
  try {
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { reports: [{ report: 'Synthetic draft', submitted: false }] });
    authorised = { roles: [], module_roles: ['lead-teacher'] };
    assert.equal((await fetch(url)).status, 200);
    authorised = { roles: ['ADMIN'], module_roles: [] };
    assert.equal((await fetch(url)).status, 200);
    for (const roles of [['student'], ['technician'], []]) {
      authorised = { roles: [], module_roles: roles };
      assert.equal((await fetch(url)).status, 403);
    }
    authorised = null;
    assert.equal((await fetch(url)).status, 403);
    authorizationFails = true;
    assert.equal((await fetch(url)).status, 503);
    authorizationFails = false;
    authorised = { roles: [], module_roles: ['teacher'] };
    reportsFail = true;
    assert.equal((await fetch(url)).status, 503);
    user = { id: 'school-user', is_active: false };
    assert.equal((await fetch(url)).status, 401);
    user = null;
    assert.equal((await fetch(url)).status, 401);
    const previousLookups = lookups;
    env.INTERNATIONAL_FIREBASE_PROJECT_ID = 'whsinternational';
    assert.equal((await fetch(url)).status, 503);
    env.INTERNATIONAL_FIREBASE_PROJECT_ID = 'whs-international-test';
    env.INTERNATIONAL_SCHOOL_API_ENABLED = 'false';
    assert.equal((await fetch(url)).status, 503);
    assert.equal(lookups, previousLookups);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('link review reads exact accounts without exposing stored passwords or other fields', async () => {
  let student = { name: 'Student One', email: 'student@example.org', role: 'student', isActive: true, password: 'secret' };
  let link = { active: true, studentIds: ['student-1', 'student-2'], secret: 'private' };
  const calls = [];
  const auth = { getUser: async (uid) => {
    calls.push(['auth', uid]);
    return { uid, email: 'parent@example.org', emailVerified: true, disabled: false, passwordHash: 'secret' };
  } };
  const db = { collection: (name) => ({ doc: (uid) => ({ get: async () => {
    calls.push([name, uid]);
    const data = name === 'users' ? student : link;
    return { exists: Boolean(data), data: () => data };
  } }) }) };
  const result = await reviewParentLink(auth, db, 'parent-1', 'student-1');
  assert.deepEqual(calls, [
    ['auth', 'parent-1'], ['users', 'student-1'], ['international_parent_links', 'parent-1']
  ]);
  assert.deepEqual(result, {
    parent: { uid: 'parent-1', email: 'parent@example.org', emailVerified: true, disabled: false },
    student: { uid: 'student-1', name: 'Student One', email: 'student@example.org', role: 'student', isActive: true },
    currentLink: { active: true, studentIds: ['student-1', 'student-2'] }
  });
  student = null;
  link = null;
  const missing = await reviewParentLink(auth, db, 'parent-1', 'student-1');
  assert.equal(missing.student, null);
  assert.equal(missing.currentLink, null);
  link = { active: true, studentIds: 'invalid' };
  await assert.rejects(reviewParentLink(auth, db, 'parent-1', 'student-1'), /Invalid International parent link/);
});

test('link review requires approved school roles, both test-only flags and exact valid IDs', async () => {
  const env = {
    INTERNATIONAL_SCHOOL_API_ENABLED: 'true', INTERNATIONAL_LINK_REVIEW_ENABLED: 'true',
    INTERNATIONAL_FIREBASE_PROJECT_ID: 'whs-international-test'
  };
  let schoolUser = { id: 'staff-1' };
  let roles = { roles: [], module_roles: ['teacher'] };
  let calls = 0;
  let failure;
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = schoolUser; next(); });
  app.use('/international-school', createInternationalSchoolRouter({
    env,
    authorise: async () => roles,
    service: { reviewParentLink: async (parentUid, studentUid) => {
      calls += 1;
      if (failure) throw failure;
      return { parent: { uid: parentUid }, student: { uid: studentUid }, currentLink: null };
    } }
  }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const url = `http://127.0.0.1:${server.address().port}/international-school/parent-link-review`;
  const post = (body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const valid = { parentUid: 'parent-1', studentUid: 'student-1' };
  try {
    for (const role of [{ roles: [], module_roles: ['teacher'] }, { roles: [], module_roles: ['lead-teacher'] },
      { roles: ['ADMIN'], module_roles: [] }]) {
      roles = role;
      const response = await post(valid);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await response.json(), {
        parent: { uid: 'parent-1' }, student: { uid: 'student-1' }, currentLink: null
      });
    }
    roles = { roles: [], module_roles: ['technician'] };
    assert.equal((await post(valid)).status, 403);
    schoolUser = null;
    assert.equal((await post(valid)).status, 401);
    schoolUser = { id: 'staff-1' };
    roles = { roles: [], module_roles: ['teacher'] };
    for (const id of ['', '../student', '.', '__reserved__', 'x'.repeat(129), 'a\u0000b']) {
      assert.equal((await post({ ...valid, studentUid: id })).status, 400);
    }
    assert.equal((await fetch(url, { method: 'POST', body: 'parentUid=parent-1' })).status, 400);
    env.INTERNATIONAL_LINK_REVIEW_ENABLED = 'false';
    assert.equal((await post(valid)).status, 503);
    env.INTERNATIONAL_LINK_REVIEW_ENABLED = 'true';
    env.INTERNATIONAL_FIREBASE_PROJECT_ID = 'live-project';
    assert.equal((await post(valid)).status, 503);
    env.INTERNATIONAL_FIREBASE_PROJECT_ID = 'whs-international-test';
    env.INTERNATIONAL_SCHOOL_API_ENABLED = 'false';
    assert.equal((await post(valid)).status, 503);
    assert.equal(calls, 3);
    env.INTERNATIONAL_SCHOOL_API_ENABLED = 'true';
    failure = Object.assign(new Error('private details'), { code: 'auth/user-not-found' });
    assert.equal((await post(valid)).status, 404);
    failure = new Error('private details');
    const failed = await post(valid);
    assert.equal(failed.status, 503);
    assert.doesNotMatch(await failed.text(), /private details/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
