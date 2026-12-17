const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const express = require('express');
const session = require('express-session');
const { Pool } = require('pg');
const { createStudentAppTransitionsRouter, identifyApps } = require('../src/studentAppTransitions');
const { createStudentBuildersRouter } = require('../src/studentBuilders');
const { createHandoverRouter } = require('../src/studentHandovers');
const { developmentProjects } = require('../src/developmentProjects');

const BUILDER = '11111111-2222-4333-8444-555555555555';
const ADMIN = 'aaaaaaaa-2222-4333-8444-555555555555';
const STUDENT_APP = 'bbbbbbbb-2222-4333-8444-555555555555';
const PROJECT = 'cccccccc-2222-4333-8444-555555555555';
const choice = (slug) => `${slug}|${BUILDER}`;

function fixture() {
  return {
    studentApps: [{ id: STUDENT_APP, slug: 'guidance-counsellor-app', name: 'Guidance Counsellor App', moved_to_development_at: null }],
    projects: [{ id: PROJECT, slug: 'international-app', name: 'International App', stage: 'development',
      repository: '', revision: 1, listed_as_student_app: true, active_operation: null }],
    builders: [{ id: BUILDER, full_name: 'Recorded Student', school_email: 's_builder@westlandhigh.school.nz',
      credit_name: 'SBuilder', projects: 'International App',
      github_url: 'Guidance Counsellor App | https://github.com/student/GuidanceCounselorApp', permission_recorded_at: '2026-01-01' }],
    operations: [], history: []
  };
}

async function serve(options) {
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.urlencoded({ extended: false }));
  app.use(session({ secret: 'test-only', resave: false, saveUninitialized: false }));
  app.use((req, res, next) => {
    req.user = { id: ADMIN, roles: [req.get('x-role') || 'ADMIN'], is_active: req.get('x-inactive') !== 'yes' };
    res.locals.activeRole = 'ADMIN';
    next();
  });
  app.use('/student-apps/transitions', createStudentAppTransitionsRouter(options));
  app.use('/admin/student-builders', createStudentBuildersRouter({ dbQuery: options.dbQuery,
    dtech: { allGithubLinks: async () => ({ links: [], unavailable: false }) },
    directoryQuery: async () => ({ rows: [] }) }));
  app.use('/student-apps/handovers', createHandoverRouter({ ...options, providers: {
    configuration: () => ({ owner: 'WHS-DTECH', githubConfigured: true, renderConfigured: false }),
    repositories: async () => [{ fullName: 'WHS-DTECH/Student-App', archived: false }]
  } }));
  app.use((error, req, res, next) => res.status(500).send(error.message));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const base = `http://127.0.0.1:${server.address().port}/student-apps/transitions`;
  return {
    base,
    close: () => new Promise((resolve) => server.close(resolve)),
    form: async () => {
      const response = await fetch(base);
      const html = await response.text();
      assert.equal(response.status, 200, html);
      return { cookie: response.headers.get('set-cookie').split(';')[0], csrf: html.match(/name="csrf" value="([^"]+)"/)[1], html };
    },
    post: (form, apps, extra = {}) => {
      const body = new URLSearchParams({ csrf: form.csrf, confirm: 'yes', ...extra });
      [].concat(apps || []).forEach((value) => body.append('apps', value));
      return fetch(base, { method: 'POST', redirect: 'manual',
        headers: { cookie: form.cookie, 'Content-Type': 'application/x-www-form-urlencoded' }, body });
    }
  };
}

let state;
let snapshot;
let failAudit;
let released;
let server;

async function dbQuery(sql, params = []) {
  if (sql === 'BEGIN') { snapshot = structuredClone(state); return { rows: [] }; }
  if (sql === 'COMMIT') { snapshot = null; return { rows: [] }; }
  if (sql === 'ROLLBACK') { state = snapshot; snapshot = null; return { rows: [] }; }
  if (sql.startsWith('LOCK TABLE')) return { rows: [] };
  if (sql.includes('FROM student_apps ORDER BY')) return { rows: state.studentApps };
  if (sql.includes('FROM student_project_handovers ORDER BY')) return { rows: [] };
  if (sql.includes('FROM module_builder_projects p')) return { rows: state.projects };
  if (sql.includes('FROM module_builder_operations')) return { rows: state.operations };
  if (sql.includes('FROM student_builders ORDER BY')) return { rows: state.builders };
  if (sql.includes('FROM student_app_transitions ORDER BY')) return { rows: state.history };
  if (sql.startsWith('UPDATE student_apps')) {
    const app = state.studentApps.find((app) => app.id === params[0] && !app.moved_to_development_at);
    if (app) app.moved_to_development_at = new Date().toISOString();
    return { rows: app ? [{ id: app.id }] : [] };
  }
  if (sql.startsWith('UPDATE module_builder_projects')) {
    const project = state.projects.find((app) => app.id === params[0] && app.revision === params[2] && app.listed_as_student_app);
    if (project) { project.listed_as_student_app = false; project.revision += 1; }
    return { rows: project ? [{ id: project.id }] : [] };
  }
  if (sql.startsWith('INSERT INTO student_app_transitions')) {
    if (failAudit) throw new Error('Audit database unavailable');
    state.history.push({ app_slug: params[0], app_name: params[1], student_app_id: params[2], project_id: params[3],
      builder_id: params[4], credit_name: params[5], actor_id: params[6], transitioned_at: new Date().toISOString() });
    return { rows: [] };
  }
  throw new Error(`Unexpected query: ${sql}`);
}

