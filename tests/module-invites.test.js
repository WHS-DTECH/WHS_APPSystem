const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const session = require('express-session');
const { Pool } = require('pg');
const { createAdminUsersRouter } = require('../src/adminUsers');
const { createModuleInvitesRouter } = require('../src/moduleInvites');

test('module invitation preview and emails direct users to the Launchpad and recheck the module destination', async () => {
  const actor = { id: crypto.randomUUID(), email: 'admin@fixture.test' };
  const user = { id: crypto.randomUUID(), email: 'teacher@fixture.test', display_name: 'Ema Fixture' };
  let destination = 'https://old-planner.fixture.test/';
  let busDestination = '/bus-controller/';
  let busActive = true;
  let draft;
  const calls = [];
  const dbQuery = async (sql, params) => {
    if (sql.includes('FROM users WHERE')) return { rows: [user] };
    if (sql.includes('FROM user_hub_roles')) return { rows: [{ role_key: 'teacher', display_name: 'Teacher' }] };
    if (sql.includes('FROM modules')) {
      if (params[0] === 'custom-module') return { rows: [{ display_name: 'Food & Hospitality', description: 'Teaching resources.', path: '/food/', is_active: true }] };
      if (params[0] === 'international-app') return { rows: [{ display_name: 'International App', path: '/international/', is_active: true }] };
      if (params[0] === 'bus-controller-app') return { rows: [{ display_name: 'Bus Controller App', path: busDestination, is_active: busActive }] };
      return { rows: [] };
    }
    if (sql.includes('FROM student_apps')) return { rows: [] };
    if (sql.includes('FROM module_builder_projects')) {
      if (params[0] === 'teacher-planner') return { rows: [{ name: 'Teacher Planner', stage: 'development', app_url: destination }] };
      if (['international-app', 'bus-controller-app'].includes(params[0])) return { rows: [{ name: 'Project', stage: 'released', app_url: null }] };
      return { rows: [] };
    }
    if (sql.includes('INSERT INTO module_invitations')) {
      draft = { id: crypto.randomUUID(), actor_id: params[0], user_id: params[1], module_key: params[2],
        snapshot: JSON.parse(params[3]), valid: true, status: 'prepared' };
      return { rows: [{ id: draft.id }] };
    }
    if (sql.includes('SELECT *,expires_at>NOW()')) return { rows: [draft] };
    if (sql.includes('WHERE id=$1 AND actor_id=$2 AND status=$4')) {
      if (draft.status !== params[3]) return { rowCount: 0 };
      draft.status = params[2];
      return { rowCount: 1 };
    }
    if (sql.includes("SET status='test_sent'")) { draft.status = 'test_sent'; return { rowCount: 1 }; }
    if (sql.includes("SET status='sent'")) { draft.status = 'sent'; return { rowCount: 1 }; }
    throw new Error('Unexpected fixture query: ' + sql);
  };
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.urlencoded({ extended: false }));
  app.use((req, res, next) => {
    req.user = actor;
    req.session = { adminUsersCsrf: 'fixture' };
    res.locals.activeRole = 'ADMIN';
    next();
  });
  app.use('/admin/users/invites', createModuleInvitesRouter({
    dbQuery, baseUrl: 'https://core.fixture.test',
    mail: async input => { calls.push(input); return { ok: true, messageId: 'fixture' }; }
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = (url, body) => fetch(base + url, {
    method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body)
  });
  try {
    let response = await post('/admin/users/invites', { module: 'teacher-planner', userId: user.id });
    const url = response.headers.get('location');
    assert.equal(response.status, 302);
    const html = await (await fetch(base + url)).text();
    assert.match(html, /https:\/\/core\.fixture\.test\/launchpad/);
    assert.match(html, /then select Teacher Planner from your Launchpad/);
    assert.match(html, /Check invitation link/);
    assert.doesNotMatch(html, /old-planner\.fixture\.test/);
    assert.equal(draft.snapshot.moduleUrl, destination);
    assert.equal((await post(url + '/test', {})).status, 302);
    assert.equal(calls[0].to, 'tech@westlandhigh.school.nz');
    assert.match(calls[0].text, /https:\/\/core\.fixture\.test\/launchpad/);
    assert.match(calls[0].html, /href="https:\/\/core\.fixture\.test\/launchpad">Open the WHS Launchpad/);
    assert.doesNotMatch(calls[0].text + calls[0].html, /old-planner\.fixture\.test/);
    assert.equal((await post(url + '/confirm', { confirm: 'send' })).status, 302);
    assert.equal(calls[1].to, user.email);
    assert.deepEqual(calls[1].cc, [actor.email]);
    assert.equal(calls[1].text, draft.snapshot.text);
    assert.equal(calls[1].html, draft.snapshot.html);

    response = await post('/admin/users/invites', { module: 'teacher-planner', userId: user.id });
    const stale = response.headers.get('location');
    destination = 'https://changed-planner.fixture.test/';
    assert.equal((await post(stale + '/test', {})).status, 409);
    assert.equal(calls.length, 2);

    response = await post('/admin/users/invites', { module: 'custom-module', userId: user.id });
    const other = response.headers.get('location');
    const otherHtml = await (await fetch(base + other)).text();
    assert.match(otherHtml, /then select Food &amp; Hospitality from your Launchpad/);
    assert.equal(draft.snapshot.moduleUrl, 'https://core.fixture.test/food/');
    assert.match(draft.snapshot.html, /then select Food &amp; Hospitality from your Launchpad/);
    assert.doesNotMatch(draft.snapshot.text, /core\.fixture\.test\/food\//);

    response = await post('/admin/users/invites', { module: 'international-app', userId: user.id });
    assert.equal(response.status, 302);
    assert.equal(draft.snapshot.name, 'International App');
    assert.equal(draft.snapshot.moduleUrl, 'https://core.fixture.test/international/');

    response = await post('/admin/users/invites', { module: 'bus-controller-app', userId: user.id });
    assert.equal(response.status, 302);
    assert.equal(draft.snapshot.moduleUrl, 'https://core.fixture.test/bus-controller/');
    const busInvite = response.headers.get('location');
    busDestination = '/new-bus/';
    assert.equal((await post(busInvite + '/test', {})).status, 409);
    assert.equal(calls.length, 2);

    for (const invalid of ['//evil.fixture.test/', '/launchpad', '/auth/google', '/bad/../path', 'http://example.test/']) {
      busDestination = invalid;
      assert.equal((await post('/admin/users/invites', { module: 'bus-controller-app', userId: user.id })).status, 409);
    }
    busDestination = '/bus-controller/';
    busActive = false;
    assert.equal((await post('/admin/users/invites', { module: 'bus-controller-app', userId: user.id })).status, 409);
    assert.equal(calls.length, 2);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('combined invitations select assigned modules and recheck each before one confirmed email', async () => {
  const actor = { id: crypto.randomUUID(), email: 'admin@fixture.test' };
  const user = { id: crypto.randomUUID(), email: 'teacher@fixture.test', display_name: 'Ema Fixture' };
  const roles = new Set(['teacher-planner', 'food-room', 'inactive-module']);
  let destination = '/planner/';
  let draft;
  const calls = [];
  const dbQuery = async (sql, params) => {
    if (sql.includes('SELECT DISTINCT r.hub_key')) {
      return { rows: [...roles].sort().map(hub_key => ({ hub_key })) };
    }
    if (sql.includes('FROM users WHERE')) return { rows: params[0] === user.id ? [user] : [] };
    if (sql.includes('FROM user_hub_roles')) return { rows: roles.has(params[1])
      ? [{ role_key: 'teacher', display_name: 'Teacher' }] : [] };
    if (sql.includes('FROM modules')) {
      if (params[0] === 'teacher-planner') return { rows: [{ display_name: 'Teacher Planner', path: destination, is_active: true }] };
      if (params[0] === 'inactive-module') return { rows: [{ display_name: 'Inactive', path: '/inactive/', is_active: false }] };
      return { rows: [] };
    }
    if (sql.includes('FROM student_apps')) return { rows: [] };
    if (sql.includes('FROM module_builder_projects')) return { rows: params[0] === 'teacher-planner'
      ? [{ name: 'Teacher Planner', stage: 'released', app_url: null }] : [] };
    if (sql.includes('INSERT INTO module_invitations')) {
      draft = { id: crypto.randomUUID(), actor_id: params[0], user_id: params[1], module_key: params[2],
        snapshot: JSON.parse(params[3]), valid: true, status: 'prepared' };
      return { rows: [{ id: draft.id }] };
    }
    if (sql.includes('SELECT *,expires_at>NOW()')) return { rows: draft && params[1] === draft.actor_id ? [draft] : [] };
    if (sql.includes('WHERE id=$1 AND actor_id=$2 AND status=$4')) {
      if (draft.status !== params[3]) return { rowCount: 0 };
      draft.status = params[2];
      return { rowCount: 1 };
    }
    if (sql.includes("SET status='test_sent'")) { draft.status = 'test_sent'; return { rowCount: 1 }; }
    if (sql.includes("SET status='sent'")) { draft.status = 'sent'; return { rowCount: 1 }; }
    throw new Error('Unexpected fixture query: ' + sql);
  };
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.urlencoded({ extended: false }));
  app.use((req, res, next) => {
    req.user = actor;
    req.session = { adminUsersCsrf: 'fixture' };
    res.locals.activeRole = 'ADMIN';
    next();
  });
  app.use('/admin/users/invites', createModuleInvitesRouter({
    dbQuery, baseUrl: 'https://core.fixture.test',
    mail: async input => { calls.push(input); return { ok: true }; }
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = (url, body) => fetch(base + url, {
    method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body)
  });
  try {
    const choose = await post('/admin/users/invites/choose', { module: 'teacher-planner', userId: user.id });
    const html = await choose.text();
    assert.equal(choose.status, 200);
    assert.match(html, /Ema Fixture \(teacher@fixture.test\)/);
    assert.match(html, /value="teacher-planner" checked/);
    assert.match(html, /value="food-room" checked/);
    assert.match(html, /value="inactive-module" disabled/);
    assert.match(html, /inactive or archived/);
    const selection = [['module', 'teacher-planner'], ['userId', user.id],
      ['modules', 'teacher-planner'], ['modules', 'food-room']];
    const response = await post('/admin/users/invites/combined', selection);
    assert.equal(response.status, 302);
    const url = response.headers.get('location');
    const preview = await (await fetch(base + url)).text();
    assert.match(preview, /- Food Room Hub/);
    assert.match(preview, /- Teacher Planner/);
    assert.doesNotMatch(preview, /inactive-module/);
    assert.equal((await post(url + '/test', {})).status, 302);
    assert.equal(calls[0].to, 'tech@westlandhigh.school.nz');
    destination = '/changed/';
    assert.equal((await post(url + '/confirm', { confirm: 'send' })).status, 409);
    assert.equal(calls.length, 1);
    destination = '/planner/';
    roles.delete('food-room');
    assert.equal((await post(url + '/confirm', { confirm: 'send' })).status, 409);
    roles.add('food-room');
    assert.equal((await post(url + '/confirm', { confirm: 'send' })).status, 302);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].to, user.email);
    assert.deepEqual(calls[1].cc, [actor.email]);
    assert.match(calls[1].text, /- Food Room Hub\n- Teacher Planner/);
    assert.match(calls[1].html, /href="https:\/\/core\.fixture\.test\/launchpad"/);
    assert.equal((await post(url + '/confirm', { confirm: 'send' })).status, 409);
    assert.equal(calls.length, 2);
    assert.equal((await post('/admin/users/invites/combined', [['module', 'teacher-planner'], ['userId', user.id],
      ['modules', 'teacher-planner'], ['modules', 'teacher-planner']])).status, 400);
    assert.equal((await post('/admin/users/invites/combined', [['module', 'teacher-planner'], ['userId', user.id],
      ['modules', 'not-assigned']])).status, 409);
    assert.equal((await post('/admin/users/invites/combined', [['module', 'teacher-planner'], ['userId', user.id],
      ['modules', 'inactive-module']])).status, 409);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('module invitations require a Tech-only test and one-use confirmed delivery to the user with signed-in CC', {
  skip: !process.env.MODULE_BUILDER_TEST_DATABASE_URL
}, async () => {
  const pool = new Pool({ connectionString: process.env.MODULE_BUILDER_TEST_DATABASE_URL, ssl: false });
  const db = await pool.connect();
  const schema = 'invites_' + crypto.randomBytes(8).toString('hex');
  let server;
  try {
    await db.query('CREATE SCHEMA ' + schema);
    await db.query('SET search_path TO ' + schema + ',public');
    for (const name of ['001_init.sql', '002_roles_and_module_assignments.sql']) {
      await db.query(await fs.readFile(path.join(__dirname, '..', 'migrations', name), 'utf8'));
    }
    await db.query(`ALTER TABLE user_roles ADD COLUMN assignment_source text NOT NULL DEFAULT 'manual';
      CREATE TABLE sewing_hub_access(user_id uuid,access_level text,granted_by uuid);
      CREATE TABLE technology_hub_access(user_id uuid,area_key text);
      CREATE TABLE staff_upload(first_name text,last_name text,email_school text,status text,code text,title text);
      CREATE TABLE student_details_upload(first_name text,last_name text,email_school text,status text,id_number text);
      INSERT INTO staff_upload(first_name,last_name,email_school,status,code) VALUES ('Ema','Fixture','ema@fixture.test','Current','EMA')`);
    for (const name of ['007_hub_roles_and_permissions.sql', '016_hub_roles_base.sql', '018_student_apps.sql',
      '019_student_app_client.sql', '020_student_app_url_optional.sql', '021_student_app_status.sql',
      '022_student_app_default_roles.sql', '025_dtech_hub.sql', '026_module_builder.sql',
      '030_teacher_planner_roles.sql', '031_standard_teaching_module_roles.sql', '032_module_invitations.sql']) {
      await db.query(await fs.readFile(path.join(__dirname, '..', 'migrations', name), 'utf8'));
    }
    await db.query(await fs.readFile(path.join(__dirname, '..', 'migrations', '032_module_invitations.sql'), 'utf8'));
    const accounts = (await db.query(`INSERT INTO users(email,display_name) VALUES
      ('admin@fixture.test','Admin Fixture'),('other-admin@fixture.test','Other Admin'),
      ('ema@fixture.test','Ema Fixture') RETURNING *`)).rows;
    const admin = { ...accounts[0], roles: ['ADMIN'] };
    const other = { ...accounts[1], roles: ['ADMIN'] };
    const target = accounts[2];
    let user = admin;
    const grant = async (module, role = 'teacher') => db.query(`INSERT INTO user_hub_roles(user_id,hub_role_id)
      SELECT $1,id FROM hub_roles WHERE hub_key=$2 AND role_key=$3 ON CONFLICT DO NOTHING`, [target.id, module, role]);
    await grant('teacher-planner');
    await db.query(`UPDATE module_builder_environments SET config=config||'{"appUrl":"https://planner-fixture.onrender.com/"}'
      WHERE project_id=(SELECT id FROM module_builder_projects WHERE slug='teacher-planner') AND kind='development';
      INSERT INTO modules(module_key,display_name,path) VALUES ('learning-sites','WHS Learning Sites','/learning-sites/')`);
    const calls = [];
    let result = { ok: true, messageId: 'fixture-mail-id' };
    let throws = false;
    const mail = async input => {
      calls.push(input);
      if (throws) throw new Error('Fixture delivery disconnected');
      return result;
    };
    const app = express();
    app.set('view engine', 'ejs');
    app.set('views', path.join(__dirname, '..', 'views'));
    app.use(express.urlencoded({ extended: false }));
    app.use(session({ secret: 'invites-fixture-only', resave: false, saveUninitialized: false }));
    app.use((req, res, next) => {
      req.user = user; req.isAuthenticated = () => Boolean(user);
      Object.assign(res.locals, { currentUser: user, activeRole: 'ADMIN', isAdmin: user?.roles.includes('ADMIN') });
      next();
    });
    app.use('/admin/users', createAdminUsersRouter({
      dbQuery: (...args) => db.query(...args), directoryQuery: (...args) => db.query(...args), initDirectory: async () => {},
      mail, baseUrl: 'https://core.fixture.test'
    }));
    app.use((error, req, res, next) => { console.error(error); res.status(500).send('Invitation fixture failed'); });
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const base = 'http://127.0.0.1:' + server.address().port;
    let cookie;
    const call = async (route, data) => {
      const response = await fetch(base + route, {
        redirect: 'manual', method: data ? 'POST' : 'GET',
        headers: { ...(cookie ? { cookie } : {}), ...(data ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
        ...(data ? { body: new URLSearchParams(data) } : {})
      });
      if (response.headers.get('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
      return response;
    };
    let html = await (await call('/admin/users?module=teacher-planner')).text();
    const csrf = /name="csrf" value="([^"]+)"/.exec(html)[1];
    assert.match(html, /Send Module Invite to ema@fixture.test/);
    assert.equal(calls.length, 0);
    html = await (await call('/admin/users')).text();
    assert.doesNotMatch(html, /class="user-role-invite"/);
    const create = async (module = 'teacher-planner') => {
      const response = await call('/admin/users/invites', { csrf, module, userId: target.id,
        to: 'forged@fixture.test', cc: 'forged-cc@fixture.test', subject: 'Forged subject' });
      assert.equal(response.status, 302, await response.clone().text());
      return response.headers.get('location');
    };
    let draft = await create();
    assert.equal(calls.length, 0, 'preparing does not send');
    html = await (await call(draft)).text();
    assert.match(html, /Kia ora Ema,/);
    assert.match(html, /alt="Westland High School logo" width="104" height="104"/);
    assert.match(html, /Teacher Planner — Your invitation to get started/);
    assert.match(html, /year and term overviews, weekly planning/);
    assert.match(html, /https:\/\/core.fixture.test\/launchpad/);
    assert.match(html, /then select Teacher Planner from your Launchpad/);
    assert.doesNotMatch(html, /planner-fixture.onrender.com/);
    assert.match(html, /Send Test Email to Tech/);
    assert.doesNotMatch(html, /type="submit">Confirm and Send/);
    assert.equal((await call(draft + '/confirm', { csrf, confirm: 'send' })).status, 409);
    assert.equal((await call(draft + '/test', { csrf: 'wrong' })).status, 403);
    assert.equal(calls.length, 0);
    assert.equal((await call(draft + '/test', { csrf, to: target.email, cc: admin.email })).status, 302);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].to, 'tech@westlandhigh.school.nz');
    assert.deepEqual(calls[0].cc, []);
    assert.equal(calls[0].bcc, undefined);
    const logo = await fs.readFile(path.join(__dirname, '..', 'public', 'images', 'whs logo circular reo .png'));
    const attachments = [{
      filename: 'whs-school-logo.png', content: logo, contentType: 'image/png',
      contentDisposition: 'inline', cid: 'whs-school-logo@westlandhigh.school.nz'
    }];
    assert.deepEqual(calls[0].attachments, attachments);
    assert.match(calls[0].html, /src="cid:whs-school-logo@westlandhigh.school.nz"/);
    assert.match(calls[0].subject, /^\[TEST\] Teacher Planner/);
    assert.match(calls[0].text, /Intended To: ema@fixture.test\nIntended CC: admin@fixture.test/);
    const { subject, text, html: emailHtml } = (await db.query('SELECT snapshot FROM module_invitations WHERE id=$1', [draft.split('/').pop()])).rows[0].snapshot;
    assert.match(emailHtml, /href="mailto:tech@westlandhigh.school.nz"/);
    html = await (await call(draft)).text();
    assert.match(html, /Confirm and Send Module Invite/);
    assert.equal((await call(draft + '/confirm', { csrf })).status, 400);
    const confirmations = await Promise.all([
      call(draft + '/confirm', { csrf, confirm: 'send', to: 'forged@fixture.test', cc: 'forged@fixture.test' }),
      call(draft + '/confirm', { csrf, confirm: 'send' })
    ]);
    assert.deepEqual(confirmations.map(response => response.status).sort(), [302, 409]);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1], { to: target.email, cc: [admin.email], subject, text, html: emailHtml, attachments });
    html = await (await call(draft)).text();
    assert.match(html, /Invitation sent/);
    assert.doesNotMatch(html, /type="submit"/);
    assert.equal((await call(draft + '/test', { csrf })).status, 409);
    assert.equal((await call(draft + '/confirm', { csrf, confirm: 'send' })).status, 409);
    assert.equal(calls.length, 2);

    for (const account of [null, { ...admin, roles: ['Teacher'] }, { ...admin, is_active: false }]) {
      user = account;
      assert.ok([302, 403].includes((await call(draft)).status));
      assert.ok([302, 403].includes((await call(draft + '/test', { csrf })).status));
    }
    user = other;
    assert.equal((await call(draft)).status, 404);
    assert.equal((await call(draft + '/confirm', { csrf, confirm: 'send' })).status, 404);
    user = admin;
    for (const module of ['global', 'core', 'kamar-uploader', 'module-builder', 'missing-module']) {
      assert.ok([400, 409].includes((await call('/admin/users/invites', { csrf, module, userId: target.id })).status));
    }
    assert.equal((await call('/admin/users/invites', { csrf, module: 'teacher-planner', userId: 'bad' })).status, 400);
    assert.equal((await call('/admin/users/invites/bad')).status, 400);
    assert.equal(calls.length, 2);
    draft = await create();
    await db.query('UPDATE module_invitations SET expires_at=NOW()-INTERVAL \'1 minute\' WHERE id=$1', [draft.split('/').pop()]);
    assert.equal((await call(draft + '/test', { csrf })).status, 409);
    assert.match(await (await call(draft)).text(), /preview has expired/);
    draft = await create();
    await grant('teacher-planner', 'technician');
    assert.equal((await call(draft + '/test', { csrf })).status, 409, 'changed roles require fresh test');
    draft = await create();
    assert.equal((await call(draft + '/test', { csrf })).status, 302);
    const countBeforeChanges = calls.length;
    user = { ...admin, email: 'changed-admin@fixture.test' };
    assert.equal((await call(draft + '/confirm', { csrf, confirm: 'send' })).status, 409);
    user = admin;
    await db.query('UPDATE users SET is_active=false WHERE id=$1', [target.id]);
    assert.equal((await call(draft + '/confirm', { csrf, confirm: 'send' })).status, 409);
    await db.query('UPDATE users SET is_active=true,email=$2 WHERE id=$1', [target.id, 'changed@fixture.test']);
    assert.equal((await call(draft + '/confirm', { csrf, confirm: 'send' })).status, 409);
    await db.query('UPDATE users SET email=$2 WHERE id=$1', [target.id, target.email]);
    await db.query(`UPDATE module_builder_environments SET config=config||'{"appUrl":"https://changed-fixture.onrender.com/"}'
      WHERE project_id=(SELECT id FROM module_builder_projects WHERE slug='teacher-planner') AND kind='development'`);
    assert.equal((await call(draft + '/confirm', { csrf, confirm: 'send' })).status, 409);
    await db.query(`UPDATE module_builder_environments SET config=config||'{"appUrl":"https://planner-fixture.onrender.com/"}'
      WHERE project_id=(SELECT id FROM module_builder_projects WHERE slug='teacher-planner') AND kind='development'`);
    await db.query("UPDATE module_builder_projects SET stage='archived' WHERE slug='teacher-planner'");
    assert.equal((await call(draft + '/confirm', { csrf, confirm: 'send' })).status, 409);
    await db.query("UPDATE module_builder_projects SET stage='development' WHERE slug='teacher-planner'");
    await db.query('DELETE FROM user_hub_roles WHERE user_id=$1', [target.id]);
    assert.equal((await call(draft + '/confirm', { csrf, confirm: 'send' })).status, 409);
    assert.equal(calls.length, countBeforeChanges);
    await grant('teacher-planner');
    for (const failure of [{ ok: false, skipped: true, message: 'Gmail not configured' }, { ok: false, error: 'Provider failure' }, 'throw']) {
      draft = await create();
      throws = failure === 'throw';
      result = failure;
      assert.equal((await call(draft + '/test', { csrf })).status, 502);
      assert.equal((await call(draft + '/confirm', { csrf, confirm: 'send' })).status, 409);
      assert.equal((await call(draft + '/test', { csrf })).status, 409);
    }
    throws = false; result = { ok: true, messageId: 'test-success' };
    draft = await create();
    assert.equal((await call(draft + '/test', { csrf })).status, 302);
    result = { ok: false, error: 'User delivery failed' };
    assert.equal((await call(draft + '/confirm', { csrf, confirm: 'send' })).status, 502);
    const failedCount = calls.length;
    assert.equal((await call(draft + '/confirm', { csrf, confirm: 'send' })).status, 409);
    assert.equal(calls.length, failedCount, 'failed real sends are not retried');

    await grant('learning-sites', 'lead-teacher');
    draft = await create('learning-sites');
    html = await (await call(draft)).text();
    assert.match(html, /https:\/\/core.fixture.test\/launchpad/);
    assert.match(html, /then select WHS Learning Sites from your Launchpad/);
    assert.match(html, /HOD Update Dashboard/);
    result = { ok: true, messageId: 'combined-test-success' };
    const chooser = await call('/admin/users/invites/choose', { csrf, module: 'teacher-planner', userId: target.id });
    assert.equal(chooser.status, 200);
    html = await chooser.text();
    assert.match(html, /value="teacher-planner" checked/);
    assert.match(html, /value="learning-sites" checked/);
    const combinedResponse = await call('/admin/users/invites/combined', [
      ['csrf', csrf], ['module', 'teacher-planner'], ['userId', target.id],
      ['modules', 'teacher-planner'], ['modules', 'learning-sites']
    ]);
    assert.equal(combinedResponse.status, 302);
    const combined = combinedResponse.headers.get('location');
    assert.equal((await call(combined + '/test', { csrf })).status, 302);
    await db.query("UPDATE modules SET is_active=false WHERE module_key='learning-sites'");
    assert.equal((await call(combined + '/confirm', { csrf, confirm: 'send' })).status, 409);
    await db.query("UPDATE modules SET is_active=true WHERE module_key='learning-sites'");
    assert.equal((await call(combined + '/confirm', { csrf, confirm: 'send' })).status, 302);
    assert.equal(calls[calls.length - 1].to, target.email);
    assert.match(calls[calls.length - 1].text, /- WHS Learning Sites/);
    assert.match(calls[calls.length - 1].text, /- Teacher Planner/);
    await db.query("UPDATE modules SET is_active=false WHERE module_key='learning-sites'");
    assert.equal((await call(draft + '/test', { csrf })).status, 409);
    await db.query("UPDATE modules SET is_active=true WHERE module_key='learning-sites'");
    for (const module of ['dtech-hub', 'sewing-hub', 'food-room', 'workshop', 'technology-hub']) {
      await grant(module);
      const preview = await create(module);
      assert.match(await (await call(preview)).text(), /https:\/\/core.fixture.test\/launchpad/);
    }
    await db.query(`INSERT INTO student_apps(slug,hub_key,name,app_url,secret_hash,status)
      VALUES ('fixture-app','app-fixture','Fixture App','https://app.fixture.test','fixture','active')`);
    await grant('app-fixture');
    assert.equal((await call('/admin/users/invites', { csrf, module: 'app-fixture', userId: target.id })).status, 409);
    await db.query(`INSERT INTO student_app_role_map(app_id,platform_role,app_role)
      SELECT id,'teacher','Teacher' FROM student_apps WHERE slug='fixture-app'`);
    draft = await create('app-fixture');
    assert.match(await (await call(draft)).text(), /https:\/\/core.fixture.test\/launchpad/);
    await db.query("UPDATE student_apps SET status='pending' WHERE slug='fixture-app'");
    assert.equal((await call(draft + '/test', { csrf })).status, 409);
    user = { ...admin, email: 'admin@fixture.test\r\nBcc:evil@fixture.test' };
    assert.equal((await call('/admin/users/invites', { csrf, module: 'teacher-planner', userId: target.id })).status, 409);
    user = admin;
    await db.query("UPDATE users SET display_name='<img src=x onerror=alert(1)>' WHERE id=$1", [target.id]);
    draft = await create();
    html = await (await call(draft)).text();
    assert.doesNotMatch(html, /<img src=x/);
    assert.match(html, /&lt;img/);

    await db.query(`UPDATE module_builder_projects SET stage='released' WHERE slug='teacher-planner';
      INSERT INTO modules(module_key,display_name,path) VALUES ('teacher-planner','Teacher Planner','/teacher-planner/')`);
    draft = await create();
    const saved = (await db.query('SELECT snapshot FROM module_invitations WHERE id=$1', [draft.split('/').pop()])).rows[0].snapshot;
    assert.equal(saved.moduleUrl, 'https://core.fixture.test/teacher-planner/');
    await db.query("UPDATE modules SET path='/new-planner/' WHERE module_key='teacher-planner'");
    const countBeforeDestinationChange = calls.length;
    assert.equal((await call(draft + '/test', { csrf })).status, 409);
    assert.equal(calls.length, countBeforeDestinationChange);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await db.query('SET search_path TO public');
    await db.query('DROP SCHEMA ' + schema + ' CASCADE');
    db.release();
    await pool.end();
  }
});
