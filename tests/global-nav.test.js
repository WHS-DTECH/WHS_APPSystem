const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { injectGlobalNav, navData, safeNext, setLoginReturn, NEXT_COOKIE } = require('../src/globalNav');

test('both shared navigation scripts place Launchpad between Dashboard and Profile', () => {
  const nav = fs.readFileSync(path.join(__dirname, '..', 'public', 'global-nav.js'), 'utf8');
  const plannerNav = fs.readFileSync(path.join(__dirname, '..', 'src', 'legacy', 'teacher-planner', 'public', 'global-nav.js'), 'utf8');
  assert.equal(plannerNav, nav);
  assert.match(nav, /link\(nav, 'Dashboard', '\/dashboard'\);\s+link\(nav, 'Launchpad', '\/launchpad'\);\s+link\(nav, 'Profile', '\/profile'\)/);
});

test('Student Builders is not added to the shared sidebar menus', () => {
  for (const file of [
    ['public', 'global-nav.js'],
    ['src', 'legacy', 'teacher-planner', 'public', 'global-nav.js'],
    ['src', 'legacy', 'assessment-manager', 'public', 'global-nav.js'],
    ['src', 'legacy', 'learning-area-manager', 'public', 'global-nav.js']
  ]) {
    const source = fs.readFileSync(path.join(__dirname, '..', ...file), 'utf8');
    const start = source.indexOf('var modules = data.modules || [];');
    const end = source.indexOf("nav.appendChild(el('div', { 'class': 'gn-spacer' }));", start);
    const render = new Function('data', 'nav', 'el', 'link', source.slice(start, end));
    for (const isAdmin of [true, false]) {
      const entries = [];
      render({ modules: [], isAdmin }, { appendChild(node) { entries.push(node); } },
        (tag, attrs, text) => ({ text }), (nav, text, href) => entries.push({ text, href }));
      assert.equal(entries.filter(entry => entry.href === '/admin/student-builders').length, 0);
    }
  }
});

test('Module Builder is available in Core Administration but excluded from the sidebar', async () => {
  let body;
  await navData(async sql => {
    if (sql.includes('FROM modules m')) return { rows: [
      { module_key: 'core', display_name: 'Core Administration', path: '/admin', is_active: true, has_access: true },
      { module_key: 'module-builder', display_name: 'Module Builder', path: '/module-builder', is_active: true, has_access: true }
    ] };
    return { rows: [] };
  }, async () => false, async () => null)(
    { user: { id: 'admin', roles: ['ADMIN'] }, query: {} },
    { locals: { isAdmin: true }, set() {}, json(value) { body = value; } },
    error => { throw error; }
  );
  assert.deepEqual(body.modules.map(module => module.name), ['Core Administration']);
  const admin = fs.readFileSync(path.join(__dirname, '..', 'views', 'admin', 'index.ejs'), 'utf8');
  assert.match(admin, /href="\/module-builder"><strong>Module Builder<\/strong>/);
});

test('shared account header includes fault reporting next to login/sign-out, even while loading or unavailable', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'global-nav.js'), 'utf8');
  const fragment = source.slice(source.indexOf('  function buildAccount('), source.indexOf('  function buildSearch('));
  const node = (tag, attrs = {}, text = '') => ({
    tag, attrs, text, children: [], appendChild(child) { this.children.push(child); return child; },
    replaceChildren() { this.children = []; }, addEventListener() {},
    querySelectorAll() { return []; }
  });
  for (const data of [null, { error: true }, { signedIn: false }, { signedIn: true, name: 'Synthetic Teacher' }]) {
    const header = node('header');
    const document = { getElementById: () => header, addEventListener() {} };
    const build = new Function('document', 'el', 'coreOrigin', 'location', 'init', 'buildSearch', 'link', 'signOutAccount', 'moduleShell',
      fragment + '\nreturn buildAccount;')(document, node, 'https://core.example.test', { pathname: '/page', search: '' },
      () => {}, () => {}, () => {}, () => {}, true);
    build(data);
    const faults = header.children.filter(child => child.attrs.class === 'whs-report-fault');
    assert.equal(faults.length, 1);
    assert.equal(faults[0].attrs.href, 'https://core.example.test/faults/new');
    assert.equal(faults[0].children.map(child => child.text).join(''),
      'Something not working or have an idea? Fault / feature request');
    const account = header.children.find(child => ['whs-google-signin', 'whs-signout-pill'].includes(child.attrs.class));
    if (account) assert.ok(header.children.indexOf(faults[0]) < header.children.indexOf(account));
  }
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'account-controls.css'), 'utf8');
  assert.equal(css, fs.readFileSync(path.join(__dirname, '..', 'src', 'legacy', 'teacher-planner', 'public', 'account-controls.css'), 'utf8'));
});

