const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');
const { createInternationalHome, createInternationalParentRouter, createFirebaseService, readParentReports, readStaffReports, readInternationalContent, readSharedContent, changeInternationalContent, validContentChange, readStudentRecord, readStudentIdentityLinks, readOwnStudentReports, submitOwnStudentReport, readReportingPeriod, changeReportingPeriod, changeStudentIdentityLink, reviewParentLink, changeParentLink, reviewDigest } = require('../src/internationalParent');
const { createInternationalSchoolRouter } = require('../src/internationalSchool');
const { createLiveAccountReviewRouter, createLiveAccountReviewService, excludeCurrentKamarProfiles } = require('../src/internationalAccountReview');
const { createInternationalStudentRouter } = require('../src/internationalStudent');
const { createInternationalParentViewRouter } = require('../src/internationalParentView');
const { injectGlobalNav } = require('../src/globalNav');
const { readAudienceContent, readAudienceAccess, readInternationalStudents, readReportingTracker,
  readAccountReviewQueue, changeAccountReview } = require('../src/internationalParent');
const contentTextScript = fs.readFileSync(path.join(__dirname, '..', 'public', 'international-content-text.js'), 'utf8');

async function withRouter(options, run) {
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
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
const consumeMap = async (response) => {
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^image\/jpeg/);
  await response.arrayBuffer();
};

test('International app titles provide dashboard navigation for school users and parents', async () => {
  const locals = {
    profile: true, studentsUrl: '/international-school/students-view', waitingInvitesEnabled: false,
    parentInvitesEnabled: false, contentKind: 'information', live: true, contentEnabled: false,
    contentWriteEnabled: false, translationReviewEnabled: false, periodManagementEnabled: false,
    contentReviewEnabled: false, studentDirectoryEnabled: false, accountReviewEnabled: false, identityReviewEnabled: false,
    stagedProfilesEnabled: false, autoLoad: false, parentLinkAvailable: false, preview: null,
    staff: false, staffContentAvailable: false, reportsAvailable: false, contentAvailable: false,
    accountReviewAvailable: false
  };
  const files = ['international-dashboard', 'international-map', 'international-waiting-profile',
    'international-student-reports', 'international-student-content', 'international-settings',
    'international-school-students', 'international-school-reports', 'international-school-content',
    'international-profiles'];
  const findHome = node => node.attribs?.class?.split(/\s+/).includes('international-dashboard-home') ? node
    : (node.children || []).map(findHome).find(Boolean);
  for (const file of files) {
    const html = await require('ejs').renderFile(path.join(__dirname, '..', 'views', `${file}.ejs`), locals);
    const home = findHome(require('htmlparser2').parseDocument(html));
    assert.ok(home, `${file} has a dashboard link`);
    assert.equal(home.name, 'a', file);
    assert.equal(home.attribs.href, '/international/dashboard', file);
  }
  for (const parentPreview of [false, true]) {
    const html = await require('ejs').renderFile(path.join(__dirname, '..', 'views', 'international-home.ejs'), {
      schoolUser: null, parentAvailable: true, parentPreview, contentEnabled: true, parentProfilesEnabled: true
    });
    const home = findHome(require('htmlparser2').parseDocument(html));
    assert.equal(home.name, 'button');
    assert.equal(home.attribs.id, 'parent-dashboard-home');
    assert.match(html, /src="\/international-parent-dashboard\.js" defer/);
  }
});

test('account reviews exclude confirmed current KAMAR students but retain unresolved accounts', async () => {
  const accounts = [{ uid: 'one', decision: 'pending' }, { uid: 'also-one', decision: 'current-student' },
    { uid: 'two', decision: 'pending' }, { uid: 'three', decision: 'pending' },
    { uid: 'unlinked', decision: 'pending' }];
  const pool = { query: async (sql, params) => {
    assert.deepEqual(params[0], accounts.map(item => item.uid));
    assert.match(sql, /international_student_legacy_ids/);
    return { rows: [
      { legacy_uid: 'one', id: 'profile-one', kamar_id: ' A ', first_name: 'First', last_name: 'Student' },
      { legacy_uid: 'also-one', id: 'profile-one', kamar_id: ' A ', first_name: 'First', last_name: 'Student' },
      { legacy_uid: 'two', id: 'profile-two', kamar_id: 'B', first_name: 'Second', last_name: 'Student' },
      { legacy_uid: 'three', id: 'profile-three', kamar_id: 'C', first_name: 'Third', last_name: 'Student' }
    ] };
  } };
  const directory = async (sql, params) => {
    assert.match(sql, /status='Current'/);
    assert.deepEqual(params[0], ['a', 'b', 'c']);
    return { rows: [{ kamar_id: 'a' }, { kamar_id: 'b' }, { kamar_id: 'b' }] };
  };
  const result = await excludeCurrentKamarProfiles(accounts, pool, directory);
  assert.deepEqual(result, accounts.slice(2));
  assert.equal(result[0].decision, 'pending');
  await assert.rejects(() => excludeCurrentKamarProfiles(accounts, pool, async () => { throw new Error('KAMAR unavailable'); }),
    /KAMAR unavailable/);
});

test('parent student details require the cutover gate and a verified linked email', async () => {
  const env = {
    INTERNATIONAL_PARENT_API_LIVE_ENABLED: 'true', INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED: 'true',
    INTERNATIONAL_POSTGRES_REPORTS_ENABLED: 'true', INTERNATIONAL_POSTGRES_CONTENT_ENABLED: 'true'
  };
  let account = { ...parent };
  let calls = 0;
  const service = {
    verifyToken: async () => account,
    parentStudents: async (uid, selected, email) => {
      calls++;
      assert.equal(selected, null);
      return uid === parent.uid && email === parent.email ? [{ first_name: 'Fixture' }] : null;
    }
  };
  await withRouter({ env, service, live: true }, async reportsUrl => {
    const url = reportsUrl.replace(/reports$/, 'students');
    assert.equal((await get(url)).status, 401);
    assert.equal((await get(url, 'token')).status, 503);
    assert.equal(calls, 0);
    env.INTERNATIONAL_PARENT_PROFILE_ENABLED = 'true';
    account.email_verified = false;
    assert.equal((await get(url, 'token')).status, 403);
    account.email_verified = true;
    account.email = 'pupil@westlandhigh.school.nz';
    assert.equal((await get(url, 'token')).status, 403);
    account.email = 'different@example.org';
    assert.equal((await get(url, 'token')).status, 403);
    account.email = parent.email;
    assert.deepEqual(await (await get(url, 'token')).json(), { students: [{ first_name: 'Fixture' }] });
    delete env.INTERNATIONAL_POSTGRES_CONTENT_ENABLED;
    assert.equal((await get(url, 'token')).status, 503);
  });
});

test('Parent View student details are restricted to the selected child and recheck the link', async () => {
  const env = {
    INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED: 'true', INTERNATIONAL_PARENT_API_LIVE_ENABLED: 'true',
    INTERNATIONAL_PARENT_PROFILE_ENABLED: 'true', INTERNATIONAL_POSTGRES_REPORTS_ENABLED: 'true',
    INTERNATIONAL_POSTGRES_CONTENT_ENABLED: 'true'
  };
  let linked = true;
  const audit = [];
  const app = express();
  app.use(express.json());
  const session = {};
  app.use((req, res, next) => { req.user = { id: 'admin', roles: ['ADMIN'] }; req.session = session; next(); });
  app.use(createInternationalParentViewRouter({
    env, webAvailable: () => true,
    service: {
      parentViewCandidates: async () => [{ uid: 'parent-1', email: 'parent@example.org' }],
      parentViewAccount: async () => ({ uid: 'parent-1', email: 'parent@example.org', emailVerified: true }),
      parentViewLinked: async (uid, student, email) =>
        linked && uid === 'parent-1' && student === 'student-1' && email === 'parent@example.org',
      parentStudents: async (uid, student, email) => {
        assert.deepEqual([uid, student, email], ['parent-1', 'student-1', 'parent@example.org']);
        return [{ id: student }];
      },
      auditParentView: async (...entry) => audit.push(entry)
    }
  }));
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const selected = await (await fetch(`${base}/select`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ studentUid: 'student-1', parentUid: 'parent-1' })
    })).json();
    const url = `${base}/data/${selected.token}/students`;
    assert.deepEqual(await (await fetch(url)).json(), { students: [{ id: 'student-1' }] });
    assert.deepEqual(audit[1], ['admin', 'parent-1', 'students', 'student-1']);
    linked = false;
    assert.equal((await fetch(url)).status, 403);
    linked = true;
    delete env.INTERNATIONAL_PARENT_PROFILE_ENABLED;
    assert.equal((await fetch(url)).status, 503);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('Parent View resolves staged profiles through reviewed historical links and the isolated test parent', async () => {
  const { createInternationalParentViewProfiles } = require('../src/internationalParentViewProfiles');
  const student = '11111111-1111-4111-8111-111111111111';
  const other = '22222222-2222-4222-8222-222222222222';
  const testId = '33333333-3333-4333-8333-333333333333';
  const core = '44444444-4444-4444-8444-444444444444';
  let testLink = true, testVerified = true, legacyLinked = true;
  const profiles = [
    { id: student, first_name: 'Student', last_name: 'One', school_email: 'one@school.test', kamar_status: 'Current' },
    { id: other, first_name: 'Other', last_name: 'Student', school_email: null, kamar_status: 'Current' },
    { id: testId, first_name: 'Test', last_name: 'Student', school_email: 'test@school.test', kamar_status: 'Test', core_user_id: core }
  ];
  const pool = { query: async (sql, args = []) => {
    if (sql.includes('ORDER BY lower(last_name)')) return { rows: profiles };
    if (sql.includes('SELECT id,kamar_status,core_user_id')) return { rows: profiles.filter(row => row.id === args[0]) };
    if (sql.includes('international_student_legacy_ids')) return { rows: args[0] === student
      ? [{ legacy_uid: 'legacy-a' }, { legacy_uid: 'legacy-b' }] : [] };
    if (sql.includes('international_test_students')) return { rows: testLink && args[0] === testId && args[1] === 'test-parent'
      ? [{ authorised_email: 'test-parent@example.test' }] : [] };
    throw new Error('Unexpected query');
  } };
  const legacyCandidates = async id => legacyLinked && id === 'legacy-a'
    ? [{ uid: 'parent-a', email: 'parent@example.test' }] : [];
  const legacyReports = async (uid, id) => legacyLinked && uid === 'parent-a' && id === 'legacy-a'
    ? [{ report: 'Selected student report' }] : null;
  const options = {
    pool, auth: { getUser: async uid => ({ uid, email: 'test-parent@example.test', emailVerified: testVerified }) },
    legacyCandidates, legacyReports, postgresCandidates: async () => { throw new Error('Unexpected cutover'); },
    postgresReports: async () => { throw new Error('Unexpected cutover'); },
    testReports: async (uid, email, id) => uid === 'test-parent' && id === testId && email === 'test-parent@example.test'
      ? [{ report: 'Test report' }] : null,
    cutover: false, testEnabled: true, testCoreId: core, testParentUid: 'test-parent'
  };
  const view = createInternationalParentViewProfiles(options);
  const list = await view.students();
  assert.deepEqual(list.map(item => item.uid), [student, other, testId]);
  assert.equal(list[2].name, 'Test Student (test student)');
  assert.deepEqual(await view.candidates(student), [{ uid: 'parent-a', email: 'parent@example.test' }]);
  assert.deepEqual(await view.candidates(other), []);
  assert.equal(await view.candidates('not-a-uuid'), null);
  assert.equal(await view.linked('parent-a', student, 'PARENT@example.test'), true);
  assert.equal(await view.linked('parent-a', other, 'parent@example.test'), false);
  assert.deepEqual(await view.reports('parent-a', student, 'parent@example.test'), [{ report: 'Selected student report' }]);
  assert.equal(await view.reports('parent-a', other, 'parent@example.test'), null);
  legacyLinked = false;
  assert.equal(await view.linked('parent-a', student, 'parent@example.test'), false);
  assert.equal(await view.reports('parent-a', student, 'parent@example.test'), null);
  assert.deepEqual(await view.candidates(testId), [{ uid: 'test-parent', email: 'test-parent@example.test' }]);
  assert.equal(await view.linked('test-parent', testId, 'changed@example.test'), false);
  assert.deepEqual(await view.reports('test-parent', testId, 'test-parent@example.test'), [{ report: 'Test report' }]);
  testVerified = false;
  assert.deepEqual(await view.candidates(testId), []);
  testVerified = true;
  testLink = false;
  assert.equal(await view.reports('test-parent', testId, 'test-parent@example.test'), null);
  testLink = true;
  assert.deepEqual(await createInternationalParentViewProfiles({ ...options, testEnabled: false }).candidates(testId), []);
  const cutover = createInternationalParentViewProfiles({ ...options, cutover: true,
    postgresCandidates: async id => id === student ? [{ uid: 'parent-b', email: 'b@example.test' }] : [],
    postgresReports: async (uid, id) => uid === 'parent-b' && id === student ? [{ report: 'Render report' }] : null });
  assert.deepEqual(await cutover.candidates(student), [{ uid: 'parent-b', email: 'b@example.test' }]);
  assert.deepEqual(await cutover.reports('parent-b', student, 'b@example.test'), [{ report: 'Render report' }]);
});

test('Parent View rechecks admin and parent access, records reads, and fails closed if auditing fails', async () => {
  const env = { INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED: 'true', INTERNATIONAL_PARENT_API_LIVE_ENABLED: 'true' };
  let user = { id: 'admin-1', roles: ['ADMIN'], is_active: true };
  let parentAccount = { uid: 'parent-1', email: 'parent@example.test', emailVerified: true, disabled: false };
  let failAudit = false;
  let linked = true;
  const audit = [];
  const studentAudit = [];
  const session = {};
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.json());
  app.use((req, res, next) => { req.user = user; req.session = session; next(); });
  app.use('/international-parent-view', createInternationalParentViewRouter({
    env, webAvailable: () => true,
    service: {
      parentViewAccount: async () => parentAccount,
      parentViewStudents: async () => [{ uid: 'student-1', name: 'Student', email: null, isActive: true }],
      parentViewCandidates: async (uid) => uid === 'student-1' && linked && parentAccount.emailVerified && !parentAccount.disabled
        ? [{ uid: parentAccount.uid, email: parentAccount.email }] : [],
      parentViewLinked: async () => linked,
      auditStudentView: async (...entry) => { if (failAudit) throw new Error('audit unavailable'); studentAudit.push(entry); },
      auditParentView: async (...entry) => {
        if (failAudit) throw new Error('audit unavailable');
        audit.push(entry);
      },
      parentViewReports: async () => [{ studentName: 'Fixture student', report: 'Submitted' }],
      parentContent: async () => ({ entries: [] }),
      sharedContent: async () => ({ entries: [{ title: 'Welcome', text: 'Example', language: 'en' }] }),
      audienceAccess: async () => true
    }
  }));
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const base = `http://127.0.0.1:${server.address().port}/international-parent-view`;
  const select = (parentUid = 'parent-1') => fetch(`${base}/select`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ studentUid: 'student-1', parentUid }) });
  const parents = () => fetch(`${base}/parents`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ studentUid: 'student-1' }) });
  try {
    const page = await fetch(`${base}/`);
    const html = await page.text();
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /form-action 'none'/);
    assert.match(html, /id="parent-preview-form"/);
    assert.match(html, /id="parent-preview-student"/);
    assert.match(html, /id="parent-preview-parent"/);
    assert.match(html, /id="parent-dashboard-tiles"/);
    assert.match(html, /id="parent-load-reports" type="button" disabled/);
    assert.match(html, /data-parent-content="information" >/);
    assert.match(html, /data-parent-content="map" >/);
    await consumeMap(await fetch(`${base}/shared-map`));
    assert.deepEqual(await (await fetch(`${base}/shared/content/information?language=en`)).json(),
      { entries: [{ title: 'Welcome', text: 'Example', language: 'en' }] });
    assert.equal((await fetch(`${base}/shared/content/reports?language=en`)).status, 400);
    env.INTERNATIONAL_SHARED_CONTENT_DISABLED = 'true';
    assert.equal((await fetch(`${base}/shared/content/information?language=en`)).status, 503);
    assert.match(await (await fetch(`${base}/`)).text(), /data-parent-content="information" disabled/);
    delete env.INTERNATIONAL_SHARED_CONTENT_DISABLED;
    assert.doesNotMatch(html, /src="\/international-parent\/signin\.js"/);
    user = { id: 'lead-1', roles: ['Teacher'], is_active: true };
    assert.equal((await fetch(`${base}/`)).status, 403);
    assert.equal((await fetch(`${base}/shared-map`)).status, 403);
    assert.equal((await fetch(`${base}/shared/content/information?language=en`)).status, 403);
    assert.equal((await select()).status, 403);
    user = { id: 'admin-1', roles: ['ADMIN'], is_active: true };
    assert.equal((await fetch(`${base}/students`)).status, 200);
    assert.deepEqual((await (await parents()).json()).parents, [{ uid: 'parent-1', email: 'parent@example.test' }]);
    assert.deepEqual(studentAudit, [['admin-1', null, 'parent-student-list'], ['admin-1', 'student-1', 'parent-options']]);
    assert.equal((await select('unrelated-parent')).status, 403);
    let response = await select();
    const selected = await response.json();
    assert.equal(response.status, 200);
    assert.equal(selected.verified, true);
    assert.deepEqual(audit[0], ['admin-1', 'parent-1', 'select', 'student-1']);
    const reportsUrl = `${base}/data/${selected.token}/reports`;
    response = await fetch(reportsUrl);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { reports: [{ studentName: 'Fixture student', report: 'Submitted' }] });
    assert.deepEqual(audit[1], ['admin-1', 'parent-1', 'reports', 'student-1']);
    linked = false;
    assert.equal((await fetch(reportsUrl)).status, 403);
    linked = true;
    assert.equal((await fetch(`${base}/data/${selected.token}/content/information?language=en`)).status, 503);
    env.INTERNATIONAL_PARENT_CONTENT_LIVE_ENABLED = 'true';
    assert.equal((await fetch(`${base}/data/${selected.token}/content/information?language=en`)).status, 200);
    assert.deepEqual(audit[2], ['admin-1', 'parent-1', 'content:information']);
    parentAccount.emailVerified = false;
    assert.equal((await fetch(reportsUrl)).status, 403);
    parentAccount.emailVerified = true;
    parentAccount.disabled = true;
    assert.equal((await fetch(reportsUrl)).status, 403);
    parentAccount.disabled = false;
    user = { id: 'admin-1', roles: ['Teacher'], is_active: true };
    assert.equal((await fetch(reportsUrl)).status, 403);
    user = { id: 'admin-2', roles: ['ADMIN'], is_active: true };
    assert.equal((await fetch(reportsUrl)).status, 403);
    user = { id: 'admin-1', roles: ['ADMIN'], is_active: true };
    session.internationalParentView.expiresAt = Date.now() - 1;
    assert.equal((await fetch(reportsUrl)).status, 403);
    response = await select();
    const refreshedUrl = `${base}/data/${(await response.json()).token}/reports`;
    assert.equal((await fetch(reportsUrl)).status, 403);
    failAudit = true;
    assert.equal((await fetch(refreshedUrl)).status, 503);
    assert.equal((await select()).status, 503);
    assert.equal((await fetch(refreshedUrl)).status, 403);
    failAudit = false;
    env.INTERNATIONAL_PARENT_API_LIVE_ENABLED = 'false';
    assert.equal((await select()).status, 503);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('Parent View opens the selected parent dashboard and renders submitted reports as text', async () => {
  const element = () => ({
    children: [], events: {}, textContent: '', value: '', hidden: false, disabled: false,
    addEventListener(name, callback) { this.events[name] = callback; },
    click() { return this.events.click?.(); },
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    setAttribute() {},
    querySelector() { return this.button; }
  });
  const ids = ['parent-preview-form', 'parent-preview-student', 'parent-preview-parent', 'parent-preview-status', 'parent-preview-select',
    'parent-account', 'parent-dashboard-tiles', 'parent-dashboard-status', 'parent-report-view',
    'parent-reports', 'parent-report-list', 'parent-settings', 'parent-email-display', 'parent-signout',
    'parent-verification', 'parent-send-verification', 'parent-check-verification', 'parent-load-reports',
    'parent-open-settings', 'parent-close-settings', 'parent-reports-back', 'parent-dashboard-home', 'audience-content',
    'audience-content-kind', 'audience-content-heading', 'audience-content-form', 'parent-content-back'];
  const nodes = Object.fromEntries(ids.map(id => [id, element()]));
  for (const id of ['parent-settings', 'parent-report-view', 'audience-content']) nodes[id].hidden = true;
  nodes['parent-preview-form'].button = element();
  nodes['audience-content-kind'].dispatchEvent = () => {};
  nodes['audience-content-form'].requestSubmit = () => { nodes['audience-content-form'].submitted = true; };
  const contentButtons = [element(), element(), element()];
  contentButtons.forEach(button => { button.dataset = { parentContent: 'information' }; });
  contentButtons[2].dataset.parentContent = 'map';
  nodes['parent-dashboard-tiles'].dataset = { contentEnabled: 'true' };
  contentButtons.forEach(button => { button.disabled = false; });
  const document = {
    getElementById: id => nodes[id] || null,
    querySelectorAll: () => contentButtons,
    createElement: element,
    body: { classList: { add() {} } }
  };
  const requests = [];
  let verified = true;
  let viewerOptions;
  const window = {
    renderInternationalContentText: (node, text) => { node.textContent = text; },
    createInternationalContentViewer: (options) => { viewerOptions = options; return { reset() {} }; }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'international-parent-report-render.js'), 'utf8'), { document, window });
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'international-parent-view.js'), 'utf8'), {
    document, window, Event: class {}, fetch: async (url) => {
      requests.push(url);
      return { ok: true, json: async () => url.endsWith('/students')
        ? { students: [{ uid: 'student-1', name: 'Student', email: null }] }
        : url.endsWith('/parents') ? { parents: [{ uid: 'parent-1', email: 'parent@example.test' },
          { uid: 'parent-2', email: 'other@example.test' }] }
        : url.endsWith('/select')
        ? { token: 'a'.repeat(64), email: 'parent@example.test', verified }
        : { reports: [{ studentName: '<Student>', month: 'March', year: 2026, report: '<script>text</script>' }] } };
    }
  });
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'international-parent-dashboard.js'), 'utf8'), { document });
  assert.equal(viewerOptions.baseUrl, '/international-parent-view/shared');
  await new Promise(resolve => setImmediate(resolve));
  nodes['parent-preview-student'].value = 'student-1';
  await nodes['parent-preview-student'].events.change();
  assert.equal(nodes['parent-preview-form'].button.disabled, true);
  nodes['parent-preview-parent'].value = 'parent-1';
  nodes['parent-preview-parent'].events.change();
  assert.equal(nodes['parent-preview-form'].button.disabled, false);
  contentButtons[0].events.click();
  assert.equal(nodes['audience-content-kind'].value, 'information');
  assert.equal(nodes['audience-content-form'].submitted, true);
  nodes['parent-dashboard-home'].click();
  assert.equal(nodes['audience-content'].hidden, true);
  assert.equal(nodes['parent-dashboard-tiles'].hidden, false);
  await nodes['parent-preview-form'].events.submit({ preventDefault() {} });
  assert.equal(nodes['parent-preview-select'].hidden, true);
  assert.equal(nodes['parent-account'].hidden, false);
  assert.equal(nodes['parent-load-reports'].hidden, false);
  assert.equal(nodes['parent-load-reports'].disabled, false);
  assert.ok(contentButtons.every(button => !button.disabled));
  await nodes['parent-load-reports'].events.click();
  assert.ok(requests.includes(`/international-parent-view/data/${'a'.repeat(64)}/reports`));
  const article = nodes['parent-report-list'].children[0];
  assert.equal(article.children[0].textContent, '<Student> - March - 2026');
  assert.equal(article.children[1].textContent, '<script>text</script>');
  nodes['parent-dashboard-home'].click();
  assert.equal(nodes['parent-report-view'].hidden, true);
  assert.equal(nodes['parent-report-list'].children.length, 0);
  assert.equal(nodes['parent-dashboard-tiles'].hidden, false);
  assert.equal(nodes['parent-preview-select'].hidden, true);
  verified = false;
  await nodes['parent-preview-form'].events.submit({ preventDefault() {} });
  assert.equal(nodes['parent-load-reports'].disabled, true);
  assert.ok(contentButtons.every(button => !button.disabled));
});

test('International homepage offers school and parent sign-in without bypassing parent feature gates', async () => {
  const key = 'fixture-web-key';
  const webKeyHash = crypto.createHash('sha256').update(key).digest('hex');
  const env = {
    INTERNATIONAL_PARENT_API_LIVE_ENABLED: 'true', INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED: 'true',
    INTERNATIONAL_PARENT_WEB_LIVE_ENABLED: 'true', INTERNATIONAL_FIREBASE_LIVE_WEB_API_KEY: key
  };
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(injectGlobalNav);
  app.get('/international/', createInternationalHome({ env, webKeyHash }));
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  try {
    const url = `http://127.0.0.1:${server.address().port}/international/`;
    const response = await fetch(url);
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.match(response.headers.get('content-security-policy'), /form-action 'none'/);
    assert.match(html, /href="\/international\/school"/);
    assert.match(html, /Sign in with Google/);
    assert.match(html, /\/images\/international-campus\.jpg/);
    assert.match(html, /src="\/global-nav\.js"/);
    assert.match(html, /href="\/account-controls\.css"/);
    assert.match(html, /id="parent-email"/);
    assert.match(html, /id="parent-password"/);
    assert.match(html, /src="\/international-parent\/signin\.js"/);
    assert.match(html, /id="parent-open-settings"/);
    env.INTERNATIONAL_PARENT_CONTENT_LIVE_ENABLED = 'true';
    const withContent = await (await fetch(url)).text();
    assert.match(withContent, /id="parent-content-back"/);
    assert.match(withContent, /src="\/international-calendar\.js"/);
    assert.match(withContent, /src="\/international-map\.js"/);
    env.INTERNATIONAL_PARENT_WEB_LIVE_ENABLED = 'false';
    const unavailable = await (await fetch(url)).text();
    assert.match(unavailable, /href="\/international\/school"/);
    assert.match(unavailable, /Parent sign-in is currently unavailable/);
    assert.doesNotMatch(unavailable, /id="parent-email"|src="\/international-parent\/signin\.js"/);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('International language preference is reused only when supported by a content selector', () => {
  const values = new Map();
  const window = {};
  const localStorage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'international-language.js'), 'utf8'), { window, localStorage });
  const select = { value: 'en', options: [{ value: 'en' }, { value: 'fr' }] };
  window.internationalLanguage.save('fr');
  window.internationalLanguage.apply(select);
  assert.equal(select.value, 'fr');
  window.internationalLanguage.save('unsupported');
  window.internationalLanguage.apply(select);
  assert.equal(select.value, 'fr');
});

