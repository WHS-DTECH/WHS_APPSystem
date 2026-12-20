const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const session = require('express-session');
const { createStudentDataCleanupRouter, createTrackerCleanupClient } = require('../src/studentDataCleanup');
const { createGuidanceRecoveryRouter } = require('../src/guidanceRecovery');

test('Guidance cleanup requires the freshly downloaded, tested backup and explicit confirmation', async t => {
  let paused = true, generation = 0, students = 2, time = 1000000, deleted = 0, auditUnavailable = false;
  const audits = [];
  const service = {
    getStatus: async () => ({ paused, generation: String(generation) }),
    setPaused: async value => { if (paused !== value) generation++; paused = value; return { paused }; },
    createBackup: async () => Buffer.from('fresh-backup'),
    testBackup: async () => ({ generation: String(generation), counts: { students, custom_options: 0,
      users: 0, user_roles: 0, spreadsheet_sync_config: 0, spreadsheet_uploads: 0 } }),
    reviewStudentCleanup: async (expected, count) => {
      if (!paused || expected !== String(generation) || count !== students) {
        throw Object.assign(new Error('Guidance changed.'), { status: 409 });
      }
      return { count };
    },
    deleteStudents: async (expected, count) => {
      if (!paused || expected !== String(generation) || count !== students) {
        throw Object.assign(new Error('Guidance changed.'), { status: 409 });
      }
      deleted += count; students = 0; generation++;
      return { count };
    }
  };
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.urlencoded({ extended: false }));
  app.use(session({ secret: 'test-secret', resave: false, saveUninitialized: false }));
  app.use((req, res, next) => {
    req.isAuthenticated = () => true;
    req.user = { id: '01234567-89ab-cdef-0123-456789abcdef', roles: [req.get('x-role') || 'ADMIN'],
      is_active: req.get('x-inactive') !== 'yes' };
    res.locals.activeRole = 'ADMIN';
    next();
  });
  const audit = async event => {
    if (auditUnavailable && event.action === 'cleanup') throw new Error('Audit unavailable.');
    audits.push(event);
  };
  app.use('/admin/guidance-recovery', createGuidanceRecoveryRouter({ recovery: service, audit, now: () => time }));
  app.use('/admin/student-data-cleanup', createStudentDataCleanupRouter({
    guidanceRecovery: service, guidanceAudit: audit, now: () => time
  }));
  const server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  t.after(() => server.close());
  const root = `http://127.0.0.1:${server.address().port}`;
  const page = await fetch(root + '/admin/student-data-cleanup?module=guidance');
  const cookie = page.headers.get('set-cookie').split(';')[0];
  const html = await page.text();
  assert.match(html, /all Guidance student profiles, including their sessions and notes/);
  assert.match(html, /Uploaded spreadsheet files and their upload records/);
  assert.doesNotMatch(html, /Download required review PDF/);
  const cleanupCsrf = html.match(/name="csrf" value="([^"]+)"/)[1];
  const recoveryPage = await fetch(root + '/admin/guidance-recovery', { headers: { cookie } });
  const recoveryCsrf = (await recoveryPage.text()).match(/name="csrf" value="([^"]+)"/)[1];
  const post = (url, data, headers = {}) => fetch(root + url, { method: 'POST', redirect: 'manual',
    headers: { cookie, 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(data) });
  const review = () => post('/admin/student-data-cleanup/guidance-review', { csrf: cleanupCsrf });
  const remove = (data = {}, headers = {}) => post('/admin/student-data-cleanup/guidance-delete',
    { csrf: cleanupCsrf, confirm: 'DELETE STUDENT DATA', reviewed: 'yes', ...data }, headers);
  const download = () => post('/admin/guidance-recovery/download', { csrf: recoveryCsrf, saved: 'yes', recoveryKey: 'key' });
  const testBackup = content => {
    const body = new FormData();
    body.append('backup', new Blob([content]), 'backup.whsgba');
    body.append('csrf', recoveryCsrf);
    body.append('recoveryKey', 'key');
    return fetch(root + '/admin/guidance-recovery/test', { method: 'POST', redirect: 'manual', headers: { cookie }, body });
  };
  assert.equal((await review()).status, 409);
  assert.equal((await remove()).status, 409);
  assert.equal((await download()).status, 200);
  assert.equal((await testBackup('old-backup')).status, 302);
  assert.equal((await review()).status, 409);
  assert.equal((await testBackup('fresh-backup')).status, 302);
  assert.equal((await review()).status, 302);
  const confirmedPage = await fetch(root + '/admin/student-data-cleanup?module=guidance&continue=1', { headers: { cookie } });
  assert.match(await confirmedPage.text(), /Student profiles to remove: <strong>2<\/strong>/);
  assert.equal((await remove({}, { 'x-role': 'Teacher' })).status, 403);
  assert.equal((await remove({}, { 'x-inactive': 'yes' })).status, 403);
  assert.equal((await remove({ csrf: 'wrong' })).status, 403);
  assert.equal((await remove({ confirm: 'wrong' })).status, 409);
  assert.equal(deleted, 0);
  assert.equal((await post('/admin/student-data-cleanup/cancel', { csrf: cleanupCsrf, module: 'guidance' })).status, 302);
  assert.equal((await remove()).status, 409);
  assert.equal((await review()).status, 302);
  time += 31 * 60 * 1000;
  assert.equal((await remove()).status, 409);
  assert.equal((await download()).status, 200);
  assert.equal((await testBackup('fresh-backup')).status, 302);
  assert.equal((await review()).status, 302);
  await service.setPaused(false);
  await service.setPaused(true);
  assert.equal((await remove()).status, 409);
  assert.equal(deleted, 0);
  assert.equal((await download()).status, 200);
  assert.equal((await testBackup('fresh-backup')).status, 302);
  assert.equal((await review()).status, 302);
  auditUnavailable = true;
  assert.equal((await remove()).status, 503);
  assert.equal(deleted, 0);
  auditUnavailable = false;
  assert.equal((await remove()).status, 302);
  assert.equal(deleted, 2);
  assert.equal(paused, true);
  assert.equal((await remove()).status, 409);
  assert.ok(audits.some(item => item.action === 'cleanup' && item.phase === 'completed' && item.counts.students === 2));
  const result = await fetch(root + '/admin/student-data-cleanup?module=guidance', { headers: { cookie } });
  assert.match(await result.text(), /Guidance Counsellor App cleanup completed/);
});

