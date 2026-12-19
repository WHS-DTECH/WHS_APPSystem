const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const session = require('express-session');
const { createStudentDataCleanupRouter, createTrackerCleanupClient } = require('../src/studentDataCleanup');

test('only an active ADMIN with a reviewed PDF and confirmation can request cleanup', async t => {
  const calls = [];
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
    return body.operation === 'prepare'
      ? { report: Buffer.from('%PDF-fixture').toString('base64'), token: 'fixture', counts: [] }
      : { deleted: [{ label: 'Audit reviews', count: 1 }] };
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
  const html = await page.text();
  const csrf = html.match(/name="csrf" value="([^"]+)"/)[1];
  assert.match(html, /class="button button-primary" href="\/admin\/student-data-cleanup\?continue=1#confirmation">Continue to confirmation/);
  const beforeReview = await fetch(base + '?continue=1', { headers: { cookie } });
  assert.match(await beforeReview.text(), /No current review/);
  const post = (route, data) => fetch(base + route, { method: 'POST', redirect: 'manual',
    headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(data) });
  assert.equal((await post('/delete', { csrf, confirm: 'DELETE STUDENT DATA', reviewed: 'yes' })).status, 409);
  assert.equal((await post('/review', { csrf: 'wrong', year: 'all' })).status, 403);
  const review = await post('/review', { csrf, year: '2025' });
  assert.equal(review.status, 200);
  assert.match(review.headers.get('content-type'), /application\/pdf/);
  assert.equal(calls[0].year, 2025);
  const confirmation = await fetch(base + '?continue=1', { headers: { cookie } });
  const confirmationHtml = await confirmation.text();
  assert.match(confirmationHtml, /Confirm cleanup: 2025/);
  assert.doesNotMatch(confirmationHtml, /No current review/);
  assert.deepEqual(calls.map(call => call.operation), ['prepare']);
  assert.equal((await post('/delete', { csrf, confirm: 'DELETE STUDENT DATA' })).status, 409);
  assert.equal((await post('/cancel', { csrf })).status, 302);
  assert.equal((await post('/delete', { csrf, confirm: 'DELETE STUDENT DATA', reviewed: 'yes' })).status, 409);
  assert.equal((await post('/review', { csrf, year: '2025' })).status, 200);
  assert.equal((await post('/delete', { csrf, confirm: 'DELETE STUDENT DATA', reviewed: 'yes' })).status, 302);
  assert.deepEqual(calls.map(call => call.operation), ['prepare', 'prepare', 'delete']);
  assert.equal(calls[2].token, 'fixture');
  assert.equal((await post('/delete', { csrf, confirm: 'DELETE STUDENT DATA', reviewed: 'yes' })).status, 409);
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