test('existing development apps have deployed links only in the ADMIN sidebar', async () => {
  const projects = [
    { id: 'international', slug: 'international-app', name: 'International App', app_url: '/launchpad/apps/international-app' },
    { id: 'bus', name: 'Bus Controller App', app_url: 'https://whs-buscontroller.onrender.com' }
  ];
  for (const role of ['ADMIN', 'Teacher', 'Student']) {
    let body;
    await navData(async sql => ({
      rows: sql.includes('FROM module_builder_projects') ? projects : []
    }), async () => false, async () => null)(
      { user: { roles: [role] }, query: {} },
      { locals: {}, set() {}, json(value) { body = value; } },
      error => { throw error; }
    );
    assert.deepEqual(body.developmentProjects, role === 'ADMIN'
      ? projects.map(project => ({ name: project.name, url: project.app_url, deployed: true }))
      : []);
  }
});

test('transitioned International sidebar entry uses its integrated launch route once under In Development', async () => {
  let body;
  await navData(async sql => {
    if (sql.includes('FROM module_builder_projects') && sql.includes("e.kind='development'")) return { rows: [{
      slug: 'international-app', name: 'International App', app_url: '/launchpad/apps/international-app'
    }] };
    if (sql.includes('FROM modules m')) return { rows: [{
      module_key: 'international-app', display_name: 'International App',
      path: 'https://whs-international.onrender.com/', is_active: true, has_access: true
    }] };
    return { rows: [] };
  }, async () => false, async () => null)(
    { user: { id: 'fixture', roles: ['ADMIN'] }, query: {} },
    { locals: { isAdmin: true }, set() {}, json(value) { body = value; } },
    error => { throw error; }
  );
  assert.equal(body.developmentProjects.length, 1);
  assert.equal(body.modules.length, 0);
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'global-nav.js'), 'utf8');
  const start = source.indexOf('      var modules = data.modules || [];');
  const end = source.indexOf("nav.appendChild(el('div', { 'class': 'gn-spacer' }));", start);
  const entries = [];
  new Function('data', 'nav', 'el', 'link', source.slice(start, end))(body,
    { appendChild(node) { entries.push(node); } }, (tag, attrs, text) => ({ attrs, text }),
    (nav, text, href) => entries.push({ text, href }));
  const links = entries.filter(entry => entry.text === 'International App');
  assert.equal(links.length, 1);
  assert.equal(links[0].attrs.href, '/launchpad/apps/international-app');
  assert.ok(entries.findIndex(entry => entry.text === 'In Development') < entries.indexOf(links[0]));
});

test('module Leads get only contextual module role-management links without global ADMIN', async () => {
  for (const [page, hub] of [
    ['/ADMIN/', 'learning-sites'], ['/DTECH/10DTEC/', 'learning-sites'],
    ['/sewing-hub/', 'sewing-hub'], ['/food-room/', 'food-room'], ['/workshop/', 'workshop'],
    ['/technology-hub/', 'technology-hub'], ['/hubs/teacher-planner/roles', 'teacher-planner']
  ]) {
    for (const allowed of [true, false]) {
      let body;
      await navData(async () => ({ rows: [] }), async (_user, key) => allowed && key === hub, async () => null)(
        { user: { id: 'fixture', roles: [] }, query: { path: page } },
        { locals: { isAdmin: false }, set() {}, json(value) { body = value; } },
        error => { throw error; }
      );
      assert.equal(body.assignRolesUrl, allowed ? `/hubs/${hub}/roles` : null);
      assert.equal(body.isAdmin, false);
    }
  }
});

test('Kamar user role management appears in shared Settings only for current ADMIN users', async () => {
  for (const [page, roles, expected] of [
    ['/admin/kamar-uploader/', ['ADMIN'], '/admin/users'],
    ['/admin/kamar-uploader/staff_upload.html', ['ADMIN'], '/admin/users'],
    ['/admin/kamar-uploader/', ['Teacher'], null],
    ['/food-room/', ['ADMIN'], null],
    ['/admin/kamar-uploader-other/', ['ADMIN'], null]
  ]) {
    let body;
    await navData(async () => ({ rows: [] }), async () => false, async () => null)(
      { user: { email: 'fixture@example.test', roles }, query: { path: page } },
      { locals: {}, set() {}, json(value) { body = value; } },
      (error) => { throw error; }
    );
    assert.equal(body.userRoleManagementUrl, expected);
  }
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'global-nav.js'), 'utf8');
  assert.ok(source.includes("link(settings, 'User Role Management', data.userRoleManagementUrl)"));
});

test('shared search advertises only the signed-in current module', async () => {
  for (const [page, user, expected] of [
    ['/dtech-hub/class-training/home', { email: 'fixture@example.test' }, 'training'],
    ['/dtech-hub/', { email: 'fixture@example.test' }, 'dtech'],
    ['/whs-learning-area-manager/staff-development', { email: 'fixture@example.test' }, 'core'],
    ['/whs-learning-area-manager', null, null],
    ['/unknown', { email: 'fixture@example.test' }, null],
    ['/food-room/', null, null]
  ]) {
    let body;
    await navData(async () => ({ rows: [] }), async () => false, async () => null, async () => false)(
      { user, query: { path: page } },
      { locals: {}, set() {}, json(value) { body = value; } },
      (error) => { throw error; }
    );
    assert.equal(body.searchModule?.key || null, expected);
  }
});