test.before(async () => {
  server = await serve({ dbQuery, dbPool: { connect: async () => ({
    query: dbQuery, release() { released = true; }
  }) } });
});
test.after(() => server.close());
test.beforeEach(() => { state = fixture(); snapshot = null; failAudit = false; released = false; });

test('identification uses exact project labels, app keys or recorded repositories, not guesses', () => {
  assert.ok(identifyApps(state.studentApps, state.projects, state.builders).every((app) => app.ready));
  state.builders[0].projects = 'International';
  state.builders[0].github_url = 'https://github.com/student/GuidanceCounselorApp';
  assert.ok(identifyApps(state.studentApps, state.projects, state.builders).every((app) => !app.ready));
  state.projects[0].repository = 'student/GuidanceCounselorApp';
  const apps = identifyApps(state.studentApps, state.projects, state.builders);
  assert.equal(apps.find((app) => app.slug === 'international-app').ready, true);
  assert.equal(apps.find((app) => app.slug === 'guidance-counsellor-app').ready, false);
});

test('ambiguous, incomplete or unpermitted builders and unresolved projects are disabled with reasons', () => {
  state.builders.push({ ...state.builders[0], id: ADMIN, permission_recorded_at: null });
  assert.match(identifyApps([], state.projects, state.builders)[0].reason, /More than one/);
  state.builders.pop();
  for (const [field, value, reason] of [
    ['permission_recorded_at', null, /permission/], ['credit_name', '', /credit name/],
    ['school_email', 'invalid', /school email/], ['full_name', '', /name/]
  ]) {
    const builder = { ...state.builders[0], [field]: value };
    assert.match(identifyApps([], state.projects, [builder])[0].reason, reason);
  }
  for (const changes of [{ stage: 'released' }, { stage: 'archived' }, { active_operation: 'running' }, { operation_pending: true }]) {
    assert.equal(identifyApps([], [{ ...state.projects[0], ...changes }], state.builders)[0].ready, false);
  }
});

test('same-key registrations produce one checklist choice and transition together', async () => {
  state.studentApps.push({ id: ADMIN, slug: 'international-app', name: 'International App', moved_to_development_at: null });
  const form = await server.form();
  assert.equal((form.html.match(/aria-label="Transition International App"/g) || []).length, 1);
  assert.equal((await server.post(form, choice('international-app'))).status, 303);
  assert.ok(state.studentApps[1].moved_to_development_at);
  assert.equal(state.projects[0].listed_as_student_app, false);
  assert.equal(state.history.length, 1);
  assert.equal(state.history[0].student_app_id, ADMIN);
  assert.equal(state.history[0].project_id, PROJECT);
  assert.equal(state.studentApps[0].moved_to_development_at, null);
});

test('only active ADMINs can read or change transitions, and POST requires CSRF', async () => {
  for (const headers of [{ 'x-role': 'Teacher' }, { 'x-inactive': 'yes' }]) {
    for (const method of ['GET', 'POST']) assert.equal((await fetch(server.base, { method, headers })).status, 403);
  }
  const form = await server.form();
  assert.equal((await server.post(form, choice('international-app'), { csrf: 'wrong' })).status, 403);
  assert.equal(state.history.length, 0);
});

test('selected apps move atomically with credit and actor history; success is shown only once', async () => {
  const form = await server.form();
  assert.match(form.html, /Complete - ready to transition/);
  assert.doesNotMatch(form.html, /Moved to In Development:/);
  const response = await server.post(form, [choice('international-app'), choice('guidance-counsellor-app')]);
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), '/student-apps/transitions');
  assert.ok(state.studentApps[0].moved_to_development_at);
  assert.equal(state.projects[0].listed_as_student_app, false);
  assert.equal(state.projects[0].revision, 2);
  assert.deepEqual(state.history.map((item) => item.credit_name), ['SBuilder', 'SBuilder']);
  assert.ok(state.history.every((item) => item.actor_id === ADMIN));
  assert.ok(released);
  const saved = await (await fetch(server.base, { headers: { cookie: form.cookie } })).text();
  assert.match(saved, /Moved out of Student Apps and into In Development: International App, Guidance Counsellor App/);
  assert.match(saved, /no longer listed in the Student Apps dashboard/);
  assert.match(saved, /No Student Apps are waiting/);
  const reload = await (await fetch(server.base, { headers: { cookie: form.cookie } })).text();
  assert.doesNotMatch(reload, /Moved to In Development:/);
  assert.equal((await server.post(form, choice('international-app'))).status, 409);
  assert.equal(state.history.length, 2);
});