test('only an active ADMIN can select Tracker, manage sync and confirm a reviewed cleanup', async t => {
  const calls = [];
  let paused = false;
  let invalidResumeResponse = false;
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.urlencoded({ extended: false }));
  app.use(session({ secret: 'test-secret', resave: false, saveUninitialized: false }));
  app.use((req, res, next) => {
    req.isAuthenticated = () => true;
    req.user = { id: '01234567-89ab-cdef-0123-456789abcdef', roles: [req.get('x-role') || 'ADMIN'],
      is_active: req.get('x-inactive') !== 'yes' };
    res.locals.activeRole = 'ADMIN';
    next();
  });
  app.use('/admin/student-data-cleanup', createStudentDataCleanupRouter({ callTracker: async body => {
    calls.push(body);
    if (body.operation === 'sync-status') return { paused };
    if (body.operation === 'pause-sync') { paused = true; return { paused }; }
    if (body.operation === 'resume-sync') {
      if (invalidResumeResponse) return {};
      paused = false;
      return { paused };
    }
    if (body.operation === 'prepare') {
      if (!paused) throw Object.assign(new Error('Pause Student Tracker PDF sync first.'), { status: 409 });
      return { report: Buffer.from('%PDF-fixture').toString('base64'), token: 'fixture', counts: [] };
    }
    return { deleted: [{ label: 'Audit reviews', count: 1 }] };
  } }));
  const server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/admin/student-data-cleanup`;
  const denied = await fetch(base, { headers: { 'x-role': 'Teacher' } });
  assert.equal(denied.status, 403);
  const inactive = await fetch(base, { headers: { 'x-inactive': 'yes' } });
  assert.equal(inactive.status, 403);
  const page = await fetch(base);
  const cookie = page.headers.get('set-cookie').split(';')[0];
  const selectorHtml = await page.text();
  assert.match(selectorHtml, /Choose a module or app/);
  assert.match(selectorHtml, /href="\/admin\/guidance-recovery">Guidance Backup and Restore<\/a>/);
  assert.match(selectorHtml, /Backup and restore does not delete student records/);
  assert.doesNotMatch(selectorHtml, /Download required review PDF/);
  assert.equal((await fetch(base + '?module=other', { headers: { cookie } })).status, 400);
  const selected = await fetch(base + '?module=student-tracker', { headers: { cookie } });
  const html = await selected.text();
  const csrf = html.match(/name="csrf" value="([^"]+)"/)[1];
  assert.match(html, /Pause Student Tracker PDF sync/);
  assert.match(html, /disabled>Download required review PDF/);
  assert.match(html, /class="button button-primary" href="\/admin\/student-data-cleanup\?module=student-tracker&amp;continue=1#confirmation">Continue to confirmation/);
  const beforeReview = await fetch(base + '?module=student-tracker&continue=1', { headers: { cookie } });
  assert.match(await beforeReview.text(), /No current review/);
  const post = (route, data) => fetch(base + route, { method: 'POST', redirect: 'manual',
    headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(data) });
  const module = 'student-tracker';
  const deniedPause = await fetch(base + '/pause-sync', { method: 'POST', redirect: 'manual',
    headers: { cookie, 'content-type': 'application/x-www-form-urlencoded', 'x-role': 'Teacher' },
    body: new URLSearchParams({ csrf, module }) });
  assert.equal(deniedPause.status, 403);
  assert.equal(calls.some(call => call.operation === 'pause-sync'), false);
  const deniedResume = await fetch(base + '/resume-sync', { method: 'POST', redirect: 'manual',
    headers: { cookie, 'content-type': 'application/x-www-form-urlencoded', 'x-role': 'Teacher' },
    body: new URLSearchParams({ csrf, module }) });
  assert.equal(deniedResume.status, 403);
  assert.equal((await post('/resume-sync', { csrf: 'wrong', module })).status, 403);
  assert.equal((await post('/resume-sync', { csrf, module: 'other' })).status, 400);
  const inactiveResume = await fetch(base + '/resume-sync', { method: 'POST', redirect: 'manual',
    headers: { cookie, 'content-type': 'application/x-www-form-urlencoded', 'x-inactive': 'yes' },
    body: new URLSearchParams({ csrf, module }) });
  assert.equal(inactiveResume.status, 403);
  assert.equal(calls.some(call => call.operation === 'resume-sync'), false);
  assert.equal((await post('/delete', { csrf, module, confirm: 'DELETE STUDENT DATA', reviewed: 'yes' })).status, 409);
  assert.equal((await post('/review', { csrf: 'wrong', module, year: 'all' })).status, 403);
  assert.equal((await post('/pause-sync', { csrf, module: 'other' })).status, 400);
  assert.equal((await post('/review', { csrf, module, year: '2025' })).status, 409);
  assert.equal((await post('/pause-sync', { csrf, module })).status, 302);
  const pausedPage = await fetch(base + '?module=student-tracker', { headers: { cookie } });
  const pausedHtml = await pausedPage.text();
  assert.match(pausedHtml, /Student Tracker sync lock/);
  assert.match(pausedHtml, /PDF sync is paused for all users/);
  assert.match(pausedHtml, /action="\/admin\/student-data-cleanup\/resume-sync"/);
  assert.match(pausedHtml, /Resume Student Tracker PDF sync/);
  assert.match(pausedHtml, /Any current cleanup review will need a new PDF/);
  const review = await post('/review', { csrf, module, year: '2025' });
  assert.equal(review.status, 200);
  assert.match(review.headers.get('content-type'), /application\/pdf/);
  assert.equal(calls.filter(call => call.operation === 'prepare').at(-1).year, 2025);
  const confirmation = await fetch(base + '?module=student-tracker&continue=1', { headers: { cookie } });
  const confirmationHtml = await confirmation.text();
  assert.match(confirmationHtml, /Confirm cleanup: 2025/);
  assert.doesNotMatch(confirmationHtml, /No current review/);
  assert.equal(calls.some(call => call.operation === 'delete'), false);
  invalidResumeResponse = true;
  assert.equal((await post('/resume-sync', { csrf, module })).status, 502);
  assert.equal((await post('/delete', { csrf, module, confirm: 'DELETE STUDENT DATA', reviewed: 'yes' })).status, 409);
  invalidResumeResponse = false;
  assert.equal((await post('/review', { csrf, module, year: '2025' })).status, 200);
  assert.equal((await post('/resume-sync', { csrf, module })).status, 302);
  assert.equal(paused, false);
  const resumedPage = await fetch(base + '?module=student-tracker&continue=1', { headers: { cookie } });
  const resumedHtml = await resumedPage.text();
  assert.match(resumedHtml, /PDF sync is active/);
  assert.match(resumedHtml, /disabled>Download required review PDF/);
  assert.match(resumedHtml, /No current review/);
  assert.equal((await post('/pause-sync', { csrf, module })).status, 302);
  assert.equal((await post('/delete', { csrf, module, confirm: 'DELETE STUDENT DATA', reviewed: 'yes' })).status, 409);
  assert.equal((await post('/review', { csrf, module, year: '2025' })).status, 200);
  assert.equal((await post('/delete', { csrf, module, confirm: 'DELETE STUDENT DATA' })).status, 409);
  assert.equal((await post('/cancel', { csrf })).status, 302);
  assert.equal((await post('/delete', { csrf, module, confirm: 'DELETE STUDENT DATA', reviewed: 'yes' })).status, 409);
  assert.equal((await post('/review', { csrf, module, year: '2025' })).status, 200);
  assert.equal((await post('/delete', { csrf, module: 'other', confirm: 'DELETE STUDENT DATA', reviewed: 'yes' })).status, 409);
  assert.equal((await post('/delete', { csrf, module, confirm: 'DELETE STUDENT DATA', reviewed: 'yes' })).status, 302);
  assert.equal(calls.filter(call => call.operation === 'delete')[0].token, 'fixture');
  assert.equal((await post('/delete', { csrf, module, confirm: 'DELETE STUDENT DATA', reviewed: 'yes' })).status, 409);
});

test('Assessment Manager cleanup is selected, paused, reviewed and confirmed independently', async t => {
  let paused = false;
  const calls = [];
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.urlencoded({ extended: false }));
  app.use(session({ secret: 'test-secret', resave: false, saveUninitialized: false }));
  app.use((req, res, next) => {
    req.isAuthenticated = () => true;
    req.user = { id: '01234567-89ab-cdef-0123-456789abcdef', roles: ['ADMIN'], is_active: true };
    res.locals.activeRole = 'ADMIN';
    next();
  });
  app.use('/admin/student-data-cleanup', createStudentDataCleanupRouter({
    callTracker: async () => { throw new Error('Tracker must not be called.'); },
    callAssessment: async body => {
      calls.push(body);
      if (body.operation === 'sync-status') return { paused };
      if (body.operation === 'pause-sync') return { paused: paused = true };
      if (body.operation === 'resume-sync') return { paused: paused = false };
      if (body.operation === 'prepare') {
        if (!paused) throw Object.assign(new Error('Pause audit syncs first.'), { status: 409 });
        return { report: Buffer.from('%PDF-fixture').toString('base64'), token: 'assessment-token', counts: [] };
      }
      return { deleted: [{ label: 'Individual student marking records', count: 2 }] };
    }
  }));
  const server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/admin/student-data-cleanup`;
  const page = await fetch(base + '?module=assessment-manager');
  const cookie = page.headers.get('set-cookie').split(';')[0];
  const html = await page.text();
  const csrf = html.match(/name="csrf" value="([^"]+)"/)[1];
  assert.match(html, /Pause Assessment Manager audit syncs/);
  assert.match(html, /Parent moderation records and non-student moderation checks remain/);
  const module = 'assessment-manager';
  const post = (route, data) => fetch(base + route, { method: 'POST', redirect: 'manual',
    headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrf, module, ...data }) });
  assert.equal((await post('/review', { year: '2026' })).status, 409);
  assert.equal((await post('/pause-sync', {})).status, 302);
  assert.equal((await post('/review', { year: '2026' })).status, 200);
  assert.equal((await post('/delete', { confirm: 'DELETE STUDENT DATA', reviewed: 'yes', module: 'student-tracker' })).status, 409);
  assert.equal((await post('/delete', { confirm: 'DELETE STUDENT DATA', reviewed: 'yes' })).status, 302);
  assert.equal(calls.find(call => call.operation === 'delete').token, 'assessment-token');
  assert.equal(paused, true);
  const result = await fetch(base + '?module=assessment-manager', { headers: { cookie } });
  assert.match(await result.text(), /Assessment Manager cleanup completed/);
});

