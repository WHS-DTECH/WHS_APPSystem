const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const express = require('express');
const session = require('express-session');
const { createHandoverRouter } = require('../src/studentHandovers');
const { createHandoverProviders, HandoverError, parseRepository, handoverMarkdown } = require('../src/studentHandoverProviders');

const COMMIT = 'a'.repeat(40);
let server;
let base;
let rows;
let calls;
let live;
let renderConfigured;
let owner;
let apps;
let projects;
let legacyOperations;
let repositoryListingError;

const push = (row, entry) => { row.history = [...row.history, ...JSON.parse(entry)]; };

const BUILDER = '11111111-2222-4333-8444-555555555555';

async function dbQuery(sql, params = []) {
  if (sql.includes('FROM module_builder_operations')) return { rows: [] };
  if (sql.includes('FROM student_app_transitions ORDER BY')) return { rows: [
    { app_name: 'Previously moved app', credit_name: 'StudentCredit', transitioned_at: '2026-01-01' }
  ] };
  if (sql.startsWith('SELECT p.id, p.slug, p.name, p.repository')) {
    return { rows: [...projects.values()].map((project) => ({ ...project, listed_as_student_app: project.listed })) };
  }
  if (sql.startsWith('WITH legacy_student_app AS MATERIALIZED')) {
    const project = projects.get(params[1]);
    const builder = params[0] === BUILDER ? { projects: 'International App', permission_recorded_at: true } : null;
    if (!project || !builder || !project.listed || project.repository || project.stage !== 'development') return { rows: [] };
    project.listed = false;
    project.revision += 1;
    legacyOperations.push({ projectSlug: project.slug, kind: 'legacy-student-app-transition',
      status: 'succeeded', actorId: params[2], databaseMerged: false, serviceSuspended: false });
    return { rows: [{ slug: project.slug }] };
  }
  if (sql.startsWith('SELECT p.slug, p.name, p.mount_path')) {
    const project = projects.get('international-app');
    return { rows: project && project.listed && !project.repository
      ? [{ slug: project.slug, name: project.name, mount_path: project.mount_path, stage: project.stage,
        builder_id: BUILDER, credit_name: 'StudentCredit' }]
      : [] };
  }
  if (sql.includes('FROM student_apps ORDER BY name')) return { rows: [...apps.values()] };
  if (sql.includes('WHERE listed_as_student_app OR')) {
    return { rows: [...projects.values()].filter((project) => project.listed || `project:${project.slug}` === params[0])
      .map((project) => ({ slug: `project:${project.slug}`, name: project.name, moved_to_development_at: null })) };
  }
  if (sql.startsWith('UPDATE module_builder_projects SET listed_as_student_app')) {
    const project = projects.get(params[0]);
    if (!project || project.listed !== params[2]) return { rows: [] };
    project.listed = params[1];
    return { rows: [{ name: project.name }] };
  }
  if (sql.includes('FROM module_builder_projects')) {
    return { rows: [{ id: 'p1', name: 'Bus Controller App' }, ...[...projects.values()].filter((project) => !project.listed).map((project) => ({ id: 'p2', name: project.name }))] };
  }
  if (sql.startsWith('UPDATE student_apps SET moved_to_development_at = NOW()')) {
    const app = apps.get(params[0]);
    if (!app || app.moved_to_development_at) return { rows: [] };
    app.moved_to_development_at = new Date();
    return { rows: [{ name: app.name }] };
  }
  if (sql.startsWith('UPDATE student_apps SET moved_to_development_at = NULL')) {
    const app = apps.get(params[0]);
    if (app?.hosted_module_released_at) return { rows: [] };
    if (app) app.moved_to_development_at = null;
    return { rows: app ? [{ name: app.name }] : [] };
  }
  if (sql.includes('SET student_app_slug = $2')) { const item = rows.get(params[0]); item.student_app_slug = params[1]; push(item, params[2]); return { rows: [] }; }
  if (sql.includes('SET student_app_slug = NULL')) { const item = rows.get(params[0]); item.student_app_slug = null; push(item, params[1]); return { rows: [] }; }
  if (sql.includes('FROM student_builders ORDER BY')) return { rows: [{ id: BUILDER, full_name: 'Jonas Full', credit_name: 'Student <Name>',
    school_email: 's_builder@westlandhigh.school.nz', permission_recorded_at: '2026-01-01', projects: 'International App',
    github_url: 'Bus Controller App | https://github.com/zomotokari-cpu/WHS_BusController\nGuidance Counsellor App | https://github.com/zomotokari-cpu/GuidanceCounsellorApp', status: 'left' }] };
  if (sql.includes('FROM student_builders WHERE id')) return { rows: params[0] === BUILDER ? [{ id: BUILDER, credit_name: 'Student <Name>',
    github_url: 'Bus Controller App | https://github.com/zomotokari-cpu/WHS_BusController\nGuidance Counsellor App | https://github.com/zomotokari-cpu/GuidanceCounsellorApp' }] : [] };
  const row = rows.get(params[0]);
  if (sql.includes('ORDER BY finished_at IS NOT NULL')) {
    return { rows: [...rows.values()].map((item) => ({ ...item, review_date: item.review_on })) };
  }
  if (sql.startsWith('SELECT *, review_on::text')) return { rows: row ? [{ ...row, review_date: row.review_on }] : [] };
  if (sql.includes('INSERT INTO student_project_handovers')) {
    const clash = [...rows.values()].some((item) => item.slug === params[1]
      || (!item.finished_at && item.source_repository.toLowerCase() === params[3].toLowerCase()));
    if (clash) return { rows: [] };
    rows.set(params[0], { id: params[0], slug: params[1], title: params[2], source_repository: params[3], source_commit: params[4],
      student_name: params[5], student_github: params[6], school_year: params[7], review_on: params[8], created_by: params[9],
      history: JSON.parse(params[10]), builder_id: params[11], busy_until: null });
    return { rows: [{ id: params[0] }] };
  }
  if (sql.includes("SET busy_until = NOW() + INTERVAL")) {
    if (!row || row.finished_at || row.busy_until) return { rows: [] };
    row.busy_until = 'busy';
    return { rows: [{ ...row }] };
  }
  if (sql === 'UPDATE student_project_handovers SET busy_until = NULL WHERE id = $1') { row.busy_until = null; return { rows: [] }; }
  if (sql.includes('SET labelled_at')) { Object.assign(row, { labelled_at: new Date(), made_private: params[1] }); push(row, params[2]); return { rows: [] }; }
  if (sql.includes("school_copy_kind = 'existing'")) {
    Object.assign(row, { school_copy_kind: 'existing', school_copy_url: params[1], school_copy_at: new Date() }); push(row, params[2]); return { rows: [] };
  }
  if (sql.includes("school_copy_kind = 'repository'")) {
    Object.assign(row, { school_copy_kind: 'repository', school_copy_url: params[1], school_copy_commit: params[2], school_copy_at: new Date() });
    push(row, params[3]); return { rows: [] };
  }
  if (sql.includes('SET backup_snapshot')) {
    Object.assign(row, { backup_snapshot: JSON.parse(params[1]), backup_preview_by: params[2], backup_preview_expires_at: new Date(Date.now() + 3600000) });
    return { rows: [] };
  }
  if (sql.includes('SET backup_url')) { Object.assign(row, { backup_url: params[1], backup_commit: params[2], backup_at: new Date() }); push(row, params[3]); return { rows: [] }; }
  if (sql.includes('SET backup_skipped_reason')) { row.backup_skipped_reason = params[1]; push(row, params[2]); return { rows: [] }; }
  if (sql.includes('SET frozen_at')) { row.frozen_at = new Date(); push(row, params[1]); return { rows: [] }; }
  if (sql.includes('SET review_on')) { row.review_on = params[1]; push(row, params[2]); return { rows: [] }; }
  if (sql.includes('SET finished_at')) { Object.assign(row, { finished_at: new Date(), finish_action: params[1] }); push(row, params[2]); return { rows: [] }; }
  throw new Error(`Unexpected SQL: ${sql}`);
}