test('embedded checklist returns to handovers, while untrusted return destinations cannot redirect off-site', async () => {
  for (const returnTo of ['/student-apps/handovers', 'https://other.example.test', '//other.example.test']) {
    state = fixture();
    const form = await server.form();
    const response = await server.post(form, choice('guidance-counsellor-app'), { returnTo });
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('location'), returnTo === '/student-apps/handovers'
      ? '/student-apps/handovers' : '/student-apps/transitions');
    assert.equal(state.history.length, 1);
    assert.equal(state.projects[0].listed_as_student_app, true);
  }
});

test('the handover page checklist submits its own valid CSRF token and returns with recorded history', async () => {
  const handovers = server.base.replace('/transitions', '/handovers');
  const response = await fetch(handovers);
  assert.equal(response.status, 200);
  const html = await response.text();
  const embedded = html.match(/<form action="\/student-apps\/transitions"[\s\S]*?<\/form>/)[0];
  const form = {
    cookie: response.headers.get('set-cookie').split(';')[0],
    csrf: embedded.match(/name="csrf" value="([^"]+)"/)[1]
  };
  const moved = await server.post(form, [choice('guidance-counsellor-app'), choice('international-app')],
    { returnTo: '/student-apps/handovers' });
  assert.equal(moved.status, 303);
  assert.equal(moved.headers.get('location'), '/student-apps/handovers');
  const saved = await (await fetch(handovers, { headers: { cookie: form.cookie } })).text();
  assert.match(saved, /Moved out of Student Apps and into In Development: Guidance Counsellor App, International App/);
  assert.match(saved, /no longer listed in the Student Apps dashboard/);
  assert.match(saved, /No Student Apps are waiting/);
  assert.match(saved, /Transition history/);
  assert.doesNotMatch(saved, /The legacy app is now listed/);
  assert.equal(state.history.length, 2);
});

test('combined Student Apps page transitions with its own CSRF token and returns to the checklist', async () => {
  const url = server.base.replace('/student-apps/transitions', '/admin/student-builders');
  const page = await fetch(url);
  const html = await page.text();
  assert.equal(page.status, 200, html);
  assert.match(html, /Add a student builder/);
  const embedded = html.match(/<form action="\/student-apps\/transitions"[\s\S]*?<\/form>/)[0];
  const form = { cookie: page.headers.get('set-cookie').split(';')[0], csrf: embedded.match(/name="csrf" value="([^"]+)"/)[1] };
  assert.notEqual(form.csrf, html.match(/name="csrf" value="([^"]+)"/)[1]);
  const moved = await server.post(form, choice('guidance-counsellor-app'), { returnTo: '/admin/student-builders' });
  assert.equal(moved.status, 303);
  assert.equal(moved.headers.get('location'), '/admin/student-builders#student-app-transition');
  const saved = await (await fetch(url, { headers: { cookie: form.cookie } })).text();
  assert.match(saved, /Moved out of Student Apps and into In Development: Guidance Counsellor App/);
  assert.equal(state.history.length, 1);
});

test('empty, malformed, duplicate and unconfirmed selections are rejected without changes', async () => {
  const form = await server.form();
  for (const [apps, extra] of [[[], {}], [['../app'], {}], [[choice('international-app'), choice('international-app')], {}],
    [[choice('international-app')], { confirm: 'no' }]]) {
    assert.equal((await server.post(form, apps, extra)).status, 400);
    assert.equal(state.history.length, 0);
    assert.equal(state.projects[0].listed_as_student_app, true);
  }
});

test('stale identification or one ineligible app rejects the whole batch', async () => {
  const form = await server.form();
  state.builders[0].permission_recorded_at = null;
  let response = await server.post(form, [choice('guidance-counsellor-app'), choice('international-app')]);
  assert.equal(response.status, 409);
  assert.equal(state.studentApps[0].moved_to_development_at, null);
  state.builders[0].permission_recorded_at = '2026-01-01';
  state.builders[0].id = ADMIN;
  response = await server.post(form, choice('international-app'));
  assert.equal(response.status, 409);
  assert.match(await response.text(), /identification changed/);
  assert.equal(state.history.length, 0);
});

