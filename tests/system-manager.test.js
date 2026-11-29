const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const session = require('express-session');
const path = require('node:path');
const fs = require('node:fs/promises');
const { createSystemDiagnostics, createSystemManagerRouter, readContainerMemory, readProcesses, validateIncident } = require('../src/systemManager');

const missing = () => { throw Object.assign(new Error('Missing'), { code: 'ENOENT' }); };
const incident = { title: 'Memory incident', occurredAt: '2026-11-30T07:51:00+13:00', status: 'Investigating',
  symptoms: '502 responses', cause: 'Render reported memory limit exceeded.', actions: '', outcome: '' };
const collectorOptions = {
  env: { DATABASE_URL: 'postgres://private:secret@private-db.example/core', GOOGLE_CLIENT_SECRET: 'secret-google',
    GOOGLE_CLIENT_ID: 'secret-client', RENDER_GIT_COMMIT: 'a'.repeat(40), SESSION_SECRET: 'secret-session' },
  containerMemory: async () => ({ usedBytes: 450 * 1048576, limitBytes: 512 * 1048576, percent: 87.9, status: 'Available' }),
  processTree: async () => ({ rows: [{ pid: 1, parentPid: 0, name: 'node', rssBytes: 200 * 1048576 }], status: 'Available' }),
  hosted: () => [{ slug: 'test', name: 'Hosted Test', mountPath: '/apps/test', pid: 2, workers: 2, state: 'Started; readiness not checked' }],
  now: () => new Date('2026-11-30T00:00:00Z'), uptime: () => 120,
  memoryUsage: () => ({ rss: 200 * 1048576, heapUsed: 100, heapTotal: 200, external: 50, arrayBuffers: 10 })
};

test('container memory uses cgroup limits, supports v1, and does not guess when unavailable', async () => {
  const result = await readContainerMemory(async filename => filename.endsWith('.current') ? '450' : '512');
  assert.equal(result.percent, 87.9);
  assert.equal(result.limitBytes, 512);
  const v1 = await readContainerMemory(async filename => {
    if (!filename.includes('/memory/')) return missing();
    return filename.endsWith('usage_in_bytes') ? '256' : '512';
  });
  assert.equal(v1.percent, 50);
  assert.equal((await readContainerMemory(missing)).usedBytes, null);
  const unlimited = await readContainerMemory(async filename => filename.endsWith('.current') ? '450' : 'max');
  assert.equal(unlimited.percent, null);
  const invalid = await readContainerMemory(async () => 'invalid');
  assert.match(invalid.status, /could not be read/);
  assert.match((await readContainerMemory(async filename => filename.endsWith('.current') ? '450' : 'invalid')).status, /could not be read/);
});

test('process diagnostics include only Core descendants and RSS, not command lines or unrelated processes', async () => {
  const files = {
    '/proc/10/stat': '10 (node) S 1 0', '/proc/11/stat': '11 (python) S 10 0',
    '/proc/12/stat': '12 (python worker) S 11 0', '/proc/13/stat': '13 (unrelated) S 1 0',
    '/proc/10/status': 'VmRSS:\t100 kB\n', '/proc/11/status': 'VmRSS:\t200 kB\n', '/proc/12/status': 'VmRSS:\t150 kB\n'
  };
  const result = await readProcesses({ pid: 10, readdir: async () => ['10', '11', '12', '13', 'self'],
    readFile: async filename => { assert.ok(!filename.endsWith('/cmdline')); return files[filename] || missing(); } });
  assert.deepEqual(result.rows.map(row => row.pid), [11, 12, 10]);
  assert.equal(result.rows[0].rssBytes, 200 * 1024);
  assert.equal((await readProcesses({ readdir: async () => missing() })).rows.length, 0);
});