const providers = {
  configuration: () => ({ owner: 'WHS-DTECH', githubConfigured: true, renderConfigured }),
  repositories: async () => {
    if (repositoryListingError) throw repositoryListingError;
    return [{ fullName: 'WHS-DTECH/WHS_BusController', archived: false }, { fullName: 'WHS-DTECH/Old-App', archived: true }];
  },
  inspect: async (repository) => {
    calls.push(['inspect', repository]);
    return { fullName: repository, owner, schoolOwned: owner === 'WHS-DTECH', archived: false, latestCommit: COMMIT };
  },
  status: async () => ({ private: false, archived: false, description: '' }),
  label: async (repository, options) => { calls.push(['label', repository, options]); return { private: options.makePrivate }; },
  schoolCopy: async (item, name) => {
    calls.push(['schoolCopy', name]);
    return { repository: `WHS-DTECH/${name}`, url: `https://github.com/WHS-DTECH/${name}`, commit: 'c'.repeat(40), copied: 3, excluded: [] };
  },
  liveDeployments: async () => (renderConfigured ? live : null),
  freeze: async (repository) => { calls.push(['freeze', repository]); return { archived: true }; },
  transfer: async (repository, newOwner) => {
    calls.push(['transfer', repository, newOwner]);
    if (!newOwner) throw new HandoverError('Enter the student\'s GitHub username.');
    return { newOwner };
  }
};