test('role views belong to the current module and only authorised teachers can preview Class Training', async () => {
  for (const [page, admin, allowed, selected, keys] of [
    ['/dtech-hub/class-training/home', true, true, undefined, ['teacher', 'student']],
    ['/dtech-hub/class-training/dashboard', false, true, 'student', ['teacher', 'student']],
    ['/dtech-hub/class-training/dashboard', false, false, 'teacher', []],
    ['/dtech-hub/', true, true, 'student', []],
    ['/food-room/', true, true, 'student', []],
    ['/dashboard', true, true, 'student', ['admin', 'teacher', 'student']],
    ['/international/dashboard', true, true, 'student', ['admin', 'teacher', 'student', 'parent']],
    ['/international-parent-view/', true, true, undefined, ['admin', 'teacher', 'student', 'parent']],
    ['/dashboard', false, true, undefined, []]
  ]) {
    let body;
    await navData(async () => ({ rows: [] }), async () => false, async () => null, async () => allowed)(
      { user: { email: 'teacher@example.test', roles: admin ? ['ADMIN'] : ['Teacher'] },
        session: { classTrainingView: selected, internationalView: selected }, query: { path: page } },
      { locals: {}, set() {}, json(value) { body = value; } },
      (error) => { throw error; }
    );
    assert.deepEqual(body.roleViews.map((view) => view.key), keys, page);
    if (page === '/international-parent-view/') {
      assert.equal(body.activeView, 'parent');
      assert.equal(body.roleViews.find(view => view.key === 'parent').url, '/international-parent-view/');
    }
    if (page === '/international/dashboard') {
      assert.equal(body.roleViewModule, 'International App');
      assert.equal(body.activeView, 'student');
      assert.equal(body.roleViews.find(view => view.key === 'student').url, '/international/dashboard?view=student');
    }
    if (keys[0] === 'teacher') {
      assert.equal(body.activeView, selected || 'teacher');
      assert.equal(body.roleViewModule, 'Class Training');
      assert.equal(body.roleViews[0].url, '/dtech-hub/class-training/view/teacher');
      assert.equal(body.roleViews[1].url, '/dtech-hub/class-training/view/student');
      assert.equal(body.courseManagementUrl, selected === 'student'
        ? '/dtech-hub/class-training/view/teacher?page=management' : '/dtech-hub/class-training/admin/');
    }
  }
});

test('Course Management settings are contextual and require current training teacher access', async () => {
  for (const [page, user, allowed, expected] of [
    ['/dtech-hub/class-training/home', { email: 'teacher@example.test' }, true, '/dtech-hub/class-training/admin/'],
    ['/dtech-hub/class-training/admin/', { email: 'teacher@example.test' }, true, '/dtech-hub/class-training/admin/'],
    ['/dtech-hub/class-training/home', { email: 'student@example.test' }, false, null],
    ['/dtech-hub/', { email: 'teacher@example.test' }, true, null],
    ['/apps/guidance-counsellor-app/dashboard', { email: 'teacher@example.test' }, true, null],
    ['/dtech-hub/class-training/home', null, true, null]
  ]) {
    let body;
    await navData(async () => ({ rows: [] }), async () => false, async () => null, async () => allowed)(
      { user, query: { path: page } },
      { locals: {}, set() {}, json(value) { body = value; } },
      (error) => { throw error; }
    );
    assert.equal(body.courseManagementUrl, expected, page);
  }
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'global-nav.js'), 'utf8');
  assert.match(source, /if \(data\.datasetManagerUrl \|\| data\.assignRolesUrl \|\| data\.courseManagementUrl \|\| data\.userRoleManagementUrl \|\| data\.homepageEventSettingsUrl \|\| data\.hubManagementUrl\)/);
  assert.match(source, /link\(settings, 'Course Management', data\.courseManagementUrl\)/);
});

test('Teacher Planner pages use the same menu script as Core, with Teacher Planner under Modules', () => {
  const core = fs.readFileSync(path.join(__dirname, '..', 'public', 'global-nav.js'), 'utf8');
  const planner = fs.readFileSync(path.join(__dirname, '..', 'src', 'legacy', 'teacher-planner', 'public', 'global-nav.js'), 'utf8');
  assert.equal(planner, core);
  assert.match(core, /section\('Modules', \[[^\]]*'Teacher Planner'/);
});

test('Relief Library is listed under Modules even when its display name is customised', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'global-nav.js'), 'utf8');
  const start = source.indexOf('var modules = data.modules || [];');
  const end = source.indexOf("nav.appendChild(el('div', { 'class': 'gn-spacer' }));", start);
  const entries = [];
  const renderSections = new Function('data', 'nav', 'el', 'link', source.slice(start, end));
  renderSections({ modules: [{ name: 'Relief', path: '/relief-plan/', launchPath: '/launchpad/apps/whs-relief-library' }] },
    { appendChild(node) { entries.push(node); } }, (tag, attrs, text) => ({ text }),
    (nav, text, href) => entries.push({ text, href }));
  const moduleHeading = entries.findIndex(entry => entry.text === 'Modules');
  const relief = entries.findIndex(entry => entry.href === '/launchpad/apps/whs-relief-library');
  const studentHeading = entries.findIndex(entry => entry.text === 'Student Apps');
  assert.ok(moduleHeading < relief && relief < studentHeading);
  assert.equal(entries.filter(entry => entry.href === '/launchpad/apps/whs-relief-library').length, 1);
});

