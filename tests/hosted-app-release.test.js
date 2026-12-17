const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const express = require('express');
const session = require('express-session');
const { Pool } = require('pg');
const { createHostedAppReleaseRouter, releaseProblem } = require('../src/hostedAppRelease');
const { createProjectCategoriesRouter } = require('../src/projectCategories');
const { navData } = require('../src/globalNav');
const { developmentProjects } = require('../src/developmentProjects');

const slug = 'guidance-counsellor-app';
const moduleKey = `student-app-${slug}`;
const adminId = '00000000-0000-4000-8000-000000000001';
const env = { DATABASE_URL: 'core', GUIDANCE_COUNSELLOR_APP_DATABASE_URL: 'guidance' };

function fixture() {
  const app = {
    id: 'app-id', slug, name: 'Guidance Counsellor App', hub_key: `app-${slug}`,
    status: 'active', roles_mapped_at: new Date(), moved_to_development_at: new Date(),
    hosted_module_released_at: null
  };
  const module = { module_key: moduleKey, display_name: app.name, path: `/student-apps/${slug}/open`,
    is_active: true, navigation_category: 'module' };
  const state = { app, module, history: [], hasProject: false, failAudit: false };
  let snapshot;
  const query = async (sql, params = []) => {
    if (sql === 'BEGIN') { snapshot = { app: { ...app }, module: { ...module }, history: [...state.history] }; return { rows: [] }; }
    if (sql === 'COMMIT') { snapshot = null; return { rows: [] }; }
    if (sql === 'ROLLBACK') {
      if (snapshot) { Object.assign(app, snapshot.app); Object.assign(module, snapshot.module); state.history = snapshot.history; snapshot = null; }
      return { rows: [] };
    }
    if (sql.startsWith('LOCK TABLE')) return { rows: [] };
    if (sql.startsWith('SELECT slug FROM student_apps')) return { rows: app.moved_to_development_at ? [{ slug }] : [] };
    if (sql.startsWith('SELECT id, slug, name')) return { rows: params[0] === slug ? [{ ...app }] : [] };
    if (sql.startsWith('SELECT module_key')) return { rows: [{ ...module }] };
    if (sql.startsWith('SELECT id FROM module_builder_projects')) return { rows: state.hasProject ? [{ id: 'project' }] : [] };
    if (sql.startsWith('SELECT e.*')) return { rows: state.history };
    if (sql.startsWith('UPDATE modules')) { module.navigation_category = 'module'; return { rows: [] }; }
    if (sql.startsWith('UPDATE student_apps')) { app.hosted_module_released_at = sql.includes('=NOW()') ? new Date() : null; return { rows: [] }; }
    if (sql.startsWith('INSERT INTO hosted_app_release_events')) {
      if (state.failAudit) throw new Error('Audit unavailable');
      state.history.unshift({ app_name: params[2], action: params[4], access_review: params[5], workflow_review: params[6],
        backup_review: params[7], rollback_review: params[8], actor_name: 'Administrator', created_at: new Date() });
      return { rows: [] };
    }
    throw new Error(`Unexpected query: ${sql}`);
  };
  return { state, query, pool: { connect: async () => ({ query, release() {} }) } };
}

async function serve(f) {
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.urlencoded({ extended: false }));
  app.use(session({ secret: 'hosted-release-fixture-secret', resave: false, saveUninitialized: false }));
  app.use((req, res, next) => {
    req.user = { id: adminId, roles: [req.get('x-role') || 'ADMIN'], is_active: req.get('x-inactive') !== 'yes' };
    req.isAuthenticated = () => true;
    res.locals.activeRole = 'ADMIN';
    next();
  });
  app.use('/admin/hosted-app-release', createHostedAppReleaseRouter({ dbQuery: f.query, dbPool: f.pool, env }));
  app.use('/admin/project-transition', createProjectCategoriesRouter({ dbQuery: f.query }));
  app.use((error, req, res, next) => res.status(500).send(error.message));
  const server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  const url = `http://127.0.0.1:${server.address().port}/admin/hosted-app-release`;
  const page = await fetch(url);
  const cookie = page.headers.get('set-cookie').split(';')[0];
  const html = await page.text();
  const csrf = html.match(/name="csrf" value="([^"]+)"/)[1];
  const post = (body, headers = {}) => fetch(url, { method: 'POST', redirect: 'manual',
    headers: { cookie, 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(body) });
  return { url, html, csrf, cookie, post, close: () => new Promise(resolve => server.close(resolve)) };
}