test('International cleanup requires a paused all-years review and explicit confirmation', async t => {
  let paused = false;
  const calls = [];
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.urlencoded({ extended: false }));
  app.use(session({ secret: 'test-secret', resave: false, saveUninitialized: false }));
  app.use((req, res, next) => {
    req.isAuthenticated = () => true;
    req.user = { id: '01234567-89ab-cdef-0123-456789abcdef', roles: ['ADMIN'], is_active: true };
    res.locals.activeRole = 'ADMIN';
    next();
  });
  app.use('/admin/student-data-cleanup', createStudentDataCleanupRouter({
    callInternational: async body => {
      calls.push(body);
      if (body.operation === 'sync-status') return { paused };
      if (body.operation === 'pause-sync') return { paused: paused = true };
      if (body.operation === 'resume-sync') return { paused: paused = false };
      if (body.year !== null) throw Object.assign(new Error('International cleanup is available for all years only.'), { status: 400 });
      if (!paused) throw Object.assign(new Error('Pause International student changes first.'), { status: 409 });
      if (body.operation === 'prepare') return { report: Buffer.from('%PDF-fixture').toString('base64'),
        token: 'international-token', counts: [] };
      return { deleted: [{ label: 'Student profiles', count: 1 }] };
    }
  }));
  const server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/admin/student-data-cleanup`;
  const page = await fetch(base + '?module=international');
  const cookie = page.headers.get('set-cookie').split(';')[0];
  const html = await page.text();
  const csrf = html.match(/name="csrf" value="([^"]+)"/)[1];
  assert.match(html, /all International student profiles and waiting students/);
  assert.match(html, /including students without dates/);
  assert.match(html, /name="year" value="all"/);
  assert.doesNotMatch(html, /<select id="year"/);
  assert.match(html, /Google Forms, response spreadsheets/);
  const post = (route, data = {}) => fetch(base + route, { method: 'POST', redirect: 'manual',
    headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ csrf, module: 'international', ...data }) });
  assert.equal((await post('/review', { year: 'all' })).status, 409);
  assert.equal((await post('/pause-sync')).status, 302);
  assert.equal((await post('/review', { year: '2026' })).status, 400);
  assert.equal((await post('/review', { year: 'all' })).status, 200);
  assert.equal((await post('/delete', { confirm: 'DELETE STUDENT DATA' })).status, 409);
  assert.equal((await post('/delete', { confirm: 'DELETE STUDENT DATA', reviewed: 'yes' })).status, 302);
  assert.equal(calls.find(call => call.operation === 'delete').token, 'international-token');
});

test('Teacher Planner Attendance offers the approved all-teacher cleanup and pause', async t => {
  let paused = false;
  const calls = [];
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.urlencoded({ extended: false }));
  app.use(session({ secret: 'test-secret', resave: false, saveUninitialized: false }));
  app.use((req, res, next) => {
    req.isAuthenticated = () => true;
    req.user = { id: '01234567-89ab-cdef-0123-456789abcdef', roles: ['ADMIN'], is_active: true };
    res.locals.activeRole = 'ADMIN';
    next();
  });
  app.use('/admin/student-data-cleanup', createStudentDataCleanupRouter({
    callPlanner: async body => {
      calls.push(body);
      if (body.operation === 'sync-status') return { paused };
      if (body.operation === 'pause-sync') return { paused: paused = true };
      if (body.operation === 'resume-sync') return { paused: paused = false };
      if (body.operation === 'prepare') return { report: Buffer.from('%PDF-fixture').toString('base64'), token: 'planner', counts: [] };
      return { deleted: [{ label: 'Attendance marks', count: 1 }] };
    }
  }));
  const server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  t.after(() => server.close());
  const module = 'teacher-planner-attendance';
  const base = `http://127.0.0.1:${server.address().port}/admin/student-data-cleanup`;
  const page = await fetch(base + '?module=' + module);
  const cookie = page.headers.get('set-cookie').split(';')[0];
  const html = await page.text();
  const csrf = html.match(/name="csrf" value="([^"]+)"/)[1];
  assert.match(html, /For all teachers/);
  assert.match(html, /class edits, marks, roster refresh and PDF imports/);
  assert.match(html, /Pause Teacher Planner Attendance changes/);
  const post = (route, data = {}) => fetch(base + route, { method: 'POST', redirect: 'manual',
    headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrf, module, ...data }) });
  assert.equal((await post('/pause-sync')).status, 302);
  assert.equal((await post('/review', { year: 'all' })).status, 200);
  assert.equal((await post('/delete', { confirm: 'DELETE STUDENT DATA', reviewed: 'yes' })).status, 302);
  assert.equal(calls.find(call => call.operation === 'delete').year, null);
  assert.equal(calls.find(call => call.operation === 'delete').token, 'planner');
  const pausedPage = await fetch(base + '?module=' + module, { headers: { cookie } });
  assert.match(await pausedPage.text(), /Resume Teacher Planner Attendance changes/);
  assert.equal((await post('/resume-sync')).status, 302);
});