const archiveService = {
  configuration: () => ({ ready: true }),
  preview: async (repository, ref) => {
    calls.push(['preview', repository, ref]);
    return { repository, commit: ref, files: [{ path: 'index.html' }], excluded: [{ path: '.env', reason: 'Potential credentials' }], bytes: 10 };
  },
  archive: async (snapshot, slug, id) => {
    calls.push(['archive', slug, id]);
    return { commit: 'd'.repeat(40), folder: `LegacySites/StudentApps/${slug}/snapshots/x`, url: 'https://github.com/WHS-DTECH/WHS-TECHArchive/tree/x' };
  }
};

test.before(async () => {
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.urlencoded({ extended: false }));
  app.use(session({ secret: 'test-only', resave: false, saveUninitialized: false }));
  app.use((req, res, next) => {
    req.user = { id: req.get('x-user') || 'admin', display_name: 'Test Admin', roles: req.get('x-role') === 'teacher' ? ['TEACHER'] : ['ADMIN'] };
    res.locals.activeRole = 'ADMIN';
    next();
  });
  app.use('/student-apps/handovers', createHandoverRouter({ dbQuery, providers, archiveService, today: () => '2026-11-03' }));
  app.use((error, req, res, next) => res.status(500).send(error.message));
  server = await new Promise((resolve) => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  base = `http://127.0.0.1:${server.address().port}/student-apps/handovers`;
});
test.after(() => new Promise((resolve) => server.close(resolve)));
test.beforeEach(() => {
  rows = new Map(); calls = []; live = []; renderConfigured = true; owner = 'WHS-DTECH'; legacyOperations = []; repositoryListingError = null;
  apps = new Map([
    ['international', { slug: 'international', name: 'International App', moved_to_development_at: null }],
    ['bus-controller', { slug: 'bus-controller', name: 'Bus Controller App', moved_to_development_at: null }]
  ]);
  projects = new Map([['international-app', { slug: 'international-app', name: 'International App',
    mount_path: '/international-app/', stage: 'development', revision: 1, repository: '', listed: true }]]);
});

async function formSession() {
  const response = await fetch(base);
  const html = await response.text();
  return { cookie: response.headers.get('set-cookie').split(';')[0], csrf: html.match(/name="csrf" value="([^"]+)"/)[1], html };
}

