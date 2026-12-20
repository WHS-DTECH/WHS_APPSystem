const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ejs = require('ejs');
const { parseDocument, DomUtils } = require('htmlparser2');
const { databaseOptions } = require('../src/internationalDatabase');
const { createInternationalProfilesRouter, kamarStudent } = require('../src/internationalProfiles');
const { createInternationalReportingService, periodState } = require('../src/internationalReporting');
const { captureSource, captureDigest } = require('../src/internationalLegacyCapture');

test('Student profiles prioritize timetable and reports while keeping management accessible', () => {
  const template = fs.readFileSync(path.join(__dirname, '..', 'views', 'international-profiles.ejs'), 'utf8');
  const document = parseDocument(ejs.render(template, { profile: true, studentsUrl: '/students' }));
  const findId = id => DomUtils.findOne(node => node.attribs?.id === id, document.children, true);
  const details = findId('profile-details');
  const sections = details.children.filter(node => node.type === 'tag');
  assert.deepEqual(sections.map(node => node.name), ['section', 'section', 'section', 'details']);
  assert.equal(sections[0].attribs['aria-labelledby'], 'attendance-heading');
  assert.equal(sections[1].attribs['aria-labelledby'], 'timetable-heading');
  assert.equal(sections[2].attribs['aria-labelledby'], 'reports-heading');
  assert.equal(Object.hasOwn(sections[3].attribs, 'open'), false);
  for (const id of ['link-school-account', 'link-legacy-records', 'personal-email-form', 'refresh-kamar']) {
    assert.ok(DomUtils.findOne(node => node.attribs?.id === id, sections[3].children, true), `${id} remains available`);
  }
});

