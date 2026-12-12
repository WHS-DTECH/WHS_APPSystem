const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { parentViewCandidates } = require('../src/internationalAccountReview');
const { readStudentPreviewRecord, readParentReports } = require('../src/internationalParent');
const { createInternationalStudentViewRouter } = require('../src/internationalStudentView');

test('parent candidates include only verified active linked accounts for the selected student', async () => {
  const links = [
    { id: 'one', data: () => ({ active: true, studentIds: ['student'] }) },
    { id: 'two', data: () => ({ active: true, studentIds: ['student'] }) },
    { id: 'unverified', data: () => ({ active: true, studentIds: ['student'] }) },
    { id: 'inactive', data: () => ({ active: false, studentIds: ['student'] }) }
  ];
  const db = { collection: name => name === 'users'
    ? { doc: () => ({ get: async () => ({ exists: true, data: () => ({ name: 'Student', role: 'student', isActive: true }) }) }) }
    : { where: (field, operator, uid) => {
      assert.deepEqual([field, operator, uid], ['studentIds', 'array-contains', 'student']);
      return { get: async () => ({ docs: links }) };
    } } };
  const auth = { getUser: async uid => ({ uid, email: `${uid}@example.test`, emailVerified: uid !== 'unverified', disabled: false }) };
  assert.deepEqual(await parentViewCandidates(db, auth, 'student'), [
    { uid: 'one', email: 'one@example.test' }, { uid: 'two', email: 'two@example.test' }
  ]);
});

test('student preview projects only the selected profile and their submitted and draft reports', async () => {
  const student = { name: 'Student', email: 'student@example.test', role: 'student', isActive: true, password: 'must-not-leak' };
  const docs = [
    { data: () => ({ studentId: 'student', monat: 'March', jahr: 2026, report: 'Draft', abgegeben: false, secret: 'private' }) },
    { data: () => ({ studentId: 'student', monat: 'April', jahr: 2026, report: 'Submitted', abgegeben: true }) },
    { data: () => ({ studentId: 'other', report: 'Not this student', abgegeben: true }) }
  ];
  const db = {
    collection: name => name === 'users'
      ? { doc: uid => ({ kind: 'student', uid }) }
      : { where: (field, operator, uid) => ({ kind: 'reports', field, operator, uid }) },
    runTransaction: run => run({ get: async ref => ref.kind === 'student'
      ? { exists: true, data: () => student } : { docs } })
  };
  const result = await readStudentPreviewRecord(db, 'student');
  assert.deepEqual(result.student, { uid: 'student', name: 'Student', email: 'student@example.test', isActive: true });
  assert.deepEqual(result.reports.map(item => [item.report, item.submitted]), [['Draft', false], ['Submitted', true]]);
  assert.doesNotMatch(JSON.stringify(result), /must-not-leak|private|Not this student/);
});

test('parent reports recheck the selected student in the active link', async () => {
  const db = {
    collection: name => name === 'international_parent_links'
      ? { doc: () => ({ kind: 'link' }) }
      : { where: () => ({ kind: 'reports' }) },
    runTransaction: run => run({ get: async ref => ref.kind === 'link'
      ? { exists: true, data: () => ({ active: true, studentIds: ['different-student'] }) }
      : { docs: [] } })
  };
  assert.equal(await readParentReports(db, 'parent', 'student'), null);
});