test('bridge requires its own key and an HTTPS origin', async () => {
  const client = createTrackerCleanupClient({ env: { STUDENT_TRACKER_CLEANUP_BRIDGE_KEY: 'bad',
    STUDENT_TRACKER_MCP_APP_URL: 'https://tracker.example' } });
  await assert.rejects(client({ operation: 'prepare' }), /separate/);
  const insecure = createTrackerCleanupClient({ env: { STUDENT_TRACKER_CLEANUP_BRIDGE_KEY: 'A'.repeat(43),
    STUDENT_TRACKER_MCP_APP_URL: 'http://tracker.example' } });
  await assert.rejects(insecure({ operation: 'prepare' }), /HTTPS origin/);
  const reused = createTrackerCleanupClient({ env: { STUDENT_TRACKER_CLEANUP_BRIDGE_KEY: 'A'.repeat(43),
    STUDENT_TRACKER_MCP_BRIDGE_KEY: 'A'.repeat(43), STUDENT_TRACKER_MCP_APP_URL: 'https://tracker.example' } });
  await assert.rejects(reused({ operation: 'prepare' }), /separate/);
});

test('Core signs the exact cleanup request body for the dedicated endpoint', async () => {
  const key = crypto.randomBytes(32).toString('base64url');
  const client = createTrackerCleanupClient({ env: { STUDENT_TRACKER_CLEANUP_BRIDGE_KEY: key,
    STUDENT_TRACKER_MCP_APP_URL: 'https://tracker.example' }, now: () => 1800000000000,
  fetcher: async (url, options) => {
    const bodyDigest = crypto.createHash('sha256').update(options.body).digest('base64url');
    const expected = crypto.createHmac('sha256', key)
      .update('1800000000000\nPOST\n/integrations/core/student-data-cleanup\n' + bodyDigest).digest('base64url');
    assert.equal(url, 'https://tracker.example/integrations/core/student-data-cleanup');
    assert.equal(options.headers['x-whs-cleanup-digest'], bodyDigest);
    assert.equal(options.headers['x-whs-cleanup-signature'], expected);
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  } });
  assert.deepEqual(await client({ operation: 'prepare', actor: 'example', year: null }), { ok: true });
});