test('recorder persists sanitized snapshots, prunes seven-day history and prevents overlapping captures', async () => {
  const calls = [], timers = [];
  let fail = false, release;
  const diagnostics = createSystemDiagnostics({ ...collectorOptions,
    dbQuery: async (sql, values) => {
      calls.push({ sql, values });
      if (fail && sql.startsWith('INSERT')) throw new Error('secret database credentials');
      return { rows: [{ id: 1 }] };
    },
    schedule: (callback, interval) => { timers.push({ callback, interval }); return { unref() {} }; }, cancel() {}
  });
  const snapshot = await diagnostics.capture();
  assert.equal(snapshot.core.status, 'Connected');
  assert.equal(snapshot.configuration.google, 'Credentials configured; sign-in not tested');
  assert.doesNotMatch(JSON.stringify(snapshot), /secret-google|secret-session|private-db|secret-client/);
  await diagnostics.save('manual');
  assert.ok(calls.some(call => call.sql.includes("INTERVAL '7 days'")));
  assert.equal(JSON.parse(calls.find(call => call.sql.startsWith('INSERT')).values[2]).node.rssBytes, 200 * 1048576);
  assert.equal(diagnostics.state().lastSaved, '2026-11-30T00:00:00.000Z');
  fail = true;
  await assert.rejects(diagnostics.save('manual'), /Diagnostic recording failed/);
  assert.doesNotMatch(diagnostics.state().lastError, /credentials/);
  const pending = createSystemDiagnostics({ ...collectorOptions, containerMemory: () => new Promise(resolve => { release = resolve; }),
    dbQuery: async () => ({ rows: [{ id: 2 }] }) });
  const saving = pending.save('manual');
  await assert.rejects(pending.save('manual'), /already being recorded/);
  release({ usedBytes: 1, limitBytes: 2, percent: 50, status: 'Available' }); await saving;
  diagnostics.start(); diagnostics.start();
  assert.equal(timers.length, 1);
  assert.equal(timers[0].interval, 300000);
  await new Promise(resolve => setImmediate(resolve));
  fail = false; timers[0].callback();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(calls.some(call => call.sql.startsWith('INSERT') && call.values[0] === 'sample'));
  assert.equal(diagnostics.state().lastError, null);
  const disconnected = createSystemDiagnostics({ ...collectorOptions, dbQuery: async () => { throw new Error('private database'); } });
  assert.equal((await disconnected.capture()).core.status, 'Connection check failed');
  diagnostics.stop();
});

test('incident validation keeps timezone and requires verified outcomes; credentials and invalid dates are rejected', () => {
  assert.equal(validateIncident(incident).occurredAt, '2026-11-29T18:51:00.000Z');
  assert.throws(() => validateIncident({ ...incident, occurredAt: '2026-02-30T00:00:00Z' }), /ISO date/);
  assert.throws(() => validateIncident({ ...incident, occurredAt: '2026-11-30T24:00:00Z' }), /ISO date/);
  assert.throws(() => validateIncident({ ...incident, status: 'Resolved' }), /verified outcome/);
  assert.throws(() => validateIncident({ ...incident, cause: 'postgres://user:password@db/core' }), /credentials/);
  assert.equal(validateIncident({ ...incident, status: 'Resolved', outcome: 'Memory stabilized after verified changes' }).status, 'Resolved');
});