test('International content turns web addresses into safe links without interpreting HTML', () => {
  const window = {};
  const document = {
    createTextNode: text => ({ textContent: text }),
    createElement: tag => ({ tag })
  };
  const container = {
    children: [],
    replaceChildren() { this.children = []; },
    append(...children) { this.children.push(...children); }
  };
  vm.runInNewContext(contentTextScript, { window, document, URL });
  window.renderInternationalContentText(container, '<script>no</script> Visit WWW.example.org, or https://example.org/a?x=1. javascript:alert(1)');
  const links = container.children.filter(child => child.tag === 'a');
  assert.equal(links.length, 2);
  assert.equal(links[0].href, 'https://www.example.org/');
  assert.equal(links[1].href, 'https://example.org/a?x=1');
  assert.equal(links[0].rel, 'noopener noreferrer');
  assert.equal(container.children[0].textContent, '<script>no</script> Visit ');
  assert.match(container.children.at(-1).textContent, /javascript:alert/);
  window.renderInternationalContentText(container, '**School work:**\n<script>unsafe</script>', { bold: true });
  assert.equal(container.children[1].tag, 'strong');
  assert.equal(container.children[1].textContent, 'School work:');
  assert.equal(container.children[2].textContent, '\n<script>unsafe</script>');
});

test('International calendar filters events by selected date including multi-day events', () => {
  const nodes = new Map();
  function element() {
    return {
      hidden: false, value: '', dataset: {}, children: [], attributes: {},
      addEventListener(name, callback) { this[name] = callback; },
      setAttribute(name, value) { this.attributes[name] = value; },
      replaceChildren() { this.children = []; },
      append(child) { this.children.push(child); }
    };
  }
  const document = {
    getElementById(id) {
      if (id === 'shared-calendar') return null;
      if (!nodes.has(id)) nodes.set(id, element());
      return nodes.get(id);
    },
    createElement: element,
    dispatchEvent() {}
  };
  const month = new Date();
  const prefix = `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, '0')}`;
  const spanning = { dataset: { start: `${prefix}-14`, end: `${prefix}-16` }, hidden: false,
    querySelector: () => ({ textContent: 'First section' }) };
  const other = { dataset: { start: `${prefix}-17`, end: `${prefix}-17` }, hidden: false,
    querySelector: () => ({ textContent: 'Second section' }) };
  document.getElementById('content-list').querySelectorAll = () => [spanning, other];
  document.getElementById('content-kind').value = 'calendar';
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'international-calendar.js'), 'utf8'), {
    document, MutationObserver: class { observe() {} },
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } }
  });
  const selected = document.getElementById('calendar-days').children.find(child => child.attributes['aria-label'] === `${prefix}-15`);
  selected.click();
  assert.equal(spanning.hidden, false);
  assert.equal(other.hidden, true);
  document.getElementById('calendar-clear').click();
  assert.equal(other.hidden, false);
  document.getElementById('content-kind').value = 'information';
  document.getElementById('content-kind').change();
  assert.equal(document.getElementById('content-calendar').hidden, true);
  assert.equal(document.getElementById('content-overview').children[0].textContent, 'First section');
  assert.equal(document.getElementById('content-overview').children[0].href, '#international-entry-1');
});

test('parent dashboard requires email verification for reports and returns to sign-in on sign-out', async () => {
  const nodes = new Map();
  const classes = new Map();
  const contentButton = {
    dataset: { parentContent: 'information' },
    addEventListener(name, callback) { this[name] = callback; }
  };
  const mapButton = {
    dataset: { parentContent: 'map' },
    addEventListener(name, callback) { this[name] = callback; }
  };
  const document = {
    body: { classList: { toggle(name, value) { classes.set(name, value); } } },
    documentElement: { classList: { toggle(name, value) { classes.set(name, value); } } },
    querySelectorAll: () => [contentButton, mapButton],
    getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, {
        value: '', hidden: false, disabled: false, textContent: '', dataset: { live: 'true' },
        addEventListener(name, callback) { this[name] = callback; },
        checkValidity() { return true; }, replaceChildren() {}, append(node) { this.child = node; },
        dispatchEvent() {}, requestSubmit() { this.submitted = true; }, scrollIntoView() {}
      });
      return nodes.get(id);
    }
  };
  const script = fs.readFileSync(path.join(__dirname, '..', 'public', 'international-parent-signin.js'), 'utf8')
    .replace(/import[\s\S]*?from 'https:\/\/www\.gstatic\.com\/firebasejs\/10\.12\.0\/firebase-app\.js';/, '')
    .replace(/import[\s\S]*?from 'https:\/\/www\.gstatic\.com\/firebasejs\/10\.12\.0\/firebase-auth\.js';/, '');
  const parentUser = { email: 'parent@example.org', emailVerified: false, getIdToken: async () => 'fixture-token' };
  let googleUser = { email: 'pupil@westlandhigh.school.nz', emailVerified: true };
  let googleSignedOut = 0;
  document.getElementById('parent-dashboard-tiles').dataset.contentEnabled = 'false';
  for (const id of ['parent-settings', 'parent-report-view', 'parent-student-view', 'audience-content']) {
    document.getElementById(id).hidden = true;
  }
  const context = {
    document, window: { createInternationalContentViewer: () => ({ reset() {} }) },
    Event: class {}, initializeApp: () => ({}), getAuth: () => ({}),
    setPersistence: async () => {}, inMemoryPersistence: {},
    GoogleAuthProvider: class { setCustomParameters() {} },
    signInWithPopup: async () => ({ user: googleUser }),
    fetch: async () => ({ ok: true, json: async () => ({}) }),
    signInWithEmailAndPassword: async () => ({ user: parentUser }),
    reload: async () => { parentUser.emailVerified = true; },
    signOut: async () => { googleSignedOut++; }
  };
  await vm.runInNewContext(`(async () => { ${script} })()`, context);
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'international-parent-dashboard.js'), 'utf8'), { document });
  nodes.get('parent-email').value = 'parent@example.org';
  nodes.get('parent-password').value = 'fixture';
  await nodes.get('parent-login').click();
  assert.equal(nodes.get('parent-account').hidden, false);
  assert.equal(nodes.get('international-login-layout').hidden, true);
  assert.equal(nodes.get('parent-verification').hidden, false);
  assert.equal(nodes.get('parent-load-reports').hidden, true);
  assert.equal(contentButton.disabled, true);
  assert.equal(mapButton.disabled, true);
  await nodes.get('parent-check-verification').click();
  assert.equal(nodes.get('parent-verification').hidden, true);
  assert.equal(nodes.get('parent-load-reports').hidden, false);
  assert.equal(classes.get('international-parent-signed-in'), true);
  assert.equal(classes.get('international-parent-session'), true);
  assert.equal(nodes.get('parent-email-display').textContent, 'Parent account: parent@example.org');
  assert.equal(nodes.get('audience-content').hidden, true);
  assert.equal(contentButton.disabled, true);
  assert.equal(mapButton.disabled, false);
  document.getElementById('parent-dashboard-tiles').dataset.contentEnabled = 'true';
  await nodes.get('parent-check-verification').click();
  contentButton.click();
  assert.equal(nodes.get('parent-dashboard-tiles').hidden, true);
  assert.equal(nodes.get('audience-content').hidden, false);
  assert.equal(nodes.get('audience-content-form').submitted, true);
  nodes.get('parent-dashboard-home').click();
  assert.equal(nodes.get('audience-content').hidden, true);
  assert.equal(nodes.get('parent-dashboard-tiles').hidden, false);
  nodes.get('parent-open-settings').click();
  assert.equal(nodes.get('parent-settings').hidden, false);
  assert.equal(nodes.get('parent-dashboard-tiles').hidden, true);
  document.getElementById('languageSwitcher').value = 'fr';
  nodes.get('parent-dashboard-home').click();
  assert.equal(nodes.get('parent-settings').hidden, true);
  assert.equal(nodes.get('parent-dashboard-tiles').hidden, false);
  assert.equal(nodes.get('audience-content-language').value, 'fr');
  assert.equal(nodes.get('parent-account').hidden, false);
  nodes.get('parent-student-view').hidden = false;
  nodes.get('parent-dashboard-tiles').hidden = true;
  nodes.get('parent-dashboard-home').click();
  assert.equal(nodes.get('parent-student-view').hidden, true);
  assert.equal(nodes.get('parent-dashboard-tiles').hidden, false);
  nodes.get('parent-open-settings').click();
  await nodes.get('parent-signout').click();
  assert.equal(nodes.get('parent-account').hidden, true);
  assert.equal(nodes.get('international-login-layout').hidden, false);
  assert.equal(nodes.get('parent-settings').hidden, true);
  assert.equal(classes.get('international-parent-signed-in'), false);
  assert.equal(classes.get('international-parent-session'), false);
  await nodes.get('parent-google-login').click();
  assert.equal(googleSignedOut, 2);
  assert.equal(nodes.get('parent-account').hidden, true);
  googleUser = { email: 'parent@example.org', emailVerified: true };
  await nodes.get('parent-google-login').click();
  assert.equal(nodes.get('parent-account').hidden, false);
  assert.equal(nodes.get('parent-load-reports').hidden, false);
  assert.equal(classes.get('international-parent-session'), true);
});

test('parent password reset sends only valid external addresses and does not reveal account existence', async () => {
  const nodes = new Map();
  const document = { querySelectorAll: () => [], getElementById: (id) => {
    if (id === 'audience-content') return null;
    if (!nodes.has(id)) nodes.set(id, {
      value: '', disabled: false, hidden: false, textContent: '', dataset: {},
      addEventListener(name, listener) { this[name] = listener; },
      checkValidity() { return this.value.includes('@'); },
      replaceChildren() {}
    });
    return nodes.get(id);
  } };
  let failure;
  const sent = [];
  const script = fs.readFileSync(path.join(__dirname, '..', 'public', 'international-parent-signin.js'), 'utf8')
    .replace(/import[\s\S]*?from 'https:\/\/www\.gstatic\.com\/firebasejs\/10\.12\.0\/firebase-app\.js';/, '')
    .replace(/import[\s\S]*?from 'https:\/\/www\.gstatic\.com\/firebasejs\/10\.12\.0\/firebase-auth\.js';/, '');
  const context = {
    document, window: {}, initializeApp: () => ({}), getAuth: () => ({}),
    setPersistence: async () => {}, inMemoryPersistence: {},
    fetch: async () => ({ ok: true, json: async () => ({}) }),
    sendPasswordResetEmail: async (auth, email) => {
      sent.push(email);
      if (failure) throw { code: failure };
    }
  };
  await vm.runInNewContext(`(async () => { ${script} })()`, context);
  const email = nodes.get('parent-email');
  const reset = nodes.get('parent-reset-password');
  const status = nodes.get('parent-status');
  assert.equal(reset.disabled, false);
  email.value = 'invalid';
  await reset.click();
  assert.match(status.textContent, /valid email/);
  email.value = 'student@westlandhigh.school.nz';
  await reset.click();
  assert.match(status.textContent, /school Google sign-in/);
  assert.equal(sent.length, 0);
  email.value = ' parent@example.org ';
  await reset.click();
  assert.deepEqual(sent, ['parent@example.org']);
  const generic = status.textContent;
  failure = 'auth/user-not-found';
  await reset.click();
  assert.equal(status.textContent, generic);
  failure = 'auth/network-request-failed';
  await reset.click();
  assert.match(status.textContent, /could not be completed/);
});

test('International student overview projects only student identity fields', async () => {
  const docs = [
    { id: 'student-b', exists: true, data: () => ({ name: 'Zoe', role: 'student', isActive: false,
      email: 'z@example.org', password: 'never expose', privateNotes: 'private' }) },
    { id: 'student-a', exists: true, data: () => ({ name: 'Alex', role: 'student', isActive: true,
      email: 'a@example.org', password: 'never expose' }) },
    { id: 'other', exists: true, data: () => ({ name: 'Other', role: 'parent' }) }
  ];
  const db = { collection: (name) => {
    assert.equal(name, 'users');
    return { where: (field, operator, value) => {
      assert.deepEqual([field, operator, value], ['role', '==', 'student']);
      return { select: (...fields) => {
        assert.deepEqual(fields, ['name', 'email', 'role', 'isActive']);
        return { get: async () => ({ docs }) };
      } };
    } };
  } };
  assert.deepEqual(await readInternationalStudents(db), [
    { uid: 'student-a', name: 'Alex', email: 'a@example.org', isActive: true },
    { uid: 'student-b', name: 'Zoe', email: 'z@example.org', isActive: false }
  ]);
});

