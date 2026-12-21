const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const express = require('express');
const session = require('express-session');
const { parseDocument, DomUtils } = require('htmlparser2');
const { controls } = require('../src/securityAuditControls');
const { createSecurityAuditRouter, validateReview } = require('../src/securityAudit');

const review = { status: 'satisfied', verification: 'independently-verified', progress: 'tested',
  reviewDate: '2026-12-21', nextReview: '2027-01-21', evidence: 'Reviewed test report.',
  findings: '', remediation: 'Updated and tested.', testing: 'Regression tests passed.', justification: '', noSecrets: 'yes' };

test('audit request copies for Copilot and offers manual copy when clipboard access fails', async () => {
  const script = fs.readFileSync(path.join(__dirname, '..', 'public', 'security-audit-request.js'), 'utf8');
  for (const mode of ['success', 'denied', 'unavailable']) {
    let handler, copied, focused = false, selected = false;
    const elements = {
      'copy-audit-request': { hidden: true, addEventListener: (event, callback) => { assert.equal(event, 'click'); handler = callback; } },
      'audit-request-text': { value: 'Synthetic audit request', focus: () => { focused = true; }, select: () => { selected = true; } },
      'audit-request-details': { open: false },
      'audit-request-status': { textContent: '' }
    };
    const navigator = mode === 'unavailable' ? {} : { clipboard: { writeText: async text => {
      if (mode === 'denied') throw new Error('Permission denied');
      copied = text;
    } } };
    vm.runInNewContext(script, { document: { getElementById: id => elements[id] }, navigator });
    assert.equal(elements['copy-audit-request'].hidden, false);
    await handler();
    assert.match(elements['audit-request-status'].textContent, /audit has not started yet/);
    if (mode === 'success') {
      assert.equal(copied, 'Synthetic audit request');
      assert.equal(elements['audit-request-details'].open, false);
    } else {
      assert.equal(elements['audit-request-details'].open, true);
      assert.equal(focused && selected, true);
      assert.match(elements['audit-request-status'].textContent, /Could not copy automatically/);
    }
  }
});

test('checklist preserves all 83 distinct controls and recurring reviews require a next date', () => {
  assert.equal(controls.length, 83);
  assert.equal(new Set(controls.map(item => item.id)).size, 83);
  assert.throws(() => validateReview({ ...review, nextReview: '' }, 'control', { frequency: 'monthly' }), /next review/);
  assert.throws(() => validateReview({ ...review, status: 'accepted-risk' }, 'control', { frequency: '' }), /reason/);
  assert.throws(() => validateReview({ ...review, progress: 'deployed', testing: '' }, 'control', { frequency: '' }), /testing evidence/);
  assert.throws(() => validateReview({ ...review, evidence: 'password=not-a-real-password' }, 'control', { frequency: '' }), /Do not enter/);
  assert.throws(() => validateReview({ ...review, noSecrets: '' }, 'control', { frequency: '' }), /no secrets/);
  assert.throws(() => validateReview({ ...review, reviewDate: '2026-02-29' }, 'control', { frequency: '' }), /valid review dates/);
  assert.equal(validateReview(review, 'control', { frequency: 'monthly' }).verification, 'independently-verified');
});