test('System Manager protects diagnostics and incident writes, escapes content and enforces edit versions', async t => {
  const calls = [];
  const app = express();
  app.set('view engine', 'ejs'); app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.urlencoded({ extended: false }));
  app.use(session({ secret: 'synthetic-system-manager-test', resave: false, saveUninitialized: false }));
  app.use((req, res, next) => {
    const role = req.get('x-test-role');
    req.isAuthenticated = () => Boolean(role);
    req.user = role ? { email: 'admin@example.test', roles: [role] } : null;
    Object.assign(res.locals, { currentUser: req.user, isAdmin: role === 'ADMIN', activeRole: role });
    next();
  });
  const dbQuery = async (sql, values) => {
    calls.push({ sql, values });
    if (sql.startsWith('SELECT 1 ')) return { rows: [{ value: 1 }] };
    if (sql.includes('FROM modules')) return { rows: [{ module_key: 'dtech-hub', display_name: 'DTECH', path: '/dtech-hub/', is_active: true }] };
    if (sql.includes('FROM schema_migrations')) return { rows: [{ id: '067_system_manager.sql', applied_at: new Date() }] };
    if (sql.includes('FROM system_diagnostic_snapshots')) {
      if (sql.includes('WHERE id=$1')) return { rows: values[0] === '99' ? [] : [{ id: 1, kind: 'manual', recorded_at: new Date(), details: { message: '<script>bad</script>' } }] };
      return { rows: [] };
    }
    if (sql.includes('FROM system_incidents')) return { rows: [{ id: 1, details: { ...incident, title: '<script>bad</script>' },
      version: 1, updated_at: new Date(), updated_by: 'admin', history: [] }] };
    if (sql.startsWith('UPDATE')) return { rows: [] };
    return { rows: [{ id: 1 }] };
  };
  const diagnostics = createSystemDiagnostics({ ...collectorOptions, dbQuery });
  app.use('/admin/system-manager', createSystemManagerRouter({ dbQuery, diagnostics }));
  app.use((error, req, res, next) => res.status(500).send('System Manager unavailable'));
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/admin/system-manager`;
  assert.equal((await fetch(base, { redirect: 'manual' })).status, 302);
  assert.equal((await fetch(base + '/snapshots/1', { headers: { 'x-test-role': 'Teacher' } })).status, 403);
  assert.equal(calls.length, 0, 'unauthorized requests cannot collect or query diagnostics');
  const response = await fetch(base, { headers: { 'x-test-role': 'ADMIN' } });
  const html = await response.text();
  assert.equal(response.status, 200, html);
  assert.match(html, /Operational DTECH-HUB is external/);
  assert.match(html, /Container memory is at 87.9%/);
  assert.match(html, /&lt;script&gt;bad&lt;\/script&gt;/);
  assert.doesNotMatch(html, /secret-google|secret-session|private-db|<script>bad/);
  const csrf = html.match(/name="csrf" value="([^"]+)"/)[1], cookie = response.headers.get('set-cookie').split(';')[0];
  const headers = { cookie, 'x-test-role': 'ADMIN', 'Content-Type': 'application/x-www-form-urlencoded' };
  const post = (route, body) => fetch(base + route, { method: 'POST', headers, body: new URLSearchParams(body), redirect: 'manual' });
  assert.equal((await post('/snapshots', { csrf: 'forged' })).status, 403);
  assert.equal((await post('/snapshots', { csrf })).status, 302);
  assert.equal((await post('/incidents', { ...incident, csrf })).status, 302);
  assert.equal((await post('/incidents/1', { ...incident, csrf, version: '1' })).status, 409);
  const update = calls.find(call => call.sql.startsWith('UPDATE'));
  assert.match(update.sql, /WHERE id=\$3 AND version=\$4/);
  assert.match(update.sql, /history=history/);
  const snapshot = await fetch(base + '/snapshots/1', { headers });
  assert.match(await snapshot.text(), /&lt;script&gt;bad&lt;\/script&gt;/);
  assert.equal((await fetch(base + '/snapshots/99', { headers })).status, 404);
  const edit = await fetch(base + '/incidents/1', { headers });
  assert.equal(edit.status, 200, await edit.text());
});

test('hosted diagnostics expose only manifest identity and existing process state without starting apps', () => {
  const rows = require('../src/hostedApps').diagnostics();
  assert.ok(rows.some(row => row.slug === 'dtech-class-training'));
  for (const row of rows) {
    assert.deepEqual(Object.keys(row).sort(), ['mountPath', 'name', 'pid', 'slug', 'state', 'workers']);
    assert.equal(row.state, 'Not started in this process');
    assert.equal(row.pid, null);
  }
});

test('System Manager schema stores diagnostic observations and versioned incidents in PostgreSQL', {
  skip: !process.env.SYSTEM_MANAGER_TEST_DATABASE_URL
}, async t => {
  const { Client } = require('pg');
  const client = new Client({ connectionString: process.env.SYSTEM_MANAGER_TEST_DATABASE_URL });
  await client.connect();
  const schema = 'system_test_' + require('node:crypto').randomBytes(8).toString('hex');
  await client.query(`CREATE SCHEMA "${schema}"`);
  t.after(async () => { try { await client.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await client.end(); } });
  await client.query(`SET search_path TO "${schema}"`);
  await client.query(await fs.readFile(path.join(__dirname, '..', 'migrations', '067_system_manager.sql'), 'utf8'));
  const diagnostics = createSystemDiagnostics({ ...collectorOptions, dbQuery: (sql, values) => client.query(sql, values) });
  await client.query(`INSERT INTO system_diagnostic_snapshots(recorded_at,kind,instance_id,details)
    VALUES(NOW() - INTERVAL '8 days','sample',$1,'{}'), (NOW() - INTERVAL '6 days','sample',$1,'{}')`, [diagnostics.state().instanceId]);
  const id = await diagnostics.save('manual');
  assert.equal((await client.query('SELECT COUNT(*)::integer AS count FROM system_diagnostic_snapshots')).rows[0].count, 2);
  const snapshot = await client.query('SELECT details FROM system_diagnostic_snapshots WHERE id=$1', [id]);
  assert.equal(snapshot.rows[0].details.container.percent, 87.9);
  const saved = await client.query('INSERT INTO system_incidents(details,created_by,updated_by) VALUES($1,$2,$2) RETURNING version', [incident, 'admin']);
  assert.equal(saved.rows[0].version, 1);
  await client.query(`UPDATE system_incidents SET
    history=history || jsonb_build_array(jsonb_build_object('details',details,'version',version,'updated_at',updated_at,'updated_by',updated_by)),
    details=$1::jsonb,version=version+1 WHERE version=1`, [{ ...incident, status: 'Monitoring' }]);
  const updated = await client.query('SELECT details,version,history FROM system_incidents');
  assert.equal(updated.rows[0].version, 2);
  assert.equal(updated.rows[0].history[0].details.status, 'Investigating');
});