test('released embedded projects appear once under Modules, not Student Apps', async () => {
  let data;
  const modules = [
    { module_key: 'whs-learning-area-manager', display_name: 'Learning Area Manager', path: '/whs-learning-area-manager/', is_active: true, has_access: true },
    { module_key: 'student-app-example', display_name: 'Example App', path: '/student-apps/example', is_active: true, has_access: true }
  ];
  await navData(async sql => {
    if (sql.includes('FROM modules m')) return { rows: modules };
    if (sql.includes("stage='released'")) return { rows: [{ slug: 'whs-learning-area-manager' }] };
    return { rows: [] };
  }, async () => false, async () => null)(
    { user: { id: 'admin', roles: ['ADMIN'] }, query: {} },
    { locals: { isAdmin: true }, set() {}, json(value) { data = value; } },
    error => { throw error; }
  );
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'global-nav.js'), 'utf8');
  const start = source.indexOf('var modules = data.modules || [];');
  const end = source.indexOf("nav.appendChild(el('div', { 'class': 'gn-spacer' }));", start);
  const entries = [];
  new Function('data', 'nav', 'el', 'link', source.slice(start, end))(data,
    { appendChild(node) { entries.push(node); } }, (tag, attrs, text) => ({ text }),
    (nav, text, href) => entries.push({ text, href }));
  const production = entries.findIndex(entry => entry.href === '/launchpad/apps/whs-learning-area-manager');
  const student = entries.findIndex(entry => entry.href === '/launchpad/apps/student-app-example');
  assert.ok(entries.findIndex(entry => entry.text === 'Modules') < production);
  assert.ok(production < entries.findIndex(entry => entry.text === 'In Development'));
  assert.ok(student > entries.findIndex(entry => entry.text === 'Student Apps'));
  assert.equal(entries.filter(entry => entry.href === '/launchpad/apps/whs-learning-area-manager').length, 1);
});

test('ClassSystem remains on the dashboard while Class Training stays in navigation', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'global-nav.js'), 'utf8');
  const start = source.indexOf('var modules = data.modules || [];');
  const end = source.indexOf("nav.appendChild(el('div', { 'class': 'gn-spacer' }));", start);
  assert.ok(start !== -1 && end > start);
  const entries = [];
  const modules = [
    { name: 'Guidance Counsellor App', path: '/student-apps/guidance-counsellor-app' },
    { name: 'ClassSystem', path: '/dtech-hub/' },
    { name: 'Food Room Hub', path: '/food-room/' },
    { name: 'Technology Hub', path: '/technology-hub/' }
  ];
  const renderSections = new Function('data', 'nav', 'el', 'link', source.slice(start, end));
  renderSections({ modules }, { appendChild(node) { entries.push(node); } },
    (tag, attrs, text) => ({ text }),
    (nav, text, href) => entries.push({ text, href }));
  const technology = entries.findIndex((entry) => entry.href === '/technology-hub/');
  assert.equal(entries[technology].text, 'HUB Dashboard');
  assert.equal(entries.some(entry => entry.text === 'Core Administration features'), false);
  const hubs = entries.findIndex((entry) => entry.text === 'Hubs');
  const studentApps = entries.findIndex((entry) => entry.text === 'Student Apps');
  const capsules = entries.findIndex((entry) => entry.text === 'CAPSULES');
  const training = entries.findIndex((entry) => entry.href === '/dtech-hub/class-training/');
  assert.ok(capsules > technology && training > capsules && training < studentApps);
  assert.equal(entries[training].text, 'Capsule DASHBOARD');
  assert.equal(entries.filter((entry) => entry.href === '/dtech-hub/class-training/').length, 1);
  assert.equal(entries.find((entry) => entry.href === '/student-apps').text, 'APPs Dashboard');
  assert.ok(technology > hubs && technology < studentApps);
  assert.equal(entries.filter((entry) => entry.href === '/dtech-hub/').length, 0);
  assert.ok(entries.findIndex((entry) => entry.href === '/student-apps/guidance-counsellor-app') > studentApps);

  const html = await require('ejs').renderFile(path.join(__dirname, '..', 'views', 'dashboard.ejs'), {
    title: 'Dashboard', currentUser: { display_name: 'Fixture Admin' }, activeRole: 'ADMIN', isAdmin: true,
    modules: modules.map((module) => ({
      module_key: module.path === '/dtech-hub/' ? 'dtech-hub' : module.path === '/technology-hub/' ? 'technology-hub' : 'other',
      path: module.path, display_name: module.name
    }))
  });
  const technologyCard = html.indexOf('<strong>HUB Dashboard</strong>');
  const classSystemCard = html.indexOf('<strong>ClassSystem</strong>');
  assert.ok(technologyCard !== -1 && classSystemCard > html.indexOf('System &amp; data services'));
  assert.match(html, /href="\/hubs\/dtech-hub\/roles"/);
});