test('Student View is admin-only, session-bound, read-only and fails closed on audit errors', async () => {
  const env = { INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED: 'true', INTERNATIONAL_STAFF_READ_LIVE_ENABLED: 'true' };
  let user = { id: 'admin', roles: ['ADMIN'], is_active: true };
  let failAudit = false;
  const audit = [];
  const session = {};
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = user; req.session = session; next(); });
  app.use('/view', createInternationalStudentViewRouter({ env, service: {
    students: async () => [{ uid: 'student', name: 'Student', email: null, isActive: true }],
    studentRecord: async uid => uid === 'student' ? { uid, role: 'student' } : null,
    studentPreview: async uid => ({ student: { uid }, reports: [{ report: 'Draft', submitted: false }] }),
    auditStudentView: async (...entry) => { if (failAudit) throw new Error('audit failed'); audit.push(entry); }
  } }));
  const server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  const base = `http://127.0.0.1:${server.address().port}/view`;
  const select = uid => fetch(`${base}/select`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ studentUid: uid }) });
  try {
    assert.equal((await fetch(`${base}/record`)).status, 403);
    assert.equal((await fetch(`${base}/students`)).status, 200);
    assert.equal((await select('missing')).status, 404);
    assert.equal((await select('student')).status, 200);
    assert.equal((await (await fetch(`${base}/record`)).json()).reports[0].submitted, false);
    assert.deepEqual(audit, [['admin', null, 'student-list'], ['admin', 'student', 'select'], ['admin', 'student', 'record']]);
    user = { id: 'admin', roles: ['Teacher'], is_active: true };
    assert.equal((await fetch(`${base}/record`)).status, 403);
    user = { id: 'other-admin', roles: ['ADMIN'], is_active: true };
    assert.equal((await fetch(`${base}/record`)).status, 403);
    user = { id: 'admin', roles: ['ADMIN'], is_active: true };
    session.internationalStudentView.expiresAt = Date.now() - 1;
    assert.equal((await fetch(`${base}/record`)).status, 403);
    assert.equal((await select('student')).status, 200);
    failAudit = true;
    assert.equal((await fetch(`${base}/record`)).status, 503);
    assert.equal((await select('student')).status, 503);
    assert.equal((await fetch(`${base}/record`)).status, 403);
    env.INTERNATIONAL_STAFF_READ_LIVE_ENABLED = 'false';
    assert.equal((await fetch(`${base}/students`)).status, 503);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('student selector renders the chosen profile and draft reports as text', async () => {
  const element = () => ({
    events: {}, children: [], value: '', disabled: false, hidden: false, textContent: '',
    addEventListener(name, callback) { this.events[name] = callback; },
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    querySelector() { return this.button; }
  });
  const ids = ['student-preview-form', 'student-preview-student', 'student-preview-status', 'student-preview-details',
    'student-preview-reports', 'student-preview-name', 'student-preview-profile'];
  const nodes = Object.fromEntries(ids.map(id => [id, element()]));
  nodes['student-preview-form'].button = element();
  const document = { getElementById: id => nodes[id], createElement: element };
  const calls = [];
  const fetch = async (url) => {
    calls.push(url);
    return { ok: true, json: async () => url.endsWith('/students')
      ? { students: [{ uid: 'student', name: 'Student', email: null, isActive: true }] }
      : url.endsWith('/select') ? { selected: true }
        : { student: { uid: 'student', name: '<Student>', email: null, isActive: true },
          reports: [{ month: 'March', year: 2026, submitted: false, report: '<script>text</script>' }] } };
  };
  const window = { renderInternationalContentText: (node, text) => { node.textContent = text; } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'international-student-preview.js'), 'utf8'),
    { document, window, fetch });
  await new Promise(resolve => setImmediate(resolve));
  nodes['student-preview-student'].value = 'student';
  nodes['student-preview-student'].events.change();
  await nodes['student-preview-form'].events.submit({ preventDefault() {} });
  assert.deepEqual(calls, ['/international-student-view/students', '/international-student-view/select', '/international-student-view/record']);
  assert.equal(nodes['student-preview-name'].textContent, '<Student>');
  const report = nodes['student-preview-reports'].children[0];
  assert.equal(report.children[0].textContent, 'March 2026 - Draft / not submitted');
  assert.equal(report.children[1].textContent, '<script>text</script>');
  assert.equal(nodes['student-preview-details'].hidden, false);
});