function post(route, data, cookie, user = 'admin') {
  return fetch(base + route, { method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', cookie, 'x-user': user }, body: new URLSearchParams(data) });
}

async function start(form) {
  const response = await post('', { csrf: form.csrf, repository: 'https://github.com/WHS-DTECH/WHS_BusController',
    builderId: BUILDER, schoolYear: '2026', permission: 'yes' }, form.cookie);
  assert.equal(response.status, 303);
  return response.headers.get('location').split('/').pop();
}

test('only administrators can view or change handovers', async () => {
  for (const method of ['GET', 'POST']) {
    const response = await fetch(base, { method, headers: { 'x-role': 'teacher' } });
    assert.equal(response.status, 403);
  }
  assert.equal(calls.length, 0);
});

test('forms require a valid CSRF token', async () => {
  const form = await formSession();
  const response = await post('', { csrf: 'wrong', repository: 'WHS-DTECH/x', builderId: BUILDER, schoolYear: '2026', permission: 'yes' }, form.cookie);
  assert.equal(response.status, 403);
  assert.equal(calls.length, 0);
});

test('the dashboard handover page includes the repository dropdown, live identification checklist and transition history', async () => {
  const form = await formSession();
  assert.match(form.html, /This is to transition Student Apps to In Development\./);
  assert.match(form.html, /<select name="repository" required/);
  assert.match(form.html, /value="WHS-DTECH\/WHS_BusController"/);
  assert.match(form.html, /value="WHS-DTECH\/Old-App"[^>]*disabled[^>]*>WHS-DTECH\/Old-App \(archived\)/);
  assert.doesNotMatch(form.html, /<input name="repository"/);
  assert.match(form.html, /id="student-app-transition"/);
  assert.match(form.html, /name="returnTo" value="\/student-apps\/handovers"/);
  assert.match(form.html, /aria-label="Transition International App"/);
  assert.match(form.html, /Previously moved app/);
  assert.doesNotMatch(form.html, /The legacy app is now listed/);
  const dashboard = require('fs').readFileSync(path.join(__dirname, '..', 'views', 'student-apps', 'index.ejs'), 'utf8');
  assert.match(dashboard, /href="\/student-apps\/handovers">Handover student project/);
});

test('a GitHub listing failure is visible and does not remove the identification checklist', async () => {
  repositoryListingError = new HandoverError('GitHub token cannot list repositories.', 502);
  const form = await formSession();
  assert.match(form.html, /GitHub repositories could not be loaded: GitHub token cannot list repositories/);
  assert.match(form.html, /<select name="repository" required disabled/);
  assert.match(form.html, /id="student-app-transition"/);
  assert.match(form.html, /Transition history/);
});

test('starting a handover pins the latest commit, escapes names and sets a new-year review date', async () => {
  const form = await formSession();
  const id = await start(form);
  const row = rows.get(id);
  assert.equal(row.source_repository, 'WHS-DTECH/WHS_BusController');
  assert.equal(row.source_commit, COMMIT);
  assert.equal(row.slug, 'whs-buscontroller');
  assert.equal(row.student_github, 'zomotokari-cpu');
  assert.equal(row.review_on, '2027-02-01');
  const html = await (await fetch(`${base}/${id}`, { headers: { cookie: form.cookie } })).text();
  assert.match(html, /Student &lt;Name&gt;/);
  assert.doesNotMatch(html, /Student <Name>/);
  const again = await post('', { csrf: form.csrf, repository: 'WHS-DTECH/whs_buscontroller', builderId: BUILDER, schoolYear: '2026', slug: 'other', permission: 'yes' }, form.cookie);
  assert.equal(again.status, 409);
});

test('a handover must use a recorded student builder', async () => {
  const form = await formSession();
  assert.match(form.html, /Jonas Full, credited as Student &lt;Name&gt; \(Bus Controller App \(zomotokari-cpu\/WHS_BusController\), Guidance Counsellor App \(zomotokari-cpu\/GuidanceCounsellorApp\)\), left school/);
  const response = await post('', { csrf: form.csrf, repository: 'WHS-DTECH/x', builderId: '99999999-2222-4333-8444-555555555555', schoolYear: '2026', permission: 'yes' }, form.cookie);
  assert.equal(response.status, 400);
  assert.match(await response.text(), /Choose the student builder/);
  assert.equal(calls.length, 0);
});

test('repositories outside the school account must be transferred first', async () => {
  owner = 'zomotokari-cpu';
  const form = await formSession();
  const response = await post('', { csrf: form.csrf, repository: 'zomotokari-cpu/project', builderId: BUILDER, schoolYear: '2026', permission: 'yes' }, form.cookie);
  assert.equal(response.status, 400);
  assert.match(await response.text(), /Transfer ownership/);
  assert.equal(rows.size, 0);
});

test('steps run in order and freezing is blocked while a live site deploys from the Student Work', async () => {
  const form = await formSession();
  const id = await start(form);
  let response = await post(`/${id}/school-copy`, { csrf: form.csrf, mode: 'repository', name: 'Bus-School' }, form.cookie);
  assert.equal(response.status, 409);

  response = await post(`/${id}/label`, { csrf: form.csrf, makePrivate: 'yes' }, form.cookie);
  assert.equal(response.status, 303);
  assert.deepEqual(calls.at(-1), ['label', 'WHS-DTECH/WHS_BusController', { studentName: 'Student <Name>', schoolYear: 2026, makePrivate: true }]);

  response = await post(`/${id}/freeze`, { csrf: form.csrf }, form.cookie);
  assert.equal(response.status, 409);

  response = await post(`/${id}/school-copy`, { csrf: form.csrf, mode: 'existing',
    location: 'https://github.com/WHS-DTECH/WHS_APPSystem/tree/main/src/legacy/bus-controller', creditConfirmed: 'yes' }, form.cookie);
  assert.equal(response.status, 303);
  response = await post(`/${id}/backup/skip`, { csrf: form.csrf, reason: 'School copy holds the source' }, form.cookie);
  assert.equal(response.status, 303);

  live = ['WHS_BusController'];
  response = await post(`/${id}/freeze`, { csrf: form.csrf }, form.cookie);
  assert.equal(response.status, 409);
  assert.match(await response.text(), /Render still deploys from this repository: WHS_BusController/);
  assert.ok(!calls.some(([name]) => name === 'freeze'));

  live = [];
  response = await post(`/${id}/freeze`, { csrf: form.csrf }, form.cookie);
  assert.equal(response.status, 303);
  assert.ok(rows.get(id).frozen_at);

  response = await post(`/${id}/finish`, { csrf: form.csrf, action: 'transferred', newOwner: 'zomotokari-cpu', confirmFinish: 'yes' }, form.cookie);
  assert.equal(response.status, 303);
  assert.deepEqual(calls.at(-1), ['transfer', 'WHS-DTECH/WHS_BusController', 'zomotokari-cpu']);
  assert.equal(rows.get(id).finish_action, 'transferred');
  assert.ok(rows.get(id).history.length >= 6);
});

test('without Render access, freezing needs a manual no-live-site confirmation', async () => {
  renderConfigured = false;
  const form = await formSession();
  const id = await start(form);
  Object.assign(rows.get(id), { labelled_at: new Date(), school_copy_at: new Date(), backup_skipped_reason: 'test' });
  let response = await post(`/${id}/freeze`, { csrf: form.csrf }, form.cookie);
  assert.equal(response.status, 400);
  response = await post(`/${id}/freeze`, { csrf: form.csrf, noLiveSite: 'yes' }, form.cookie);
  assert.equal(response.status, 303);
});

test('backup uses the pinned commit and only the previewing administrator can confirm it', async () => {
  const form = await formSession();
  const id = await start(form);
  let response = await post(`/${id}/backup/preview`, { csrf: form.csrf }, form.cookie);
  assert.equal(response.status, 200);
  assert.deepEqual(calls.at(-1), ['preview', 'WHS-DTECH/WHS_BusController', COMMIT]);
  assert.match(await response.text(), /Potential credentials/);
  response = await post(`/${id}/backup/confirm`, { csrf: form.csrf, confirmReview: 'yes' }, form.cookie, 'other-admin');
  assert.equal(response.status, 400);
  assert.match(await response.text(), /belongs to another administrator/);
  response = await post(`/${id}/backup/confirm`, { csrf: form.csrf, confirmReview: 'yes' }, form.cookie);
  assert.equal(response.status, 303);
  assert.deepEqual(calls.at(-1), ['archive', 'whs-buscontroller', `handover-${id}`]);
});

test('a step already running blocks a second one', async () => {
  const form = await formSession();
  const id = await start(form);
  rows.get(id).busy_until = 'busy';
  const response = await post(`/${id}/label`, { csrf: form.csrf }, form.cookie);
  assert.equal(response.status, 409);
  assert.ok(!calls.some(([name]) => name === 'label'));
});

test('due handovers are highlighted on the list', async () => {
  const form = await formSession();
  const id = await start(form);
  rows.get(id).review_on = '2026-11-01';
  const html = await (await fetch(base, { headers: { cookie: form.cookie } })).text();
  assert.match(html, /Due 2026-11-01/);
});

test('handover move forms lead to the identification checklist without bypassing it', async () => {
  const form = await formSession();
  const id = await start(form);
  const html = await (await fetch(`${base}/${id}`, { headers: { cookie: form.cookie } })).text();
  assert.match(html, /href="\/student-apps\/transitions"/);
  assert.match(html, /href="\/module-builder\/p1">Bus Controller App<\/a>/);
  assert.doesNotMatch(html, /module-builder\/p2/);
  const response = await post(`/${id}/move-app`, { csrf: form.csrf, studentApp: 'bus-controller' }, form.cookie);
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), '/student-apps/transitions');
  assert.equal(apps.get('bus-controller').moved_to_development_at, null);
  assert.equal(apps.get('international').moved_to_development_at, null);
  assert.equal(rows.get(id).student_app_slug, undefined);
  rows.get(id).student_app_slug = 'bus-controller';
  apps.get('bus-controller').moved_to_development_at = new Date();
  apps.get('bus-controller').hosted_module_released_at = new Date();
  assert.equal((await post(`/${id}/move-app/undo`, { csrf: form.csrf }, form.cookie)).status, 409);
  assert.equal(rows.get(id).student_app_slug, 'bus-controller');
  apps.get('bus-controller').hosted_module_released_at = null;
  assert.equal((await post(`/${id}/move-app/undo`, { csrf: form.csrf }, form.cookie)).status, 303);
  assert.equal(apps.get('bus-controller').moved_to_development_at, null);
  assert.equal(rows.get(id).student_app_slug, null);
});