test('audit routes require active ADMIN, protect writes and retain previous reviews', async () => {
  const rows = new Map();
  const dbQuery = async (sql, params = []) => {
    if (sql.startsWith('SELECT *')) return { rows: [...rows.values()] };
    if (sql.startsWith('SELECT COUNT(*)')) return { rows: [{ total_count: 9, open_count: 3, resolved_count: 5, not_affected_count: 1 }] };
    if (sql.startsWith('SELECT details')) {
      const row = rows.get(params[0]);
      return { rows: row ? [{ details: row.details }] : [] };
    }
    if (sql.startsWith('INSERT')) {
      const recovery = sql.includes("'recovery'");
      const key = params[0];
      if (rows.has(key)) return { rows: [] };
      rows.set(key, { record_key: key, kind: recovery ? 'recovery' : params[1],
        details: JSON.parse(params[recovery ? 1 : 2]), history: [], version: 1,
        updated_by: params[recovery ? 2 : 3], updated_at: new Date() });
      return { rows: [{ record_key: key }] };
    }
    if (sql.startsWith('UPDATE')) {
      const row = rows.get(params[2]);
      if (!row || row.kind !== params[3] || row.version !== params[4]) return { rows: [] };
      row.history.push({ details: row.details, version: row.version, updated_by: row.updated_by, updated_at: row.updated_at });
      row.details = JSON.parse(params[0]); row.updated_by = params[1]; row.version++;
      return { rows: [{ record_key: row.record_key }] };
    }
    throw new Error('Unexpected query');
  };
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.urlencoded({ extended: false }));
  app.use(session({ secret: 'test-secret', resave: false, saveUninitialized: false }));
  app.use((req, res, next) => {
    const role = req.get('x-test-role');
    req.isAuthenticated = () => Boolean(role);
    req.user = role ? { email: 'admin@example.test', display_name: 'Admin', roles: [role], is_active: req.get('x-inactive') !== 'yes' } : null;
    res.locals.currentUser = req.user; res.locals.isAdmin = role === 'ADMIN'; res.locals.activeRole = role;
    next();
  });

  app.use('/admin/security-recovery', createSecurityAuditRouter({ dbQuery }));
  const server = await new Promise(resolve => { const s = app.listen(0, () => resolve(s)); });
  try {
    const base = `http://127.0.0.1:${server.address().port}/admin/security-recovery`;
    assert.equal((await fetch(base, { redirect: 'manual' })).status, 302);
    assert.equal((await fetch(base, { headers: { 'x-test-role': 'Teacher' }, redirect: 'manual' })).status, 403);
    assert.equal((await fetch(base, { headers: { 'x-test-role': 'ADMIN', 'x-inactive': 'yes' } })).status, 403);
    const get = await fetch(base, { headers: { 'x-test-role': 'ADMIN' } });
    assert.equal(get.status, 200);
    assert.match(get.headers.get('cache-control'), /no-store/);
    const html = await get.text(), cookie = get.headers.get('set-cookie').split(';')[0];
    assert.match(html, /83 controls/);
    const document = parseDocument(html);
    const request = DomUtils.findOne(node => node.attribs?.id === 'audit-request-text', document.children, true);
    assert.match(DomUtils.textContent(request), /reuse existing evidence.*record the results in the checklist/i);
    assert.match(DomUtils.textContent(request), /do not change code, configuration, application data, environment variables, or permissions without my explicit approval/i);
    const nav = DomUtils.findOne(node => node.name === 'nav' && node.attribs?.['aria-label'] === 'Security sections', document.children, true);
    const links = DomUtils.findAll(node => node.name === 'a', nav.children);
    assert.deepEqual(links.map(link => link.attribs.href), ['#overview', '#checklist', '/admin/security-notices', '#recovery', '#history']);
    assert.ok(links.every(link => link.attribs.class === 'button button-primary'));
    assert.ok(DomUtils.findOne(node => node.name === 'a' && node.attribs?.href === '/admin' && node.attribs?.class === 'button button-primary', document.children, true));
    const metric = (doc, name) => DomUtils.textContent(DomUtils.findOne(node => node.attribs?.['data-metric'] === name, doc.children, true));
    assert.match(metric(document, 'verified'), /0\s*Verified controls/);
    assert.match(metric(document, 'not-reviewed'), /83\s*Controls not yet reviewed/);
    assert.match(metric(document, 'vulnerabilities'), /3\s*Notices needing attention/);
    assert.match(metric(document, 'vulnerabilities'), /9 total · 5 resolved · 1 not affected/);
    assert.match(metric(document, 'vulnerabilities'), /not all notices needing attention are confirmed vulnerabilities/i);
    assert.match(html, /counts describe audit progress, not the number of security problems/);
    const categories = DomUtils.findOne(node => node.attribs?.class === 'security-category-list', document.children, true);
    const categoryLinks = DomUtils.findAll(node => node.name === 'a', categories.children);
    assert.equal(categoryLinks.length, 8);
    assert.ok(categoryLinks.every(link => DomUtils.findOne(node => node.attribs?.id === link.attribs.href.slice(1), document.children, true)));
    const csrf = html.match(/name="csrf" value="([^"]+)"/)[1];
    const post = (route, body, role = 'ADMIN') => fetch(base + route, { method: 'POST', redirect: 'manual',
      headers: { cookie, 'x-test-role': role, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
    assert.equal((await post('/control/AUTH-03', { ...review, version: '0', csrf }, 'Teacher')).status, 403);
    assert.equal((await post('/control/AUTH-03', { ...review, version: '0', csrf: 'wrong' })).status, 403);
    assert.equal((await post('/control/AUTH-03', { ...review, version: '0', csrf })).status, 302);
    assert.equal((await post('/control/AUTH-03', { ...review, version: '0', csrf })).status, 409);
    assert.equal((await post('/control/AUTH-03', { ...review, findings: '<script>test</script>', version: '1', csrf })).status, 302);
    assert.equal(rows.get('control:AUTH-03').history.length, 1);
    const updated = await (await fetch(base, { headers: { cookie, 'x-test-role': 'ADMIN' } })).text();
    assert.match(updated, /&lt;script&gt;test&lt;\/script&gt;/);
    assert.doesNotMatch(updated, /<script>test<\/script>/);
    const updatedDoc = parseDocument(updated);
    assert.match(metric(updatedDoc, 'verified'), /1\s*Verified controls/);
    assert.match(metric(updatedDoc, 'not-reviewed'), /82\s*Controls not yet reviewed/);
    assert.equal((await post('/control/AUTH-04', { ...review, status: 'accepted-risk', justification: 'Risk recorded.', version: '0', csrf })).status, 302);
    assert.equal((await post('/control/AUTH-05', { ...review, verification: 'reported', version: '0', csrf })).status, 302);
    assert.equal((await post('/control/AUTH-06', { ...review, status: 'not-applicable', justification: 'Not applicable.', version: '0', csrf })).status, 302);
    const reviewedDoc = parseDocument(await (await fetch(base, { headers: { cookie, 'x-test-role': 'ADMIN' } })).text());
    assert.match(metric(reviewedDoc, 'accepted'), /1\s*Accepted risks/);
    assert.match(metric(reviewedDoc, 'not-reviewed'), /79\s*Controls not yet reviewed/);
    assert.equal((await post('/control/AUTH-07', { ...review, status: 'not-reviewed', version: '0', csrf })).status, 302);
    assert.equal((await post('/control/AUTH-08', { ...review, status: 'in-progress', version: '0', csrf })).status, 302);
    const partialDoc = parseDocument(await (await fetch(base, { headers: { cookie, 'x-test-role': 'ADMIN' } })).text());
    assert.match(metric(partialDoc, 'not-reviewed'), /78\s*Controls not yet reviewed/);
    assert.match(DomUtils.textContent(partialDoc), /6 of 83 controls have a saved record/);
    assert.equal((await post('/recovery', { ...review, csrf, title: 'Additional resource', classification: 'irreplaceable' })).status, 302);
    const custom = [...rows.values()].find(row => row.record_key.startsWith('recovery:custom-'));
    assert.ok(custom);
    assert.equal((await post('/' + custom.record_key.replace(':', '/'), { ...review, csrf, version: '1', classification: 'reconstructable' })).status, 302);
    assert.equal(custom.details.title, 'Additional resource');
    assert.equal(custom.history.length, 1);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('real PostgreSQL preserves review history and rejects stale updates', {
  skip: !process.env.SECURITY_AUDIT_TEST_DATABASE_URL
}, async () => {
  const { Pool } = require('pg');
  const url = new URL(process.env.SECURITY_AUDIT_TEST_DATABASE_URL);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.pathname, '/security_audit_test');
  const pool = new Pool({ connectionString: url.toString() });
  const client = await pool.connect();
  await client.query('BEGIN');
  await client.query('CREATE TEMP TABLE security_vulnerability_notices (details jsonb NOT NULL)');
  await client.query("INSERT INTO security_vulnerability_notices (details) VALUES ('{\"status\":\"in-progress\"}'), ('{\"status\":\"verification-required\"}'), ('{\"status\":\"resolved\"}'), ('{\"status\":\"not-affected\"}'), ('{}')");
  await client.query("DELETE FROM security_audit_records WHERE record_key = 'control:AUTH-03'");
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.urlencoded({ extended: false }));
  app.use(session({ secret: 'test-secret', resave: false, saveUninitialized: false }));
  app.use((req, res, next) => {
    req.isAuthenticated = () => true;
    req.user = { email: 'admin@example.test', display_name: 'Admin', roles: ['ADMIN'] };
    res.locals.currentUser = req.user; res.locals.isAdmin = true; res.locals.activeRole = 'ADMIN';
    next();
  });
  app.use('/admin/security-recovery', createSecurityAuditRouter({ dbQuery: (sql, params) => client.query(sql, params) }));
  const server = await new Promise(resolve => { const s = app.listen(0, () => resolve(s)); });
  try {
    const base = `http://127.0.0.1:${server.address().port}/admin/security-recovery`;
    const get = await fetch(base);
    const cookie = get.headers.get('set-cookie').split(';')[0];
    const html = await get.text();
    const vulnerabilityCard = DomUtils.findOne(node => node.attribs?.['data-metric'] === 'vulnerabilities', parseDocument(html).children, true);
    assert.match(DomUtils.textContent(vulnerabilityCard), /3\s*Notices needing attention/);
    assert.match(DomUtils.textContent(vulnerabilityCard), /5 total · 1 resolved · 1 not affected/);
    const csrf = html.match(/name="csrf" value="([^"]+)"/)[1];
    const post = body => fetch(base + '/control/AUTH-03', { method: 'POST', redirect: 'manual',
      headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
    assert.equal((await post({ ...review, csrf, version: '0' })).status, 302);
    assert.equal((await post({ ...review, csrf, version: '1', findings: 'Follow-up' })).status, 302);
    assert.equal((await post({ ...review, csrf, version: '1' })).status, 409);
    const result = await client.query("SELECT version, history, details FROM security_audit_records WHERE record_key = 'control:AUTH-03'");
    assert.equal(result.rows[0].version, 2);
    assert.equal(result.rows[0].history[0].details.findings, '');
    assert.equal(result.rows[0].details.findings, 'Follow-up');
  } finally {
    await new Promise(resolve => server.close(resolve));
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});