function approval(csrf) {
  return { csrf, slug, moduleKey, action: 'release', confirm: 'yes',
    access: 'Access review recorded', accessConfirmed: 'yes',
    workflow: 'Workflow tests recorded', workflowConfirmed: 'yes',
    backup: 'Backup verified today', backupConfirmed: 'yes',
    rollback: 'Recovery plan verified', rollbackConfirmed: 'yes' };
}

test('hosted release requires four recorded confirmations and is audited and reversible', async () => {
  const f = fixture();
  const server = await serve(f);
  try {
    assert.match(server.html, /Guidance Counsellor App/);
    assert.match(server.html, /do not prove/);
    assert.match(server.html, /A real user's login is not required\./);
    assert.match(server.html, /role preview may not prove a real user/);
    assert.match(server.html, /Testing or performing a database restore is not required\./);
    const form = approval(server.csrf);
    form.access = 'Role preview and automated access tests; real role access unverified';
    form.workflow = 'Essential workflows tested in preview; real user login unverified';
    form.backup = 'Separate database and provider recovery point reviewed; restore not tested';
    form.rollback = 'Navigation, access and provider recovery options reviewed; restore not tested';
    assert.equal((await server.post(form, { 'x-role': 'Teacher' })).status, 403);
    assert.equal((await server.post(form, { 'x-inactive': 'yes' })).status, 403);
    assert.equal((await server.post({ ...form, csrf: 'invalid' })).status, 403);
    for (const field of ['access', 'workflow', 'backup', 'rollback']) {
      assert.equal((await server.post({ ...form, [field + 'Confirmed']: '' })).status, 400);
      assert.equal((await server.post({ ...form, [field]: 'short' })).status, 400);
    }
    assert.equal(f.state.app.hosted_module_released_at, null);
    f.state.failAudit = true;
    assert.equal((await server.post(form)).status, 500);
    assert.equal(f.state.app.hosted_module_released_at, null);
    f.state.failAudit = false;
    assert.equal((await server.post(form)).status, 303);
    assert.ok(f.state.app.hosted_module_released_at);
    assert.equal(f.state.history[0].access_review, form.access);
    assert.equal(f.state.history[0].workflow_review, form.workflow);
    assert.equal(f.state.history[0].backup_review, form.backup);
    assert.equal(f.state.history[0].rollback_review, form.rollback);
    assert.equal((await server.post(form)).status, 409);
    f.state.module.navigation_category = 'project';
    const undo = { csrf: server.csrf, slug, moduleKey, action: 'rollback', confirm: 'yes' };
    assert.equal((await server.post(undo)).status, 303);
    assert.equal(f.state.app.hosted_module_released_at, null);
    assert.equal(f.state.module.navigation_category, 'module');
    assert.deepEqual(f.state.history.map(item => item.action), ['rollback', 'release']);
    assert.equal((await server.post(undo)).status, 409);
  } finally { await server.close(); }
});

test('automatic checks reject missing setup, ambiguous registrations and Module Builder projects', () => {
  const f = fixture();
  const candidate = { ...f.state.app, modules: [f.state.module], hasProject: false };
  assert.equal(releaseProblem(candidate, env), null);
  assert.match(releaseProblem({ ...candidate, roles_mapped_at: null }, env), /role mappings/);
  assert.match(releaseProblem({ ...candidate, modules: [] }, env), /Exactly one/);
  assert.match(releaseProblem({ ...candidate, hasProject: true }, env), /Module Builder/);
  assert.match(releaseProblem(candidate, { ...env, GUIDANCE_COUNSELLOR_APP_DATABASE_URL: 'core' }), /database/);
  assert.match(releaseProblem({ ...candidate, slug: 'missing-app' }, env), /launch route/);
});

test('only authorised users see a released hosted module in navigation', async () => {
  for (const hasAccess of [false, true]) {
    for (const released of [false, true]) {
      let data;
      const query = async sql => {
        if (sql.includes('FROM modules m')) return { rows: [{ module_key: moduleKey, display_name: 'Guidance',
          path: `/student-apps/${slug}/open`, is_active: true, has_access: hasAccess,
          app_moved_to_development_at: new Date(), app_hosted_module_released_at: released ? new Date() : null }] };
        return { rows: [] };
      };
      await navData(query, async () => false, async () => null)(
        { user: { id: 'teacher', roles: ['Teacher'] }, query: {} },
        { locals: { isAdmin: false }, set() {}, json(value) { data = value; } },
        error => { throw error; }
      );
      assert.equal(data.modules.length, hasAccess && released ? 1 : 0);
      if (data.modules.length) assert.equal(data.modules[0].productionIntegration, true);
    }
  }
});

test('migration and release execute atomically against PostgreSQL', {
  skip: !process.env.MODULE_BUILDER_TEST_DATABASE_URL
}, async () => {
  const pool = new Pool({ connectionString: process.env.MODULE_BUILDER_TEST_DATABASE_URL, ssl: false });
  const client = await pool.connect();
  const schema = 'hosted_release_' + crypto.randomBytes(8).toString('hex');
  let server;
  try {
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}",public`);
    await client.query(`CREATE TABLE users (id uuid PRIMARY KEY, display_name text);
      CREATE TABLE student_apps (id uuid PRIMARY KEY, slug text, name text, description text, hub_key text,
        status text, roles_mapped_at timestamptz, moved_to_development_at timestamptz);
      CREATE TABLE modules (module_key text PRIMARY KEY, display_name text, path text, is_active boolean,
        navigation_category text, updated_at timestamptz);
      CREATE TABLE module_builder_projects (id uuid, slug text, name text, description text, stage text,
        listed_as_student_app boolean, deployment_type text);
      CREATE TABLE module_builder_environments (project_id uuid, kind text, config jsonb);
      CREATE TABLE student_app_transitions (project_id uuid);`);
    await client.query(fs.readFileSync(path.join(__dirname, '..', 'migrations', '076_hosted_app_release.sql'), 'utf8'));
    await client.query('INSERT INTO users VALUES ($1,$2)', [adminId, 'Test administrator']);
    await client.query(`INSERT INTO student_apps VALUES ($1,$2,$3,'',$4,'active',NOW(),NOW())`,
      ['00000000-0000-4000-8000-000000000002', slug, 'Guidance Counsellor App', `app-${slug}`]);
    await client.query(`INSERT INTO modules VALUES ($1,$2,$3,true,'module',NOW())`,
      [moduleKey, 'Guidance Counsellor App', `/student-apps/${slug}/open`]);
    const query = client.query.bind(client);
    server = await serve({ query, pool: { connect: async () => ({ query, release() {} }) } });
    assert.equal((await developmentProjects({ roles: ['ADMIN'] }, query)).length, 1);
    assert.equal((await server.post(approval(server.csrf))).status, 303);
    assert.equal((await developmentProjects({ roles: ['ADMIN'] }, query)).length, 0);
    assert.equal((await query('SELECT COUNT(*)::int AS count FROM hosted_app_release_events')).rows[0].count, 1);
    assert.equal((await server.post(approval(server.csrf))).status, 409);
    const categoryUrl = server.url.replace('/hosted-app-release', '/project-transition');
    const categoryPage = await fetch(categoryUrl, { headers: { cookie: server.cookie } });
    const categoryHtml = await categoryPage.text();
    assert.match(categoryHtml, /Guidance Counsellor App/);
    const categoryCsrf = categoryHtml.match(/name="csrf" value="([^"]+)"/)[1];
    const moved = await fetch(categoryUrl, { method: 'POST', redirect: 'manual',
      headers: { cookie: server.cookie, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ csrf: categoryCsrf, moduleKey, from: 'module', to: 'project' }) });
    assert.equal(moved.status, 302);
    assert.equal((await server.post({ csrf: server.csrf, slug, moduleKey, action: 'rollback', confirm: 'yes' })).status, 303);
    assert.equal((await developmentProjects({ roles: ['ADMIN'] }, query)).length, 1);
    assert.equal((await query('SELECT navigation_category FROM modules WHERE module_key=$1', [moduleKey])).rows[0].navigation_category, 'module');
    assert.deepEqual((await query('SELECT action FROM hosted_app_release_events ORDER BY created_at')).rows.map(row => row.action),
      ['release', 'rollback']);
  } finally {
    if (server) await server.close();
    await client.query('SET search_path TO public');
    await client.query(`DROP SCHEMA "${schema}" CASCADE`);
    client.release();
    await pool.end();
  }
});
