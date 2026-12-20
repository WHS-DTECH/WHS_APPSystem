const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const express = require('express');
const session = require('express-session');
const { createGuidanceRecoveryRouter } = require('../src/guidanceRecovery');

test('only active Global ADMINs can test and explicitly replace the same Guidance backup', async t => {
  let paused = false, generation = 0, restores = 0;
  const audits = [];
  const counts = { students: 1, custom_options: 0, users: 0, user_roles: 0,
    spreadsheet_sync_config: 0, spreadsheet_uploads: 0 };
  const service = {
    getStatus: async () => ({ paused, generation: String(generation) }),
    setPaused: async value => { if (paused !== value) generation++; paused = value; return { paused }; },
    createBackup: async () => { if (!paused) throw Object.assign(new Error('Pause first.'), { status: 409 }); return Buffer.from('dummy-backup'); },
    testBackup: async () => { if (!paused) throw Object.assign(new Error('Pause first.'), { status: 409 }); return { counts, generation: String(generation) }; },
    restoreBackup: async (bytes, key, testedGeneration, testedCounts) => {
      assert.equal(bytes.toString(), 'dummy-backup');
      assert.equal(key, 'dummy-key');
      assert.equal(testedGeneration, String(generation));
      assert.deepEqual(testedCounts, counts);
      restores++;
    }
  };
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.urlencoded({ extended: false }));
  app.use(session({ secret: 'dummy-session-secret', resave: false, saveUninitialized: false }));
  app.use((req, res, next) => {
    req.isAuthenticated = () => true;
    req.user = { id: '01234567-89ab-cdef-0123-456789abcdef', roles: [req.get('x-role') || 'ADMIN'],
      is_active: req.get('x-inactive') !== 'yes' };
    res.locals.activeRole = 'ADMIN';
    next();
  });
  app.use('/admin/guidance-recovery', createGuidanceRecoveryRouter({
    recovery: service, audit: async event => audits.push(event)
  }));
  const server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/admin/guidance-recovery`;
  assert.equal((await fetch(base, { headers: { 'x-role': 'Teacher' } })).status, 403);
  assert.equal((await fetch(base, { headers: { 'x-inactive': 'yes' } })).status, 403);
  const first = await fetch(base);
  const cookie = first.headers.get('set-cookie').split(';')[0];
  const html = await first.text();
  const csrf = html.match(/name="csrf" value="([^"]+)"/)[1];
  assert.match(html, /Guidance changes are active/);
  const post = (route, fields) => fetch(base + route, { method: 'POST', redirect: 'manual',
    headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) });
  const upload = (route, content, fields = {}) => {
    const body = new FormData();
    body.append('backup', new Blob([content]), 'dummy.whsgba');
    for (const [key, value] of Object.entries({ csrf, recoveryKey: 'dummy-key', ...fields })) body.append(key, value);
    return fetch(base + route, { method: 'POST', redirect: 'manual', headers: { cookie }, body });
  };
  assert.equal((await post('/pause', { csrf: 'wrong' })).status, 403);
  assert.equal((await post('/pause', { csrf })).status, 302);
  assert.equal((await post('/download', { csrf, recoveryKey: 'dummy-key' })).status, 400);
  const download = await post('/download', { csrf, recoveryKey: 'dummy-key', saved: 'yes' });
  assert.equal(download.status, 200);
  assert.equal(await download.text(), 'dummy-backup');
  assert.equal((await upload('/restore', 'dummy-backup', { confirm: 'REPLACE GUIDANCE DATA', understood: 'yes' })).status, 409);
  assert.equal((await upload('/test', 'dummy-backup')).status, 302);
  const review = await fetch(base, { headers: { cookie } });
  assert.match(await review.text(), /Isolated test passed/);
  assert.equal((await upload('/restore', 'different-backup', { confirm: 'REPLACE GUIDANCE DATA', understood: 'yes' })).status, 409);
  assert.equal((await upload('/restore', 'dummy-backup', { confirm: 'wrong', understood: 'yes' })).status, 409);
  assert.equal(restores, 0);
  assert.equal((await post('/resume', { csrf })).status, 302);
  assert.equal((await post('/pause', { csrf })).status, 302);
  assert.equal((await upload('/restore', 'dummy-backup', { confirm: 'REPLACE GUIDANCE DATA', understood: 'yes' })).status, 409);
  assert.equal((await upload('/test', 'dummy-backup')).status, 302);
  assert.equal((await upload('/restore', 'dummy-backup', { confirm: 'REPLACE GUIDANCE DATA', understood: 'yes' })).status, 302);
  assert.equal(restores, 1);
  assert.equal((await upload('/restore', 'dummy-backup', { confirm: 'REPLACE GUIDANCE DATA', understood: 'yes' })).status, 409);
  assert.ok(audits.some(item => item.action === 'restore' && item.phase === 'requested'));
  assert.ok(audits.some(item => item.action === 'restore' && item.phase === 'completed'));
});