test('Parent invitations require the cutover flags, an authorised teacher and explicit relationship confirmation', async () => {
  const env = { INTERNATIONAL_POSTGRES_PROFILES_ENABLED: 'true', APP_BASE_URL: 'https://school.example' };
  let roles = { roles: [], module_roles: ['teacher'] };
  const calls = [];
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = { id: 'teacher', is_active: true }; next(); });
  app.use('/international-school', createInternationalProfilesRouter({
    env, authorise: async () => roles,
    pool: { query: async () => ({ rows: [{}] }) },
    parentService: {
      profileParents: async () => [],
      inviteProfileParent: async (...args) => { calls.push(args); return { invited: true }; },
      revokeProfileParent: async (...args) => { calls.push(args); }
    }
  }));
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const url = `http://127.0.0.1:${server.address().port}/international-school/profiles/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/parents`;
  const post = (body, origin = 'https://school.example', path = '') => fetch(url + path, {
    method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(body)
  });
  try {
    assert.equal((await post({ confirmed: true, relationshipVerified: true })).status, 503);
    env.INTERNATIONAL_PARENT_PROFILE_ENABLED = 'true';
    env.INTERNATIONAL_POSTGRES_REPORTS_ENABLED = 'true';
    assert.equal((await post({ confirmed: true, relationshipVerified: true })).status, 503);
    env.INTERNATIONAL_POSTGRES_CONTENT_ENABLED = 'true';
    assert.equal((await post({ confirmed: true }, 'https://school.example')).status, 400);
    assert.equal((await post({ confirmed: true, relationshipVerified: true }, 'https://other.example')).status, 403);
    roles = { roles: [], module_roles: [] };
    assert.equal((await post({ confirmed: true, relationshipVerified: true })).status, 403);
    roles = { roles: [], module_roles: ['teacher'] };
    assert.equal((await post({ email: 'parent@example.test', confirmed: true, relationshipVerified: true })).status, 200);
    assert.deepEqual(calls[0], ['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'parent@example.test', 'teacher']);
    assert.equal((await post({ parentUid: 'parent', confirmed: true }, 'https://school.example', '/revoke')).status, 200);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('waiting parent registration is independently gated and matched access requires confirmed cutover', async () => {
  const env = { INTERNATIONAL_POSTGRES_PROFILES_ENABLED: 'true', APP_BASE_URL: 'https://school.example' };
  let roles = { roles: [], module_roles: ['teacher'] };
  const calls = [];
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = { id: 'teacher', is_active: true }; next(); });
  app.use(createInternationalProfilesRouter({
    env, authorise: async () => roles, pool: { query: async () => ({ rows: [{}] }) },
    parentService: {
      invitePendingParent: async (...args) => { calls.push(args); return { invited: true }; },
      linkMatchedPendingParent: async (...args) => { calls.push(args); }
    }
  }));
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const base = `http://127.0.0.1:${server.address().port}/profiles/pending/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/parents`;
  const post = (url, body, origin = 'https://school.example') => fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(body)
  });
  try {
    assert.equal((await post(base, { confirmed: true, relationshipVerified: true })).status, 503);
    Object.assign(env, { INTERNATIONAL_WAITING_PARENT_INVITES_ENABLED: 'true',
      INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED: 'true', INTERNATIONAL_PARENT_API_LIVE_ENABLED: 'true' });
    assert.equal((await post(base, { confirmed: true })).status, 400);
    assert.equal((await post(base, { confirmed: true, relationshipVerified: true }, 'https://other.example')).status, 403);
    roles = { roles: [], module_roles: [] };
    assert.equal((await post(base, { confirmed: true, relationshipVerified: true })).status, 403);
    roles = { roles: [], module_roles: ['teacher'] };
    assert.equal((await post(base, { email: 'parent@example.test', confirmed: true, relationshipVerified: true })).status, 200);
    assert.equal((await post(base + '/link', { confirmed: true, identityVerified: true })).status, 503);
    Object.assign(env, { INTERNATIONAL_PARENT_PROFILE_ENABLED: 'true', INTERNATIONAL_POSTGRES_REPORTS_ENABLED: 'true',
      INTERNATIONAL_POSTGRES_CONTENT_ENABLED: 'true' });
    assert.equal((await post(base + '/link', { confirmed: true })).status, 400);
    assert.equal((await post(base + '/link', { parentUid: 'parent', confirmed: true, identityVerified: true })).status, 200);
    assert.deepEqual(calls[1], ['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'parent', 'teacher']);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('Standalone KAMAR overview retains its controls and status', async () => {
  const html = await ejs.renderFile(path.join(__dirname, '..', 'views', 'international-profiles.ejs'),
    { profile: false, studentsUrl: '/students' });
  const document = parseDocument(html);
  for (const id of ['profile-student-filter', 'profile-students-list', 'kamar-search-form', 'profiles-status',
    'pending-student-form', 'pending-students-list', 'pending-status', 'print-students']) {
    assert.equal(DomUtils.findAll(node => node.attribs?.id === id, document.children).length, 1);
  }
});

test('student overview returns saved arrival and leaving dates', async () => {
  const app = express();
  app.use((req, res, next) => { req.user = { id: 'teacher', is_active: true }; next(); });
  app.use(createInternationalProfilesRouter({
    env: { INTERNATIONAL_POSTGRES_PROFILES_ENABLED: 'true' },
    authorise: async () => ({ roles: [], module_roles: ['teacher'] }),
    pool: { query: async sql => ({ rows: [{
      id: 'student', arrival_date: /to_char\(arrival_date,'YYYY-MM-DD'\) AS arrival_date/.test(sql) ? '2026-09-01' : undefined,
      leaving_date: /to_char\(leaving_date,'YYYY-MM-DD'\) AS leaving_date/.test(sql) ? '2027-04-30' : undefined
    }] }) }
  }));
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/profiles`);
    assert.equal(response.status, 200);
    const { students } = await response.json();
    assert.equal(students[0].arrival_date, '2026-09-01');
    assert.equal(students[0].leaving_date, '2027-04-30');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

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

test('Student cards hide KAMAR IDs while retaining ID filtering', async () => {
  function element() {
    return {
      dataset: {}, children: [], events: {}, textContent: '', value: '',
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = items; },
      addEventListener(name, listener) { this.events[name] = listener; }
    };
  }
  const ids = ['international-profiles', 'profiles-status', 'profile-students-list', 'profile-student-filter',
    'kamar-search-form', 'kamar-results', 'pending-student-form', 'pending-students-list', 'pending-status',
    'print-students'];
  const nodes = Object.fromEntries(ids.map(id => [id, element()]));
  nodes['international-profiles'].dataset.returnTo = 'overview';
  nodes['pending-student-form'].querySelector = () => element();
  const document = { getElementById: id => nodes[id], createElement: element, createDocumentFragment: element };
  const student = { id: 'student', first_name: 'Sample', last_name: 'Student',
    school_email: 'sample@example.test', kamar_id: '12345',
    arrival_date: '2026-09-01', leaving_date: '2027-04-30' };
  const fetch = async url => ({ ok: true, json: async () =>
    url.endsWith('/pending') ? { students: [] } : url.endsWith('/pending/sync') ? { matched: 0, ambiguous: 0, ambiguousIds: [] }
      : { students: [student] } });
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'international-profiles.js'), 'utf8'),
    { document, fetch, encodeURIComponent });
  await new Promise(resolve => setImmediate(resolve));
  nodes['profile-student-filter'].value = '12345';
  nodes['profile-student-filter'].events.input();
  const link = nodes['profile-students-list'].children[0].children[0].children[0];
  const details = link.children[1];
  assert.equal(details.textContent, 'sample@example.test');
  assert.equal(link.children[2].textContent, 'Sept 2026 to Apr 2027');
  assert.equal(link.href, '/international-school/profile-view?id=student&returnTo=overview');
  assert.equal(nodes['profiles-status'].textContent, '1 student(s) shown.');
  student.leaving_date = null;
  nodes['profile-student-filter'].events.input();
  assert.equal(nodes['profile-students-list'].children[0].children[0].children[0].children[2].textContent,
    'Sept 2026 to Leaving not set');
  student.arrival_date = null;
  student.leaving_date = '2027-04-30';
  nodes['profile-student-filter'].events.input();
  assert.equal(nodes['profile-students-list'].children[0].children[0].children[0].children[2].textContent,
    'Arrival not set to Apr 2027');
  student.leaving_date = null;
  nodes['profile-student-filter'].events.input();
  assert.equal(nodes['profile-students-list'].children[0].children[0].children[0].children[2].textContent,
    'Dates not set');
});

test('student printout includes filtered names, emails and dates plus the separate waiting list', async () => {
  function element(tag = '') {
    return {
      tag, dataset: {}, children: [], events: {}, textContent: '', value: '', disabled: false,
      classList: { add() {}, remove() {} },
      append(...items) { for (const item of items) { item.parent = this; this.children.push(item); } },
      replaceChildren(...items) { this.children = []; this.append(...items); },
      remove() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); },
      addEventListener(name, listener) { this.events[name] = listener; },
      setAttribute() {}
    };
  }
  const ids = ['international-profiles', 'profiles-status', 'profile-students-list', 'profile-student-filter',
    'kamar-search-form', 'kamar-results', 'pending-student-form', 'pending-students-list', 'pending-status',
    'print-students'];
  const nodes = Object.fromEntries(ids.map(id => [id, element()]));
  nodes['pending-student-form'].querySelector = () => element();
  const document = { getElementById: id => nodes[id], createElement: element,
    createDocumentFragment: () => element('fragment'), body: element('body'), title: 'Student Management' };
  const students = [
    { id: 'one', first_name: 'Sample', last_name: 'Student', school_email: 'sample@example.test', kamar_id: '123',
      arrival_date: '2026-09-01', leaving_date: '2027-04-30' },
    { id: 'two', first_name: 'Other', last_name: 'Student', school_email: 'other@example.test', kamar_id: '456' }
  ];
  const waiting = [{ id: 'waiting', first_name: 'Waiting', last_name: 'Student', personal_email: 'private@example.test' }];
  let releaseSync;
  const sync = new Promise(resolve => { releaseSync = resolve; });
  const fetch = async url => ({ ok: true, json: async () => url.endsWith('/pending') ? { students: waiting }
    : url.endsWith('/pending/sync') ? sync : { students } });
  let printed;
  let afterPrint;
  const window = {
    addEventListener(name, listener) { if (name === 'afterprint') afterPrint = listener; },
    removeEventListener() {},
    print() { printed = document.body.children[0]; afterPrint(); }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'international-profiles.js'), 'utf8'),
    { document, window, fetch, encodeURIComponent });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(nodes['print-students'].disabled, true);
  releaseSync({ matched: 0, ambiguous: 0, ambiguousIds: [] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(nodes['print-students'].disabled, false);
  nodes['profile-student-filter'].value = '123';
  nodes['profile-student-filter'].events.input();
  nodes['print-students'].events.click();
  const text = node => [node.textContent, ...node.children.flatMap(child => text(child))].filter(Boolean);
  assert.deepEqual(text(printed), ['International student list', 'KAMAR students', 'Name', 'School email', 'Arrival to leaving',
    'Sample Student', 'sample@example.test', 'Sept 2026 to Apr 2027', 'Not yet in KAMAR', 'Name', 'Waiting Student']);
  assert.equal(document.body.children.length, 0);
  assert.equal(document.title, 'Student Management');
  nodes['profile-student-filter'].value = '456';
  nodes['profile-student-filter'].events.input();
  nodes['print-students'].events.click();
  assert.deepEqual(text(printed), ['International student list', 'KAMAR students', 'Name', 'School email', 'Arrival to leaving',
    'Other Student', 'other@example.test', 'Dates not set', 'Not yet in KAMAR', 'Name', 'Waiting Student']);
  nodes['profile-student-filter'].value = 'no matching student';
  nodes['profile-student-filter'].events.input();
  nodes['print-students'].events.click();
  assert.deepEqual(text(printed), ['International student list', 'KAMAR students', 'None.',
    'Not yet in KAMAR', 'Name', 'Waiting Student']);
});

test('Historical selections link once and preserve remaining choices after a failure', async () => {
  function element(tag = '') {
    return {
      tag, dataset: {}, children: [], events: {}, textContent: '', value: '', hidden: false, checked: false,
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = items; },
      addEventListener(name, listener) { this.events[name] = listener; }
    };
  }
  const ids = ['international-profiles', 'profiles-status', 'profile-details', 'personal-email',
    'profile-name', 'profile-school-email', 'profile-waiting-record', 'profile-waiting-link',
    'school-account-link', 'profile-legacy', 'legacy-link-section',
    'legacy-suggestions-section', 'legacy-suggestions', 'legacy-suggestions-notice', 'profile-timetable', 'profile-reports',
    'personal-email-form', 'link-school-account', 'school-account-verified', 'legacy-search-form',
    'legacy-results', 'legacy-search', 'link-legacy-records', 'refresh-kamar', 'profile-kamar-refresh',
    'attendance-dates-form', 'attendance-dates-status', 'arrival-date', 'leaving-date'];
  const nodes = Object.fromEntries(ids.map(id => [id, element()]));
  nodes['international-profiles'].dataset = { profile: 'true' };
  const datesButton = element();
  nodes['attendance-dates-form'].querySelector = () => datesButton;
  const linked = new Set();
  let failSecond = true;
  let autoSucceeds = false;
  const writes = [];
  const dateWrites = [];
  const student = {
    id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', first_name: 'Synthetic', last_name: 'Student',
    kamar_status: 'Test', kamar_refreshed_at: '2026-01-01', core_user_id: null, legacy_uids: [],
    arrival_date: '2026-02-01', leaving_date: null, timetable: { mon_p1_1: 'Example class' }
  };
  const fetch = async (url, options) => {
    if (url.endsWith('/attendance-dates')) {
      dateWrites.push(JSON.parse(options.body));
      return { ok: true, json: async () => ({ saved: true }) };
    }
    if (url.endsWith('/school-account/auto')) return autoSucceeds
      ? { ok: true, json: async () => ({ linked: true }) }
      : { ok: false, json: async () => ({ error: 'Account unavailable.' }) };
    if (options.method === 'POST') {
      const body = JSON.parse(options.body);
      writes.push(body);
      if (body.legacyUid === 'history-b' && failSecond) {
        failSecond = false;
        return { ok: false, json: async () => ({ error: 'Record changed.' }) };
      }
      linked.add(body.legacyUid);
      return { ok: true, json: async () => ({ reports: 1, parents: 0 }) };
    }
    if (url.endsWith('/legacy-suggestions')) return { ok: true, json: async () => ({
      students: ['history-a', 'history-b'].map(uid => ({
        uid, name: 'Synthetic Student', email: 'person@example.test',
        active: true, link_status: linked.has(uid) ? 'this-student' : 'unlinked'
      }))
    }) };
    if (url.includes('/legacy-search?')) return { ok: true, json: async () => ({
      students: [{ uid: 'history-a', name: 'Synthetic Student', active: true, link_status: 'unlinked' }]
    }) };
    if (url.endsWith('/reports')) return { ok: true, json: async () => ({
      reports: [{ month: 'May', year: '2026', submitted: true, report: '**School:**\n<script>unsafe</script>' }]
    }) };
    return { ok: true, json: async () => ({ student }) };
  };
  const document = {
    getElementById: id => nodes[id], createElement: element,
    createTextNode: text => ({ textContent: text })
  };
  const window = { location: { search: `?id=${student.id}` } };
  const context = { document, fetch, window, URLSearchParams, URL, encodeURIComponent };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'international-content-text.js'), 'utf8'), context);
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'international-profiles.js'), 'utf8'), context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(nodes['profile-name'].textContent, 'Synthetic Student (test student)');
  assert.equal(nodes['arrival-date'].value, '2026-02-01');
  assert.equal(nodes['leaving-date'].value, '');
  nodes['leaving-date'].value = '2026-12-15';
  await nodes['attendance-dates-form'].events.submit({
    preventDefault() {}, currentTarget: nodes['attendance-dates-form']
  });
  assert.deepEqual(dateWrites[0], { arrivalDate: '2026-02-01', leavingDate: '2026-12-15',
    previousArrivalDate: '2026-02-01', previousLeavingDate: null });
  assert.match(nodes['attendance-dates-status'].textContent, /both arrival and leaving months/);
  assert.equal(datesButton.disabled, false);
  assert.equal(nodes['profile-kamar-refresh'].hidden, true);
  assert.equal(nodes['legacy-suggestions-section'].hidden, false);
  assert.match(nodes['profiles-status'].textContent, /Account unavailable/);
  assert.equal(nodes['legacy-suggestions'].children.length, 2);
  assert.match(nodes['legacy-suggestions-notice'].textContent, /2 possible historical record/);
  const linkButton = nodes['link-legacy-records'];
  await linkButton.events.click({ currentTarget: linkButton });
  assert.equal(writes.length, 0);
  assert.match(nodes['profiles-status'].textContent, /independently verified/);
  nodes['legacy-search'].value = 'synthetic';
  await nodes['legacy-search-form'].events.submit({ preventDefault() {} });
  const first = nodes['legacy-suggestions'].children[0].children[0].children[0];
  const second = nodes['legacy-suggestions'].children[1].children[0].children[0];
  first.checked = true;
  first.events.change();
  assert.equal(nodes['legacy-results'].children[0].children[0].children[0].checked, true);
  second.checked = true;
  second.events.change();
  await linkButton.events.click({ currentTarget: linkButton });
  assert.deepEqual(writes.map(item => item.legacyUid), ['history-a', 'history-b']);
  assert.match(nodes['profiles-status'].textContent, /1 record\(s\) linked.*Record changed/);
  assert.match(nodes['legacy-suggestions'].children[0].children[0].textContent, /Already linked/);
  assert.equal(nodes['legacy-suggestions'].children[1].children[0].children[0].checked, true);
  await linkButton.events.click({ currentTarget: linkButton });
  assert.deepEqual(writes.map(item => item.legacyUid), ['history-a', 'history-b', 'history-b']);
  assert.ok(writes.every(item => item.confirmed && item.identityVerified));
  const report = nodes['profile-reports'].children[0];
  assert.equal(report.children[0].children[1].textContent, 'Submitted');
  assert.equal(report.children[1].children[1].textContent, 'School:');
  assert.match(report.children[1].children[2].textContent, /<script>unsafe<\/script>/);
  const monday = nodes['profile-timetable'].children[0].children[1].children[0];
  assert.equal(monday.children[1].dataset.period, 'P1');
  autoSucceeds = true;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'international-profiles.js'), 'utf8'), context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(nodes['school-account-link'].hidden, true);
  assert.equal(nodes['profiles-status'].textContent, '');
});

test('Attendance dates are validated, authorised and saved with conflict protection', async () => {
  const studentId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  let roles = { roles: [], module_roles: ['teacher'] };
  let found = true;
  const writes = [];
  const client = {
    async query(sql, params) {
      writes.push({ sql, params });
      if (sql.includes('UPDATE international_students')) return { rowCount: found ? 1 : 0 };
      return { rows: [] };
    },
    release() {}
  };
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = { id: 'teacher', is_active: true }; next(); });
  app.use(createInternationalProfilesRouter({
    env: { INTERNATIONAL_POSTGRES_PROFILES_ENABLED: 'true', INTERNATIONAL_POSTGRES_REPORTS_ENABLED: 'true',
      INTERNATIONAL_POSTGRES_CONTENT_ENABLED: 'true', APP_BASE_URL: 'https://school.example' },
    authorise: async () => roles,
    pool: { query: async () => ({ rows: [{}] }), connect: async () => client }
  }));
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const post = (body, origin = 'https://school.example') => fetch(
    `http://127.0.0.1:${server.address().port}/profiles/${studentId}/attendance-dates`, {
      method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(body)
    });
  const dates = { arrivalDate: '2026-04-30', leavingDate: '2027-01-02',
    previousArrivalDate: null, previousLeavingDate: null };
  try {
    assert.equal((await post(dates, 'https://other.example')).status, 403);
    roles = { roles: [], module_roles: [] };
    assert.equal((await post(dates)).status, 403);
    roles = { roles: [], module_roles: ['teacher'] };
    assert.equal((await post({ ...dates, arrivalDate: '2026-02-30' })).status, 400);
    assert.equal((await post({ ...dates, leavingDate: '2026-04-01' })).status, 400);
    assert.equal((await post({ ...dates, previousArrivalDate: undefined })).status, 400);
    assert.equal((await post(dates)).status, 200);
    const update = writes.find(item => item.sql.includes('UPDATE international_students'));
    assert.match(update.sql, /IS NOT DISTINCT FROM/);
    assert.deepEqual(update.params, [studentId, '2026-04-30', '2027-01-02', null, null]);
    assert.ok(writes.some(item => item.sql.includes("'attendance-dates'")));
    found = false;
    assert.equal((await post(dates)).status, 409);
    assert.equal(writes.filter(item => item.sql.includes("'attendance-dates'")).length, 1);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('Automatic school-account linking uses the unique KAMAR email and prepares an active Core account', async () => {
  const studentId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const actorId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  let matches = [{ id_number: '123' }];
  const account = { id: actorId, email: 'student@westlandhigh.school.nz', is_active: true, has_student_role: true };
  let accounts = [account];
  const coreWrites = [];
  let profileEmail = 'student@westlandhigh.school.nz';
  const writes = [];
  const client = {
    async query(sql, params) {
      writes.push({ sql, params });
      return { rows: [{ id: studentId }], rowCount: 1 };
    },
    release() {}
  };
  const pool = {
    async query() { return { rows: [{ kamar_id: '123', school_email: profileEmail, core_user_id: null }] }; },
    async connect() { return client; }
  };
  const directoryQuery = async sql => {
    if (sql.includes('SELECT id_number FROM')) return { rows: matches };
    if (sql.includes('student_details_upload')) return { rows: [{
      id_number: '123', first_name: 'Sample', last_name: 'Student',
      email_school: 'student@westlandhigh.school.nz', status: 'Current'
    }] };
    return { rows: [] };
  };
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = { id: actorId, is_active: true }; next(); });
  app.use('/international-school', createInternationalProfilesRouter({
    env: { INTERNATIONAL_POSTGRES_PROFILES_ENABLED: 'true', APP_BASE_URL: 'https://school.example' },
    authorise: async () => ({ module_roles: ['teacher'] }), directoryQuery,
    dbQuery: async (sql, params) => {
      if (sql.includes('INSERT INTO users')) {
        coreWrites.push(params);
        accounts = [{ ...account, has_student_role: false }];
        return { rows: [] };
      }
      return { rows: accounts };
    }, pool
  }));
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const url = `http://127.0.0.1:${server.address().port}/international-school/profiles/${studentId}/school-account/auto`;
  const post = () => fetch(url, { method: 'POST', headers: {
    'content-type': 'application/json', origin: 'https://school.example'
  }, body: '{}' });
  try {
    matches = [{ id_number: '123' }, { id_number: '456' }];
    assert.equal((await post()).status, 409);
    matches = [{ id_number: '456' }];
    assert.equal((await post()).status, 409);
    matches = [{ id_number: '123' }];
    accounts = [{ ...account, is_active: false }];
    assert.equal((await post()).status, 409);
    accounts = [account, { ...account, id: studentId }];
    assert.equal((await post()).status, 409);
    accounts = [{ ...account, email: 'Student@westlandhigh.school.nz' }];
    assert.equal((await post()).status, 409);
    accounts = [account];
    profileEmail = 'other@westlandhigh.school.nz';
    assert.equal((await post()).status, 409);
    assert.equal(writes.length, 0);
    assert.equal(coreWrites.length, 0);
    profileEmail = 'student@westlandhigh.school.nz';
    accounts = [{ ...account, has_student_role: false }];
    assert.equal((await post()).status, 200);
    accounts = [];
    assert.equal((await post()).status, 200);
    assert.deepEqual(coreWrites, [['student@westlandhigh.school.nz', 'Sample Student']]);
    assert.ok(writes.some(item => /UPDATE international_students SET core_user_id/.test(item.sql)));
    assert.ok(writes.some(item => item.params?.includes('auto-link-school-account')));
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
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
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.json());
  app.use((req, res, next) => { req.user = user; next(); });
  const env = { INTERNATIONAL_POSTGRES_PROFILES_ENABLED: 'true', APP_BASE_URL: 'https://school.example' };
  app.use('/international-school', createInternationalProfilesRouter({
    env,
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
    const profileView = `http://127.0.0.1:${server.address().port}/international-school/profile-view?returnTo=overview`;
    assert.match(await (await fetch(profileView)).text(), /href="\/international-school\/postgres-students-view"/);
    env.INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED = 'true';
    env.INTERNATIONAL_STAFF_READ_LIVE_ENABLED = 'true';
    assert.match(await (await fetch(profileView)).text(), /href="\/international-school\/students-view"/);
    assert.equal((await (await fetch(suggestions)).json()).students[0].uid, 'history');
    coreUserId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    assert.equal((await (await fetch(suggestions)).json()).students[0].uid, 'history');
    roles = { roles: [], module_roles: [] };
    assert.equal((await fetch(base)).status, 403);
    assert.equal((await fetch(suggestions)).status, 403);
    assert.equal((await fetch(`${base}/pending`)).status, 403);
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