test('legacy Module Builder move forms also lead to the checklist; historical undo remains available', async () => {
  const form = await formSession();
  const id = await start(form);
  const html = await (await fetch(`${base}/${id}`, { headers: { cookie: form.cookie } })).text();
  assert.match(html, /href="\/student-apps\/transitions"/);
  assert.doesNotMatch(html, /module-builder\/p2/);
  assert.equal((await post(`/${id}/move-app`, { csrf: form.csrf, studentApp: 'project:international-app' }, form.cookie)).status, 303);
  assert.equal(projects.get('international-app').listed, true);
  assert.equal(rows.get(id).student_app_slug, undefined);
  projects.get('international-app').listed = false;
  rows.get(id).student_app_slug = 'project:international-app';
  assert.equal((await post(`/${id}/move-app/undo`, { csrf: form.csrf }, form.cookie)).status, 303);
  assert.equal(projects.get('international-app').listed, true);
});

test('repo-less legacy forms redirect to the unified checklist and never show an unearned success banner', async () => {
  const form = await formSession();
  assert.doesNotMatch(form.html, /The legacy app is now listed in In Development/);
  assert.match(form.html, /Student App Transition/);
  const response = await post('/legacy-transition', {
    csrf: form.csrf, builderId: BUILDER, projectSlug: 'international-app',
    confirm: 'international-app', noRepository: 'yes'
  }, form.cookie);
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), '/student-apps/transitions');
  assert.equal(projects.get('international-app').listed, true);
  assert.equal(legacyOperations.length, 0);
});