test('shared menus omit Admin and ClassSystem but retain Core and Capsules', () => {
  for (const file of [
    ['public', 'global-nav.js'],
    ['src', 'legacy', 'teacher-planner', 'public', 'global-nav.js'],
    ['src', 'legacy', 'assessment-manager', 'public', 'global-nav.js'],
    ['src', 'legacy', 'learning-area-manager', 'public', 'global-nav.js']
  ]) {
    const source = fs.readFileSync(path.join(__dirname, '..', ...file), 'utf8');
    const start = source.indexOf('  function render(nav, data) {');
    const end = source.indexOf('  var moduleShell = ', start);
    assert.ok(start !== -1 && end > start);
    const el = (tag, attrs, text) => ({ text, appendChild(child) { return child; } });
    const render = new Function('el', 'link', source.slice(start, end) + '\nreturn render;')(
      el, (nav, text, href) => nav.appendChild({ text, href }));
    for (const hasAccess of [false, true]) {
      const entries = [];
      const modules = [{ name: 'Core Administration', path: '/admin', launchPath: '/launchpad/apps/core' }];
      if (hasAccess) modules.push({ name: 'ClassSystem', path: '/dtech-hub/', launchPath: '/launchpad/apps/dtech-hub', productionIntegration: true });
      render({ appendChild(node) { entries.push(node); return node; } }, { signedIn: true, isAdmin: true, modules });
      assert.equal(entries.some(entry => entry.href === '/admin'), false);
      assert.equal(entries.some(entry => entry.href === '/launchpad/apps/dtech-hub'), false);
      assert.equal(entries.some(entry => entry.text === 'Core Administration features'), false);
      assert.equal(entries.some(entry => entry.href === '/launchpad/apps/core'), true);
      assert.equal(entries.some(entry => entry.href === '/admin/helpdesk'), true);
      assert.equal(entries.some(entry => entry.href === '/dtech-hub/class-training/'), hasAccess);
    }
  }
});

async function withServer(setup, run) {
  const app = express();
  app.use(injectGlobalNav);
  setup(app);
  const server = app.listen(0);
  try {
    await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.close();
  }
}

test('global nav script is injected into static and rendered html pages only once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-'));
  fs.writeFileSync(path.join(dir, 'legacy.html'), '<html><body><h1>Legacy</h1></body></html>');
  fs.writeFileSync(path.join(dir, 'fragment.html'), '<div>navbar fragment</div>');
  fs.writeFileSync(path.join(dir, 'data.json'), '{"a":1}');

  await withServer((app) => {
    app.use(express.static(dir));
    app.get('/page', (req, res) => res.send('<html><body>Hi</body></html>'));
    app.get('/api', (req, res) => res.json({ ok: true }));
  }, async (base) => {
    const legacy = await (await fetch(`${base}/legacy.html`)).text();
    assert.match(legacy, /<script src="\/global-nav\.js" defer><\/script>\n<\/body>/);
    assert.equal(legacy.match(/global-nav\.js/g).length, 1);

    const page = await fetch(`${base}/page`);
    const pageText = await page.text();
    assert.match(pageText, /global-nav\.js/);
    assert.equal(Number(page.headers.get('content-length')), Buffer.byteLength(pageText));

    assert.equal(await (await fetch(`${base}/fragment.html`)).text(), '<div>navbar fragment</div>');
    assert.deepEqual(await (await fetch(`${base}/data.json`)).json(), { a: 1 });
    assert.deepEqual(await (await fetch(`${base}/api`)).json(), { ok: true });
  });
});

test('cached pages without the script are refetched in full', async () => {
  await withServer((app) => {
    app.get('/page', (req, res) => res.send('<html><body>Hi</body></html>'));
  }, async (base) => {
    const first = await fetch(`${base}/page`, { headers: { Accept: 'text/html' } });
    assert.equal(first.headers.get('etag'), null);
    const again = await fetch(`${base}/page`, { headers: { Accept: 'text/html', 'If-None-Match': 'W/"anything"' } });
    assert.equal(again.status, 200);
    assert.match(await again.text(), /global-nav\.js/);
  });

});