test('International student overview requires current authorised staff and its feature flag', async () => {
  const env = {
    INTERNATIONAL_SCHOOL_API_ENABLED: 'true', INTERNATIONAL_STUDENT_DIRECTORY_ENABLED: 'true',
    INTERNATIONAL_FIREBASE_PROJECT_ID: 'whs-international-test'
  };
  let user = { id: 'staff-1', is_active: true };
  let roles = { roles: [], module_roles: ['teacher'] };
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use((req, res, next) => { req.user = user; next(); });
  app.use('/international-school', createInternationalSchoolRouter({
    env, authorise: async () => roles, service: { students: async () => [
      { uid: 'one', name: 'Test Student', email: null, isActive: true }
    ] }
  }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const root = `http://127.0.0.1:${server.address().port}/international-school`;
  try {
    for (const role of [{ roles: ['ADMIN'], module_roles: [] },
      { roles: [], module_roles: ['lead-teacher'] }, { roles: [], module_roles: ['teacher'] }]) {
      roles = role;
      assert.equal((await get(`${root}/students`)).status, 200);
      assert.match(await (await get(`${root}/students-view`)).text(), /id="students-list"/);
      assert.equal((await get(`${root}/students-view.js`)).status, 200);
    }
    assert.match(await (await get(`${root}/reports-view`)).text(), /\/international-school\/students-view/);
    roles = { roles: [], module_roles: ['technician'] };
    assert.equal((await get(`${root}/students`)).status, 403);
    roles = { roles: [], module_roles: ['teacher'] };
    user = null;
    assert.equal((await get(`${root}/students`)).status, 401);
    user = { id: 'staff-1', is_active: true };
    env.INTERNATIONAL_STUDENT_DIRECTORY_ENABLED = 'false';
    assert.equal((await get(`${root}/students`)).status, 503);
    assert.doesNotMatch(await (await get(`${root}/reports-view`)).text(), /\/international-school\/students-view/);
    env.INTERNATIONAL_STUDENT_DIRECTORY_ENABLED = 'true';
    env.INTERNATIONAL_FIREBASE_PROJECT_ID = 'whsinternational';
    assert.equal((await get(`${root}/students`)).status, 503);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('International audience content requires active links and exposes only reviewed translations', async () => {
  const core = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const source = { title: 'Welcome', text: 'English', start: null, end: null };
  const approval = reviewDigest({ source: reviewDigest(source), title: 'Bienvenue', text: 'Français' });
  const records = new Map([
    ['international_parent_links/parent-1', { active: true, studentIds: ['student-a'] }],
    [`international_student_links_by_core/${core}`, { studentUid: 'student-a', active: true }],
    ['international_student_links_by_student/student-a', { coreUserId: core, active: true }],
    ['users/student-a', { name: 'Student', role: 'student', isActive: true }],
    ['app_content/information_page', { paragraphs: [{
      id: 'one', title: 'Welcome', text: 'English',
      translations: { fr: { title: 'Bienvenue', text: 'Français' }, de: { title: 'Privat', text: 'Unreviewed' } },
      translationReviewApprovals: { fr: approval }, secret: 'private'
    }] }],
    ['app_content/calendar_page', { events: [{ id: 'event', title: 'Meeting', text: 'Details',
      start: '2026-12-12T10:00', end: null }] }]
  ]);
  const snapshot = (key) => ({ exists: records.has(key), data: () => records.get(key),
    updateTime: { seconds: 1, nanoseconds: 0 } });
  const db = {
    collection: (collection) => ({ doc: (id) => ({ key: `${collection}/${id}`, get: async () => snapshot(`${collection}/${id}`) }) }),
    runTransaction: async (run) => run({ get: async (ref) => ({
      exists: records.has(ref.key), data: () => records.get(ref.key),
      updateTime: { seconds: 1, nanoseconds: 0 }
    }) })
  };
  assert.deepEqual(await readAudienceContent(db, 'parent', 'parent-1', 'information', 'fr'), {
    entries: [{ title: 'Bienvenue', text: 'Français', language: 'fr' }]
  });
  assert.deepEqual(await readAudienceContent(db, 'student', core, 'information', 'de'), {
    entries: [{ title: 'Welcome', text: 'English', language: 'en' }]
  });
  assert.deepEqual(await readSharedContent(db, 'information', 'fr'), {
    entries: [{ title: 'Bienvenue', text: 'Français', language: 'fr' }]
  });
  assert.deepEqual(await readSharedContent(db, 'information', 'de'), {
    entries: [{ title: 'Welcome', text: 'English', language: 'en' }]
  });
  await assert.rejects(readSharedContent(db, 'reports', 'en'), /Invalid International content request/);
  records.get('app_content/information_page').paragraphs[0].text = 'Changed';
  assert.deepEqual(await readAudienceContent(db, 'parent', 'parent-1', 'information', 'fr'), {
    entries: [{ title: 'Welcome', text: 'Changed', language: 'en' }]
  });
  assert.deepEqual((await readAudienceContent(db, 'student', core, 'calendar', 'en')).entries, [{
    title: 'Meeting', text: 'Details', language: 'en', start: '2026-12-12T10:00', end: null
  }]);
  assert.equal(await readAudienceAccess(db, 'parent', 'parent-1'), true);
  assert.equal(await readAudienceAccess(db, 'student', core), true);
  records.get('international_parent_links/parent-1').studentIds = [];
  assert.equal(await readAudienceContent(db, 'parent', 'parent-1', 'information', 'en'), null);
  assert.equal(await readAudienceAccess(db, 'parent', 'parent-1'), false);
  records.get('international_parent_links/parent-1').active = false;
  assert.equal(await readAudienceContent(db, 'parent', 'parent-1', 'information', 'en'), null);
  assert.equal(await readAudienceAccess(db, 'parent', 'parent-1'), false);
  records.get('international_student_links_by_student/student-a').coreUserId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  assert.equal(await readAudienceContent(db, 'student', core, 'information', 'en'), null);
  assert.equal(await readAudienceAccess(db, 'student', core), false);
  await assert.rejects(readAudienceAccess(db, 'staff', core), /Invalid International audience/);
  await assert.rejects(readAudienceContent(db, 'parent', 'parent-1', 'information', 'xx'), /Invalid International content request/);
});

test('International content endpoints enforce audience authentication and feature guards', async () => {
  const env = {
    INTERNATIONAL_FIREBASE_PROJECT_ID: 'whs-international-test',
    INTERNATIONAL_PARENT_API_ENABLED: 'true', INTERNATIONAL_SCHOOL_API_ENABLED: 'true',
    INTERNATIONAL_STUDENT_REPORTS_ENABLED: 'true', INTERNATIONAL_AUDIENCE_CONTENT_ENABLED: 'true',
    INTERNATIONAL_PARENT_WEB_ENABLED: 'true', INTERNATIONAL_FIREBASE_TEST_WEB_API_KEY: 'test-key'
  };
  let parentUser = parent;
  let linked = true;
  let eligible = true;
  let studentUser = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', is_active: true };
  const result = { entries: [{ title: 'Welcome', text: 'English', language: 'en' }] };
  const service = {
    verifyToken: async () => parentUser,
    parentContent: async () => linked ? result : null,
    studentContent: async () => linked ? result : null,
    audienceAccess: async () => linked
  };
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use('/parent', createInternationalParentRouter({
    env, service, webKeyHash: crypto.createHash('sha256').update('test-key').digest('hex')
  }));
  app.use((req, res, next) => { req.user = studentUser; next(); });
  app.use('/student', createInternationalStudentRouter({
    env, service, dbQuery: async () => ({ rows: eligible ? [{ id: studentUser.id }] : [] })
  }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const root = `http://127.0.0.1:${server.address().port}`;
  const parentUrl = `${root}/parent/content/information?language=en`;
  const studentUrl = `${root}/student/content/information?language=en`;
  try {
    assert.equal((await get(parentUrl)).status, 401);
    assert.deepEqual(await (await get(parentUrl, 'token')).json(), result);
    assert.deepEqual(await (await get(studentUrl)).json(), result);
    for (const [url, token] of [[`${root}/parent/map`, 'token'], [`${root}/student/map`, null]]) {
      const response = await get(url, token);
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type'), /^image\/jpeg/);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.ok(Buffer.from(await response.arrayBuffer()).equals(
        fs.readFileSync(path.join(__dirname, '..', 'src', 'international-school-map.jpg'))));
    }
    assert.equal((await get(`${root}/parent/map`)).status, 401);
    for (const route of ['/parent/signin', '/student/']) {
      const html = await (await get(`${root}${route}`)).text();
      assert.match(html, /id="audience-content-form"/);
      assert.match(html, /\/content\.js/);
    }
    assert.equal((await get(`${root}/parent/content.js`)).status, 200);
    assert.equal((await get(`${root}/student/content.js`)).status, 200);
    for (const kind of ['information', 'activities', 'calendar', 'map']) {
      const response = await get(`${root}/student/content-view?kind=${kind}`);
      const html = await response.text();
      assert.equal(response.status, 200);
      assert.match(html, /id="audience-content-form"/);
      assert.match(html, new RegExp(`value="${kind}" selected`));
      assert.match(html, /src="\/international-student-content\.js"/);
      assert.doesNotMatch(html, /id="student-reports"/);
    }
    assert.equal((await get(`${root}/student/content-view?kind=unknown`)).status, 400);
    assert.equal((await get(`${root}/parent/content/information?language=xx`, 'token')).status, 400);
    assert.equal((await get(`${root}/student/content/unknown?language=en`)).status, 400);
    linked = false;
    assert.equal((await get(parentUrl, 'token')).status, 403);
    assert.equal((await get(studentUrl)).status, 403);
    await consumeMap(await get(`${root}/parent/shared-map`, 'token'));
    assert.equal((await get(`${root}/parent/map`, 'token')).status, 403);
    assert.equal((await get(`${root}/student/map`)).status, 403);
    linked = true;
    parentUser = { ...parent, email_verified: false };
    assert.equal((await get(parentUrl, 'token')).status, 403);
    assert.equal((await get(`${root}/parent/map`, 'token')).status, 403);
    parentUser = parent;
    eligible = false;
    assert.equal((await get(studentUrl)).status, 403);
    assert.equal((await get(`${root}/student/map`)).status, 403);
    assert.equal((await get(`${root}/student/content-view?kind=information`)).status, 403);
    eligible = true;
    studentUser = null;
    assert.equal((await get(studentUrl)).status, 401);
    assert.equal((await get(`${root}/student/map`)).status, 401);
    const signIn = await fetch(`${root}/student/content-view?kind=information`, { redirect: 'manual' });
    assert.equal(signIn.status, 302);
    assert.match(signIn.headers.get('location'), /^\/auth\/google\?next=/);
    studentUser = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', is_active: true };
    env.INTERNATIONAL_AUDIENCE_CONTENT_ENABLED = 'false';
    assert.equal((await get(parentUrl, 'token')).status, 503);
    assert.equal((await get(studentUrl)).status, 503);
    assert.equal((await get(`${root}/parent/map`, 'token')).status, 503);
    assert.equal((await get(`${root}/student/map`)).status, 503);
    assert.equal((await get(`${root}/student/content-view?kind=information`)).status, 503);
    assert.doesNotMatch(await (await get(`${root}/parent/signin`)).text(), /id="audience-content-form"/);
    assert.doesNotMatch(await (await get(`${root}/student/`)).text(), /id="audience-content-form"/);
    env.INTERNATIONAL_AUDIENCE_CONTENT_ENABLED = 'true';
    env.INTERNATIONAL_FIREBASE_PROJECT_ID = 'whsinternational';
    assert.equal((await get(parentUrl, 'token')).status, 503);
    assert.equal((await get(studentUrl)).status, 503);
    assert.equal((await get(`${root}/parent/map`, 'token')).status, 503);
    assert.equal((await get(`${root}/student/map`)).status, 503);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('live International audience content requires independent flags and active access', async () => {
  const env = {
    INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED: 'true', INTERNATIONAL_STUDENT_REPORTS_LIVE_ENABLED: 'true',
    INTERNATIONAL_PARENT_API_LIVE_ENABLED: 'true', INTERNATIONAL_PARENT_WEB_LIVE_ENABLED: 'true',
    INTERNATIONAL_FIREBASE_LIVE_WEB_API_KEY: 'test-key', INTERNATIONAL_AUDIENCE_CONTENT_ENABLED: 'true'
  };
  let linked = true;
  let eligible = true;
  let parentUser = parent;
  const result = { entries: [{ title: 'Welcome', text: 'English', language: 'en' }] };
  const service = {
    verifyToken: async () => parentUser,
    parentContent: async () => linked ? result : null,
    studentContent: async () => linked ? result : null,
    sharedContent: async () => result,
    audienceAccess: async () => linked
  };
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use('/parent', createInternationalParentRouter({
    env, service, live: true, webKeyHash: crypto.createHash('sha256').update('test-key').digest('hex')
  }));
  app.use((req, res, next) => { req.user = { id: 'student', is_active: true }; next(); });
  app.use('/student', createInternationalStudentRouter({
    env, service, dbQuery: async () => ({ rows: eligible ? [{ id: 'student' }] : [] })
  }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const root = `http://127.0.0.1:${server.address().port}`;
  const parentUrl = `${root}/parent/content/information?language=en`;
  const studentUrl = `${root}/student/content/information?language=en`;
  try {
    assert.equal((await get(parentUrl, 'token')).status, 503);
    assert.equal((await get(studentUrl)).status, 503);
    assert.equal((await get(`${root}/parent/shared-map`)).status, 401);
    await consumeMap(await get(`${root}/parent/shared-map`, 'token'));
    assert.equal((await get(`${root}/parent/shared/content/information?language=en`)).status, 401);
    assert.deepEqual(await (await get(`${root}/parent/shared/content/information?language=en`, 'token')).json(), result);
    assert.equal((await get(`${root}/parent/shared/content/reports?language=en`, 'token')).status, 400);
    env.INTERNATIONAL_SHARED_CONTENT_DISABLED = 'true';
    assert.equal((await get(`${root}/parent/shared/content/information?language=en`, 'token')).status, 503);
    delete env.INTERNATIONAL_SHARED_CONTENT_DISABLED;
    assert.doesNotMatch(await (await get(`${root}/student/`)).text(), /id="audience-content-form"/);
    env.INTERNATIONAL_STUDENT_CONTENT_LIVE_ENABLED = 'true';
    assert.deepEqual(await (await get(studentUrl)).json(), result);
    assert.equal((await get(parentUrl, 'token')).status, 503);
    assert.match(await (await get(`${root}/student/`)).text(), /id="audience-content-form"/);
    env.INTERNATIONAL_PARENT_CONTENT_LIVE_ENABLED = 'true';
    assert.equal((await get(parentUrl)).status, 401);
    assert.deepEqual(await (await get(parentUrl, 'token')).json(), result);
    assert.match(await (await get(`${root}/parent/signin`)).text(), /id="audience-content-form"/);
    for (const [url, token] of [[`${root}/parent/map`, 'token'], [`${root}/student/map`, null]]) {
      await consumeMap(await get(url, token));
    }
    linked = false;
    assert.equal((await get(parentUrl, 'token')).status, 403);
    assert.equal((await get(studentUrl)).status, 403);
    assert.equal((await get(`${root}/parent/map`, 'token')).status, 403);
    assert.equal((await get(`${root}/student/map`)).status, 403);
    linked = true;
    parentUser = { ...parent, email_verified: false };
    assert.equal((await get(parentUrl, 'token')).status, 403);
    assert.equal((await get(`${root}/parent/shared-map`, 'token')).status, 403);
    assert.equal((await get(`${root}/parent/shared/content/information?language=en`, 'token')).status, 403);
    eligible = false;
    assert.equal((await get(studentUrl)).status, 403);
    env.INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED = 'false';
    assert.equal((await get(parentUrl, 'token')).status, 503);
    assert.equal((await get(studentUrl)).status, 503);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('International map zoom controls keep the map within its supported zoom levels', () => {
  const document = {
    getElementById: () => null,
    createElement: () => ({
      children: [], style: {}, classList: { toggle() {} },
      setAttribute(name, value) { this[name] = value; },
      addEventListener(name, callback) { this[name] = callback; },
      append(...items) { this.children.push(...items); }
    })
  };
  const window = {};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'international-map.js'), 'utf8'), { document, window });
  const frame = window.createInternationalMap('blob:map');
  const image = frame.children[0].children[0];
  const [zoomIn, zoomOut] = frame.children[1].children;
  assert.equal(image.style.width, '100%');
  assert.equal(zoomOut.disabled, true);
  for (let i = 0; i < 4; i++) zoomIn.click();
  assert.equal(image.style.width, '300%');
  assert.equal(zoomIn.disabled, true);
  for (let i = 0; i < 4; i++) zoomOut.click();
  assert.equal(image.style.width, '100%');
});

test('International map viewer uses authenticated requests and revokes images on reset', async () => {
  function element() {
    return {
      children: [], textContent: '', disabled: false,
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = items; }
    };
  }
  const form = element();
  form.querySelector = () => element();
  form.addEventListener = (name, listener) => { form.submit = listener; };
  const nodes = {
    'audience-content-form': form, 'audience-content-kind': { value: 'map', addEventListener() {} },
    'audience-content-language': { value: 'en', addEventListener() {} }, 'audience-content-status': element(),
    'audience-content-list': element()
  };
  const document = { getElementById: (id) => nodes[id], createElement: element };
  const window = {
    createInternationalMap(url) {
      const frame = element();
      frame.append({ src: url });
      return frame;
    }
  };
  const revoked = [];
  const URL = { createObjectURL: () => 'blob:map', revokeObjectURL: (url) => revoked.push(url) };
  let resolveFetch;
  let requested;
  const fetch = (url, options) => {
    requested = { url, options };
    return new Promise((resolve) => { resolveFetch = resolve; });
  };
  const script = contentTextScript + fs.readFileSync(path.join(__dirname, '..', 'public', 'international-audience-content.js'), 'utf8');
  vm.runInNewContext(script, { document, window, fetch, URL, encodeURIComponent });
  const viewer = window.createInternationalContentViewer({
    baseUrl: () => '/parent', sharedMapUrl: '/parent/shared-map', authorization: async () => 'token'
  });
  const response = { ok: true, blob: async () => ({ type: 'image/jpeg' }) };
  const first = form.submit({ preventDefault() {} });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requested.url, '/parent/shared-map');
  assert.equal(requested.options.headers.Authorization, 'Bearer token');
  assert.equal(requested.options.credentials, 'omit');
  resolveFetch(response);
  await first;
  assert.equal(nodes['audience-content-list'].children[0].children[0].src, 'blob:map');
  viewer.reset();
  assert.deepEqual(revoked, ['blob:map']);
  const second = form.submit({ preventDefault() {} });
  await new Promise((resolve) => setImmediate(resolve));
  viewer.reset();
  resolveFetch(response);
  await second;
  assert.equal(nodes['audience-content-list'].children.length, 0);
  assert.deepEqual(revoked, ['blob:map']);
});

test('International audience viewer renders content as text and discards results after reset', async () => {
  function element() {
    return {
      children: [], textContent: '', disabled: false,
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = items; }
    };
  }
  const form = element();
  const button = element();
  form.querySelector = () => button;
  form.addEventListener = (name, listener) => { form.submit = listener; };
  const nodes = {
    'audience-content-form': form, 'audience-content-kind': { value: 'information', addEventListener() {} },
    'audience-content-language': { value: 'fr', addEventListener() {} }, 'audience-content-status': element(),
    'audience-content-list': element()
  };
  const document = { getElementById: (id) => nodes[id], createElement: element, createDocumentFragment: element };
  const window = {};
  let resolveFetch;
  const fetch = () => new Promise((resolve) => { resolveFetch = resolve; });
  const script = contentTextScript + fs.readFileSync(path.join(__dirname, '..', 'public', 'international-audience-content.js'), 'utf8');
  vm.runInNewContext(script, { document, window, fetch, encodeURIComponent });
  const viewer = window.createInternationalContentViewer({ baseUrl: '/international-student' });
  const response = { ok: true, json: async () => ({
    entries: [{ title: '<script>not html</script>', text: 'English', language: 'en' }]
  }) };
  const pending = form.submit({ preventDefault() {} });
  resolveFetch(response);
  await pending;
  const article = nodes['audience-content-list'].children[0].children[0];
  assert.equal(article.children[0].textContent, '<script>not html</script>');
  assert.match(article.children[1].textContent, /English is shown/);
  const second = form.submit({ preventDefault() {} });
  viewer.reset();
  resolveFetch(response);
  await second;
  assert.equal(nodes['audience-content-list'].children.length, 0);
});

test('student content page loads the shared audience route and school map', () => {
  const form = { addEventListener() {}, requestSubmit() { this.submitted = true; } };
  const nodes = {
    'audience-content-form': form,
    'audience-content-kind': { value: 'information' },
    'audience-content-heading': {}
  };
  const document = { body: { dataset: { contentBase: '/international' } }, getElementById: id => nodes[id] };
  let options;
  const window = { createInternationalContentViewer: value => { options = value; } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'international-student-content.js'), 'utf8'), { document, window });
  assert.equal(options.baseUrl, '/international');
  assert.equal(options.sharedMapUrl, '/international/map-image');
  assert.equal(form.submitted, true);
});

test('International content review projects only page fields and handles missing translations', async () => {
  const documents = {
    information_page: { paragraphs: [{ id: 'one', title: '<title>', text: 'English',
      secret: 'not returned', translations: { de: { title: 'Titel', text: 'Text', secret: 'hidden' },
        fr: { title: 'Titre' } } }], secret: 'not returned' },
    activity_page: { paragraphs: [] },
    calendar_page: { events: [
      { id: 'later', title: 'Later', text: 'Details', start: '2026-12-13T10:00', end: null },
      { id: 'earlier', title: 'Earlier', text: 'Details', start: '2026-12-12T10:00', end: null }
    ] }
  };
  const db = { collection: (name) => {
    assert.equal(name, 'app_content');
    return { doc: (id) => ({ get: async () => ({
      exists: Object.hasOwn(documents, id), data: () => documents[id], updateTime: { seconds: 1, nanoseconds: 0 }
    }) }) };
  } };
  const information = await readInternationalContent(db, 'information');
  assert.match(information.revision, /^[0-9a-f]{64}$/);
  assert.deepEqual(information.entries, [{
    id: 'one', title: '<title>', text: 'English', translationsStale: false, translationDrafts: {}, reviewedLanguages: [], translations: {
      de: { title: 'Titel', text: 'Text', incomplete: false },
      fr: { title: 'Titre', text: 'English', incomplete: true }
    }
  }]);
  assert.deepEqual((await readInternationalContent(db, 'activities')).entries, []);
  assert.deepEqual((await readInternationalContent(db, 'calendar')).entries, [{
    id: 'earlier', title: 'Earlier', text: 'Details', start: '2026-12-12T10:00', end: null, translations: {}, translationsStale: false, translationDrafts: {}, reviewedLanguages: []
  }, {
    id: 'later', title: 'Later', text: 'Details', start: '2026-12-13T10:00', end: null, translations: {}, translationsStale: false, translationDrafts: {}, reviewedLanguages: []
  }]);
  delete documents.activity_page;
  assert.deepEqual((await readInternationalContent(db, 'activities')).entries, []);
  await assert.rejects(readInternationalContent(db, '__proto__'), /Invalid International content type/);
  documents.activity_page = { paragraphs: [{ title: 'Invalid', text: 42 }] };
  await assert.rejects(readInternationalContent(db, 'activities'), /Invalid International content entry/);
  documents.information_page.paragraphs[0].translations.de.text = {};
  await assert.rejects(readInternationalContent(db, 'information'), /Invalid International translation/);
});

test('International content edits reject stale reviews and audit atomically', async () => {
  let version = 1;
  let data = { paragraphs: [{ id: 'one', title: 'Title', text: 'Original',
    translations: { de: { title: 'Titel', text: 'Text' } }, extra: 'preserved' }], other: 'preserved' };
  let failAudit = false;
  const audits = [];
  const snapshot = () => ({ exists: true, data: () => data, updateTime: { seconds: version, nanoseconds: 0 } });
  const ref = { get: async () => snapshot() };
  const db = {
    collection(name) {
      if (name === 'app_content') return { doc: (id) => { assert.equal(id, 'information_page'); return ref; } };
      assert.equal(name, 'international_content_audit');
      return { doc: () => ({ audit: true }) };
    },
    runTransaction: async (run) => {
      let next;
      let audit;
      await run({
        get: async (target) => { assert.equal(target, ref); return snapshot(); },
        set: (target, value, options) => {
          assert.equal(target, ref);
          assert.deepEqual(options, { merge: true });
          next = { ...data, ...value };
        },
        create: (target, value) => {
          assert.equal(target.audit, true);
          if (failAudit) throw new Error('Synthetic audit failure');
          audit = value;
        }
      });
      data = next;
      version += 1;
      audits.push(audit);
    }
  };
  let state = await readInternationalContent(db, 'information');
  const firstRevision = state.revision;
  const edit = { action: 'edit', id: 'one', title: 'Updated', text: 'Changed',
    revision: firstRevision, confirmed: true };
  failAudit = true;
  await assert.rejects(changeInternationalContent(db, 'information', edit, 'staff'), /audit failure/);
  assert.equal(data.paragraphs[0].title, 'Title');
  failAudit = false;
  await changeInternationalContent(db, 'information', edit, 'staff');
  assert.equal(data.paragraphs[0].translationsStale, true);
  assert.equal(data.paragraphs[0].translations.de.text, 'Text');
  assert.equal(data.paragraphs[0].extra, 'preserved');
  assert.equal(data.other, 'preserved');
  assert.equal(audits[0].actorId, 'staff');
  assert.equal(audits[0].action, 'edit');
  await assert.rejects(changeInternationalContent(db, 'information', edit, 'staff'), { code: 'link-review-conflict' });
  state = await readInternationalContent(db, 'information');
  await changeInternationalContent(db, 'information', {
    action: 'add', title: 'Second', text: 'Content', revision: state.revision, confirmed: true
  }, 'staff');
  const newId = data.paragraphs[1].id;
  state = await readInternationalContent(db, 'information');
  await changeInternationalContent(db, 'information', {
    action: 'up', id: newId, revision: state.revision, confirmed: true
  }, 'staff');
  assert.equal(data.paragraphs[0].id, newId);
  state = await readInternationalContent(db, 'information');
  await changeInternationalContent(db, 'information', {
    action: 'delete', id: newId, revision: state.revision, confirmed: true
  }, 'staff');
  assert.deepEqual(data.paragraphs.map((entry) => entry.id), ['one']);
  await assert.rejects(changeInternationalContent(db, 'information', { ...edit, confirmed: false }, 'staff'),
    /Invalid International content change/);
  const event = { action: 'add', title: 'Event', text: 'Details', revision: 'a'.repeat(64),
    confirmed: true, start: '2026-02-28T10:00', end: '2026-02-28T11:00' };
  assert.equal(validContentChange('calendar', event), true);
  assert.equal(validContentChange('calendar', { ...event, start: '2026-02-30T10:00' }), false);
  assert.equal(validContentChange('calendar', { ...event, end: '2026-02-27T11:00' }), false);
  assert.equal(validContentChange('calendar', { ...event, action: 'up', id: 'one' }), false);

  state = await readInternationalContent(db, 'information');
  const draft = { action: 'translation-draft', id: 'one', language: 'de', title: 'Neuer Titel',
    text: 'Neuer Text', revision: state.revision, confirmed: true };
  assert.equal(validContentChange('information', { ...draft, language: 'en' }), false);
  assert.equal(validContentChange('information', { ...draft, text: ' ' }), false);
  await changeInternationalContent(db, 'information', draft, 'staff');
  assert.equal(data.paragraphs[0].translations.de.text, 'Text');
  assert.equal(audits.at(-1).language, 'de');
  state = await readInternationalContent(db, 'information');
  assert.equal(state.entries[0].translationDrafts.de.stale, false);
  assert.deepEqual(state.entries[0].reviewedLanguages, []);
  const approve = { action: 'translation-approve', id: 'one', language: 'de', revision: state.revision, confirmed: true };
  failAudit = true;
  await assert.rejects(changeInternationalContent(db, 'information', approve, 'staff'), /audit failure/);
  assert.equal(data.paragraphs[0].translations.de.text, 'Text');
  failAudit = false;
  await changeInternationalContent(db, 'information', approve, 'staff');
  assert.equal(data.paragraphs[0].translations.de.text, 'Neuer Text');
  state = await readInternationalContent(db, 'information');
  assert.deepEqual(state.entries[0].reviewedLanguages, ['de']);
  assert.deepEqual(state.entries[0].translationDrafts, {});
  await assert.rejects(changeInternationalContent(db, 'information', approve, 'staff'), { code: 'link-review-conflict' });
  data.paragraphs[0].translations.de.text = 'Changed outside review';
  assert.deepEqual((await readInternationalContent(db, 'information')).entries[0].reviewedLanguages, []);
  data.paragraphs[0].translations.de.text = 'Neuer Text';
  await changeInternationalContent(db, 'information', { ...draft, revision: state.revision }, 'staff');
  state = await readInternationalContent(db, 'information');
  await changeInternationalContent(db, 'information', {
    action: 'edit', id: 'one', title: 'Updated again', text: 'Changed', revision: state.revision, confirmed: true
  }, 'staff');
  state = await readInternationalContent(db, 'information');
  assert.deepEqual(state.entries[0].reviewedLanguages, []);
  assert.equal(state.entries[0].translationDrafts.de.stale, true);
  await assert.rejects(changeInternationalContent(db, 'information', { ...approve, revision: state.revision }, 'staff'),
    { code: 'link-review-conflict' });
  await changeInternationalContent(db, 'information', {
    action: 'edit', id: 'one', title: 'Updated', text: 'Changed', revision: state.revision, confirmed: true
  }, 'staff');
  state = await readInternationalContent(db, 'information');
  assert.equal(state.entries[0].translationDrafts.de.stale, true);
  assert.deepEqual(state.entries[0].reviewedLanguages, []);
});

test('calendar date edits invalidate translation approval and stale its draft', async () => {
  let version = 1;
  let data = { events: [{ id: 'one', title: 'Event', text: 'Details', start: '2026-12-12T10:00', end: null }] };
  const snapshot = () => ({ exists: true, data: () => data, updateTime: { seconds: version, nanoseconds: 0 } });
  const ref = { get: async () => snapshot() };
  const db = {
    collection: (name) => ({ doc: () => name === 'app_content' ? ref : {} }),
    runTransaction: async (run) => {
      let next;
      await run({ get: async () => snapshot(), set: (_, value) => { next = value; }, create: () => {} });
      data = { ...data, ...next };
      version += 1;
    }
  };
  let state = await readInternationalContent(db, 'calendar');
  const draft = { action: 'translation-draft', id: 'one', language: 'fr', title: 'Titre', text: 'Texte',
    revision: state.revision, confirmed: true };
  await changeInternationalContent(db, 'calendar', draft, 'staff');
  state = await readInternationalContent(db, 'calendar');
  await changeInternationalContent(db, 'calendar', { action: 'translation-approve', id: 'one', language: 'fr',
    revision: state.revision, confirmed: true }, 'staff');
  state = await readInternationalContent(db, 'calendar');
  await changeInternationalContent(db, 'calendar', { ...draft, revision: state.revision }, 'staff');
  state = await readInternationalContent(db, 'calendar');
  await changeInternationalContent(db, 'calendar', { action: 'edit', id: 'one', title: 'Event', text: 'Details',
    start: '2026-12-13T10:00', end: null, revision: state.revision, confirmed: true }, 'staff');
  state = await readInternationalContent(db, 'calendar');
  assert.deepEqual(state.entries[0].reviewedLanguages, []);
  assert.equal(state.entries[0].translationDrafts.fr.stale, true);
  assert.equal(state.entries[0].translations.fr.title, 'Titre');
});

test('International content preview requires current authorised staff and isolated test flags', async () => {
  const env = { INTERNATIONAL_SCHOOL_API_ENABLED: 'true', INTERNATIONAL_CONTENT_REVIEW_ENABLED: 'true',
    INTERNATIONAL_CONTENT_WRITE_ENABLED: 'true', INTERNATIONAL_FIREBASE_PROJECT_ID: 'whs-international-test' };
  let user = { id: 'staff-1', is_active: true };
  let roles = { roles: [], module_roles: ['teacher'] };
  let calls = 0;
  let writes = 0;
  let conflict = false;
  const app = express();
  app.use(express.json());
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use((req, res, next) => { req.user = user; next(); });
  app.use('/international-school', createInternationalSchoolRouter({
    env, authorise: async () => roles,
    service: { content: async (kind) => { calls += 1; return {
      revision: 'a'.repeat(64), entries: [{ id: 'one', title: kind, text: 'Test', translations: {},
        translationsStale: false, translationDrafts: {}, reviewedLanguages: [] }]
    }; }, changeContent: async () => {
      if (conflict) throw Object.assign(new Error('stale'), { code: 'link-review-conflict' });
      writes += 1;
    } }
  }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const base = `http://127.0.0.1:${server.address().port}/international-school`;
  const post = (body) => fetch(`${base}/content/information`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const change = { action: 'add', title: 'Title', text: 'Text', revision: 'a'.repeat(64), confirmed: true };
  try {
    for (const role of [{ roles: [], module_roles: ['teacher'] }, { roles: [], module_roles: ['lead-teacher'] },
      { roles: ['ADMIN'], module_roles: [] }]) {
      roles = role;
      assert.equal((await fetch(`${base}/content-view`)).status, 200);
      assert.equal((await fetch(`${base}/content-view.js`)).status, 200);
      for (const kind of ['information', 'activities', 'calendar']) {
        const response = await fetch(`${base}/content/${kind}`);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        const entry = (await response.json()).entries[0];
        assert.equal(entry.title, kind);
        assert.equal(Object.hasOwn(entry, 'translationDrafts'), false);
      }
      assert.equal((await post(change)).status, 200);
    }
    assert.equal(writes, 3);
    assert.equal((await post({ ...change, confirmed: false })).status, 400);
    const translation = { action: 'translation-draft', id: 'one', language: 'fr',
      title: 'Titre', text: 'Texte', revision: 'a'.repeat(64), confirmed: true };
    assert.equal((await post(translation)).status, 503);
    env.INTERNATIONAL_CONTENT_TRANSLATION_REVIEW_ENABLED = 'true';
    assert.match(await (await fetch(`${base}/content-view`)).text(), /id="translation-tools-enabled"/);
    assert.deepEqual((await (await fetch(`${base}/content/information`)).json()).entries[0].translationDrafts, {});
    assert.equal((await post(translation)).status, 200);
    conflict = true;
    assert.equal((await post(change)).status, 409);
    conflict = false;
    assert.equal((await fetch(`${base}/content/other`)).status, 400);
    const beforeDenials = calls;
    for (const denied of [['technician'], ['student'], []]) {
      roles = { roles: [], module_roles: denied };
      assert.equal((await fetch(`${base}/content/information`)).status, 403);
      assert.equal((await fetch(`${base}/content-view`)).status, 403);
      assert.equal((await post(change)).status, 403);
      assert.equal((await post(translation)).status, 403);
    }
    roles = { roles: [], module_roles: ['teacher'] };
    user = null;
    assert.equal((await fetch(`${base}/content-view`, { redirect: 'manual' })).status, 302);
    assert.equal((await fetch(`${base}/content/information`)).status, 401);
    user = { id: 'staff-1', is_active: false };
    assert.equal((await fetch(`${base}/content/information`)).status, 401);
    user = { id: 'staff-1', is_active: true };
    env.INTERNATIONAL_CONTENT_REVIEW_ENABLED = 'false';
    assert.equal((await fetch(`${base}/content/information`)).status, 503);
    assert.equal((await fetch(`${base}/content-view`)).status, 503);
    assert.equal((await fetch(`${base}/content-view.js`)).status, 503);
    assert.equal((await post(change)).status, 503);
    env.INTERNATIONAL_CONTENT_REVIEW_ENABLED = 'true';
    env.INTERNATIONAL_CONTENT_WRITE_ENABLED = 'false';
    assert.equal((await post(change)).status, 503);
    assert.doesNotMatch(await (await fetch(`${base}/content-view`)).text(), /id="content-editor"/);
    assert.doesNotMatch(await (await fetch(`${base}/content-view`)).text(), /id="add-content"/);
    env.INTERNATIONAL_CONTENT_WRITE_ENABLED = 'true';
    env.INTERNATIONAL_FIREBASE_PROJECT_ID = 'whsinternational';
    assert.equal((await fetch(`${base}/content/information`)).status, 503);
    env.INTERNATIONAL_FIREBASE_PROJECT_ID = 'whs-international-test';
    env.INTERNATIONAL_SCHOOL_API_ENABLED = 'false';
    assert.equal((await fetch(`${base}/content/information`)).status, 503);
    assert.equal(calls, beforeDenials);
    assert.equal(writes, 4);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('International content preview renders saved translations and fallback as text', async () => {
  function element() {
    return {
      children: [], textContent: '', disabled: false,
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = items; }
    };
  }
  const form = element();
  const button = element();
  form.querySelector = () => button;
  form.addEventListener = (name, listener) => { assert.equal(name, 'submit'); form.submit = listener; };
  const nodes = {
    'content-form': form, 'content-kind': { value: 'information' },
    'content-language': { value: 'fr' }, 'content-status': element(), 'content-list': element()
  };
  let response = { ok: true, json: async () => ({ revision: 'a'.repeat(64), entries: [{
    id: 'one', title: '<script>unsafe</script>', text: 'English', translations: {}, translationsStale: false
  }, {
    id: 'two', title: 'English title', text: 'English body', translationsStale: false,
    translations: { fr: { title: 'Titre', text: 'English body', incomplete: true } }
  }] }) };
  const document = {
    getElementById: (id) => nodes[id],
    createElement: element,
    createDocumentFragment: element
  };
  const script = contentTextScript + fs.readFileSync(path.join(__dirname, '..', 'public', 'international-school-content.js'), 'utf8');
  vm.runInNewContext(script, { document, window: {}, fetch: async () => response });
  await form.submit({ preventDefault() {} });
  const articles = nodes['content-list'].children[0].children;
  assert.equal(articles[0].children[0].textContent, '<script>unsafe</script>');
  assert.match(articles[0].children[1].textContent, /English is shown/);
  assert.equal(articles[1].children[0].textContent, 'Titre');
  assert.match(articles[1].children[1].textContent, /English is shown/);
  assert.equal(nodes['content-status'].textContent, 'Loaded 2 test item(s).');
  assert.equal(nodes['content-kind'].disabled, false);
  response = { ok: false, status: 503 };
  await form.submit({ preventDefault() {} });
  assert.match(nodes['content-status'].textContent, /temporarily unavailable/);
  assert.equal(nodes['content-list'].children.length, 0);
  form.dataset = { live: 'true' };
  vm.runInNewContext(script, { document, window: {}, fetch: async () => ({ ok: true, json: async () => ({
    revision: 'a'.repeat(64), entries: []
  }) }) });
  await form.submit({ preventDefault() {} });
  assert.equal(nodes['content-status'].textContent, 'No live content is available.');
});

test('International content editor sends a confirmed change against the loaded revision', async () => {
  function element() {
    return {
      children: [], events: {}, textContent: '', value: '', disabled: false,
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = items; },
      addEventListener(name, listener) { this.events[name] = listener; },
      reportValidity() { return true; },
      reset() {}
    };
  }
  const form = element();
  const button = element();
  form.querySelector = () => button;
  const nodes = {
    'content-form': form, 'content-kind': element(), 'content-language': element(),
    'content-status': element(), 'content-list': element(), 'content-editor': element(),
    'editor-title': element(), 'event-dates': element(), 'entry-start': element(),
    'entry-end': element(), 'entry-title': element(), 'entry-text': element(), 'cancel-edit': element(),
    'add-content': element(), 'content-editor-modal': element()
  };
  nodes['content-kind'].value = 'information';
  nodes['content-language'].value = 'en';
  const requests = [];
  const fetch = async (url, options) => {
    requests.push({ url, options });
    if (options.method === 'POST') return { ok: true, json: async () => ({ changed: true }) };
    return { ok: true, json: async () => ({ entries: [], revision: 'b'.repeat(64) }) };
  };
  const document = { getElementById: (id) => nodes[id], createElement: element, createDocumentFragment: element };
  const script = contentTextScript + fs.readFileSync(path.join(__dirname, '..', 'public', 'international-school-content.js'), 'utf8');
  vm.runInNewContext(script, { document, fetch, window: { confirm: () => true } });
  await form.events.submit({ preventDefault() {} });
  assert.equal(nodes['add-content'].disabled, false);
  nodes['add-content'].events.click();
  assert.equal(nodes['content-editor-modal'].hidden, false);
  nodes['entry-title'].value = 'New title';
  nodes['entry-text'].value = 'New content';
  await nodes['content-editor'].events.submit({ preventDefault() {} });
  assert.equal(requests.length, 3);
  assert.equal(requests[1].url, '/international-school/content/information');
  assert.deepEqual(JSON.parse(requests[1].options.body), {
    action: 'add', title: 'New title', text: 'New content', revision: 'b'.repeat(64), confirmed: true
  });
  assert.equal(nodes['content-status'].textContent, 'No test content is available.');
  assert.equal(nodes['content-editor-modal'].hidden, true);
});

test('International content editing opens the editor only on request, including calendar events', async () => {
  function element() {
    return {
      children: [], events: {}, dataset: {}, textContent: '', value: '', disabled: false,
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = items; },
      addEventListener(name, listener) { this.events[name] = listener; },
      reset() {}
    };
  }
  const form = element();
  form.querySelector = () => element();
  const nodes = {
    'content-form': form, 'content-kind': element(), 'content-language': element(),
    'content-status': element(), 'content-list': element(), 'content-editor': element(),
    'editor-title': element(), 'event-dates': element(), 'entry-start': element(),
    'entry-end': element(), 'entry-title': element(), 'entry-text': element(), 'cancel-edit': element(),
    'add-content': element(), 'content-editor-modal': { ...element(), hidden: true }
  };
  nodes['content-language'].value = 'en';
  const document = { getElementById: (id) => nodes[id], createElement: element, createDocumentFragment: element };
  const fetch = async () => ({ ok: true, json: async () => ({
    revision: 'd'.repeat(64), entries: [{
      id: 'one', title: 'Title', text: 'Text', translations: {}, translationsStale: false,
      start: '2026-12-15T10:00', end: null
    }]
  }) });
  const script = contentTextScript + fs.readFileSync(path.join(__dirname, '..', 'public', 'international-school-content.js'), 'utf8');
  vm.runInNewContext(script, { document, fetch, window: {} });
  for (const kind of ['information', 'calendar']) {
    nodes['content-kind'].value = kind;
    await form.events.submit({ preventDefault() {} });
    assert.equal(nodes['content-editor-modal'].hidden, true);
    const article = nodes['content-list'].children[0].children[0];
    const actions = article.children.find((child) => child.className === 'international-content-actions');
    actions.children.find((child) => child.textContent === 'Edit').events.click();
    assert.equal(nodes['content-editor-modal'].hidden, false);
    assert.equal(nodes['entry-title'].value, 'Title');
    assert.equal(nodes['entry-text'].value, 'Text');
    if (kind === 'calendar') assert.equal(nodes['entry-start'].value, '2026-12-15T10:00');
    nodes['cancel-edit'].events.click();
    assert.equal(nodes['content-editor-modal'].hidden, true);
  }
  nodes['shared-calendar'] = element();
  let opened = false;
  const shared = { refresh() {}, clear() {}, render() {}, openNewEvent() { opened = true; } };
  vm.runInNewContext(script, { document, fetch, window: {
    createInternationalSharedCalendar: () => shared,
    formatInternationalCalendarRange: () => '15/12/2026, 10:00'
  } });
  nodes['content-kind'].value = 'calendar';
  await form.events.submit({ preventDefault() {} });
  const calendarArticle = nodes['content-list'].children[0].children[0];
  assert.equal(calendarArticle.children[0].textContent, '15/12/2026, 10:00');
  assert.equal(calendarArticle.children[1].textContent, 'Title');
  nodes['add-content'].events.click();
  assert.equal(opened, true);
  assert.equal(nodes['content-editor-modal'].hidden, true);
});

test('International translation review requires saving edited draft before approving', async () => {
  function element() {
    return {
      children: [], events: {}, textContent: '', value: '', disabled: false,
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = items; },
      addEventListener(name, listener) { this.events[name] = listener; },
      reportValidity() { return true; }, reset() {}
    };
  }
  const form = element();
  form.querySelector = () => element();
  const nodes = {
    'content-form': form, 'content-kind': element(), 'content-language': element(),
    'content-status': element(), 'content-list': element(), 'content-editor': element(),
    'editor-title': element(), 'event-dates': element(), 'entry-start': element(),
    'entry-end': element(), 'entry-title': element(), 'entry-text': element(), 'cancel-edit': element(),
    'translation-tools-enabled': element()
  };
  nodes['content-kind'].value = 'information';
  nodes['content-language'].value = 'fr';
  const requests = [];
  const fetch = async (url, options) => {
    requests.push({ url, options });
    if (options.method === 'POST') return { ok: true, json: async () => ({ changed: true }) };
    return { ok: true, json: async () => ({ revision: 'c'.repeat(64), entries: [{
      id: 'one', title: 'English title', text: 'English text', translations: {}, translationsStale: false,
      reviewedLanguages: [], translationDrafts: { fr: { title: 'Titre', text: 'Texte', stale: false } }
    }] }) };
  };
  const document = { getElementById: (id) => nodes[id], createElement: element, createDocumentFragment: element };
  const script = contentTextScript + fs.readFileSync(path.join(__dirname, '..', 'public', 'international-school-content.js'), 'utf8');
  vm.runInNewContext(script, { document, fetch, window: { confirm: () => true } });
  await form.events.submit({ preventDefault() {} });
  const children = nodes['content-list'].children[0].children[0].children;
  const draftTitle = children.find((item) => item.textContent === 'Translation draft title').children[0];
  const approve = children.find((item) => item.textContent === 'Approve saved draft');
  draftTitle.value = 'Changed locally';
  await approve.events.click();
  assert.match(nodes['content-status'].textContent, /Save your changes/);
  assert.equal(requests.length, 1);
  draftTitle.value = 'Titre';
  nodes['content-language'].value = 'de';
  await approve.events.click();
  assert.match(nodes['content-status'].textContent, /Load the selected language/);
  nodes['content-language'].value = 'fr';
  await approve.events.click();
  assert.deepEqual(JSON.parse(requests[1].options.body), {
    action: 'translation-approve', id: 'one', language: 'fr', revision: 'c'.repeat(64), confirmed: true
  });
});

test('reporting period changes reject stale state and atomically audit without creating drafts', async () => {
  let config = null;
  let version = 0;
  let failAudit = false;
  const audits = [];
  const snapshot = () => ({
    exists: config !== null, data: () => config, updateTime: config && { seconds: version, nanoseconds: 0 }
  });
  const configRef = { get: async () => snapshot() };
  const db = {
    collection(name) {
      if (name === 'system_settings') return { doc: (id) => { assert.equal(id, 'reports_config'); return configRef; } };
      assert.equal(name, 'international_reporting_period_audit');
      return { doc: () => ({ audit: true }) };
    },
    runTransaction: async (run) => {
      let nextConfig;
      let nextAudit;
      await run({
        get: async (ref) => { assert.equal(ref, configRef); return snapshot(); },
        set: (ref, value, options) => {
          assert.equal(ref, configRef);
          assert.deepEqual(options, { merge: true });
          nextConfig = { ...config, ...value };
        },
        create: (ref, value) => {
          assert.equal(ref.audit, true);
          if (failAudit) throw new Error('Synthetic audit failure');
          nextAudit = value;
        }
      });
      config = nextConfig;
      version += 1;
      audits.push(nextAudit);
    }
  };
  const first = await readReportingPeriod(db);
  assert.equal(first.period, null);
  failAudit = true;
  await assert.rejects(changeReportingPeriod(db, 'open', { month: 'March', year: '2026' }, first.revision, 'staff'), /audit failure/);
  assert.equal(config, null);
  failAudit = false;
  await changeReportingPeriod(db, 'open', { month: 'March', year: '2026' }, first.revision, 'staff');
  let state = await readReportingPeriod(db);
  assert.deepEqual(state.period, { month: 'March', year: '2026' });
  assert.equal(audits[0].actorId, 'staff');
  assert.equal(audits[0].confirmed, true);
  assert.equal(audits[0].action, 'open');
  await assert.rejects(changeReportingPeriod(db, 'close', null, first.revision, 'staff'), { code: 'link-review-conflict' });
  await assert.rejects(changeReportingPeriod(db, 'open', { month: 'April', year: '2026' }, state.revision, 'staff'), { code: 'link-review-conflict' });
  config.other = 'preserved';
  await changeReportingPeriod(db, 'close', null, state.revision, 'staff');
  state = await readReportingPeriod(db);
  assert.equal(state.period, null);
  assert.equal(config.other, 'preserved');
  assert.deepEqual({ action: audits[1].action, month: audits[1].month, year: audits[1].year },
    { action: 'close', month: 'March', year: '2026' });
  await assert.rejects(changeReportingPeriod(db, 'close', null, state.revision, 'staff'), { code: 'link-review-conflict' });
  await assert.rejects(changeReportingPeriod(db, 'open', { month: '../bad', year: '2026' }, state.revision, 'staff'), /Invalid International/);
});

test('reporting tracker projects active students and flags ambiguous reports without creating drafts', async () => {
  let open = true;
  const configRef = {};
  const studentQuery = {};
  const reportQuery = {};
  const doc = (id, data) => ({ id, exists: true, data: () => data });
  const students = [
    doc('a', { name: 'Alpha', role: 'student', isActive: true, password: 'secret' }),
    doc('b', { name: 'Beta', role: 'student', isActive: true }),
    doc('c', { name: 'Charlie', role: 'student', isActive: true }),
    doc('d', { name: 'Delta', role: 'student', isActive: true }),
    doc('e', { name: 'Echo', role: 'student', isActive: true }),
    doc('f', { name: 'Foxtrot', role: 'student', isActive: true }),
    doc('inactive', { name: 'Inactive', role: 'student', isActive: false })
  ];
  const reports = [
    doc('rep_March_2026_a', { studentId: 'a', jahr: '2026', abgegeben: true, report: 'private' }),
    doc('rep_March_2026_b', { studentId: 'b', jahr: 2026, abgegeben: false }),
    doc('other-c', { studentId: 'c', jahr: '2026', abgegeben: true }),
    doc('another-c', { studentId: 'c', jahr: '2026', abgegeben: false }),
    doc('rep_March_2026_d', { jahr: '2026', abgegeben: true }),
    doc('rep_March_2026_f', { studentId: 'other', jahr: '2026', abgegeben: true }),
    doc('old', { studentId: 'b', jahr: '2025', abgegeben: true })
  ];
  let reads = 0;
  const db = {
    collection(name) {
      if (name === 'system_settings') return { doc: () => configRef };
      return { where: (field, operator, value) => ({ select: (...fields) => {
        if (name === 'users') {
          assert.deepEqual([field, operator, value, fields], ['role', '==', 'student', ['name', 'role', 'isActive']]);
          return studentQuery;
        }
        assert.deepEqual([field, operator, value, fields], ['monat', '==', 'March', ['studentId', 'jahr', 'abgegeben']]);
        return reportQuery;
      } }) };
    },
    runTransaction: (run) => run({ get: async (ref) => {
      reads += 1;
      if (ref === configRef) return { exists: true, data: () => ({
        reports_active: open, active_month: 'March', active_year: '2026'
      }) };
      if (ref === studentQuery) return { docs: students };
      assert.equal(ref, reportQuery);
      return { docs: reports };
    } })
  };
  assert.deepEqual(await readReportingTracker(db), {
    period: { month: 'March', year: '2026' },
    students: [
      { uid: 'a', name: 'Alpha', status: 'submitted' },
      { uid: 'b', name: 'Beta', status: 'not-submitted' },
      { uid: 'c', name: 'Charlie', status: 'needs-review' },
      { uid: 'd', name: 'Delta', status: 'needs-review' },
      { uid: 'e', name: 'Echo', status: 'not-submitted' },
      { uid: 'f', name: 'Foxtrot', status: 'needs-review' }
    ]
  });
  open = false;
  reads = 0;
  assert.deepEqual(await readReportingTracker(db), { period: null, students: [] });
  assert.equal(reads, 1);
});

test('reporting tracker is limited to authorised school staff and the test project', async () => {
  const env = { INTERNATIONAL_FIREBASE_PROJECT_ID: 'whs-international-test', INTERNATIONAL_SCHOOL_API_ENABLED: 'true' };
  let roles = { roles: [], module_roles: ['teacher'] };
  const app = express();
  app.use((req, res, next) => { req.user = { id: 'staff-1', is_active: true }; next(); });
  app.use('/international-school', createInternationalSchoolRouter({
    env, authorise: async () => roles, service: { reportingTracker: async () => ({ period: null, students: [] }) }
  }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const url = `http://127.0.0.1:${server.address().port}/international-school/reporting-tracker`;
  try {
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { period: null, students: [] });
    roles = { roles: [], module_roles: ['technician'] };
    assert.equal((await fetch(url)).status, 403);
    roles = { roles: ['ADMIN'], module_roles: [] };
    env.INTERNATIONAL_FIREBASE_PROJECT_ID = 'whsinternational';
    assert.equal((await fetch(url)).status, 503);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('reporting tracker renders statuses as text and clears them when the period closes', async () => {
  const nodes = new Map();
  const element = () => ({
    children: [], textContent: '', disabled: false,
    addEventListener(name, listener) { this[name] = listener; },
    replaceChildren() { this.children = []; },
    append(...children) { this.children.push(...children.flatMap(child => child.fragment ? child.children : [child])); }
  });
  const document = {
    getElementById(id) {
      if (id === 'load-period') return null;
      if (!nodes.has(id)) nodes.set(id, element());
      return nodes.get(id);
    },
    createElement: element,
    createDocumentFragment: () => ({ ...element(), fragment: true })
  };
  let result = { period: { month: 'March', year: '2026' },
    students: [{ uid: 'a', name: '<Student>', status: 'needs-review' }] };
  const script = fs.readFileSync(path.join(__dirname, '..', 'public', 'international-school-reports.js'), 'utf8');
  vm.runInNewContext(script, { document, fetch: async () => ({ ok: true, json: async () => result }) });
  await nodes.get('load-tracker').click();
  assert.equal(nodes.get('tracker-list').children[0].children[0].textContent, '<Student>');
  assert.equal(nodes.get('tracker-list').children[0].children[1].textContent, 'Needs review');
  result = { period: null, students: [] };
  await nodes.get('load-tracker').click();
  assert.deepEqual(nodes.get('tracker-list').children, []);
  assert.match(nodes.get('tracker-status').textContent, /No test reporting period/);
});

test('staff report archive groups students and months without merging unconfirmed identities', async () => {
  const nodes = new Map();
  const classes = new Set();
  let afterPrint;
  let printed = 0;
  let titleAtPrint;
  let printError = false;
  let googleError = null;
  const element = () => ({
    children: [], textContent: '', disabled: false, value: '', hidden: false,
    addEventListener(name, listener) { this[name] = listener; },
    replaceChildren(...children) { this.children = children; },
    append(...children) { this.children.push(...children.flatMap((child) => child.fragment ? child.children : [child])); }
  });
  const document = {
    title: 'Monthly Reports | International Student App',
    body: { classList: { add: value => classes.add(value), remove: value => classes.delete(value) } },
    getElementById(id) {
      if (id === 'load-period') return null;
      if (!nodes.has(id)) nodes.set(id, element());
      if (id === 'load-reports') nodes.get(id).dataset = { live: 'true' };
      return nodes.get(id);
    },
    createElement: tag => ({ ...element(), tagName: tag, open: false }),
    createDocumentFragment: () => ({ ...element(), fragment: true })
  };
  const window = {
    addEventListener(name, callback) { if (name === 'afterprint') afterPrint = callback; },
    removeEventListener(name, callback) { if (name === 'afterprint' && afterPrint === callback) afterPrint = undefined; },
    print() {
      assert.equal(classes.has('printing-monthly-report'), true);
      titleAtPrint = document.title;
      if (printError) throw new Error('Print failed');
      printed++;
    }
  };
  document.getElementById('monthly-print-logo').decode = async () => {};
  const script = contentTextScript + fs.readFileSync(path.join(__dirname, '..', 'public', 'international-school-reports.js'), 'utf8');
  class FixedDate extends Date {
    constructor(...args) { super(...(args.length ? args : ['2026-12-31T11:30:00Z'])); }
  }
  vm.runInNewContext(script, {
    document, window, Date: FixedDate, fetch: async () => ({ ok: true, json: async () => ({
      googleError,
      reports: [
        { studentId: 'student-a', studentName: '<Student>', month: 'March', year: '2026',
          report: '<Draft>', submitted: false, versions: [{ revision: 1, report: '<Earlier draft>', savedAt: '2026-01-01' }] },
        { studentId: 'student-a', studentName: '<Student>', month: 'march', year: 2026,
          report: 'Submitted', submitted: true },
        { studentId: 'student-a', studentName: '<Student>', month: 'March', year: '2026',
          report: 'Matched Google response', source: 'google', submitted: true },
        { studentId: 'student-a', studentName: '<Student>', month: 'January', year: '2025',
          report: 'Older', submitted: true },
        { studentId: 'student-a', studentName: '<Student>', report: 'No period', submitted: true },
        { studentId: 'student-b', studentName: '<Student>', month: 'March', year: '2026',
          report: 'Different student', submitted: true },
        { studentName: 'STUDENT@example.test', source: 'google', month: 'March', year: '2026',
          report: 'Google response', submitted: true },
        { studentName: 'student@example.test', source: 'google', month: 'March', year: '2026',
          report: 'Another Google response', submitted: true },
        { studentName: '<Student>', report: 'Unassigned one', submitted: true },
        { studentName: '<Student>', report: 'Unassigned two', submitted: true }
      ]
    }) })
  });
  await nodes.get('load-reports').click();
  const groups = nodes.get('reports-list').children;
  const monthFilter = nodes.get('archive-month');
  const yearFilter = nodes.get('archive-year');
  assert.equal(yearFilter.value, '2027');
  assert.deepEqual(yearFilter.children.map(option => option.value), ['', '2027', '2026', '2025']);
  assert.equal(groups.filter(group => !group.hidden).length, 0);
  assert.match(nodes.get('archive-filter-status').textContent, /No reports match/);
  yearFilter.value = '';
  yearFilter.change();
  assert.equal(groups.length, 5);
  const sameNamedStudents = groups.filter(group => group.children[0].children[0].textContent === '<Student>');
  assert.equal(sameNamedStudents.length, 2);
  const student = sameNamedStudents.find(group => group.children.length === 4);
  assert.equal(student.tagName, 'details');
  assert.equal(student.open, false);
  assert.equal(student.children[0].children[0].textContent, '<Student>');
  assert.equal(student.children[0].children.length, 1);
  assert.equal(student.children[1].children[0].children[0].textContent, 'March 2026');
  assert.equal(student.children[1].children[0].children[1].textContent, '3 records');
  assert.equal(student.children[2].children[0].children[0].textContent, 'January 2025');
  assert.equal(student.children[3].children[0].children[0].textContent, 'Period not recorded');
  const report = student.children[1].children[1];
  assert.equal(report.children[2].textContent, '<Draft>');
  assert.equal(report.children[3].children[1].textContent, '<Earlier draft>');
  assert.equal(report.children[1].textContent, 'March 2026 | Draft');
  assert.equal(student.children[1].children[3].children[2].textContent, 'Matched Google response');
  const google = groups.find(group => group.children[0].children[0].textContent === 'STUDENT@example.test');
  assert.equal(google.children[1].children[0].children[1].textContent, '2 records');
  assert.equal(groups.filter(group => group.children[0].children[0].textContent === '<Student> (identity not confirmed)' &&
    group.children[0].children.length === 1).length, 2);
  assert.equal(nodes.get('reports-status').textContent, 'Loaded 10 report(s).');
  monthFilter.value = 'March';
  yearFilter.value = '2026';
  monthFilter.change();
  assert.equal(student.hidden, false);
  assert.equal(student.children[1].hidden, false);
  assert.equal(student.children[2].hidden, true);
  assert.equal(student.children[3].hidden, true);
  assert.equal(google.hidden, false);
  assert.equal(groups.filter(group => !group.hidden).length, 3);
  assert.equal(nodes.get('archive-filter-status').textContent, '6 report(s) shown.');
  assert.equal(nodes.get('archive-print').disabled, false);
  await nodes.get('archive-print').click();
  assert.equal(printed, 1);
  assert.equal(titleAtPrint, 'March 2026 - Monthly reports');
  assert.equal(document.title, titleAtPrint);
  assert.equal(nodes.get('monthly-print-title').textContent, 'March 2026 - Monthly reports');
  const text = node => [node.textContent, ...(node.children || []).map(text)].filter(Boolean).join(' ');
  const printText = text(nodes.get('monthly-print-content'));
  assert.match(printText, /not a complete student roll/);
  assert.match(printText, /Submission overview/);
  assert.match(printText, /Unmatched Google response \| Submitted/);
  assert.match(printText, /STUDENT@example.test \(unmatched Google response\)/);
  assert.match(printText, /Previous report system \| Draft/);
  assert.match(printText, /<Draft>/);
  assert.doesNotMatch(printText, /Earlier draft|Older|No period/);
  afterPrint();
  assert.equal(document.title, 'Monthly Reports | International Student App');
  assert.equal(afterPrint, undefined);
  assert.equal(classes.has('printing-monthly-report'), false);
  assert.equal(nodes.get('monthly-print-content').children.length, 0);
  monthFilter.value = 'January';
  yearFilter.value = '2025';
  monthFilter.change();
  await nodes.get('archive-print').click();
  assert.equal(titleAtPrint, 'January 2025 - Monthly reports');
  afterPrint();
  assert.equal(document.title, 'Monthly Reports | International Student App');
  monthFilter.value = 'March';
  yearFilter.value = '2026';
  monthFilter.change();
  printError = true;
  await nodes.get('archive-print').click();
  assert.equal(document.title, 'Monthly Reports | International Student App');
  assert.equal(afterPrint, undefined);
  assert.match(nodes.get('archive-print-status').textContent, /could not be prepared/);
  printError = false;
  nodes.get('monthly-print-logo').decode = async () => { throw new Error('Logo unavailable'); };
  await nodes.get('archive-print').click();
  assert.equal(printed, 2);
  assert.equal(document.title, 'Monthly Reports | International Student App');
  assert.match(nodes.get('archive-print-status').textContent, /could not be prepared/);
  let finishLogo;
  nodes.get('monthly-print-logo').decode = () => new Promise(resolve => { finishLogo = resolve; });
  const pendingPrint = nodes.get('archive-print').click();
  yearFilter.value = '2025';
  yearFilter.change();
  finishLogo();
  await pendingPrint;
  assert.equal(printed, 2);
  assert.match(nodes.get('archive-print-status').textContent, /period changed/);
  yearFilter.value = '2025';
  yearFilter.change();
  assert.equal(groups.filter(group => !group.hidden).length, 0);
  assert.match(nodes.get('archive-filter-status').textContent, /No reports match/);
  monthFilter.value = '';
  monthFilter.change();
  assert.equal(groups.filter(group => !group.hidden).length, 1);
  assert.equal(student.children[2].hidden, false);
  assert.equal(nodes.get('archive-filter-status').textContent, '1 report(s) shown.');
  nodes.get('archive-clear-filters').click();
  assert.equal(groups.filter(group => !group.hidden).length, 5);
  assert.equal(student.children[3].hidden, false);
  assert.equal(nodes.get('archive-filter-status').textContent, '');
  assert.equal(nodes.get('archive-print').disabled, true);
  await nodes.get('load-reports').click();
  assert.equal(yearFilter.value, '');
  yearFilter.value = '2025';
  yearFilter.change();
  await nodes.get('load-reports').click();
  assert.equal(yearFilter.value, '2025');
  monthFilter.value = 'March';
  yearFilter.value = '2026';
  googleError = 'Google reports unavailable.';
  await nodes.get('load-reports').click();
  assert.equal(nodes.get('archive-print').disabled, true);
  assert.match(nodes.get('archive-print-status').textContent, /unavailable/);
  assert.match(nodes.get('reports-status').textContent, /Google reports unavailable/);
});

test('archive defaults to the New Zealand year and preserves an explicitly cleared year', async () => {
  const nodes = new Map();
  const element = () => ({
    dataset: {}, children: [], textContent: '', value: '', hidden: false,
    addEventListener(name, callback) { this[name] = callback; },
    replaceChildren(...children) { this.children = children; },
    append(...children) { this.children.push(...children.flatMap(child => child.fragment ? child.children : [child])); }
  });
  const document = {
    getElementById(id) {
      if (id === 'load-period') return null;
      if (!nodes.has(id)) nodes.set(id, element());
      return nodes.get(id);
    },
    createElement: element,
    createDocumentFragment: () => ({ ...element(), fragment: true })
  };
  class FixedDate extends Date {
    constructor(...args) { super(...(args.length ? args : ['2025-12-31T11:30:00Z'])); }
  }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'international-school-reports.js'), 'utf8'), {
    document, Date: FixedDate,
    window: { renderInternationalContentText(node, text) { node.textContent = text; } },
    fetch: async () => ({ ok: true, json: async () => ({ reports: [
      { studentId: 'student', studentName: 'Student', month: 'September', year: '2026', submitted: true, report: 'Report' }
    ] }) })
  });
  assert.equal(nodes.get('archive-year').value, '2026');
  await nodes.get('load-reports').click();
  assert.equal(nodes.get('archive-year').value, '2026');
  nodes.get('archive-month').value = 'September';
  nodes.get('archive-month').change();
  assert.equal(nodes.get('archive-print').disabled, false);
  nodes.get('archive-clear-filters').click();
  assert.equal(nodes.get('archive-year').value, '');
  await nodes.get('load-reports').click();
  assert.equal(nodes.get('archive-year').value, '');
});

test('student drafts restore saved answers and display separate historical versions', async () => {
  const nodes = new Map();
  const element = () => ({
    dataset: {}, children: [], value: '', hidden: false, disabled: false,
    addEventListener(name, callback) { this[name] = callback; },
    replaceChildren() { this.children = []; },
    append(...children) { this.children.push(...children); },
    reset() {}
  });
  const document = {
    getElementById(id) {
      if (id === 'audience-content') return null;
      if (!nodes.has(id)) nodes.set(id, element());
      if (id === 'student-reports') nodes.get(id).dataset.live = 'true';
      return nodes.get(id);
    },
    createElement: tag => ({ ...element(), tagName: tag, open: false })
  };
  const values = { hostFamily: 'Good', hostSiblings: '', happiness: '', school: 'Saved answer',
    activities: '', friends: '', concerns: '' };
  let drafts = [
    { month: 'March', year: '2026', report: 'Saved draft', revision: 2, fields: values,
      versions: [{ revision: 1, report: 'Earlier draft', savedAt: '2026-01-01' }] },
    { month: 'March', year: '2026', report: 'Historical', revision: null, versions: [] }
  ];
  let reports = [
    { month: 'March', year: '2026', report: 'First submission', source: 'test', timestamp: 100 },
    { month: 'march', year: 2026, report: 'Second submission', source: 'google', timestamp: 200 },
    { month: 'March', year: '2026', report: 'Submission without timestamp', timestamp: null },
    { month: 'April', year: '2026', report: 'Newer submission' },
    { month: null, year: null, report: 'Undated submission' }
  ];
  const requests = [];
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'international-student-reports.js'), 'utf8'), {
    document, window: { renderInternationalContentText: (node, text) => { node.textContent = text; } },
    fetch: async url => {
      requests.push(url);
      return { ok: true, json: async () => url.endsWith('/drafts') ? { drafts } :
        { period: { month: 'March', year: '2026' }, submitted: false, reports,
        submissionEnabled: true, draftsEnabled: true } };
    }
  });
  await nodes.get('load-reports').click();
  assert.deepEqual(requests, ['/international-student/reports', '/international-student/drafts']);
  assert.equal(nodes.get('school').value, 'Saved answer');
  const groups = nodes.get('reports-list').children;
  assert.equal(groups.length, 3);
  assert.equal(groups[1].tagName, 'details');
  assert.equal(groups[1].open, false);
  assert.equal(groups[0].children[0].children[0].textContent, 'April 2026');
  assert.equal(groups[1].children[0].children[0].textContent, 'March 2026');
  assert.equal(groups[1].children[0].children[1].textContent, '2 submitted | 2 drafts | 1 test report');
  assert.equal(groups[1].children[1].children[1].textContent, 'Second submission');
  assert.equal(groups[1].children[2].children[1].textContent, 'First submission');
  assert.equal(groups[1].children[3].children[1].textContent, 'Submission without timestamp');
  assert.equal(groups[1].children[4].children[2].children[1].textContent, 'Earlier draft');
  assert.match(groups[1].children[5].children[0].textContent, /read-only/);
  assert.equal(groups[2].children[0].children[0].textContent, 'Period not recorded');
  assert.equal(nodes.get('save-draft').hidden, false);
  reports = [];
  await nodes.get('load-reports').click();
  assert.equal(nodes.get('reports-list').children[0].children[0].children[1].textContent, '2 drafts');
  drafts = [];
  await nodes.get('load-reports').click();
  assert.equal(nodes.get('reports-list').textContent, 'No reports or drafts yet.');
});

test('International report and student pages load their authorised data on opening', async () => {
  for (const [file, expected] of [
    ['international-school-reports.js', ['/international-school/reporting-period', '/international-school/reporting-tracker', '/international-school/reports']],
    ['international-student-reports.js', ['/international-student/reports']],
    ['international-school-students.js', ['/international-school/students']]
  ]) {
    const nodes = new Map();
    const element = () => ({
      dataset: {}, children: [], value: '', hidden: false,
      addEventListener(name, callback) { this[name] = callback; },
      reset() {},
      replaceChildren() { this.children = []; },
      append(...children) { this.children.push(...children); }
    });
    const document = {
      getElementById(id) {
        if (id === 'audience-content') return null;
        if (!nodes.has(id)) nodes.set(id, element());
        const node = nodes.get(id);
        if (['load-period', 'load-tracker', 'load-reports', 'load-students'].includes(id)) node.dataset.autoLoad = 'true';
        return node;
      },
      createElement: element,
      createDocumentFragment: element
    };
    const requests = [];
    vm.runInNewContext(contentTextScript + fs.readFileSync(path.join(__dirname, '..', 'public', file), 'utf8'), {
      document, window: {},
      fetch: async (url) => {
        requests.push(url);
        return { ok: true, json: async () => ({
          revision: 'a'.repeat(64), period: null, students: [], reports: [],
          submitted: false, submissionEnabled: false
        }) };
      }
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(requests.sort(), expected.sort(), file);
  }
});

test('reporting period routes require authorised staff, confirmation and test-only flags', async () => {
  const env = { INTERNATIONAL_FIREBASE_PROJECT_ID: 'whs-international-test',
    INTERNATIONAL_SCHOOL_API_ENABLED: 'true', INTERNATIONAL_REPORTING_PERIOD_MANAGEMENT_ENABLED: 'true' };
  let roles = { roles: [], module_roles: ['teacher'] };
  let changed;
  let conflict = false;
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = { id: 'staff-1', is_active: true }; next(); });
  app.use('/international-school', createInternationalSchoolRouter({
    env, authorise: async () => roles,
    service: {
      reportingPeriod: async () => ({ period: null, revision: 'a'.repeat(64) }),
      changeReportingPeriod: async (...args) => {
        if (conflict) throw Object.assign(new Error('stale'), { code: 'link-review-conflict' });
        changed = args;
      }
    }
  }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const url = `http://127.0.0.1:${server.address().port}/international-school/reporting-period`;
  const body = { action: 'open', period: { month: 'March', year: '2026' }, revision: 'a'.repeat(64), confirmed: true };
  const post = (value) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
  try {
    for (const role of [{ roles: [], module_roles: ['teacher'] }, { roles: [], module_roles: ['lead-teacher'] }, { roles: ['ADMIN'], module_roles: [] }]) {
      roles = role;
      assert.equal((await fetch(url)).status, 200);
      assert.equal((await post(body)).status, 200);
    }
    assert.deepEqual(changed, ['open', body.period, body.revision, 'staff-1']);
    assert.equal((await post({ ...body, confirmed: false })).status, 400);
    assert.equal((await post({ ...body, period: { month: '../bad', year: '2026' } })).status, 400);
    conflict = true;
    assert.equal((await post(body)).status, 409);
    conflict = false;
    roles = { roles: [], module_roles: ['technician'] };
    assert.equal((await fetch(url)).status, 403);
    assert.equal((await post(body)).status, 403);
    roles = { roles: [], module_roles: ['teacher'] };
    env.INTERNATIONAL_REPORTING_PERIOD_MANAGEMENT_ENABLED = 'false';
    assert.equal((await fetch(url)).status, 503);
    assert.equal((await post(body)).status, 503);
    env.INTERNATIONAL_REPORTING_PERIOD_MANAGEMENT_ENABLED = 'true';
    env.INTERNATIONAL_FIREBASE_PROJECT_ID = 'live-project';
    assert.equal((await post(body)).status, 503);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('student report transactions enforce both indexes, active identity and reporting window', async () => {
  const core = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const records = new Map([
    [`international_student_links_by_core/${core}`, { studentUid: 'student-a', active: true }],
    ['international_student_links_by_student/student-a', { coreUserId: core, active: true }],
    ['users/student-a', { name: 'Test Student', role: 'student', isActive: true }],
    ['system_settings/reports_config', { reports_active: true, active_month: 'March', active_year: '2026' }],
    ['reports/rep_March_2026_student-a', { studentId: 'student-a', monat: 'March', jahr: '2026', abgegeben: false }],
    ['reports/old-a', { studentId: 'student-a', report: 'My history', abgegeben: true }],
    ['reports/draft-a', { studentId: 'student-a', report: 'Draft', abgegeben: false }],
    ['reports/old-b', { studentId: 'student-b', report: 'Other student', abgegeben: true }]
  ]);
  const snapshot = (key) => ({ id: key.split('/')[1], exists: records.has(key), data: () => records.get(key) });
  const db = {
    collection: (collection) => ({
      doc: (id) => ({ key: `${collection}/${id}` }),
      where: (field, op, value) => ({ collection, field, op, value })
    }),
    runTransaction: async (run) => {
      const writes = [];
      const result = await run({
        get: async (ref) => ref.key ? snapshot(ref.key) : {
          docs: [...records.keys()].filter((key) => key.startsWith(`${ref.collection}/`) &&
            records.get(key)[ref.field] === ref.value).map(snapshot)
        },
        set: (ref, value) => writes.push([ref.key, value])
      });
      for (const [key, value] of writes) records.set(key, { ...records.get(key), ...value });
      return result;
    }
  };
  const period = { month: 'March', year: '2026' };
  let state = await readOwnStudentReports(db, core);
  assert.deepEqual(state.period, period);
  assert.equal(state.submitted, false);
  assert.deepEqual(state.reports.map((report) => report.report), ['My history']);
  await assert.rejects(submitOwnStudentReport(db, core, { month: 'April', year: '2026' }, 'Text'), { code: 'link-review-conflict' });
  for (const submitted of [true, false]) {
    records.set('reports/historical-march', { studentId: 'student-a', monat: 'March', jahr: 2026, abgegeben: submitted });
    await assert.rejects(submitOwnStudentReport(db, core, period, 'Duplicate'), { code: 'link-review-conflict' });
    assert.equal(records.get('reports/rep_March_2026_student-a').abgegeben, false);
  }
  const placeholder = records.get('reports/rep_March_2026_student-a');
  records.delete('reports/rep_March_2026_student-a');
  await assert.rejects(submitOwnStudentReport(db, core, period, 'Duplicate'), { code: 'link-review-conflict' });
  assert.equal(records.has('reports/rep_March_2026_student-a'), false);
  records.set('reports/rep_March_2026_student-a', placeholder);
  records.delete('reports/historical-march');
  records.set('reports/historical-other-period', { studentId: 'student-a', monat: 'March', jahr: '2025', abgegeben: true });
  assert.deepEqual(await submitOwnStudentReport(db, core, period, 'New report'), { submitted: true });
  records.delete('reports/historical-other-period');
  state = await readOwnStudentReports(db, core);
  assert.equal(state.submitted, true);
  assert.deepEqual(state.reports.map((report) => report.report), ['New report', 'My history']);
  await assert.rejects(submitOwnStudentReport(db, core, period, 'Overwrite'), { code: 'link-review-conflict' });
  assert.equal(records.get('reports/rep_March_2026_student-a').report, 'New report');
  records.set('international_student_links_by_student/student-a', { coreUserId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', active: true });
  assert.equal(await readOwnStudentReports(db, core), null);
  assert.equal(await submitOwnStudentReport(db, core, period, 'Text'), null);
  records.set('international_student_links_by_student/student-a', { coreUserId: core, active: true });
  records.get(`international_student_links_by_core/${core}`).active = false;
  assert.equal(await readOwnStudentReports(db, core), null);
  assert.equal(await submitOwnStudentReport(db, core, period, 'Text'), null);
  records.get(`international_student_links_by_core/${core}`).active = true;
  records.get('international_student_links_by_student/student-a').active = false;
  assert.equal(await readOwnStudentReports(db, core), null);
  records.get('international_student_links_by_student/student-a').active = true;
  records.get('users/student-a').isActive = false;
  assert.equal(await readOwnStudentReports(db, core), null);
  records.get('users/student-a').isActive = true;
  records.get('system_settings/reports_config').reports_active = false;
  assert.equal((await readOwnStudentReports(db, core)).period, null);
  await assert.rejects(submitOwnStudentReport(db, core, period, 'Text'), { code: 'link-review-conflict' });
  records.get('system_settings/reports_config').reports_active = true;
  records.get('system_settings/reports_config').active_month = '../invalid';
  await assert.rejects(readOwnStudentReports(db, core), /Invalid International reporting configuration/);
  records.get('system_settings/reports_config').active_month = 'March';
  records.set('reports/rep_March_2026_student-a', { studentId: 'student-b', monat: 'March', jahr: '2026', abgegeben: false });
  await assert.rejects(submitOwnStudentReport(db, core, period, 'Text'), { code: 'link-review-conflict' });
  assert.equal(records.get('reports/rep_March_2026_student-a').studentId, 'student-b');
});

test('student report routes require current Core student eligibility and separate test-only flags', async () => {
  const env = {
    INTERNATIONAL_FIREBASE_PROJECT_ID: 'whs-international-test',
    INTERNATIONAL_SCHOOL_API_ENABLED: 'true', INTERNATIONAL_STUDENT_REPORTS_ENABLED: 'true',
    INTERNATIONAL_STUDENT_REPORT_WRITE_ENABLED: 'true'
  };
  const core = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  let user = { id: core, is_active: true };
  let eligible = true;
  let linked = true;
  let submitted;
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.json());
  app.use((req, res, next) => { req.user = user; next(); });
  app.use('/international-student', createInternationalStudentRouter({
    env, dbQuery: async (sql, params) => {
      assert.match(sql, /r.name='Student'/);
      assert.deepEqual(params, [core]);
      return { rows: eligible ? [{ id: core }] : [] };
    },
    service: {
      studentReports: async (id) => { assert.equal(id, core); return linked ? { period: null, submitted: false, reports: [] } : null; },
      submitStudentReport: async (id, period, report) => {
        assert.equal(id, core); submitted = { period, report }; return linked ? { submitted: true } : null;
      }
    }
  }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const url = `http://127.0.0.1:${server.address().port}/international-student/reports`;
  const body = { month: 'March', year: '2026', hostFamily: 'Good', hostSiblings: "Don't have host siblings",
    happiness: 'Happy', school: 'School', activities: 'Activities', friends: 'Friends', concerns: 'None', studentId: 'other' };
  const post = (value) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
  try {
    const root = url.replace(/\/reports$/, '');
    const page = await fetch(`${root}/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Test project only/);
    assert.equal((await fetch(`${root}/reports.js`)).status, 200);
    assert.equal((await fetch(url)).status, 200);
    assert.equal((await post(body)).status, 200);
    assert.deepEqual(submitted.period, { month: 'March', year: '2026' });
    assert.match(submitted.report, /\*\*School work:\*\*\nSchool/);
    assert.doesNotMatch(submitted.report, /other/);
    assert.equal((await post({ ...body, concerns: ' ' })).status, 400);
    assert.equal((await post({ ...body, school: 'x'.repeat(4001) })).status, 400);
    linked = false;
    assert.equal((await fetch(url)).status, 403);
    assert.equal((await post(body)).status, 403);
    linked = true;
    eligible = false;
    assert.equal((await fetch(url)).status, 403);
    assert.equal((await post(body)).status, 403);
    assert.equal((await fetch(`${root}/`)).status, 403);
    eligible = true;
    user = null;
    assert.equal((await fetch(url)).status, 401);
    user = { id: core, is_active: true };
    env.INTERNATIONAL_STUDENT_REPORT_WRITE_ENABLED = 'false';
    assert.equal((await post(body)).status, 503);
    assert.equal((await fetch(url)).status, 200);
    for (const field of ['INTERNATIONAL_STUDENT_REPORTS_ENABLED', 'INTERNATIONAL_SCHOOL_API_ENABLED', 'INTERNATIONAL_FIREBASE_PROJECT_ID']) {
      const original = env[field];
      env[field] = 'invalid';
      assert.equal((await fetch(url)).status, 503);
      assert.equal((await fetch(`${root}/reports.js`)).status, 503);
      env[field] = original;
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('student drafts require cutover, a verified student, same-origin writes and a current revision', async () => {
  const core = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const env = {
    APP_BASE_URL: 'https://school.example',
    INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED: 'true', INTERNATIONAL_STUDENT_REPORTS_LIVE_ENABLED: 'true',
    INTERNATIONAL_STUDENT_REPORT_WRITE_LIVE_ENABLED: 'true',
    INTERNATIONAL_POSTGRES_REPORTS_ENABLED: 'true', INTERNATIONAL_POSTGRES_CONTENT_ENABLED: 'true'
  };
  let allowed = true, conflict = false;
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = { id: core, is_active: true }; next(); });
  app.use('/student', createInternationalStudentRouter({
    env, dbQuery: async () => ({ rows: [{ id: core }] }), studentEligibility: async () => allowed,
    service: {
      studentDrafts: async () => [],
      saveStudentDraft: async (id, period, fields, revision) => {
        assert.equal(id, core);
        assert.equal(revision, 0);
        if (conflict) throw Object.assign(new Error('stale'), { code: 'link-review-conflict' });
        return { saved: true, revision: 1 };
      }
    }
  }));
  const server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  const url = `http://127.0.0.1:${server.address().port}/student/drafts`;
  const body = { period: { month: 'March', year: '2026' }, revision: 0,
    fields: { hostFamily: '', hostSiblings: '', happiness: '', school: '', activities: '', friends: '', concerns: '' } };
  const post = (value, origin = 'https://school.example') => fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(value)
  });
  try {
    assert.deepEqual(await (await fetch(url)).json(), { drafts: [] });
    assert.equal((await post(body)).status, 200);
    assert.equal((await post(body, 'https://other.example')).status, 403);
    assert.equal((await post({ ...body, fields: { ...body.fields, school: 'x'.repeat(4001) } })).status, 400);
    conflict = true;
    assert.equal((await post(body)).status, 409);
    allowed = false;
    assert.equal((await fetch(url)).status, 403);
    allowed = true;
    env.INTERNATIONAL_POSTGRES_REPORTS_ENABLED = 'false';
    assert.equal((await fetch(url)).status, 503);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('only the configured active admin with an enabled test record may use the test student route', async () => {
  const core = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const env = {
    INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED: 'true', INTERNATIONAL_STUDENT_REPORTS_LIVE_ENABLED: 'true',
    INTERNATIONAL_STUDENT_REPORT_WRITE_LIVE_ENABLED: 'true', INTERNATIONAL_TEST_STUDENT_ENABLED: 'true',
    INTERNATIONAL_TEST_STUDENT_CORE_ID: core
  };
  let user = { id: core, is_active: true, roles: ['ADMIN'] };
  let admin = true, studentRole = false, marked = true, writes = 0;
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = user; next(); });
  app.use('/student', createInternationalStudentRouter({
    env,
    dbQuery: async sql => ({ rows: (sql.includes("r.name='ADMIN'") ? admin : studentRole) ? [{ id: core }] : [] }),
    service: {
      isTestStudent: async id => id === core && marked,
      studentReports: async () => ({ period: null, submitted: false, reports: [] }),
      submitStudentReport: async () => { writes++; return { submitted: true }; }
    }
  }));
  const server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  const url = `http://127.0.0.1:${server.address().port}/student/reports`;
  const body = { month: 'March', year: '2026', hostFamily: 'Good', hostSiblings: 'Good',
    happiness: 'Happy', school: 'School', activities: 'Activities', friends: 'Friends', concerns: 'None' };
  try {
    assert.equal((await fetch(url)).status, 200);
    assert.equal((await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body) })).status, 200);
    assert.equal(writes, 1);
    marked = false;
    assert.equal((await fetch(url)).status, 403);
    marked = true;
    admin = false;
    studentRole = true;
    assert.equal((await fetch(url)).status, 403);
    admin = true;
    user = { ...user, roles: [] };
    assert.equal((await fetch(url)).status, 403);
    user = { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', is_active: true, roles: ['ADMIN'] };
    studentRole = false;
    assert.equal((await fetch(url)).status, 403);
    user = { id: core, is_active: false, roles: ['ADMIN'] };
    assert.equal((await fetch(url)).status, 401);
    user = { id: core, is_active: true, roles: ['ADMIN'] };
    env.INTERNATIONAL_TEST_STUDENT_ENABLED = 'false';
    assert.equal((await fetch(url)).status, 403);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('live student reports require separate live flags, current student eligibility and a link', async () => {
  const env = {
    INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED: 'true',
    INTERNATIONAL_STUDENT_REPORTS_LIVE_ENABLED: 'true',
    INTERNATIONAL_STUDENT_REPORT_WRITE_ENABLED: 'true',
    INTERNATIONAL_AUDIENCE_CONTENT_ENABLED: 'true'
  };
  const core = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  let user = { id: core, is_active: true };
  let eligible = true;
  let linked = true;
  let writes = 0;
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.json());
  app.use((req, res, next) => { req.user = user; next(); });
  app.use('/international-student', createInternationalStudentRouter({
    env, dbQuery: async () => ({ rows: eligible ? [{ id: core }] : [] }),
    service: {
      studentReports: async (id) => {
        assert.equal(id, core);
        return linked ? { period: null, submitted: false, reports: [] } : null;
      },
      submitStudentReport: async () => { writes++; return linked ? { submitted: true } : null; }
    }
  }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const root = `http://127.0.0.1:${server.address().port}/international-student`;
  const body = { month: 'March', year: '2026', hostFamily: 'Good', hostSiblings: 'Good',
    happiness: 'Happy', school: 'School', activities: 'Activities', friends: 'Friends', concerns: 'None' };
  const post = () => fetch(`${root}/reports`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  try {
    const page = await fetch(`${root}/`);
    const html = await page.text();
    assert.equal(page.status, 200);
    assert.doesNotMatch(html, /Test project only|test reports|id="audience-content"/);
    assert.equal((await (await fetch(`${root}/reports`)).json()).submissionEnabled, false);
    assert.equal((await post()).status, 503);
    assert.equal((await fetch(`${root}/content.js`)).status, 503);
    assert.equal((await fetch(`${root}/content/information?language=en`)).status, 503);
    assert.equal((await fetch(`${root}/map`)).status, 503);
    env.INTERNATIONAL_STUDENT_REPORT_WRITE_LIVE_ENABLED = 'true';
    assert.equal((await post()).status, 200);
    assert.equal(writes, 1);
    linked = false;
    assert.equal((await fetch(`${root}/reports`)).status, 403);
    assert.equal((await post()).status, 403);
    eligible = false;
    assert.equal((await fetch(`${root}/reports`)).status, 403);
    user = null;
    assert.equal((await fetch(`${root}/reports`)).status, 401);
    user = { id: core, is_active: true };
    for (const flag of ['INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED', 'INTERNATIONAL_STUDENT_REPORTS_LIVE_ENABLED']) {
      env[flag] = 'false';
      assert.equal((await fetch(`${root}/reports`)).status, 503);
      env[flag] = 'true';
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('parent test sign-in requires both flags, the test project and the pinned test key', async () => {
  const key = 'synthetic-test-key';
  const webKeyHash = crypto.createHash('sha256').update(key).digest('hex');
  const env = {
    INTERNATIONAL_PARENT_API_ENABLED: 'true',
    INTERNATIONAL_PARENT_WEB_ENABLED: 'true',
    INTERNATIONAL_FIREBASE_PROJECT_ID: 'whs-international-test',
    INTERNATIONAL_FIREBASE_TEST_WEB_API_KEY: key
  };
  await withRouter({ env, service: {}, webKeyHash }, async (url) => {
    const root = url.replace(/\/reports$/, '');
    const page = await fetch(`${root}/signin`);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.match(page.headers.get('content-security-policy'), /form-action 'none'/);
    assert.match(await page.text(), /Test project only/);
    assert.deepEqual(await (await fetch(`${root}/web-config`)).json(), {
      apiKey: key, authDomain: 'whs-international-test.firebaseapp.com', projectId: 'whs-international-test'
    });
    for (const asset of ['signin.js', 'signin.css']) assert.equal((await fetch(`${root}/${asset}`)).status, 200);
    for (const [field, invalid] of [
      ['INTERNATIONAL_PARENT_API_ENABLED', 'false'],
      ['INTERNATIONAL_PARENT_WEB_ENABLED', 'false'],
      ['INTERNATIONAL_FIREBASE_PROJECT_ID', 'whsinternational'],
      ['INTERNATIONAL_FIREBASE_TEST_WEB_API_KEY', 'different-key']
    ]) {
      const original = env[field];
      env[field] = invalid;
      for (const route of ['signin', 'signin.js', 'signin.css', 'web-config']) {
        assert.equal((await fetch(`${root}/${route}`)).status, 503, `${field} ${route}`);
      }
      env[field] = original;
    }
  });
  await withRouter({ env, service: {} }, async (url) => {
    assert.equal((await fetch(url.replace(/\/reports$/, '/signin'))).status, 503);
  });
});

test('live parent sign-in and reports require separate live flags, pinned configuration and linked verified parents', async () => {
  const key = 'synthetic-live-key';
  const env = {
    INTERNATIONAL_PARENT_API_ENABLED: 'true', INTERNATIONAL_PARENT_WEB_ENABLED: 'true',
    INTERNATIONAL_FIREBASE_PROJECT_ID: 'whs-international-test',
    INTERNATIONAL_PARENT_WEB_LIVE_ENABLED: 'true', INTERNATIONAL_FIREBASE_LIVE_WEB_API_KEY: key
  };
  let tokenUser = parent;
  let linked = true;
  const service = {
    verifyToken: async () => tokenUser,
    reports: async () => linked ? [{ report: 'Submitted' }] : null
  };
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use('/international-parent', createInternationalParentRouter({
    env, live: true, service, webKeyHash: crypto.createHash('sha256').update(key).digest('hex')
  }));
  app.use((req, res) => res.status(418).end());
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const root = `http://127.0.0.1:${server.address().port}/international-parent`;
  try {
    assert.equal((await fetch(`${root}/signin`)).status, 418);
    env.INTERNATIONAL_PARENT_API_LIVE_ENABLED = 'true';
    assert.equal((await fetch(`${root}/signin`)).status, 503);
    assert.equal((await get(`${root}/reports`, 'token')).status, 503);
    env.INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED = 'true';
    const page = await fetch(`${root}/signin`);
    assert.equal(page.status, 200);
    assert.doesNotMatch(await page.text(), /Test project only|synthetic testing/);
    assert.deepEqual(await (await fetch(`${root}/web-config`)).json(), {
      apiKey: key, authDomain: 'whsinternational.firebaseapp.com', projectId: 'whsinternational'
    });
    assert.equal((await get(`${root}/reports`)).status, 401);
    assert.deepEqual((await (await get(`${root}/reports`, 'token')).json()).reports, [{ report: 'Submitted' }]);
    linked = false;
    assert.equal((await get(`${root}/reports`, 'token')).status, 403);
    linked = true;
    tokenUser = { ...parent, email_verified: false };
    assert.equal((await get(`${root}/reports`, 'token')).status, 403);
    tokenUser = { ...parent, email: 'student@westlandhigh.school.nz' };
    assert.equal((await get(`${root}/reports`, 'token')).status, 403);
    env.INTERNATIONAL_AUDIENCE_CONTENT_ENABLED = 'true';
    tokenUser = parent;
    assert.equal((await get(`${root}/content/information?language=en`, 'token')).status, 503);
    assert.equal((await fetch(`${root}/content.js`)).status, 503);
    env.INTERNATIONAL_FIREBASE_LIVE_WEB_API_KEY = 'wrong-key';
    assert.equal((await fetch(`${root}/web-config`)).status, 503);
    env.INTERNATIONAL_FIREBASE_LIVE_WEB_API_KEY = key;
    env.INTERNATIONAL_PARENT_WEB_LIVE_ENABLED = 'false';
    assert.equal((await fetch(`${root}/signin`)).status, 503);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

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
    runTransaction: async (run) => run({ get: async (ref) => ref.get() }),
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

test('parent report lookup retries if a child link changes during the read', async () => {
  let studentIds = ['student-1', 'student-2'];
  let version = 0;
  let attempts = 0;
  const db = {
    collection: (name) => ({
      doc: (id) => ({ name, id }),
      where: (field, operator, id) => ({ name, id })
    }),
    runTransaction: async (run) => {
      for (;;) {
        attempts += 1;
        const readVersion = version;
        const linkedStudents = [...studentIds];
        const result = await run({
          get: async (ref) => {
            if (ref.name === 'international_parent_links') {
              return { exists: true, data: () => ({ active: true, studentIds: linkedStudents }) };
            }
            if (version === 0) {
              studentIds = ['student-1'];
              version += 1;
            }
            return { docs: [{ data: () => ({ studentId: ref.id, abgegeben: true, report: ref.id }) }] };
          }
        });
        if (version === readVersion) return result;
      }
    }
  };
  const reports = await readParentReports(db, 'parent-1');
  assert.equal(attempts, 2);
  assert.deepEqual(reports.map((report) => report.studentId), ['student-1']);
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
      return { select: (...fields) => {
        assert.deepEqual(fields, ['studentId', 'schuelerName', 'monat', 'jahr', 'report', 'timestamp', 'abgegeben']);
        return { get: async () => ({ docs: [
        { data: () => ({ studentId: 'student-1', abgegeben: true, report: 'Submitted', password: 'secret' }) },
        { data: () => ({ studentId: 'student-2', abgegeben: false, report: 'Draft', password: 'secret' }) }
        ] }) };
      } };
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
  let parentRecord = { role: 'parent', password: 'secret' };
  let link = { active: true, studentIds: ['student-1', 'student-2'], secret: 'private' };
  const calls = [];
  const auth = { getUser: async (uid) => {
    calls.push(['auth', uid]);
    return { uid, email: 'parent@example.org', emailVerified: true, disabled: false, passwordHash: 'secret' };
  } };
  const db = { collection: (name) => ({ doc: (uid) => ({ get: async () => {
    calls.push([name, uid]);
    const data = name === 'users' ? (uid === 'student-1' ? student : parentRecord) : link;
    return { exists: Boolean(data), data: () => data };
  } }) }) };
  const result = await reviewParentLink(auth, db, 'parent-1', 'student-1');
  assert.deepEqual(calls, [
    ['auth', 'parent-1'], ['users', 'parent-1'], ['users', 'student-1'], ['international_parent_links', 'parent-1']
  ]);
  assert.deepEqual(result, {
    parent: { uid: 'parent-1', email: 'parent@example.org', emailVerified: true, disabled: false },
    parentRecord: { role: 'parent' },
    student: { uid: 'student-1', name: 'Student One', email: 'student@example.org', role: 'student', isActive: true },
    currentLink: { active: true, studentIds: ['student-1', 'student-2'] }
  });
  student = null;
  parentRecord = null;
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
  let roles = { roles: [], module_roles: ['lead-teacher'] };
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
      return { parent: { uid: parentUid }, parentRecord: null, student: { uid: studentUid }, currentLink: null };
    } }
  }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const url = `http://127.0.0.1:${server.address().port}/international-school/parent-link-review`;
  const post = (body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const valid = { parentUid: 'parent-1', studentUid: 'student-1' };
  try {
    for (const role of [{ roles: [], module_roles: ['lead-teacher'] }, { roles: ['ADMIN'], module_roles: [] }]) {
      roles = role;
      const response = await post(valid);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await response.json(), {
        parent: { uid: 'parent-1' }, parentRecord: null, student: { uid: 'student-1' }, currentLink: null
      });
    }
    roles = { roles: [], module_roles: ['teacher'] };
    assert.equal((await post(valid)).status, 403);
    roles = { roles: [], module_roles: ['technician'] };
    assert.equal((await post(valid)).status, 403);
    schoolUser = null;
    assert.equal((await post(valid)).status, 401);
    schoolUser = { id: 'staff-1' };
    roles = { roles: [], module_roles: ['lead-teacher'] };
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
    assert.equal(calls, 2);
    env.INTERNATIONAL_SCHOOL_API_ENABLED = 'true';
    failure = Object.assign(new Error('private details'), { code: 'auth/user-not-found' });
    assert.equal((await post(valid)).status, 503);
    failure = new Error('private details');
    const failed = await post(valid);
    assert.equal(failed.status, 503);
    assert.doesNotMatch(await failed.text(), /private details/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('reviewing a deleted Firebase parent still permits staff to inspect existing links', async () => {
  const auth = { getUser: async () => { throw Object.assign(new Error('missing'), { code: 'auth/user-not-found' }); } };
  const db = { collection: (name) => ({ doc: () => ({ get: async () => ({
    exists: name === 'international_parent_links',
    data: () => ({ active: true, studentIds: ['student-1'] })
  }) }) }) };
  assert.deepEqual(await reviewParentLink(auth, db, 'deleted-parent', 'student-1'), {
    parent: null, parentRecord: null, student: null, currentLink: { active: true, studentIds: ['student-1'] }
  });
});

test('link changes atomically audit one reviewed child without reactivating other links', async () => {
  const records = new Map([
    ['users/student-1', { name: 'Student', role: 'student', isActive: true }],
    ['international_parent_links/parent-1', { active: true, studentIds: ['student-2'] }]
  ]);
  let failAudit = false;
  const db = {
    collection: (name) => ({
      doc: (id) => ({
        key: `${name}/${id}`,
        get: async () => ({ exists: records.has(`${name}/${id}`), data: () => records.get(`${name}/${id}`) })
      }),
      where: (field, operator, value) => ({ get: async () => ({ docs: [
        { data: () => ({ studentId: value, report: 'Allowed', abgegeben: true }) },
        { data: () => ({ studentId: 'student-2', report: 'Other', abgegeben: true }) }
      ] }) })
    }),
    runTransaction: async (run) => {
      const writes = [];
      const transaction = {
        get: async (ref) => ref.get
          ? ref.get()
          : ({ exists: records.has(ref.key), data: () => records.get(ref.key) }),
        set: (ref, value) => writes.push([ref.key, value]),
        create: (ref, value) => {
          if (failAudit) throw new Error('audit unavailable');
          writes.push([ref.key, value]);
        }
      };
      const result = await run(transaction);
      for (const [ref, value] of writes) records.set(ref, value);
      return result;
    }
  };
  let account = { uid: 'parent-1', email: 'parent@example.org', emailVerified: true, disabled: false };
  const auth = { getUser: async () => account };
  const parent = { ...account };
  const student = { uid: 'student-1', name: 'Student', email: null, role: 'student', isActive: true };
  const review = (link) => ({
    parentUid: 'parent-1', studentUid: 'student-1', parentHash: reviewDigest(parent),
    parentRecordHash: reviewDigest(null), studentHash: reviewDigest(student), linkHash: reviewDigest(link)
  });
  const previous = { active: true, studentIds: ['student-2'] };
  const next = { active: true, studentIds: ['student-2', 'student-1'] };
  failAudit = true;
  await assert.rejects(changeParentLink(auth, db, review(previous), 'approve', 'staff-1', 'event-1'), /audit unavailable/);
  assert.deepEqual(records.get('international_parent_links/parent-1'), previous);
  assert.equal(records.has('international_parent_link_audit/event-1'), false);
  failAudit = false;
  assert.deepEqual(await changeParentLink(auth, db, review(previous), 'approve', 'staff-1', 'event-1'), next);
  const audit = records.get('international_parent_link_audit/event-1');
  assert.deepEqual({ actorId: audit.actorId, action: audit.action, parentUid: audit.parentUid,
    studentUid: audit.studentUid, previous: audit.previous, next: audit.next, reviewConfirmed: audit.reviewConfirmed,
    relationshipVerified: audit.relationshipVerified },
  { actorId: 'staff-1', action: 'approve', parentUid: 'parent-1', studentUid: 'student-1',
    previous, next, reviewConfirmed: true, relationshipVerified: true });
  await assert.rejects(changeParentLink(auth, db, review(previous), 'approve', 'staff-1', 'event-2'), { code: 'link-review-conflict' });
  await assert.rejects(changeParentLink(auth, db, review(next), 'revoke', 'staff-1', 'event-1'), { code: 'link-review-conflict' });
  account = null;
  assert.deepEqual(await changeParentLink(auth, db, review(next), 'revoke', 'staff-1', 'event-2'), previous);
  const inactive = { active: false, studentIds: ['student-2'] };
  records.set('international_parent_links/parent-1', inactive);
  account = parent;
  await assert.rejects(changeParentLink(auth, db, review(inactive), 'approve', 'staff-1', 'event-3'), { code: 'link-review-conflict' });
  assert.deepEqual(records.get('international_parent_links/parent-1'), inactive);
  account = { ...parent, disabled: true };
  await assert.rejects(changeParentLink(auth, db, review(inactive), 'approve', 'staff-1', 'event-4'), { code: 'link-review-conflict' });
  records.delete('international_parent_links/parent-1');
  records.set('users/parent-1', { role: 'student' });
  account = parent;
  await assert.rejects(changeParentLink(auth, db, review(null), 'approve', 'staff-1', 'event-5'), { code: 'link-review-conflict' });
  records.delete('users/parent-1');
  records.set('users/student-1', { name: 'Student', role: 'student', isActive: false });
  await assert.rejects(changeParentLink(auth, db, review(null), 'approve', 'staff-1', 'event-6'), { code: 'link-review-conflict' });
  records.set('users/student-1', { name: 'Student', role: 'student', isActive: true });
  const first = await changeParentLink(auth, db, review(null), 'approve', 'staff-1', 'event-7');
  const visible = await readParentReports(db, 'parent-1');
  assert.equal(visible.length, 1);
  assert.equal(visible[0].report, 'Allowed');
  await changeParentLink(auth, db, review(first), 'revoke', 'staff-1', 'event-8');
  assert.equal(await readParentReports(db, 'parent-1'), null);
  const empty = { active: false, studentIds: [] };
  records.set('users/parent-1', { role: 'student' });
  const reviewedStudentParent = { ...review(empty), parentRecordHash: reviewDigest({ role: 'student' }) };
  await assert.rejects(changeParentLink(auth, db, reviewedStudentParent, 'approve', 'staff-1', 'event-9'), { code: 'link-review-conflict' });
  records.set('users/parent-1', { role: 'parent' });
  await assert.rejects(changeParentLink(auth, db, reviewedStudentParent, 'approve', 'staff-1', 'event-10'), { code: 'link-review-conflict' });
  const reviewedParent = { ...review(empty), parentRecordHash: reviewDigest({ role: 'parent' }) };
  assert.deepEqual(await changeParentLink(auth, db, reviewedParent, 'approve', 'staff-1', 'event-11'),
    { active: true, studentIds: ['student-1'] });
});

test('link change requires a fresh session-bound review, role, explicit confirmation and test-only flags', async () => {
  const env = {
    INTERNATIONAL_SCHOOL_API_ENABLED: 'true', INTERNATIONAL_LINK_REVIEW_ENABLED: 'true',
    INTERNATIONAL_LINK_WRITE_ENABLED: 'true', INTERNATIONAL_FIREBASE_PROJECT_ID: 'whs-international-test'
  };
  let user = { id: 'staff-1' };
  let roles = { roles: [], module_roles: ['lead-teacher'] };
  const session = {};
  const calls = [];
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = user; req.session = session; next(); });
  app.use('/international-school', createInternationalSchoolRouter({
    env, authorise: async () => roles,
    service: {
      reviewParentLink: async () => ({ parent: null, parentRecord: null, student: null, currentLink: null }),
      changeParentLink: async (review, action, actor, auditId) => {
        calls.push({ review, action, actor, auditId });
        return { active: true, studentIds: ['student-1'] };
      }
    }
  }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });

  const base = `http://127.0.0.1:${server.address().port}/international-school`;
  const post = (path, body) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const review = async () => (await (await post('/parent-link-review', { parentUid: 'parent-1', studentUid: 'student-1' })).json()).reviewToken;
  try {
    assert.equal((await post('/parent-link-change', { action: 'approve', confirmed: true, reviewToken: 'invalid' })).status, 403);
    const token = await review();
    assert.equal((await post('/parent-link-change', { action: 'approve', confirmed: false, reviewToken: token })).status, 403);
    assert.equal((await post('/parent-link-change', { action: 'approve', confirmed: true, reviewToken: 'invalid' })).status, 403);
    assert.equal((await post('/parent-link-change', { action: 'approve', confirmed: true, reviewToken: token })).status, 403);
    roles = { roles: [], module_roles: ['technician'] };
    assert.equal((await post('/parent-link-change', { action: 'approve', confirmed: true, relationshipVerified: true, reviewToken: token })).status, 403);
    roles = { roles: [], module_roles: ['lead-teacher'] };
    user = { id: 'different-staff' };
    assert.equal((await post('/parent-link-change', { action: 'approve', confirmed: true, relationshipVerified: true, reviewToken: token })).status, 403);
    user = { id: 'staff-1' };
    env.INTERNATIONAL_LINK_WRITE_ENABLED = 'false';
    assert.equal((await post('/parent-link-change', { action: 'approve', confirmed: true, relationshipVerified: true, reviewToken: token })).status, 503);
    env.INTERNATIONAL_LINK_WRITE_ENABLED = 'true';
    const result = await post('/parent-link-change', { action: 'approve', confirmed: true, relationshipVerified: true, reviewToken: token });
    assert.equal(result.status, 200);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].actor, 'staff-1');
    assert.equal(calls[0].review.studentUid, 'student-1');
    assert.match(calls[0].auditId, /^[0-9a-f]{64}$/);
    assert.equal((await post('/parent-link-change', { action: 'approve', confirmed: true, reviewToken: token })).status, 403);
    const expired = await review();
    session.internationalLinkReview.expiresAt = Date.now() - 1;
    assert.equal((await post('/parent-link-change', { action: 'revoke', confirmed: true, reviewToken: expired })).status, 403);
    assert.equal(calls.length, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('live parent link review is separately gated and requires an authorised, fresh confirmed review', async () => {
  const env = { INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED: 'true' };
  let user = { id: 'staff-1', is_active: true };
  let roles = { roles: [], module_roles: ['lead-teacher'] };
  const session = {};
  const calls = [];
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.json());
  app.use((req, res, next) => { req.user = user; req.session = session; next(); });
  app.use('/international-school', createLiveAccountReviewRouter({
    env, authorise: async () => roles,
    service: {
      reviewParentLink: async () => ({ parent: null, parentRecord: null, student: null, currentLink: null }),
      changeParentLink: async (...args) => { calls.push(args); return { active: true, studentIds: ['student-1'] }; }
    }
  }));
  app.use((req, res) => res.status(418).end());
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const base = `http://127.0.0.1:${server.address().port}/international-school`;
  const post = (route, body) => fetch(base + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const review = () => post('/parent-link-review', { parentUid: 'parent-1', studentUid: 'student-1' });
  try {
    assert.equal((await review()).status, 418);
    env.INTERNATIONAL_PARENT_LINK_REVIEW_LIVE_ENABLED = 'true';
    roles = { roles: [], module_roles: ['teacher'] };
    for (const route of ['/parent-links', '/parent-links.js']) {
      assert.equal((await fetch(`${base}${route}`)).status, 403);
    }
    assert.equal((await review()).status, 403);
    assert.equal((await post('/parent-link-change', {})).status, 403);
    roles = { roles: ['ADMIN'], module_roles: [] };
    assert.equal((await fetch(`${base}/parent-links`)).status, 200);
    roles = { roles: [], module_roles: ['lead-teacher'] };
    const page = await fetch(`${base}/parent-links`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /reviews live International accounts/);
    let response = await review();
    assert.equal(response.status, 200);
    assert.equal((await response.json()).reviewToken, undefined);
    assert.equal((await post('/parent-link-change', {})).status, 503);
    env.INTERNATIONAL_PARENT_LINK_WRITE_LIVE_ENABLED = 'true';
    response = await review();
    const token = (await response.json()).reviewToken;
    assert.ok(token);
    assert.equal(session.internationalLinkReview, undefined);
    assert.equal((await post('/parent-link-change', { reviewToken: token, action: 'approve', confirmed: true })).status, 403);
    roles = { roles: [], module_roles: ['technician'] };
    assert.equal((await post('/parent-link-change', { reviewToken: token, action: 'approve', confirmed: true, relationshipVerified: true })).status, 403);
    roles = { roles: [], module_roles: ['lead-teacher'] };
    await post('/parent-link-review', { parentUid: '../invalid', studentUid: 'student-1' });
    assert.equal((await post('/parent-link-change', { reviewToken: token, action: 'approve', confirmed: true, relationshipVerified: true })).status, 403);
    const newToken = (await (await review()).json()).reviewToken;
    assert.equal((await post('/parent-link-change', { reviewToken: newToken, action: 'approve', confirmed: true, relationshipVerified: true })).status, 200);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][2], 'staff-1');
    assert.equal((await post('/parent-link-change', { reviewToken: newToken, action: 'approve', confirmed: true, relationshipVerified: true })).status, 403);
    user = null;
    assert.equal((await fetch(`${base}/parent-links`, { redirect: 'manual' })).status, 302);
    assert.equal((await review()).status, 401);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('test review page requires approved staff, review flag and test project', async () => {
  const env = {
    INTERNATIONAL_SCHOOL_API_ENABLED: 'true', INTERNATIONAL_LINK_REVIEW_ENABLED: 'true',
    INTERNATIONAL_FIREBASE_PROJECT_ID: 'whs-international-test'
  };
  let user = { id: 'staff-1' };
  let roles = { roles: [], module_roles: ['lead-teacher'] };
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', require('path').join(__dirname, '..', 'views'));
  app.use((req, res, next) => { req.user = user; next(); });
  app.use('/international-school', createInternationalSchoolRouter({ env, authorise: async () => roles }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const base = `http://127.0.0.1:${server.address().port}/international-school`;
  try {
    const page = await fetch(`${base}/parent-links`);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.match(await page.text(), /independently verified/);
    assert.equal((await fetch(`${base}/parent-links.js`)).status, 200);
    roles = { roles: [], module_roles: ['teacher'] };
    assert.equal((await fetch(`${base}/parent-links`)).status, 403);
    assert.equal((await fetch(`${base}/parent-links.js`)).status, 403);
    roles = { roles: [], module_roles: ['technician'] };
    assert.equal((await fetch(`${base}/parent-links`)).status, 403);
    assert.equal((await fetch(`${base}/parent-links.js`)).status, 403);
    user = null;
    const signIn = await fetch(`${base}/parent-links`, { redirect: 'manual' });
    assert.equal(signIn.status, 302);
    assert.match(signIn.headers.get('location'), /^\/auth\/google\?next=/);
    user = { id: 'staff-1' };
    roles = { roles: [], module_roles: ['lead-teacher'] };
    env.INTERNATIONAL_LINK_REVIEW_ENABLED = 'false';
    assert.equal((await fetch(`${base}/parent-links`)).status, 503);
    env.INTERNATIONAL_LINK_REVIEW_ENABLED = 'true';
    env.INTERNATIONAL_FIREBASE_PROJECT_ID = 'live-project';
    assert.equal((await fetch(`${base}/parent-links`)).status, 503);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('test staff report page and script require an approved active school account and test project', async () => {
  const env = {
    INTERNATIONAL_SCHOOL_API_ENABLED: 'true',
    INTERNATIONAL_FIREBASE_PROJECT_ID: 'whs-international-test'
  };
  let user = { id: 'staff-1' };
  let roles = { roles: [], module_roles: ['teacher'] };
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use((req, res, next) => { req.user = user; next(); });
  app.use('/international-school', createInternationalSchoolRouter({ env, authorise: async () => roles }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const base = `http://127.0.0.1:${server.address().port}/international-school`;
  try {
    for (const approved of [
      { roles: [], module_roles: ['teacher'] },
      { roles: [], module_roles: ['lead-teacher'] },
      { roles: ['ADMIN'], module_roles: [] }
    ]) {
      roles = approved;
      const page = await fetch(`${base}/reports-view`);
      assert.equal(page.status, 200);
      assert.equal(page.headers.get('cache-control'), 'no-store');
      const html = await page.text();
      assert.match(html, /including drafts/);
      assert.doesNotMatch(html, /id="open-period"/);
      assert.equal((await fetch(`${base}/reports-view.js`)).status, 200);
    }
    env.INTERNATIONAL_REPORTING_PERIOD_MANAGEMENT_ENABLED = 'true';
    assert.match(await (await fetch(`${base}/reports-view`)).text(), /id="open-period"/);
    for (const denied of [['technician'], ['student'], []]) {
      roles = { roles: [], module_roles: denied };
      assert.equal((await fetch(`${base}/reports-view`)).status, 403);
      assert.equal((await fetch(`${base}/reports-view.js`)).status, 403);
    }
    user = null;
    const signIn = await fetch(`${base}/reports-view`, { redirect: 'manual' });
    assert.equal(signIn.status, 302);
    assert.match(signIn.headers.get('location'), /^\/auth\/google\?next=/);
    assert.equal((await fetch(`${base}/reports-view.js`)).status, 401);
    user = { id: 'staff-1', is_active: false };
    assert.equal((await fetch(`${base}/reports-view`)).status, 401);
    user = { id: 'staff-1' };
    roles = { roles: [], module_roles: ['teacher'] };
    env.INTERNATIONAL_FIREBASE_PROJECT_ID = 'live-project';
    assert.equal((await fetch(`${base}/reports-view`)).status, 503);
    assert.equal((await fetch(`${base}/reports-view.js`)).status, 503);
    env.INTERNATIONAL_FIREBASE_PROJECT_ID = 'whs-international-test';
    env.INTERNATIONAL_SCHOOL_API_ENABLED = 'false';
    assert.equal((await fetch(`${base}/reports-view`)).status, 503);
    assert.equal((await fetch(`${base}/reports-view.js`)).status, 503);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('account review queue saves decisions atomically and rejects stale or unknown reviews', async () => {
  const records = new Map([
    ['international_account_reviews/account-a', { decision: 'pending', version: 1 }],
    ['users/account-a', { name: 'Test Student', email: 'historical@example.test', role: 'student', password: 'secret' }]
  ]);
  const audits = [];
  let auditFailure = false;
  const makeSnapshot = (key) => {
    const data = records.get(key);
    return { id: key.split('/')[1], exists: Boolean(data),
      data: () => data, updateTime: { seconds: data?.version || 1, nanoseconds: 0 } };
  };
  const db = {
    collection: (collection) => ({
      doc: (id = 'audit') => ({ key: `${collection}/${id}`, get: async () => makeSnapshot(`${collection}/${id}`) }),
      get: async () => ({ docs: [...records.keys()].filter((key) => key.startsWith(`${collection}/`)).map(makeSnapshot) })
    }),
    runTransaction: async (run) => {
      const updates = [];
      await run({
        get: async (ref) => makeSnapshot(ref.key),
        update: (ref, data) => updates.push(() => records.set(ref.key, {
          ...records.get(ref.key), ...data, version: records.get(ref.key).version + 1
        })),
        create: (ref, data) => {
          if (auditFailure) throw new Error('audit unavailable');
          updates.push(() => audits.push({ key: ref.key, ...data }));
        }
      });
      updates.forEach((update) => update());
    }
  };
  const auth = { getUser: async (uid) => ({ uid, email: 'firebase@example.test', disabled: false }) };
  const [entry] = await readAccountReviewQueue(auth, db);
  assert.equal(entry.decision, 'pending');
  assert.equal(entry.account.email, 'firebase@example.test');
  assert.equal(entry.historical.name, 'Test Student');
  assert.equal(Object.hasOwn(entry.historical, 'password'), false);
  const [missingAccount] = await readAccountReviewQueue({
    getUser: async () => { throw Object.assign(new Error('missing'), { code: 'auth/user-not-found' }); }
  }, db);
  assert.equal(missingAccount.account, null);
  auditFailure = true;
  await assert.rejects(changeAccountReview(db, entry.uid, 'other', entry.revision, 'teacher-a'));
  assert.equal(records.get('international_account_reviews/account-a').decision, 'pending');
  assert.equal(audits.length, 0);
  auditFailure = false;
  await changeAccountReview(db, entry.uid, 'former-student', entry.revision, 'teacher-a');
  assert.equal(records.get('international_account_reviews/account-a').decision, 'former-student');
  assert.equal(audits.length, 1);
  assert.equal(audits[0].actorId, 'teacher-a');
  assert.equal(audits[0].previousDecision, 'pending');
  await assert.rejects(changeAccountReview(db, entry.uid, 'other', entry.revision, 'teacher-b'), { code: 'link-review-conflict' });
  await assert.rejects(changeAccountReview(db, 'missing', 'other', entry.revision, 'teacher-b'), { code: 'link-review-conflict' });
  await assert.rejects(changeAccountReview(db, entry.uid, 'invalid', entry.revision, 'teacher-b'));
  assert.equal(audits.length, 1);
  assert.equal(records.get('users/account-a').password, 'secret');
});

test('account review routes require International staff, test project and explicit confirmation', async () => {
  const env = { INTERNATIONAL_SCHOOL_API_ENABLED: 'true', INTERNATIONAL_ACCOUNT_REVIEW_ENABLED: 'true',
    INTERNATIONAL_FIREBASE_PROJECT_ID: 'whs-international-test' };
  let roles = { roles: [], module_roles: ['teacher'] };
  let conflict = false;
  const changes = [];
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.json());
  app.use((req, res, next) => { req.user = { id: 'staff-a' }; next(); });
  app.use('/international-school', createInternationalSchoolRouter({
    env, authorise: async () => roles, service: {
      accountReviewQueue: async () => [],
      changeAccountReview: async (...args) => {
        if (conflict) throw Object.assign(new Error('stale'), { code: 'link-review-conflict' });
        changes.push(args);
      }
    }
  }));
  const server = await new Promise((resolve) => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  const base = `http://127.0.0.1:${server.address().port}/international-school`;
  const body = { uid: 'account-a', decision: 'current-student', revision: 'a'.repeat(64), confirmed: true };
  const post = (value) => fetch(`${base}/account-review-decision`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value)
  });
  try {
    for (const role of [{ roles: [], module_roles: ['teacher'] },
      { roles: [], module_roles: ['lead-teacher'] }, { roles: ['ADMIN'], module_roles: [] }]) {
      roles = role;
      assert.equal((await fetch(`${base}/account-reviews`)).status, 200);
      assert.equal((await fetch(`${base}/account-review-queue`)).status, 200);
    }
    assert.equal((await post({ ...body, confirmed: false })).status, 400);
    assert.equal((await post({ ...body, decision: 'pending' })).status, 400);
    assert.equal((await post(body)).status, 200);
    assert.deepEqual(changes[0], ['account-a', 'current-student', 'a'.repeat(64), 'staff-a']);
    conflict = true;
    assert.equal((await post(body)).status, 409);
    conflict = false;
    roles = { roles: [], module_roles: ['technician'] };
    assert.equal((await fetch(`${base}/account-review-queue`)).status, 403);
    assert.equal((await post(body)).status, 403);
    roles = { roles: [], module_roles: ['teacher'] };
    env.INTERNATIONAL_ACCOUNT_REVIEW_ENABLED = 'false';
    assert.equal((await fetch(`${base}/account-reviews`)).status, 503);
    assert.equal((await post(body)).status, 503);
    env.INTERNATIONAL_ACCOUNT_REVIEW_ENABLED = 'true';
    env.INTERNATIONAL_FIREBASE_PROJECT_ID = 'whsinternational';
    assert.equal((await fetch(`${base}/account-review-queue`)).status, 503);
    assert.equal((await post(body)).status, 503);
    assert.equal(changes.length, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('live account review is isolated, authorizes every route and remains explicitly disabled', async () => {
  const env = { INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED: 'true' };
  let user = { id: 'staff-a' };
  let role = { roles: [], module_roles: ['teacher'] };
  let accessFailure = false;
  const calls = [];
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.json());
  app.use((req, res, next) => { req.user = user; next(); });
  app.use('/international-school', createLiveAccountReviewRouter({
    env, authorise: async () => {
      if (accessFailure) throw new Error('private');
      return role;
    }, service: {
      accountReviewQueue: async () => { calls.push('read'); return []; },
      changeAccountReview: async (...args) => { calls.push(args); }
    }
  }));
  app.use('/international-school', (req, res) => res.status(418).end());
  const server = await new Promise((resolve) => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  const base = `http://127.0.0.1:${server.address().port}/international-school`;
  const body = { uid: 'account-a', decision: 'other', revision: 'a'.repeat(64), confirmed: true };
  const post = (url, data = body) => fetch(base + url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
  });
  try {
    const page = await fetch(`${base}/account-reviews`);
    assert.equal(page.status, 200);
    const pageHtml = await page.text();
    assert.doesNotMatch(pageHtml, /Test project only|Global Control/);
    assert.match(pageHtml, /href="\/international\/dashboard">Back to International dashboard/);
    assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.equal((await fetch(`${base}/account-reviews.js`)).status, 200);
    assert.equal((await fetch(`${base}/account-review-queue`)).status, 200);
    assert.equal((await post('/account-review-decision', { ...body, confirmed: false })).status, 400);
    assert.equal((await post('/account-review-decision')).status, 200);
    assert.deepEqual(calls, ['read', ['account-a', 'other', 'a'.repeat(64), 'staff-a']]);
    for (const blocked of [{ roles: [], module_roles: ['technician'] },
      { roles: [], module_roles: ['student'] }, null]) {
      role = blocked;
      assert.equal((await fetch(`${base}/account-review-queue/`)).status, 403);
      assert.equal((await post('/account-review-decision/')).status, 403);
    }
    role = { roles: [], module_roles: ['lead-teacher'] };
    assert.equal((await fetch(`${base}/account-review-queue`)).status, 200);
    user = null;
    assert.equal((await fetch(`${base}/account-reviews`, { redirect: 'manual' })).status, 302);
    assert.equal((await fetch(`${base}/account-review-queue`)).status, 401);
    user = { id: 'staff-a', is_active: false };
    assert.equal((await fetch(`${base}/account-review-queue`)).status, 401);
    user = { id: 'staff-a' };
    accessFailure = true;
    assert.equal((await fetch(`${base}/account-review-queue`)).status, 503);
    accessFailure = false;
    assert.equal((await fetch(`${base}/reports`)).status, 418);
    env.INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED = 'false';
    assert.equal((await fetch(`${base}/account-review-queue`)).status, 418);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('live reporting period controls require their own flag and authorised confirmed changes', async () => {
  const env = { INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED: 'true', INTERNATIONAL_STAFF_READ_LIVE_ENABLED: 'true',
    INTERNATIONAL_CONTENT_WRITE_ENABLED: 'true', INTERNATIONAL_CONTENT_TRANSLATION_REVIEW_ENABLED: 'true' };
  let user = { id: 'staff-a' };
  let role = { roles: [], module_roles: ['teacher'] };
  let conflict = false;
  const changes = [];
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = user; next(); });
  app.use('/international-school', createLiveAccountReviewRouter({
    env, authorise: async () => role, service: {
      reportingPeriod: async () => ({ period: null, revision: 'a'.repeat(64) }),
      changeReportingPeriod: async (...args) => {
        if (conflict) throw Object.assign(new Error('stale'), { code: 'link-review-conflict' });
        changes.push(args);
      }
    }
  }));
  app.use('/international-school', (req, res) => res.status(418).end());
  const server = await new Promise((resolve) => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  const url = `http://127.0.0.1:${server.address().port}/international-school/reporting-period`;
  const body = { action: 'open', period: { month: 'March', year: '2026' }, revision: 'a'.repeat(64), confirmed: true };
  const post = (value) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
  try {
    assert.equal((await fetch(url)).status, 418);
    env.INTERNATIONAL_REPORTING_PERIOD_MANAGEMENT_LIVE_ENABLED = 'true';
    assert.equal((await fetch(url)).status, 200);
    assert.equal((await post({ ...body, confirmed: false })).status, 400);
    assert.equal((await post(body)).status, 200);
    assert.deepEqual(changes, [['open', body.period, body.revision, 'staff-a']]);
    conflict = true;
    assert.equal((await post(body)).status, 409);
    role = { roles: [], module_roles: ['technician'] };
    assert.equal((await fetch(url)).status, 403);
    assert.equal((await post(body)).status, 403);
    user = null;
    assert.equal((await post(body)).status, 401);
    user = { id: 'staff-a' };
    for (const flag of ['INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED', 'INTERNATIONAL_STAFF_READ_LIVE_ENABLED']) {
      env[flag] = 'false';
      assert.equal((await fetch(url)).status, 418);
      env[flag] = 'true';
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('live account review service requires the dedicated keyless configuration', async () => {
  const { getApps, deleteApp } = require('firebase-admin/app');
  const env = {
    INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED: 'true',
    GCP_WORKLOAD_IDENTITY_PROVIDER: 'projects/123/locations/global/workloadIdentityPools/render/providers/render',
    GCP_SERVICE_ACCOUNT_EMAIL: 'international-account-review@whsinternational.iam.gserviceaccount.com',
    GOOGLE_CLOUD_PROJECT: 'whsinternational',
    GOOGLE_APPLICATION_CREDENTIALS: '/render/oidc-credentials.json'
  };
  assert.throws(() => createLiveAccountReviewService({}));
  for (const change of [
    { INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED: 'false' },
    { GOOGLE_APPLICATION_CREDENTIALS: '' },
    { GOOGLE_CLOUD_PROJECT: 'whs-international-test' },
    { GCP_WORKLOAD_IDENTITY_PROVIDER: 'invalid' },
    { GCP_SERVICE_ACCOUNT_EMAIL: 'other@whsinternational.iam.gserviceaccount.com' }
  ]) {
    assert.throws(() => createLiveAccountReviewService({ ...env, ...change }), /not configured/);
  }
  try {
    const service = createLiveAccountReviewService(env);
    const firebaseApp = getApps().find((item) => item.name === 'international-account-review-live');
    assert.equal(firebaseApp.options.projectId, 'whsinternational');
    assert.equal(typeof service.accountReviewQueue, 'function');
    assert.equal(typeof service.changeAccountReview, 'function');
    assert.equal(typeof service.studentRecord, 'function');
    assert.equal(typeof service.studentIdentityLinks, 'function');
    assert.equal(typeof service.changeStudentIdentityLink, 'function');
    assert.equal(typeof service.staffReports, 'function');
    assert.equal(typeof service.students, 'function');
    assert.equal(typeof service.reportingTracker, 'function');
  } finally {
    const firebaseApp = getApps().find((item) => item.name === 'international-account-review-live');
    if (firebaseApp) await deleteApp(firebaseApp);
  }
});

test('live International staff views are separately gated, read-only and recheck staff access', async () => {
  const env = { INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED: 'true' };
  let user = { id: 'staff-a', is_active: true };
  let roles = { roles: [], module_roles: ['teacher'] };
  let fail = false;
  const service = {
    staffReports: async () => {
      if (fail) throw new Error('Synthetic Firestore failure');
      return [{ studentId: 'student-a', report: 'Draft', submitted: false }];
    },
    students: async () => [{ uid: 'student-a', name: 'Student', email: null, isActive: true }],
    reportingTracker: async () => ({ period: null, students: [] })
  };
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use((req, res, next) => { req.user = user; next(); });
  app.use('/international-school', createLiveAccountReviewRouter({ env, authorise: async () => roles, service }));
  app.use('/international-school', (req, res) => res.status(418).end());
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const base = `http://127.0.0.1:${server.address().port}/international-school`;
  try {
    assert.equal((await fetch(`${base}/reports`)).status, 418);
    env.INTERNATIONAL_STAFF_READ_LIVE_ENABLED = 'true';
    for (const role of [{ roles: ['ADMIN'], module_roles: [] },
      { roles: [], module_roles: ['lead-teacher'] }, { roles: [], module_roles: ['teacher'] }]) {
      roles = role;
      const reports = await fetch(`${base}/reports`);
      assert.equal(reports.status, 200);
      assert.equal(reports.headers.get('cache-control'), 'no-store');
      assert.equal((await reports.json()).reports[0].submitted, false);
      assert.equal((await (await fetch(`${base}/students`)).json()).students[0].uid, 'student-a');
      assert.deepEqual(await (await fetch(`${base}/reporting-tracker`)).json(), { period: null, students: [] });
    }
    const page = await (await fetch(`${base}/reports-view`)).text();
    assert.match(page, /read-only page shows International reports, including drafts/);
    assert.doesNotMatch(page, /Test project only|id="open-period"/);
    assert.equal((await fetch(`${base}/reports-view.js`)).status, 200);
    const legacyPage = await (await fetch(`${base}/students-view`)).text();
    assert.match(legacyPage, /International students/);
    assert.match(legacyPage, /id="students-list"/);
    assert.match(legacyPage, /src="\/international-school\/students-view.js"/);
    assert.doesNotMatch(legacyPage, /id="profile-students-list"/);
    env.INTERNATIONAL_POSTGRES_PROFILES_ENABLED = 'true';
    const combinedPage = await (await fetch(`${base}/students-view`)).text();
    assert.match(combinedPage, /id="profile-students-list"/);
    assert.match(combinedPage, /id="profile-student-filter"/);
    assert.match(combinedPage, /src="\/international-school\/profiles.js"/);
    assert.doesNotMatch(combinedPage, /id="students-list"|id="student-filter"|Existing International records|src="\/international-school\/students-view.js"/);
    assert.equal((await fetch(`${base}/students-view.js`)).status, 200);
    assert.equal((await fetch(`${base}/reports`, { method: 'POST' })).status, 418);
    roles = { roles: [], module_roles: ['technician'] };
    assert.equal((await fetch(`${base}/reports`)).status, 403);
    assert.equal((await fetch(`${base}/students-view`)).status, 403);
    roles = { roles: [], module_roles: ['teacher'] };
    fail = true;
    assert.equal((await fetch(`${base}/reports`)).status, 503);
    user = null;
    assert.equal((await fetch(`${base}/reports`)).status, 401);
    assert.equal((await fetch(`${base}/reports-view`, { redirect: 'manual' })).status, 302);
    env.INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED = 'false';
    assert.equal((await fetch(`${base}/reports`)).status, 418);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('live International content preview and editing are separately gated and restricted to staff', async () => {
  const env = { INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED: 'true', INTERNATIONAL_STAFF_READ_LIVE_ENABLED: 'true' };
  let user = { id: 'staff-a', is_active: true };
  let roles = { roles: [], module_roles: ['teacher'] };
  let calls = 0;
  const writes = [];
  let conflict = false;
  const app = express();
  app.use(express.json());
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use((req, res, next) => { req.user = user; next(); });
  app.use('/international-school', createLiveAccountReviewRouter({
    env, authorise: async () => roles,
    service: { content: async () => {
      calls += 1;
      return { revision: 'a'.repeat(64), entries: [{ title: 'Example', translationDrafts: {}, reviewedLanguages: [] }] };
    }, changeContent: async (kind, change, actor) => {
      if (conflict) throw Object.assign(new Error('stale'), { code: 'link-review-conflict' });
      writes.push({ kind, change, actor });
    } }
  }));
  app.use('/international-school', (req, res) => res.status(418).end());
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const base = `http://127.0.0.1:${server.address().port}/international-school`;
  const post = (body) => fetch(`${base}/content/information`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const change = { action: 'add', title: 'Title', text: 'Text', revision: 'a'.repeat(64), confirmed: true };
  const translation = { action: 'translation-draft', id: 'one', language: 'fr',
    title: 'Titre', text: 'Texte', revision: 'a'.repeat(64), confirmed: true };
  try {
    assert.equal((await fetch(`${base}/content/information`)).status, 418);
    env.INTERNATIONAL_CONTENT_REVIEW_LIVE_ENABLED = 'true';
    const page = await (await fetch(`${base}/content-view`)).text();
    assert.match(page, /reviews live International content and is read-only/);
    assert.doesNotMatch(page, /Test project only|id="content-editor"/);
    const reportsPage = await (await fetch(`${base}/reports-view`)).text();
    assert.match(reportsPage, /Review Information, Activities and Calendar/);
    assert.doesNotMatch(reportsPage, /Review test Information/);
    assert.equal((await fetch(`${base}/content-view.js`)).status, 200);
    for (const kind of ['information', 'activities', 'calendar']) {
      const response = await fetch(`${base}/content/${kind}`);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.deepEqual((await response.json()).entries, [{ title: 'Example' }]);
    }
    assert.equal((await fetch(`${base}/content/other`)).status, 400);
    assert.equal((await fetch(`${base}/content/information`, { method: 'POST' })).status, 503);
    env.INTERNATIONAL_CONTENT_WRITE_LIVE_ENABLED = 'true';
    const editablePage = await (await fetch(`${base}/content-view`)).text();
    assert.match(editablePage, /This page edits live International content/);
    assert.match(editablePage, /Save live content/);
    assert.doesNotMatch(editablePage, /id="translation-tools-enabled"/);
    assert.equal((await post({ ...change, confirmed: false })).status, 400);
    assert.equal((await post(translation)).status, 503);
    assert.equal((await post(change)).status, 200);
    assert.deepEqual(writes, [{ kind: 'information', change, actor: 'staff-a' }]);
    env.INTERNATIONAL_CONTENT_TRANSLATION_REVIEW_LIVE_ENABLED = 'true';
    assert.match(await (await fetch(`${base}/content-view`)).text(), /Translation review is available for live content/);
    assert.deepEqual((await (await fetch(`${base}/content/information`)).json()).entries[0].translationDrafts, {});
    assert.equal((await post(translation)).status, 200);
    conflict = true;
    assert.equal((await post(change)).status, 409);
    conflict = false;
    env.INTERNATIONAL_CONTENT_WRITE_LIVE_ENABLED = 'false';
    assert.equal((await post(translation)).status, 503);
    assert.doesNotMatch(await (await fetch(`${base}/content-view`)).text(), /id="translation-tools-enabled"/);
    env.INTERNATIONAL_CONTENT_WRITE_LIVE_ENABLED = 'true';
    roles = { roles: [], module_roles: ['technician'] };
    assert.equal((await fetch(`${base}/content/information`)).status, 403);
    assert.equal((await fetch(`${base}/content-view`)).status, 403);
    assert.equal((await post(change)).status, 403);
    user = null;
    assert.equal((await fetch(`${base}/content/information`)).status, 401);
    assert.equal((await fetch(`${base}/content-view`, { redirect: 'manual' })).status, 302);
    assert.equal((await post(change)).status, 401);
    assert.equal(calls, 4);
    assert.equal(writes.length, 2);
    env.INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED = 'false';
    assert.equal((await fetch(`${base}/content/information`)).status, 418);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('live student identity review is separately gated, read-only and restricted to International staff', async () => {
  const env = { INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED: 'true' };
  let user = { id: 'staff-a', is_active: true };
  let roles = { roles: [], module_roles: ['teacher'] };
  let accountRows = [{ id: 'core-id', email: 'student@westlandhigh.school.nz',
    display_name: 'Student', is_active: true, has_student_role: true }];
  const firebase = {
    studentRecord: async (uid) => ({ uid, name: 'Student', email: null, role: 'student', isActive: true }),
    studentIdentityLinks: async (id) => ({ coreUserId: id, schoolLink: null, studentLink: null })
  };
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.json());
  app.use((req, res, next) => { req.user = user; next(); });
  app.use('/international-school', createLiveAccountReviewRouter({
    env, authorise: async () => roles, service: firebase,
    dbQuery: async () => ({ rows: accountRows }),
    directoryQuery: async () => ({ rows: [{ id_number: '123', first_name: 'Test',
      last_name: 'Student', email_school: 'student@westlandhigh.school.nz' }] })
  }));
  app.use('/international-school', (req, res) => res.status(418).end());
  const server = await new Promise((resolve) => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  const base = `http://127.0.0.1:${server.address().port}/international-school`;
  const post = (body) => fetch(`${base}/student-identity-review`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const body = { schoolEmail: 'student@westlandhigh.school.nz', studentUid: 'student-a' };
  try {
    assert.equal((await post(body)).status, 418);
    env.INTERNATIONAL_STUDENT_IDENTITY_REVIEW_LIVE_ENABLED = 'true';
    const page = await fetch(`${base}/student-identity`);
    assert.equal(page.status, 200);
    assert.doesNotMatch(await page.text(), /Test project only/);
    assert.equal((await fetch(`${base}/student-identity.js`)).status, 200);
    for (const role of [{ roles: ['ADMIN'], module_roles: [] },
      { roles: [], module_roles: ['lead-teacher'] }, { roles: [], module_roles: ['teacher'] }]) {
      roles = role;
      const response = await post(body);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const result = await response.json();
      assert.equal(result.kamarStudent.status, 'matched');
      assert.equal(result.student.uid, 'student-a');
      assert.equal(Object.hasOwn(result, 'reviewToken'), false);
    }
    assert.equal((await post({ ...body, studentUid: '../other' })).status, 400);
    assert.equal((await fetch(`${base}/student-identity-change`, { method: 'POST' })).status, 503);
    accountRows = [{ id: 'one' }, { id: 'two' }];
    assert.equal((await post(body)).status, 409);
    roles = { roles: [], module_roles: ['technician'] };
    assert.equal((await post(body)).status, 403);
    user = null;
    assert.equal((await post(body)).status, 401);
    assert.equal((await fetch(`${base}/student-identity`, { redirect: 'manual' })).status, 302);
    env.INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED = 'false';
    assert.equal((await post(body)).status, 418);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('live student link approval is separately disabled, confirmed and rechecks school and KAMAR evidence', async () => {
  const coreId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const env = {
    INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED: 'true',
    INTERNATIONAL_STUDENT_IDENTITY_REVIEW_LIVE_ENABLED: 'true'
  };
  let user = { id: 'staff-1', is_active: true };
  let roles = { roles: [], module_roles: ['teacher'] };
  let account = { id: coreId, email: 'student@westlandhigh.school.nz',
    display_name: 'Student', is_active: true, has_student_role: true };
  let kamarRows = [{ id_number: '123', first_name: 'Test', last_name: 'Student',
    email_school: 'student@westlandhigh.school.nz' }];
  let student = { uid: 'student-a', name: 'Student', email: null, role: 'student', isActive: true };
  let links = { coreUserId: coreId, schoolLink: null, studentLink: null };
  const session = {};
  const calls = [];
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.json());
  app.use((req, res, next) => { req.user = user; req.session = session; next(); });
  app.use('/international-school', createLiveAccountReviewRouter({
    env, authorise: async () => roles, dbQuery: async () => ({ rows: account ? [account] : [] }),
    directoryQuery: async () => ({ rows: kamarRows }),
    service: {
      studentRecord: async () => student,
      studentIdentityLinks: async () => links,
      changeStudentIdentityLink: async (pending, action, actorId, auditId) => {
        calls.push({ pending, action, actorId, auditId });
        return { active: true };
      }
    }
  }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const base = `http://127.0.0.1:${server.address().port}/international-school`;
  const post = (route, body) => fetch(base + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const review = async () => (await (await post('/student-identity-review', {
    schoolEmail: 'student@westlandhigh.school.nz', studentUid: 'student-a'
  })).json()).reviewToken;
  const change = (token, extra = {}) => post('/student-identity-change', {
    reviewToken: token, action: 'approve', confirmed: true, identityVerified: true, ...extra
  });
  try {
    assert.equal(await review(), undefined);
    assert.equal((await change('invalid')).status, 503);
    env.INTERNATIONAL_STUDENT_IDENTITY_LINK_WRITE_LIVE_ENABLED = 'true';
    assert.equal(await review(), undefined);
    env.INTERNATIONAL_STUDENT_IDENTITY_LINK_REVOKE_LIVE_ENABLED = 'true';
    const writePage = await fetch(`${base}/student-identity`);
    assert.match(await writePage.text(), /Links require independent verification and explicit approval/);
    for (const rows of [[], [kamarRows[0], kamarRows[0]], [{ ...kamarRows[0], id_number: '' }]]) {
      const original = kamarRows;
      kamarRows = rows;
      assert.equal(await review(), undefined);
      kamarRows = original;
    }
    student = { ...student, isActive: false };
    assert.equal(await review(), undefined);
    student = { ...student, isActive: true };
    links = { ...links, studentLink: { coreUserId: coreId, active: true } };
    assert.equal(await review(), undefined);
    links = { ...links, studentLink: null };
    links = { coreUserId: coreId, schoolLink: { studentUid: 'student-a', active: false, revision: 'old' },
      studentLink: { coreUserId: coreId, active: false, revision: 'old' } };
    assert.match(await review(), /^[0-9a-f]{64}$/);
    links = { coreUserId: coreId, schoolLink: null, studentLink: null };
    let token = await review();
    assert.match(token, /^[0-9a-f]{64}$/);
    assert.equal((await change(token, { identityVerified: false })).status, 403);
    assert.equal((await change(token, { confirmed: false })).status, 403);
    assert.equal((await change(token, { action: 'revoke' })).status, 403);
    roles = { roles: [], module_roles: ['technician'] };
    assert.equal((await change(token)).status, 403);
    roles = { roles: [], module_roles: ['teacher'] };
    user = { id: 'other-staff' };
    assert.equal((await change(token)).status, 403);
    user = { id: 'staff-1' };
    kamarRows = [{ ...kamarRows[0], last_name: 'Changed' }];
    assert.equal((await change(token)).status, 409);
    assert.equal(calls.length, 0);
    token = await review();
    account = { ...account, has_student_role: false };
    assert.equal((await change(token)).status, 409);
    account = { ...account, has_student_role: true };
    token = await review();
    session.internationalLiveStudentIdentityReview.expiresAt = Date.now() - 1;
    assert.equal((await change(token)).status, 403);
    token = await review();
    assert.equal((await post('/student-identity-review', { schoolEmail: 'invalid', studentUid: 'student-a' })).status, 400);
    assert.equal((await change(token)).status, 403);
    token = await review();
    assert.equal((await change(token)).status, 200);
    assert.equal(calls[0].actorId, 'staff-1');
    assert.equal(calls[0].action, 'approve');
    assert.match(calls[0].auditId, /^[0-9a-f]{64}$/);
    assert.equal((await change(token)).status, 403);
    assert.equal(calls.length, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('live student link correction requires a matching reviewed pair and separate revocation flag', async () => {
  const coreId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const env = {
    INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED: 'true',
    INTERNATIONAL_STUDENT_IDENTITY_REVIEW_LIVE_ENABLED: 'true',
    INTERNATIONAL_STUDENT_IDENTITY_LINK_WRITE_LIVE_ENABLED: 'true'
  };
  let user = { id: 'staff-1' };
  let roles = { roles: [], module_roles: ['teacher'] };
  let links = { coreUserId: coreId, schoolLink: { studentUid: 'student-a', active: true },
    studentLink: { coreUserId: coreId, active: true } };
  let conflict = false;
  const session = {};
  const calls = [];
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.json());
  app.use((req, res, next) => { req.user = user; req.session = session; next(); });
  app.use('/international-school', createLiveAccountReviewRouter({
    env, authorise: async () => roles, dbQuery: async () => ({ rows: [] }),
    directoryQuery: async () => ({ rows: [] }),
    service: {
      studentRecord: async () => null,
      studentIdentityLinks: async () => links,
      changeStudentIdentityLink: async (pending, action, actorId, auditId) => {
        if (conflict) throw Object.assign(new Error('stale'), { code: 'link-review-conflict' });
        calls.push({ pending, action, actorId, auditId });
        return { active: false };
      }
    }
  }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const base = `http://127.0.0.1:${server.address().port}/international-school`;
  const post = (route, body) => fetch(base + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const review = async () => (await (await post('/student-identity-review', {
    schoolEmail: 'student@westlandhigh.school.nz', studentUid: 'student-a'
  })).json()).reviewToken;
  const change = (token, extra = {}) => post('/student-identity-change', {
    reviewToken: token, action: 'revoke', confirmed: true, ...extra
  });
  try {
    assert.equal(await review(), undefined);
    assert.equal((await change('invalid')).status, 503);
    env.INTERNATIONAL_STUDENT_IDENTITY_LINK_REVOKE_LIVE_ENABLED = 'true';
    env.INTERNATIONAL_STUDENT_IDENTITY_LINK_WRITE_LIVE_ENABLED = 'false';
    const page = await fetch(`${base}/student-identity`);
    const html = await page.text();
    assert.match(html, /Only revocation is available/);
    assert.match(html, /id="identity-revoke" disabled>Revoke link/);
    for (const mismatched of [
      { coreUserId: coreId, schoolLink: null, studentLink: links.studentLink },
      { coreUserId: coreId, schoolLink: links.schoolLink, studentLink: { coreUserId: 'other', active: true } }
    ]) {
      const original = links;
      links = mismatched;
      assert.equal(await review(), undefined);
      links = original;
    }
    let token = await review();
    assert.match(token, /^[0-9a-f]{64}$/);
    assert.equal((await change(token, { confirmed: false })).status, 403);
    assert.equal((await change(token, { action: 'approve', identityVerified: true })).status, 403);
    roles = { roles: [], module_roles: ['technician'] };
    assert.equal((await change(token)).status, 403);
    roles = { roles: [], module_roles: ['teacher'] };
    user = { id: 'staff-2' };
    assert.equal((await change(token)).status, 403);
    user = { id: 'staff-1' };
    env.INTERNATIONAL_STUDENT_IDENTITY_LINK_REVOKE_LIVE_ENABLED = 'false';
    assert.equal((await change(token)).status, 503);
    env.INTERNATIONAL_STUDENT_IDENTITY_LINK_REVOKE_LIVE_ENABLED = 'true';
    conflict = true;
    assert.equal((await change(token)).status, 409);
    assert.equal(calls.length, 0);
    conflict = false;
    token = await review();
    session.internationalLiveStudentIdentityReview.expiresAt = Date.now() - 1;
    assert.equal((await change(token)).status, 403);
    token = await review();
    const response = await change(token);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).link.active, false);
    assert.equal(calls[0].action, 'revoke');
    assert.equal(calls[0].actorId, 'staff-1');
    assert.match(calls[0].auditId, /^[0-9a-f]{64}$/);
    assert.equal((await change(token)).status, 403);
    assert.equal(calls.length, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('live review routing preserves the separate test review and blocks live reports', async () => {
  const env = {
    INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED: 'false',
    INTERNATIONAL_ACCOUNT_REVIEW_ENABLED: 'true', INTERNATIONAL_SCHOOL_API_ENABLED: 'true',
    INTERNATIONAL_FIREBASE_PROJECT_ID: 'whs-international-test'
  };
  const app = express();
  app.use((req, res, next) => { req.user = { id: 'staff-a' }; next(); });
  const authorise = async () => ({ roles: [], module_roles: ['teacher'] });
  app.use('/international-school', createLiveAccountReviewRouter({
    env, authorise, service: { accountReviewQueue: async () => ['live'] }
  }), createInternationalSchoolRouter({
    env, authorise, service: { accountReviewQueue: async () => ['test'] }
  }));
  const server = await new Promise((resolve) => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  const base = `http://127.0.0.1:${server.address().port}/international-school`;
  try {
    assert.deepEqual(await (await fetch(`${base}/account-review-queue`)).json(), { accounts: ['test'] });
    env.INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED = 'true';
    env.INTERNATIONAL_FIREBASE_PROJECT_ID = 'whsinternational';
    assert.deepEqual(await (await fetch(`${base}/account-review-queue`)).json(), { accounts: ['live'] });
    assert.equal((await fetch(`${base}/reports`)).status, 503);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('dashboard shows International links only when they are available to the user', async () => {
  const render = (accountReviewAvailable, identityReviewAvailable) => require('ejs').renderFile(
    path.join(__dirname, '..', 'views', 'dashboard.ejs'), {
      title: 'Dashboard', currentUser: { display_name: 'Staff' }, activeRole: 'Teacher',
      isAdmin: false, modules: [], accountReviewAvailable, identityReviewAvailable,
      internationalStaffReadAvailable: accountReviewAvailable
    });
  const shown = await render(true, true);
  const hidden = await render(false, false);
  assert.match(shown, /href="\/international-school\/account-reviews"/);
  assert.match(shown, /href="\/international-school\/student-identity"/);
  assert.match(shown, /href="\/international-school\/reports-view"/);
  assert.doesNotMatch(hidden, /href="\/international-school\/account-reviews"/);
  assert.doesNotMatch(hidden, /href="\/international-school\/student-identity"/);
  assert.doesNotMatch(hidden, /href="\/international-school\/reports-view"/);
});

test('dashboard app modules appear only in ADMIN view', async () => {
  const render = (activeRole, isAdmin) => require('ejs').renderFile(
    path.join(__dirname, '..', 'views', 'dashboard.ejs'), {
      title: 'Dashboard', currentUser: { display_name: 'Staff' }, activeRole, isAdmin,
      modules: [{ module_key: 'example', display_name: 'Example module', path: '/launchpad/apps/example' }],
      accountReviewAvailable: true, identityReviewAvailable: true, internationalStaffReadAvailable: true
    });
  const admin = await render('ADMIN', true);
  assert.match(admin, /<h2>App modules<\/h2>/);
  assert.match(admin, /href="\/launchpad\/apps\/example"/);
  for (const [role, isAdmin] of [['Teacher', true], ['Teacher', false], ['Student', true], ['Student', false], ['Staff', false]]) {
    const html = await render(role, isAdmin);
    assert.doesNotMatch(html, /<h2>App modules<\/h2>/);
    assert.doesNotMatch(html, /href="\/launchpad\/apps\/example"/);
  }
  const teacher = await render('Teacher', true);
  assert.match(teacher, /href="\/international-school\/account-reviews"/);
  assert.match(teacher, /href="\/international-school\/reports-view"/);
});

test('account review page displays queued details as text and saves a selected decision', async () => {
  const element = () => ({
    children: [], handlers: {}, textContent: '', value: '', disabled: false,
    addEventListener(name, callback) { this.handlers[name] = callback; },
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; }
  });
  const nodes = { 'load-account-reviews': element(), 'account-review-status': element(),
    'account-review-list': element() };
  const requests = [];
  const script = fs.readFileSync(path.join(__dirname, '..', 'public', 'international-account-reviews.js'), 'utf8');
  vm.runInNewContext(script, {
    document: { getElementById: (id) => nodes[id], createElement: element },
    window: { confirm: () => true },
    fetch: async (url, options) => {
      requests.push({ url, options });
      if (url.endsWith('queue')) return { ok: true, json: async () => ({ accounts: [{
        uid: 'account-a', decision: 'pending', revision: 'a'.repeat(64),
        account: { uid: 'account-a', email: 'person@example.test', disabled: false },
        historical: { uid: 'account-a', name: '<Student>', email: null, role: 'student' }
      }] }) };
      return { ok: true };
    }
  });
  await new Promise(setImmediate);
  assert.equal(requests.filter((entry) => entry.url.endsWith('queue')).length, 1);
  const article = nodes['account-review-list'].children[0];
  assert.equal(article.children[0].textContent, '<Student>');
  const form = article.children[3];
  const select = form.children[0].children[0];
  select.value = 'former-student';
  await form.handlers.submit({ preventDefault() {} });
  const request = requests.find((entry) => entry.url.endsWith('decision'));
  assert.deepEqual(JSON.parse(request.options.body), {
    uid: 'account-a', decision: 'former-student', revision: 'a'.repeat(64), confirmed: true
  });
});

test('account review queue reports automatic load errors and can be reloaded', async () => {
  const element = () => ({
    children: [], handlers: {}, textContent: '', disabled: false,
    addEventListener(name, callback) { this.handlers[name] = callback; },
    replaceChildren(...children) { this.children = children; }
  });
  const nodes = { 'load-account-reviews': element(), 'account-review-status': element(),
    'account-review-list': element() };
  let attempts = 0;
  const script = fs.readFileSync(path.join(__dirname, '..', 'public', 'international-account-reviews.js'), 'utf8');
  vm.runInNewContext(script, {
    document: { getElementById: (id) => nodes[id] },
    fetch: async () => (++attempts === 1 ? { ok: false } : { ok: true, json: async () => ({ accounts: [] }) })
  });
  await new Promise(setImmediate);
  assert.match(nodes['account-review-status'].textContent, /unavailable/);
  assert.equal(nodes['load-account-reviews'].disabled, false);
  await nodes['load-account-reviews'].handlers.click();
  assert.equal(attempts, 2);
  assert.match(nodes['account-review-status'].textContent, /No accounts/);
});

test('student identity lookup projects only selected historical fields', async () => {
  let exists = true;
  const db = { collection: (name) => {
    assert.equal(name, 'users');
    return { doc: (id) => {
      assert.equal(id, 'original-uid');
      return { get: async () => ({ exists, data: () => ({
        name: 'Test Student', email: 'historical@example.test', role: 'student', isActive: true, password: 'secret'
      }) }) };
    } };
  } };
  assert.deepEqual(await readStudentRecord(db, 'original-uid'), {
    uid: 'original-uid', name: 'Test Student', email: 'historical@example.test', role: 'student', isActive: true
  });
  exists = false;
  assert.equal(await readStudentRecord(db, 'original-uid'), null);
});

test('test student identity review is read-only, exact and restricted to approved staff', async () => {
  const env = {
    INTERNATIONAL_SCHOOL_API_ENABLED: 'true', INTERNATIONAL_STUDENT_IDENTITY_REVIEW_ENABLED: 'true',
    INTERNATIONAL_FIREBASE_PROJECT_ID: 'whs-international-test'
  };
  let user = { id: 'staff-1' };
  let roles = { roles: [], module_roles: ['teacher'] };
  let rows = [{ id: 'core-id', email: 'student@westlandhigh.school.nz', display_name: 'Test Student',
    is_active: true, has_student_role: true, secret: 'not returned' }];
  let record = { uid: 'original-uid', name: 'Test Student', email: null, role: 'student', isActive: true };
  let kamarRows = [{ id_number: '123', first_name: 'Test', last_name: 'Student',
    email_school: 'student@westlandhigh.school.nz', secret: 'not returned' }];
  let failed = false;
  let kamarFailed = false;
  let lookups = 0;
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.json());
  app.use((req, res, next) => { req.user = user; next(); });
  app.use('/international-school', createInternationalSchoolRouter({
    env, authorise: async () => roles,
    dbQuery: async (sql, params) => {
      lookups += 1;
      assert.match(sql, /LOWER\(TRIM\(u\.email\)\)=LOWER\(\$1\)/);
      assert.deepEqual(params, ['Student@westlandhigh.school.nz']);
      if (failed) throw new Error('sensitive database failure');
      return { rows };
    },
    directoryQuery: async (sql, params) => {
      assert.match(sql, /FROM student_details_upload/);
      assert.match(sql, /status='Current'/);
      assert.match(sql, /LOWER\(TRIM\(email_school\)\)=LOWER\(\$1\)/);
      assert.deepEqual(params, ['Student@westlandhigh.school.nz']);
      if (kamarFailed) throw new Error('sensitive KAMAR failure');
      return { rows: kamarRows };
    },
    service: {
      studentRecord: async (uid) => { assert.equal(uid, 'original-uid'); return record; },
      studentIdentityLinks: async (id) => ({ coreUserId: id, schoolLink: null, studentLink: null })
    }
  }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const base = `http://127.0.0.1:${server.address().port}/international-school`;
  const body = { schoolEmail: ' Student@westlandhigh.school.nz ', studentUid: 'original-uid' };
  const post = (value) => fetch(`${base}/student-identity-review`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value)
  });
  try {
    for (const approved of [
      { roles: [], module_roles: ['teacher'] }, { roles: [], module_roles: ['lead-teacher'] },
      { roles: ['ADMIN'], module_roles: [] }
    ]) {
      roles = approved;
      assert.equal((await fetch(`${base}/student-identity`)).status, 200);
      assert.equal((await fetch(`${base}/student-identity.js`)).status, 200);
      const response = await post(body);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await response.json(), {
        schoolAccount: { id: 'core-id', email: 'student@westlandhigh.school.nz', displayName: 'Test Student',
          isActive: true, hasStudentRole: true },
        kamarStudent: { status: 'matched', studentId: '123', firstName: 'Test', lastName: 'Student',
          email: 'student@westlandhigh.school.nz' },
        student: record, links: { coreUserId: 'core-id', schoolLink: null, studentLink: null }
      });
    }
    kamarRows = [];
    assert.deepEqual((await (await post(body)).json()).kamarStudent, { status: 'not-found' });
    kamarRows = [{ id_number: '123' }, { id_number: '456' }];
    assert.deepEqual((await (await post(body)).json()).kamarStudent, { status: 'ambiguous' });
    kamarRows = [{ id_number: '' }];
    assert.deepEqual((await (await post(body)).json()).kamarStudent, { status: 'incomplete' });
    kamarFailed = true;
    const kamarFailure = await post(body);
    assert.equal(kamarFailure.status, 503);
    assert.doesNotMatch(await kamarFailure.text(), /sensitive KAMAR failure/);
    kamarFailed = false;
    kamarRows = [];
    const beforeInvalid = lookups;
    for (const invalid of [
      { ...body, schoolEmail: 'parent@example.org' },
      { ...body, studentUid: '../other' }, { ...body, studentUid: '__reserved__' }
    ]) assert.equal((await post(invalid)).status, 400);
    assert.equal(lookups, beforeInvalid);
    rows = [];
    record = null;
    assert.deepEqual(await (await post(body)).json(), {
      schoolAccount: null, kamarStudent: { status: 'not-found' }, student: null,
      links: { coreUserId: null, schoolLink: null, studentLink: null }
    });
    rows = [{ id: 'one' }, { id: 'two' }];
    assert.equal((await post(body)).status, 409);
    failed = true;
    const failure = await post(body);
    assert.equal(failure.status, 503);
    assert.doesNotMatch(await failure.text(), /sensitive database failure/);
    failed = false;
    for (const denied of [['technician'], ['student'], []]) {
      roles = { roles: [], module_roles: denied };
      assert.equal((await post(body)).status, 403);
      assert.equal((await fetch(`${base}/student-identity`)).status, 403);
      assert.equal((await fetch(`${base}/student-identity.js`)).status, 403);
    }
    user = null;
    assert.equal((await fetch(`${base}/student-identity`, { redirect: 'manual' })).status, 302);
    assert.equal((await post(body)).status, 401);
    user = { id: 'staff-1', is_active: false };
    assert.equal((await post(body)).status, 401);
    user = { id: 'staff-1' };
    roles = { roles: [], module_roles: ['teacher'] };
    env.INTERNATIONAL_STUDENT_IDENTITY_REVIEW_ENABLED = 'false';
    assert.equal((await post(body)).status, 503);
    assert.equal((await fetch(`${base}/student-identity.js`)).status, 503);
    env.INTERNATIONAL_STUDENT_IDENTITY_REVIEW_ENABLED = 'true';
    env.INTERNATIONAL_FIREBASE_PROJECT_ID = 'live-project';
    assert.equal((await post(body)).status, 503);
    assert.equal((await fetch(`${base}/student-identity`)).status, 503);
    env.INTERNATIONAL_FIREBASE_PROJECT_ID = 'whs-international-test';
    env.INTERNATIONAL_SCHOOL_API_ENABLED = 'false';
    assert.equal((await post(body)).status, 503);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('student identity review displays KAMAR evidence without treating it as an identity link', async () => {
  const ids = ['student-identity-form', 'school-email', 'student-uid', 'identity-status', 'identity-review',
    'identity-school', 'identity-kamar', 'identity-international', 'identity-links', 'identity-actions-note',
    'identity-actions', 'identity-verified', 'identity-approve', 'identity-revoke'];
  const nodes = Object.fromEntries(ids.map((id) => [id, {
    textContent: '', value: '', hidden: false, disabled: false, checked: false, handlers: {},
    addEventListener(name, handler) { this.handlers[name] = handler; }
  }]));
  const submit = { disabled: false };
  nodes['student-identity-form'].querySelector = () => submit;
  nodes['school-email'].value = 'student@westlandhigh.school.nz';
  nodes['student-uid'].value = 'student-a';
  let kamarStudent = { status: 'matched', studentId: '123', firstName: 'Test',
    lastName: '<Student>', email: 'student@westlandhigh.school.nz' };
  const script = fs.readFileSync(path.join(__dirname, '..', 'public', 'international-student-identity.js'), 'utf8');
  vm.runInNewContext(script, {
    document: { getElementById: (id) => nodes[id] },
    fetch: async () => ({ ok: true, json: async () => ({
      schoolAccount: null, student: null, kamarStudent,
      links: { coreUserId: null, schoolLink: null, studentLink: null }
    }) })
  });
  const review = () => nodes['student-identity-form'].handlers.submit({ preventDefault() {} });
  await review();
  assert.match(nodes['identity-kamar'].textContent, /Test <Student>.*student ID: 123/);
  assert.equal(nodes['identity-actions'].hidden, true);
  kamarStudent = { status: 'ambiguous' };
  await review();
  assert.match(nodes['identity-kamar'].textContent, /More than one current KAMAR student/);
});

test('live student identity page confirms approvals and revocations separately', async () => {
  const ids = ['student-identity-form', 'school-email', 'student-uid', 'identity-status', 'identity-review',
    'identity-school', 'identity-kamar', 'identity-international', 'identity-links', 'identity-actions-note',
    'identity-actions', 'identity-verified', 'identity-approve', 'identity-revoke'];
  const nodes = Object.fromEntries(ids.map((id) => [id, {
    textContent: '', value: '', hidden: false, disabled: false, checked: false, handlers: {},
    addEventListener(name, handler) { this.handlers[name] = handler; }
  }]));
  nodes['identity-actions'].dataset = { live: 'true' };
  nodes['student-identity-form'].querySelector = () => ({ disabled: false });
  nodes['school-email'].value = 'student@westlandhigh.school.nz';
  nodes['student-uid'].value = 'student-a';
  const requests = [];
  let confirmation;
  let linkState = 'none';
  let confirmChange = true;
  const script = fs.readFileSync(path.join(__dirname, '..', 'public', 'international-student-identity.js'), 'utf8');
  vm.runInNewContext(script, {
    document: { getElementById: (id) => nodes[id] },
    window: { confirm: (message) => { confirmation = message; return confirmChange; } },
    fetch: async (url, options) => {
      requests.push({ url, body: JSON.parse(options.body) });
      return { ok: true, json: async () => url.endsWith('-review') ? {
        schoolAccount: { id: 'core-id', email: 'student@westlandhigh.school.nz', displayName: 'Student',
          isActive: true, hasStudentRole: true },
        kamarStudent: { status: 'matched', studentId: '123', firstName: 'Test',
          lastName: 'Student', email: 'student@westlandhigh.school.nz' },
        student: { uid: 'student-a', name: 'Student', email: null, role: 'student', isActive: true },
        links: linkState !== 'none' ? { coreUserId: 'core-id',
          schoolLink: { studentUid: 'student-a', active: linkState === 'active' },
          studentLink: { coreUserId: 'core-id', active: linkState === 'active' } }
          : { coreUserId: 'core-id', schoolLink: null, studentLink: null }, reviewToken: 'token'
      } : { link: { active: JSON.parse(options.body).action === 'approve' } } };
    }
  });
  await nodes['student-identity-form'].handlers.submit({ preventDefault() {} });
  assert.equal(nodes['identity-actions'].hidden, false);
  assert.equal(nodes['identity-approve'].disabled, true);
  nodes['identity-verified'].checked = true;
  nodes['identity-verified'].handlers.change();
  assert.equal(nodes['identity-approve'].disabled, false);
  await nodes['identity-approve'].handlers.click();
  assert.match(confirmation, /Approve the live link/);
  assert.equal(requests[1].url, '/international-school/student-identity-change');
  assert.equal(requests[1].body.identityVerified, true);
  assert.equal(requests[1].body.action, 'approve');
  assert.match(nodes['identity-status'].textContent, /Live identity link updated and audited/);
  linkState = 'active';
  await nodes['student-identity-form'].handlers.submit({ preventDefault() {} });
  assert.equal(nodes['identity-revoke'].disabled, false);
  assert.equal(nodes['identity-approve'].disabled, true);
  confirmChange = false;
  await nodes['identity-revoke'].handlers.click();
  assert.equal(requests.length, 3);
  confirmChange = true;
  await nodes['identity-revoke'].handlers.click();
  assert.match(confirmation, /Revoke the live link/);
  assert.equal(requests[3].body.action, 'revoke');
  assert.equal(requests[3].body.confirmed, true);
  assert.equal(requests[3].body.identityVerified, false);
  assert.match(nodes['identity-status'].textContent, /Live identity link updated and audited/);
  linkState = 'inactive';
  await nodes['student-identity-form'].handlers.submit({ preventDefault() {} });
  assert.match(nodes['identity-links'].textContent, /active: no/);
  assert.equal(nodes['identity-revoke'].disabled, true);
  nodes['identity-verified'].checked = true;
  nodes['identity-verified'].handlers.change();
  assert.equal(nodes['identity-approve'].disabled, false);
});

test('student identity links enforce one-to-one mappings and atomically audit changes', async () => {
  const coreA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const coreB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const records = new Map([
    ['users/student-a', { name: 'Student A', role: 'student', isActive: true }],
    ['users/student-b', { name: 'Student B', role: 'student', isActive: true }]
  ]);
  let auditFails = false;
  const db = {
    collection: (name) => ({ doc: (id) => ({
      key: `${name}/${id}`, get: async () => ({
        exists: records.has(`${name}/${id}`), data: () => records.get(`${name}/${id}`)
      })
    }) }),
    runTransaction: async (run) => {
      const writes = [];
      const tx = {
        get: async (ref) => ({ exists: records.has(ref.key), data: () => records.get(ref.key) }),
        set: (ref, value) => writes.push(['set', ref.key, value]),
        update: (ref, value) => writes.push(['update', ref.key, value]),
        create: (ref, value) => {
          if (auditFails) throw new Error('audit unavailable');
          writes.push(['set', ref.key, value]);
        }
      };
      const result = await run(tx);
      for (const [action, key, value] of writes) {
        records.set(key, action === 'update' ? { ...records.get(key), ...value } : value);
      }
      return result;
    }
  };
  const review = async (coreUserId, studentUid) => {
    const links = await readStudentIdentityLinks(db, coreUserId, studentUid);
    const student = await readStudentRecord(db, studentUid);
    return {
      coreUserId, studentUid, schoolLinkHash: reviewDigest(links.schoolLink),
      studentLinkHash: reviewDigest(links.studentLink), studentHash: reviewDigest(student)
    };
  };
  const initial = await review(coreA, 'student-a');
  auditFails = true;
  await assert.rejects(changeStudentIdentityLink(db, initial, 'approve', 'staff-1', 'event-1'), /audit unavailable/);
  assert.equal(records.has(`international_student_links_by_core/${coreA}`), false);
  assert.equal(records.has('international_student_links_by_student/student-a'), false);
  auditFails = false;
  assert.deepEqual(await changeStudentIdentityLink(db, initial, 'approve', 'staff-1', 'event-1'), { active: true });
  assert.deepEqual(await readStudentIdentityLinks(db, coreA, 'student-a'), {
    coreUserId: coreA, schoolLink: { studentUid: 'student-a', active: true, revision: 'event-1' },
    studentLink: { coreUserId: coreA, active: true, revision: 'event-1' }
  });
  const audit = records.get('international_student_link_audit/event-1');
  assert.deepEqual({ actorId: audit.actorId, coreUserId: audit.coreUserId, studentUid: audit.studentUid,
    action: audit.action, reviewConfirmed: audit.reviewConfirmed, identityVerified: audit.identityVerified },
  { actorId: 'staff-1', coreUserId: coreA, studentUid: 'student-a', action: 'approve', reviewConfirmed: true, identityVerified: true });
  await assert.rejects(changeStudentIdentityLink(db, initial, 'approve', 'staff-1', 'event-2'), { code: 'link-review-conflict' });
  await assert.rejects(changeStudentIdentityLink(db, await review(coreB, 'student-a'), 'approve', 'staff-1', 'event-3'), { code: 'link-review-conflict' });
  await assert.rejects(changeStudentIdentityLink(db, await review(coreA, 'student-b'), 'approve', 'staff-1', 'event-4'), { code: 'link-review-conflict' });
  await assert.rejects(changeStudentIdentityLink(db, await review(coreB, 'student-a'), 'revoke', 'staff-1', 'event-5'), { code: 'link-review-conflict' });
  const orphanReview = await review(coreA, 'student-a');
  records.delete('users/student-a');
  assert.equal((await readStudentIdentityLinks(db, null, 'student-a')).coreUserId, coreA);
  auditFails = true;
  await assert.rejects(changeStudentIdentityLink(db, orphanReview, 'revoke', 'staff-1', 'event-6'), /audit unavailable/);
  assert.equal(records.get(`international_student_links_by_core/${coreA}`).active, true);
  assert.equal(records.get('international_student_links_by_student/student-a').active, true);
  auditFails = false;
  assert.deepEqual(await changeStudentIdentityLink(db, orphanReview, 'revoke', 'staff-1', 'event-6'), { active: false });
  assert.deepEqual(await readStudentIdentityLinks(db, coreA, 'student-a'), {
    coreUserId: coreA, schoolLink: { studentUid: 'student-a', active: false, revision: 'event-6' },
    studentLink: { coreUserId: coreA, active: false, revision: 'event-6' }
  });
  assert.equal(records.get('international_student_link_audit/event-6').identityVerified, false);
  records.set('users/student-a', { name: 'Student A', role: 'student', isActive: true });
  const revokedReview = await review(coreA, 'student-a');
  assert.deepEqual(await changeStudentIdentityLink(db, revokedReview, 'approve', 'staff-1', 'event-8'), { active: true });
  await changeStudentIdentityLink(db, await review(coreA, 'student-a'), 'revoke', 'staff-1', 'event-9');
  await assert.rejects(changeStudentIdentityLink(db, revokedReview, 'approve', 'staff-1', 'event-10'),
    { code: 'link-review-conflict' });
  const inactive = await review(coreB, 'student-b');
  records.set('users/student-b', { name: 'Student B', role: 'student', isActive: false });
  await assert.rejects(changeStudentIdentityLink(db, inactive, 'approve', 'staff-1', 'event-7'), { code: 'link-review-conflict' });
  records.set('users/student-b', { name: 'Student B', role: 'student', isActive: true });
  await assert.rejects(changeStudentIdentityLink(db, await review(coreB, 'student-b'), 'approve', 'staff-1', 'event-1'),
    { code: 'link-review-conflict' });
  assert.equal(records.has(`international_student_links_by_core/${coreB}`), false);
});

test('student identity changes require fresh reviewed confirmation and recheck the school account', async () => {
  const coreId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const env = {
    INTERNATIONAL_SCHOOL_API_ENABLED: 'true', INTERNATIONAL_STUDENT_IDENTITY_REVIEW_ENABLED: 'true',
    INTERNATIONAL_STUDENT_IDENTITY_LINK_WRITE_ENABLED: 'true', INTERNATIONAL_FIREBASE_PROJECT_ID: 'whs-international-test'
  };
  let user = { id: 'staff-1' };
  let roles = { roles: [], module_roles: ['teacher'] };
  let account = { id: coreId, email: 'student@westlandhigh.school.nz', display_name: 'Student',
    is_active: true, has_student_role: true };
  let links = { coreUserId: coreId, schoolLink: null, studentLink: null };
  const session = {};
  const calls = [];
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = user; req.session = session; next(); });
  app.use('/international-school', createInternationalSchoolRouter({
    env, authorise: async () => roles, dbQuery: async () => ({ rows: account ? [account] : [] }),
    directoryQuery: async () => ({ rows: [] }),
    service: {
      studentRecord: async () => ({ uid: 'student-a', name: 'Student', email: null, role: 'student', isActive: true }),
      studentIdentityLinks: async () => links,
      changeStudentIdentityLink: async (pending, action, actor, auditId) => {
        calls.push({ pending, action, actor, auditId });
        return { active: action === 'approve' };
      }
    }
  }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const base = `http://127.0.0.1:${server.address().port}/international-school`;
  const post = (route, body) => fetch(base + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const review = async () => (await (await post('/student-identity-review', {
    schoolEmail: 'student@westlandhigh.school.nz', studentUid: 'student-a'
  })).json()).reviewToken;
  const change = (token, extra = {}) => post('/student-identity-change', {
    reviewToken: token, action: 'approve', confirmed: true, identityVerified: true, ...extra
  });
  try {
    let token = await review();
    assert.equal((await change(token, { identityVerified: false })).status, 403);
    assert.equal((await change(token, { confirmed: false })).status, 403);
    roles = { roles: [], module_roles: ['technician'] };
    assert.equal((await change(token)).status, 403);
    roles = { roles: [], module_roles: ['teacher'] };
    user = { id: 'other-staff' };
    assert.equal((await change(token)).status, 403);
    user = { id: 'staff-1' };
    env.INTERNATIONAL_STUDENT_IDENTITY_LINK_WRITE_ENABLED = 'false';
    assert.equal((await change(token)).status, 503);
    env.INTERNATIONAL_STUDENT_IDENTITY_LINK_WRITE_ENABLED = 'true';
    account = { ...account, has_student_role: false };
    assert.equal((await change(token)).status, 409);
    assert.equal(calls.length, 0);
    account = { ...account, has_student_role: true };
    token = await review();
    assert.equal((await post('/student-identity-review', { schoolEmail: 'invalid', studentUid: 'student-a' })).status, 400);
    assert.equal((await change(token)).status, 403);
    token = await review();
    assert.equal((await change(token)).status, 200);
    assert.equal(calls[0].actor, 'staff-1');
    assert.match(calls[0].auditId, /^[0-9a-f]{64}$/);
    assert.equal((await change(token)).status, 403);
    token = await review();
    session.internationalStudentIdentityReview.expiresAt = Date.now() - 1;
    assert.equal((await change(token)).status, 403);
    links = { coreUserId: coreId, schoolLink: { studentUid: 'student-a', active: true },
      studentLink: { coreUserId: coreId, active: true } };
    account = null;
    token = await review();
    assert.equal((await change(token, { action: 'revoke', identityVerified: false })).status, 200);
    assert.equal(calls[1].action, 'revoke');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
