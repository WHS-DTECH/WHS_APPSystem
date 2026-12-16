const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const session = require('express-session');
const { Pool } = require('pg');
const { navData } = require('../src/globalNav');
const { createProjectCategoriesRouter } = require('../src/projectCategories');

test('Projects navigation contains only authorised projects, between Modules and In Development', async () => {
  for (const role of ['ADMIN', 'Teacher']) {
    let data;
    await navData(async sql => {
      if (sql.includes('FROM modules m')) return { rows: [
        { module_key: 'teacher-planner', display_name: 'Teacher Planner', path: '/teacher-planner/', is_active: true, has_access: true },
        { module_key: 'international-app', display_name: 'International App', path: '/international/', is_active: true, has_access: true, navigation_category: 'project' },
        { module_key: 'bus-controller-app', display_name: 'Bus Controller App', path: '/bus-controller/', is_active: true, has_access: role === 'ADMIN', navigation_category: 'project' },
        { module_key: 'inactive', display_name: 'Inactive', path: '/inactive/', is_active: false, has_access: true, navigation_category: 'project' }
      ] };
      return { rows: [] };
    }, async () => false, async () => null)(
      { user: { id: 'fixture', roles: [role] }, query: {} },
      { locals: { isAdmin: role === 'ADMIN' }, set() {}, json(value) { data = value; } },
      error => { throw error; }
    );
    for (const file of [
      ['public', 'global-nav.js'], ['src', 'legacy', 'teacher-planner', 'public', 'global-nav.js'],
      ['src', 'legacy', 'assessment-manager', 'public', 'global-nav.js'],
      ['src', 'legacy', 'learning-area-manager', 'public', 'global-nav.js']
    ]) {
      const source = fs.readFileSync(path.join(__dirname, '..', ...file), 'utf8');
      const start = source.indexOf('var modules = data.modules || [];');
      const end = source.indexOf("nav.appendChild(el('div', { 'class': 'gn-spacer' }));", start);
      const entries = [];
      new Function('data', 'nav', 'el', 'link', source.slice(start, end))(data,
        { appendChild(node) { entries.push(node); } }, (tag, attrs, text) => ({ text }),
        (nav, text, href) => entries.push({ text, href }));
      const modules = entries.findIndex(entry => entry.text === 'Modules');
      const projects = entries.findIndex(entry => entry.text === 'Projects');
      const international = entries.findIndex(entry => entry.href === '/launchpad/apps/international-app');
      assert.ok(modules < projects && projects < international);
      if (role === 'ADMIN') assert.ok(international < entries.findIndex(entry => entry.text === 'In Development'));
      assert.equal(entries.filter(entry => entry.href === '/launchpad/apps/international-app').length, 1);
      assert.equal(entries.some(entry => entry.href === '/launchpad/apps/bus-controller-app'), role === 'ADMIN');
      assert.equal(entries.some(entry => entry.href === '/launchpad/apps/inactive'), false);
    }
  }
});

test('released projects with a prior student-app transition remain visible in either category', async () => {
  for (const category of ['project', 'module']) {
    let data;
    await navData(async sql => {
      if (sql.includes('FROM modules m')) return { rows: [{
        module_key: 'example-app', display_name: 'Example', path: '/example/', is_active: true,
        has_access: true, navigation_category: category, app_moved_to_development_at: new Date()
      }] };
      if (sql.includes("stage='released'")) return { rows: [{ slug: 'example-app' }] };
      return { rows: [] };
    }, async () => false, async () => null)(
      { user: { id: 'fixture', roles: ['Teacher'] }, query: {} },
      { locals: { isAdmin: false }, set() {}, json(value) { data = value; } },
      error => { throw error; }
    );
    assert.equal(data.modules.length, 1);
    assert.equal(Boolean(data.modules[0].isProject), category === 'project');
  }
});