test('all full pages use the shared favicon even with existing legacy icons or navigation', async () => {
  await withServer((app) => {
    app.get('/page', (req, res) => res.send('<html><head><link rel="shortcut icon" href="/old.ico"><link rel=icon href="/another.ico"><link rel="stylesheet" href="/styles.css"></head><body><script src="/global-nav.js" defer></script></body></html>'));
  }, async (base) => {
    const response = await fetch(`${base}/page`);
    const html = await response.text();
    assert.equal((html.match(/rel="icon"/g) || []).length, 1);
    assert.match(html, /href="\/images\/favicon.ico"/);
    assert.doesNotMatch(html, /old.ico|another.ico/);
    assert.match(html, /rel="stylesheet"/);
    assert.equal((html.match(/global-nav.js/g) || []).length, 1);
    assert.equal(Number(response.headers.get('content-length')), Buffer.byteLength(html));
  });
});

test('streamed hosted HTML and POST pages receive the shared favicon', async () => {
  await withServer((app) => {
    app.all('/stream', (req, res) => {
      res.status(200).setHeader('Content-Type', 'text/html');
      res.write('<html><head><title>Hosted app</title>');
      res.end('</head><body>App</body></html>');
    });
  }, async (base) => {
    for (const method of ['GET', 'POST']) {
      const response = await fetch(`${base}/stream`, { method });
      const html = await response.text();
      assert.match(html, /href="\/images\/favicon.ico"/);
      assert.equal(Number(response.headers.get('content-length')), Buffer.byteLength(html));
    }
  });
});

test('script is still injected when a signed-in session refreshes on the response', async () => {
  const session = require('express-session');
  await withServer((app) => {
    app.use(session({ secret: 's', resave: false, saveUninitialized: false, cookie: { maxAge: 60000 } }));
    app.use(injectGlobalNav);
    app.get('/login', (req, res) => { req.session.user = 1; res.send('ok'); });
    app.get('/page', (req, res) => res.send('<html><body>Hi</body></html>'));
  }, async (base) => {
    const login = await fetch(`${base}/login`);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const page = await fetch(`${base}/page`, { headers: { cookie, Accept: 'text/html' } });
    const text = await page.text();
    assert.match(text, /global-nav\.js/);
    assert.equal(Number(page.headers.get('content-length')), Buffer.byteLength(text));
  });
});

test('nav-data returns the module links for a signed in user and none for anonymous visitors', async () => {
  const query = async () => ({ rows: [
    { module_key: 'food-room', display_name: 'Food Room Hub', path: '/food-room', is_active: true, has_access: true },
    { module_key: 'workshop', display_name: 'Workshop', path: '/workshop', is_active: true, has_access: false },
    { module_key: 'inactive', display_name: 'Inactive', path: '/inactive', is_active: false, has_access: true }
  ] });
  await withServer((app) => {
    app.use((req, res, next) => {
      res.locals.activeRole = 'ADMIN';
      res.locals.isAdmin = true;
      if (req.query.in) req.user = { display_name: 'Vanessa', email: 'v@x.nz', avatar_url: 'https://example.invalid/avatar.png' };
      next();
    });
    app.get('/nav-data', navData(query, async () => false, async () => null));
  }, async (base) => {
    const anon = await (await fetch(`${base}/nav-data`)).json();
    assert.equal(anon.signedIn, false);
    assert.equal(anon.email, null);
    assert.equal(anon.avatarUrl, null);
    assert.deepEqual(anon.modules, []);
    const user = await (await fetch(`${base}/nav-data?in=1`)).json();
    assert.equal(user.name, 'Vanessa');
    assert.equal(user.email, 'v@x.nz');
    assert.equal(user.avatarUrl, 'https://example.invalid/avatar.png');
    assert.equal(user.role, 'ADMIN');
    assert.deepEqual(user.modules, [{ name: 'Food Room Hub', path: '/food-room', launchPath: '/launchpad/apps/food-room', productionIntegration: false }]);
  });

});

test('public pages load the shared account-control assets', async () => {
  await withServer((app) => {
    app.get('/page', (req, res) => res.send('<html><head><title>Hub</title></head><body>Hub</body></html>'));
  }, async (base) => {
    const response = await fetch(`${base}/page`);
    const html = await response.text();
    assert.match(html, /<link rel="stylesheet" href="\/account-controls.css">/);
    assert.match(html, /<script src="\/global-nav.js" defer><\/script>/);
    assert.equal((html.match(/account-controls.css/g) || []).length, 1);
  });
});

test('student apps moved to In Development are left out of the menu modules', async () => {
  const query = async (sql) => {
    if (sql.includes('FROM modules')) {
      return { rows: [
        { module_key: 'student-app-bus', display_name: 'Bus Controller App', path: '/student-apps/bus/open', is_active: true, has_access: true, app_moved_to_development_at: new Date() },
        { module_key: 'student-app-quiz', display_name: 'Quiz App', path: '/student-apps/quiz/open', is_active: true, has_access: true, app_moved_to_development_at: null }
      ] };
    }
    return { rows: [] };
  };
  await withServer((app) => {
    app.use((req, res, next) => { req.user = { id: 'teacher', email: 'teacher@example.invalid' }; next(); });
    app.get('/nav-data', navData(query, async () => false, async () => null));
  }, async (base) => {
    const data = await (await fetch(`${base}/nav-data?path=%2F`)).json();
    assert.deepEqual(data.modules.map((module) => module.name), ['Quiz App']);
  });
});