function fakeGithub(routes) {
  const seen = [];
  const fetchImpl = async (url, options = {}) => {
    const key = `${options.method || 'GET'} ${url.replace(/^https:\/\/api\.(github|render)\.com(\/v1)?/, '')}`;
    seen.push({ key, body: options.body ? JSON.parse(options.body) : undefined });
    const handler = routes[key];
    if (!handler) return new Response('{}', { status: 404 });
    const [status, body] = typeof handler === 'function' ? handler(options) : handler;
    return new Response(JSON.stringify(body), { status });
  };
  return { fetchImpl, seen };
}

test('repository dropdown listing paginates school repositories and includes archived state', async () => {
  const { fetchImpl, seen } = fakeGithub({
    'GET /users/WHS-DTECH': [200, { type: 'Organization' }],
    'GET /orgs/WHS-DTECH/repos?type=all&per_page=100&sort=full_name&direction=asc&page=1':
      [200, Array.from({ length: 100 }, (_, index) => ({ full_name: `WHS-DTECH/App-${index}`, archived: false }))],
    'GET /orgs/WHS-DTECH/repos?type=all&per_page=100&sort=full_name&direction=asc&page=2':
      [200, [{ full_name: 'WHS-DTECH/Old-App', archived: true }]]
  });
  const service = createHandoverProviders({ env: { STUDENT_HANDOVER_GITHUB_TOKEN: 'test-token' }, fetchImpl });
  const repositories = await service.repositories();
  assert.equal(repositories.length, 101);
  assert.deepEqual(repositories.find((repository) => repository.fullName === 'WHS-DTECH/Old-App'),
    { fullName: 'WHS-DTECH/Old-App', archived: true });
  assert.equal(seen.length, 3);
});

