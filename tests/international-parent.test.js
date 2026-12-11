const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createInternationalParentRouter, createFirebaseService, readParentReports, readStaffReports } = require('../src/internationalParent');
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