test('modules already listed under In Development are not repeated in the menu modules', async () => {
  const query = async (sql) => {
    if (sql.includes('FROM module_builder_projects')) return { rows: [{ id: 'p1', slug: 'bus-controller-app', name: 'Bus Controller App', app_url: 'https://bus.example.invalid' }] };
    if (sql.includes('FROM modules')) {
      return { rows: [
        { module_key: 'bus-controller-app', display_name: 'Bus Controller App', path: 'https://bus.example.invalid', is_active: true, has_access: true },
        { module_key: 'student-app-quiz', display_name: 'Quiz App', path: '/student-apps/quiz/open', is_active: true, has_access: true }
      ] };
    }
    return { rows: [] };
  };
  await withServer((app) => {
    app.use((req, res, next) => { req.user = { id: 'admin', email: 'admin@example.invalid', roles: ['ADMIN'] }; next(); });
    app.get('/nav-data', navData(query, async () => false, async () => null));
  }, async (base) => {
    const data = await (await fetch(`${base}/nav-data?path=%2F`)).json();
    assert.deepEqual(data.developmentProjects.map((project) => project.name), ['Bus Controller App']);
    assert.deepEqual(data.modules.map((module) => module.name), ['Quiz App']);
  });
});

test('account role link uses the current app and the global role-management permission', async () => {
  const checks = [];
  const query = async (sql, params) => {
    if (sql.includes('FROM modules')) return { rows: [] };
    if (sql.includes('FROM module_builder_projects')) return { rows: [] };
    assert.match(sql, /SELECT hub_key FROM student_apps WHERE slug = \$1/);
    return { rows: params[0] === 'guidance-counsellor-app' ? [{ hub_key: 'app-guidance-counsellor-app' }] : [] };
  };
  await withServer((app) => {
    app.use((req, res, next) => {
      if (req.query.user) req.user = { id: req.query.user, email: 'test@example.invalid' };
      next();
    });
    app.get('/nav-data', navData(query, async (user, hubKey) => {
      checks.push([user.id, hubKey]);
      return ['admin', 'lead-teacher'].includes(user.id);
    }, async (user, slug) => {
      assert.equal(slug, 'guidance-counsellor-app');
      return user.id === 'student' ? null : '/apps/guidance-counsellor-app/infrastructure';
    }));
  }, async (base) => {
    for (const user of ['admin', 'lead-teacher', 'builder', 'counsellor', 'student', '']) {
      for (const appPath of ['/apps/guidance-counsellor-app/dashboard', '/student-apps/guidance-counsellor-app', '/hubs/app-guidance-counsellor-app/roles']) {
        const data = await (await fetch(`${base}/nav-data?user=${user}&path=${encodeURIComponent(appPath)}`)).json();
        assert.equal(data.assignRolesUrl, ['admin', 'lead-teacher'].includes(user) ? '/hubs/app-guidance-counsellor-app/roles' : null);
        assert.equal(data.datasetManagerUrl, user && user !== 'student' ? '/apps/guidance-counsellor-app/infrastructure' : null);
      }
    }
    for (const appPath of ['/apps/unknown/dashboard', '/profile', '//evil.invalid/apps/guidance-counsellor-app']) {
      const data = await (await fetch(`${base}/nav-data?user=admin&path=${encodeURIComponent(appPath)}`)).json();
      assert.equal(data.assignRolesUrl, null);
      assert.equal(data.datasetManagerUrl, null);
    }
    assert.equal(checks.length, 15);
    assert.ok(checks.every(([, hubKey]) => hubKey === 'app-guidance-counsellor-app'));
  });
});

test('Guidance exposes its test switch only to the current Global ADMIN', async () => {
  const query = async sql => sql.includes('SELECT hub_key FROM student_apps') ? { rows: [{ hub_key: 'app-guidance-counsellor-app' }] } : { rows: [] };
  for (const [roles, active, expected] of [
    [['ADMIN'], false, 'admin'],
    [['ADMIN'], true, 'counsellor'],
    [['Teacher'], false, null]
  ]) {
    let result;
    await navData(query, async () => false, async () => null)(
      { user: { id: 'test', roles }, session: { guidanceTestActive: active }, query: { path: '/apps/guidance-counsellor-app/students' } },
      { locals: {}, set() {}, json(value) { result = value; } },
      error => { throw error; }
    );
    assert.equal(result.activeView, expected);
    assert.deepEqual(result.roleViews.map(view => view.key), expected ? ['admin', 'counsellor'] : []);
  }
});