test('a school user account lists private owned repositories using authenticated GitHub access', async () => {
  const { fetchImpl, seen } = fakeGithub({
    'GET /users/WHS-DTECH': [200, { type: 'User' }],
    'GET /user': [200, { login: 'whs-dtech' }],
    'GET /user/repos?affiliation=owner&per_page=100&sort=full_name&direction=asc&page=1':
      [200, [{ full_name: 'WHS-DTECH/Private-App', private: true }]]
  });
  const service = createHandoverProviders({ env: { MODULE_BUILDER_GITHUB_TOKEN: 'test-token' }, fetchImpl });
  assert.deepEqual(await service.repositories(), [{ fullName: 'WHS-DTECH/Private-App', archived: false }]);
  assert.equal(seen.at(-1).key, 'GET /user/repos?affiliation=owner&per_page=100&sort=full_name&direction=asc&page=1');
});

test('repository listing rejects provider failures and unexpected owners instead of silently omitting data', async () => {
  for (const response of [[403, {}], [200, [{ full_name: 'other-owner/App' }]], [200, { message: 'not a list' }]]) {
    const { fetchImpl } = fakeGithub({
      'GET /users/WHS-DTECH': [200, { type: 'Organization' }],
      'GET /orgs/WHS-DTECH/repos?type=all&per_page=100&sort=full_name&direction=asc&page=1': response
    });
    const service = createHandoverProviders({ env: { STUDENT_HANDOVER_GITHUB_TOKEN: 'test-token' }, fetchImpl });
    await assert.rejects(service.repositories(), HandoverError);
  }
});

test('providers parse repositories and credit the student', () => {
  assert.equal(parseRepository('https://github.com/WHS-DTECH/WHS_BusController.git').fullName, 'WHS-DTECH/WHS_BusController');
  assert.throws(() => parseRepository('https://evil.example/WHS-DTECH/x'), HandoverError);
  const text = handoverMarkdown({ source: 'WHS-DTECH/x', commit: COMMIT, studentName: 'Sam', schoolYear: 2026, adminName: 'Admin',
    excluded: [{ path: '.env', reason: 'Potential credentials' }], copiedAt: '2026-11-03' });
  assert.match(text, /Original design and code by Sam/);
  assert.match(text, /`\.env`: Potential credentials/);
});

test('label sends a Student Work description and only requests private when chosen', async () => {
  const { fetchImpl, seen } = fakeGithub({ 'PATCH /repos/WHS-DTECH/app': (options) => [200, { ...JSON.parse(options.body), private: false }] });
  const service = createHandoverProviders({ env: { MODULE_BUILDER_GITHUB_TOKEN: 't' }, fetchImpl });
  await service.label('WHS-DTECH/app', { studentName: 'Sam', schoolYear: 2026, makePrivate: false });
  assert.match(seen[0].body.description, /^Student Work: Sam, 2026\./);
  assert.equal('private' in seen[0].body, false);
});

test('school copy never overwrites an existing repository', async () => {
  const { fetchImpl, seen } = fakeGithub({ 'GET /repos/WHS-DTECH/app-School': [200, { full_name: 'WHS-DTECH/app-School' }] });
  const service = createHandoverProviders({ env: { MODULE_BUILDER_GITHUB_TOKEN: 't' }, fetchImpl });
  await assert.rejects(service.schoolCopy({ source_repository: 'WHS-DTECH/app', source_commit: COMMIT, student_name: 'Sam', school_year: 2026 },
    'app-School', 'Admin'), /already exists/);
  assert.ok(seen.every(({ key }) => key.startsWith('GET ')));
});

test('live deployment check matches only active Render services for the repository', async () => {
  const { fetchImpl } = fakeGithub({ 'GET /services?limit=100': [200, [
    { service: { name: 'Bus', repo: 'https://github.com/WHS-DTECH/WHS_BusController', suspended: 'not_suspended' } },
    { service: { name: 'Old', repo: 'https://github.com/WHS-DTECH/WHS_BusController.git', suspended: 'suspended' } },
    { service: { name: 'Other', repo: 'https://github.com/WHS-DTECH/WHS_BusController2', suspended: 'not_suspended' } }
  ]] });
  const service = createHandoverProviders({ env: { MODULE_BUILDER_GITHUB_TOKEN: 't', MODULE_BUILDER_RENDER_API_KEY: 'r' }, fetchImpl });
  assert.deepEqual(await service.liveDeployments('WHS-DTECH/WHS_BusController'), ['Bus']);
  assert.equal(await createHandoverProviders({ env: {}, fetchImpl }).liveDeployments('WHS-DTECH/x'), null);
});