test('Projects do not also appear under In Development', async () => {
  let data;
  await navData(async sql => {
    if (sql.includes('FROM modules m')) return { rows: [{
      module_key: 'teacher-planner', display_name: 'Teacher Planner', path: '/teacher-planner/',
      is_active: true, has_access: true, navigation_category: 'project', app_moved_to_development_at: new Date()
    }] };
    if (sql.includes('project_development')) return { rows: [{
      slug: 'teacher-planner', name: 'Teacher Planner', app_url: '/launchpad/apps/teacher-planner'
    }] };
    return { rows: [] };
  }, async () => false, async () => null)(
    { user: { id: 'fixture', roles: ['ADMIN'] }, query: {} },
    { locals: { isAdmin: true }, set() {}, json(value) { data = value; } },
    error => { throw error; }
  );
  assert.equal(data.developmentProjects.length, 0);
  assert.equal(data.modules[0].isProject, true);
});

test('active ADMINs can move projects both ways with CSRF and stale-state checks', async () => {
  const rows = new Map([
    ['international-app', { module_key: 'international-app', display_name: 'International App', is_active: true, navigation_category: 'project' }],
    ['teacher-planner', { module_key: 'teacher-planner', display_name: 'Teacher Planner', is_active: true, navigation_category: 'module' }]
  ]);
  const dbQuery = async (sql, params = []) => {
    if (sql.startsWith('SELECT m.module_key')) return { rows: [...rows.values()] };
    if (sql.startsWith('UPDATE modules')) {
      const item = rows.get(params[0]);
      if (!item || item.navigation_category !== params[1]) return { rows: [] };
      item.navigation_category = params[2];
      return { rows: [{ display_name: item.display_name }] };
    }
    throw new Error('Unexpected query');
  };
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.urlencoded({ extended: false }));
  app.use(session({ secret: 'fixture-session-secret', resave: false, saveUninitialized: false }));
  app.use((req, res, next) => {
    req.user = { id: 'fixture', roles: [req.get('x-role') || 'ADMIN'], is_active: req.get('x-inactive') !== 'yes' };
    req.isAuthenticated = () => true;
    res.locals.activeRole = 'ADMIN';
    next();
  });
  app.use('/admin/project-transition', createProjectCategoriesRouter({ dbQuery }));
  app.use((error, req, res, next) => res.status(500).send(error.message));
  const server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  try {
    const url = `http://127.0.0.1:${server.address().port}/admin/project-transition`;
    assert.equal((await fetch(url, { headers: { 'x-role': 'Teacher' } })).status, 403);
    assert.equal((await fetch(url, { headers: { 'x-inactive': 'yes' } })).status, 403);
    const page = await fetch(url);
    const cookie = page.headers.get('set-cookie').split(';')[0];
    const html = await page.text();
    assert.match(html, /International App/);
    const csrf = html.match(/name="csrf" value="([^"]+)"/)[1];
    const post = (body, headers = {}) => fetch(url, { method: 'POST', redirect: 'manual',
      headers: { cookie, 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(body) });
    const move = { csrf, moduleKey: 'international-app', from: 'project', to: 'module' };
    assert.equal((await post({ ...move, csrf: 'wrong' })).status, 403);
    assert.equal((await post(move, { 'x-role': 'Teacher' })).status, 403);
    assert.equal((await post({ ...move, to: 'project' })).status, 400);
    assert.equal((await post(move)).status, 302);
    assert.equal(rows.get('international-app').navigation_category, 'module');
    assert.equal((await post(move)).status, 409);
    assert.equal((await post({ ...move, from: 'module', to: 'project' })).status, 302);
    assert.equal(rows.get('international-app').navigation_category, 'project');
    assert.equal((await post({ ...move, moduleKey: 'unknown' })).status, 409);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('migration and transition query preserve module records in PostgreSQL', {
  skip: !process.env.MODULE_BUILDER_TEST_DATABASE_URL
}, async () => {
  const pool = new Pool({ connectionString: process.env.MODULE_BUILDER_TEST_DATABASE_URL, ssl: false });
  const client = await pool.connect();
  const schema = `projects_${crypto.randomUUID().replaceAll('-', '')}`;
  try {
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}", public`);
    await client.query(`
      CREATE TABLE modules (module_key text PRIMARY KEY, display_name text, path text, is_active boolean, updated_at timestamptz);
      CREATE TABLE module_builder_projects (id uuid DEFAULT gen_random_uuid(), slug text PRIMARY KEY, stage text, deployment_type text, listed_as_student_app boolean);
      CREATE TABLE student_apps (slug text, hub_key text, moved_to_development_at timestamptz, hosted_module_released_at timestamptz DEFAULT NULL);
      CREATE TABLE student_app_transitions (project_id uuid);
      INSERT INTO modules VALUES ('international-app','International','/international/',true,NOW()),
        ('bus-controller-app','Bus','/bus-controller/',true,NOW()),('core','Core','/admin',true,NOW()),
        ('development-app','Development','/development/',true,NOW()),('teacher-planner','Planner','/teacher-planner/',true,NOW());
      INSERT INTO module_builder_projects (slug,stage,deployment_type,listed_as_student_app) VALUES ('international-app','released','embedded',false),
        ('bus-controller-app','released','embedded',false),('core','released','embedded',false),
        ('development-app','development','embedded',false);
    `);
    await client.query(fs.readFileSync(path.join(__dirname, '..', 'migrations', '075_project_navigation.sql'), 'utf8'));
    assert.deepEqual((await client.query("SELECT module_key FROM modules WHERE navigation_category='project' ORDER BY module_key")).rows.map(row => row.module_key),
      ['bus-controller-app', 'international-app']);
    const app = express();
    app.set('view engine', 'ejs');
    app.set('views', path.join(__dirname, '..', 'views'));
    app.use(express.urlencoded({ extended: false }));
    app.use(session({ secret: 'postgres-fixture-secret', resave: false, saveUninitialized: false }));
    app.use((req, res, next) => { req.user = { id: 'fixture', roles: ['ADMIN'] }; req.isAuthenticated = () => true; res.locals.activeRole = 'ADMIN'; next(); });
    app.use('/admin/project-transition', createProjectCategoriesRouter({ dbQuery: (sql, params) => client.query(sql, params) }));
    app.use((error, req, res, next) => res.status(500).send(error.message));
    const server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
    try {
      const url = `http://127.0.0.1:${server.address().port}/admin/project-transition`;
      const page = await fetch(url);
      const cookie = page.headers.get('set-cookie').split(';')[0];
      const html = await page.text();
      assert.match(html, /International/);
      assert.doesNotMatch(html, />Development</);
      assert.doesNotMatch(html, />Core</);
      const csrf = html.match(/name="csrf" value="([^"]+)"/)[1];
      const post = moduleKey => fetch(url, { method: 'POST', redirect: 'manual',
        headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ csrf, moduleKey, from: 'module', to: 'project' }) });
      assert.equal((await post('core')).status, 409);
      assert.equal((await post('development-app')).status, 409);
      await client.query("INSERT INTO student_apps (slug,hub_key,moved_to_development_at) VALUES ('planner','teacher-planner',NOW())");
      assert.equal((await post('teacher-planner')).status, 409);
      await client.query("DELETE FROM student_apps WHERE slug='planner'");
      assert.equal((await post('teacher-planner')).status, 302);
      assert.deepEqual((await client.query("SELECT path,is_active,navigation_category FROM modules WHERE module_key='teacher-planner'")).rows[0],
        { path: '/teacher-planner/', is_active: true, navigation_category: 'project' });
    } finally { await new Promise(resolve => server.close(resolve)); }
  } finally {
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    client.release();
    await pool.end();
  }
});