test('Guidance navigation assets cover app pages, setup and role settings only once', async () => {
  await withServer((app) => {
    app.use((req, res) => res.send('<html><head></head><body><main>Page</main></body></html>'));
  }, async (base) => {
    for (const route of ['/apps/guidance-counsellor-app/dashboard', '/apps/guidance-counsellor-app/infrastructure',
      '/apps/guidance-counsellor-app/students/edit', '/apps/guidance-counsellor-app/students/sync-spreadsheets',
      '/student-apps/guidance-counsellor-app', '/hubs/app-guidance-counsellor-app/roles?q=Teacher']) {
      const html = await (await fetch(base + route)).text();
      assert.equal((html.match(/src="\/guidance-navigation.js"/g) || []).length, 1);
      assert.match(html, /href="\/guidance-navigation.css"/);
      assert.ok(html.indexOf('/guidance-navigation.js') < html.indexOf('/global-nav.js'));
    }
    for (const route of ['/profile', '/apps/another-app/dashboard', '/hubs/food-room/roles']) {
      const html = await (await fetch(base + route)).text();
      assert.doesNotMatch(html, /guidance-navigation/);
    }
  });
});

test('login return path only accepts same-site relative paths', () => {
  assert.equal(safeNext('/food-room/index.html?a=1'), '/food-room/index.html?a=1');
  for (const bad of ['//evil.com', 'https://evil.com', '/\\evil.com', 'food-room', '', null]) assert.equal(safeNext(bad), null);
});

test('MCP login returns preserve OAuth state without enlarging other app redirects or exceeding the cookie budget', () => {
  for (const integration of ['teacher-planner', 'student-tracker']) {
    const target = '/integrations/' + integration + '/oauth/authorize?' +
      new URLSearchParams({ client_id: integration + '-chatgpt', state: 's'.repeat(512), resource: 'https://school.example.test/integrations/' + integration + '/mcp' });
    assert.ok(target.length > 500);
    assert.equal(safeNext(target), target);
    let cookie;
    setLoginReturn({ query: { next: target }, secure: true }, { cookie(name, value) { cookie = value; } });
    assert.equal(safeNext(cookie), target, 'the login callback can restore the full OAuth request');
    assert.equal(safeNext(target + '&extra=' + 'x'.repeat(3000)), null);
  }
  const normal = '/teacher-planner/?q=' + 'x'.repeat(600);
  assert.equal(safeNext(normal), normal.slice(0, 500));
  assert.equal(safeNext('//outside.example/integrations/student-tracker/oauth/authorize?state=x'), null);
});

test('new sign-in replaces stale app return cookies even when no destination is supplied', () => {
  const calls = [];
  const res = { cookie(...args) { calls.push(args); } };
  setLoginReturn({ query: { next: '/teacher-planner/' }, secure: true }, res);
  setLoginReturn({ query: {}, secure: true }, res);
  setLoginReturn({ query: { next: 'https://outside.example.test' }, secure: false }, res);
  setLoginReturn({ query: { next: '/faults/new' }, secure: true }, res);
  assert.deepEqual(calls.map(([name, target]) => [name, target]), [
    [NEXT_COOKIE, '/teacher-planner/'], [NEXT_COOKIE, '/'], [NEXT_COOKIE, '/'], [NEXT_COOKIE, '/faults/new']
  ]);
  assert.equal(calls[1][2].httpOnly, true);
  assert.equal(calls[1][2].sameSite, 'lax');
  assert.equal(calls[1][2].secure, true);
  const server = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.js'), 'utf8');
  assert.match(server.slice(server.indexOf("app.get('/auth/google',"), server.indexOf("app.get('/auth/google/callback'")), /setLoginReturn\(req, res\)/);
});

test('hosted student app pages receive a centred footer with persisted dates and a reserved viewport', async () => {
  await withServer((app) => {
    app.all('/hosted', (req, res) => {
      res.locals.studentAppFooter = {
        registeredAt: '2024-03-01T00:00:00Z',
        updatedAt: '2026-10-17T00:00:00Z'
      };
      res.send('<html><head><title>App</title></head><body><main>Student app</main></body></html>');
    });
    app.get('/normal', (req, res) => res.send('<html><head></head><body>Other module</body></html>'));
  }, async (base) => {
    for (const method of ['GET', 'POST']) {
      const response = await fetch(`${base}/hosted`, { method });
      const html = await response.text();
      assert.match(html, /<body><div id="whs-student-app-viewport"><main>Student app<\/main><\/div>/);
      assert.match(html, /href="\/student-app-footer.css"/);
      assert.match(html, /This website was made by a Westland High School student\. &copy; 2024\. Last Updated: October 2026/);
      assert.equal((html.match(/<footer id="whs-student-app-footer"/g) || []).length, 1);
      assert.equal(Number(response.headers.get('content-length')), Buffer.byteLength(html));
    }
    const normal = await (await fetch(`${base}/normal`)).text();
    assert.doesNotMatch(normal, /whs-student-app-footer|student-app-footer.css/);
  });
});