test('audit failure rolls back app changes instead of returning success', async () => {
  const form = await server.form();
  failAudit = true;
  const response = await server.post(form, [choice('guidance-counsellor-app'), choice('international-app')]);
  assert.equal(response.status, 500);
  assert.match(await response.text(), /Audit database unavailable/);
  assert.equal(state.studentApps[0].moved_to_development_at, null);
  assert.equal(state.projects[0].listed_as_student_app, true);
  assert.equal(state.history.length, 0);
  assert.ok(released);
});

test('migration, both registration transitions and development navigation execute in PostgreSQL', {
  skip: !process.env.MODULE_BUILDER_TEST_DATABASE_URL
}, async () => {
  const pool = new Pool({ connectionString: process.env.MODULE_BUILDER_TEST_DATABASE_URL, ssl: false });
  const client = await pool.connect();
  const schema = 'student_transition_' + crypto.randomBytes(8).toString('hex');
  let app;
  try {
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}",public`);
    await client.query(`
      CREATE TABLE users (id uuid PRIMARY KEY);
      CREATE TABLE student_builders (id uuid PRIMARY KEY, full_name text, school_email text, credit_name text,
        projects text, github_url text, permission_recorded_at timestamptz);
      CREATE TABLE student_apps (id uuid PRIMARY KEY, slug text, name text, description text, hub_key text, moved_to_development_at timestamptz,
        hosted_module_released_at timestamptz DEFAULT NULL);
      CREATE TABLE module_builder_projects (id uuid PRIMARY KEY, slug text, name text, description text, repository text,
        stage text, revision integer, listed_as_student_app boolean, active_operation uuid, updated_by uuid, updated_at timestamptz);
      CREATE TABLE module_builder_operations (project_id uuid, status text);
      CREATE TABLE module_builder_environments (project_id uuid, kind text, config jsonb);
      CREATE TABLE modules (module_key text, path text);`);
    await client.query(fs.readFileSync(path.join(__dirname, '..', 'migrations', '073_student_app_transitions.sql'), 'utf8'));
    await client.query('INSERT INTO users VALUES ($1)', [ADMIN]);
    await client.query(`INSERT INTO student_builders VALUES ($1,'Recorded Student','s_builder@westlandhigh.school.nz',
      'SBuilder','International App','Guidance Counsellor App | https://github.com/student/GuidanceCounselorApp',NOW())`, [BUILDER]);
    await client.query(`INSERT INTO student_apps (id,slug,name,description,hub_key,moved_to_development_at)
      VALUES ($1,'guidance-counsellor-app','Guidance Counsellor App','','app-guidance-counsellor-app',NULL)`, [STUDENT_APP]);
    await client.query(`INSERT INTO module_builder_projects VALUES ($1,'international-app','International App','','',
      'development',1,true,NULL,NULL,NULL)`, [PROJECT]);
    await client.query(`INSERT INTO module_builder_environments VALUES ($1,'development',
      '{"appUrl":"https://old-international.example.test"}')`, [PROJECT]);
    await client.query(`INSERT INTO modules VALUES ('international-app','/international/'),
      ('student-app-guidance-counsellor-app','/student-apps/guidance-counsellor-app/open')`);
    const query = client.query.bind(client);
    app = await serve({ dbQuery: query, dbPool: { connect: async () => ({ query, release() {} }) } });
    assert.deepEqual(await developmentProjects({ roles: ['ADMIN'] }, query), []);
    const form = await app.form();
    const response = await app.post(form, [choice('international-app'), choice('guidance-counsellor-app')]);
    assert.equal(response.status, 303, await response.text());
    const development = await developmentProjects({ roles: ['ADMIN'] }, query);
    assert.deepEqual(development.map((app) => [app.name, app.app_url]), [
      ['Guidance Counsellor App', '/launchpad/apps/student-app-guidance-counsellor-app'],
      ['International App', '/launchpad/apps/international-app']
    ]);
    assert.deepEqual(await developmentProjects({ roles: ['Teacher'] }, query), []);
    assert.equal((await query('SELECT COUNT(*)::int AS count FROM student_app_transitions')).rows[0].count, 2);
    assert.equal((await app.post(form, choice('international-app'))).status, 409);
    await query('DELETE FROM student_builders WHERE id=$1', [BUILDER]);
    assert.deepEqual((await query('SELECT credit_name, builder_id FROM student_app_transitions')).rows,
      [{ credit_name: 'SBuilder', builder_id: null }, { credit_name: 'SBuilder', builder_id: null }]);
  } finally {
    if (app) await app.close();
    await client.query('SET search_path TO public');
    await client.query(`DROP SCHEMA "${schema}" CASCADE`);
    client.release();
    await pool.end();
  }
});
