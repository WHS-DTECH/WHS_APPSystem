const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');
const session = require('express-session');
const crypto = require('node:crypto');
const { Pool } = require('pg');
const { createLaunchpad, createLaunchpadVisit, createLaunchApp, createInternationalSchoolLaunch, createLaunchpadAdminRouter, renderLaunchpad, linkInput } = require('../src/launchpad');
const { createModuleAccessGuard, accessibleModules } = require('../src/moduleAccess');
const { injectGlobalNav } = require('../src/globalNav');

const html = fs.readFileSync(path.join(__dirname, '..', 'views', 'launchpad.html'), 'utf8');

test('Launchpad template retains responsive and keyboard-accessible presentation', () => {
  assert.match(html, /<html lang="en-NZ">/);
  assert.match(html, /name="viewport"/);
  assert.match(html, /class="skip-link" href="#services"/);
  assert.match(html, /<main id="services"/);
  assert.match(html, /:focus-visible/);
  assert.match(html, /prefers-reduced-motion/);
  assert.match(html, /<img class="brand-mark" src="\/images\/whs%20logo%20circular%20reo%20\.png" width="58" height="58" alt="">/);
  assert.equal(fs.existsSync(path.join(__dirname, '..', 'public', 'images', 'whs logo circular reo .png')), true);
  assert.doesNotMatch(html, /target="_blank"/);
  assert.equal([...html.matchAll(/<h1\b/g)].length, 1);
  assert.doesNotMatch(html, /class="fault-link"/);
  assert.doesNotMatch(html, />School website<\/a>/);
  assert.equal(fs.existsSync(path.join(__dirname, '..', 'public', 'launchpad.html')), false);
});

test('root and legacy Launchpad routes run after authentication and before static or module routes', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.js'), 'utf8');
  const route = server.indexOf("app.get(['/', '/launchpad', '/launchpad.html'], createLaunchpad())");
  assert.ok(route > server.indexOf('app.use(passport.session())'));
  assert.ok(route > server.indexOf('app.use(injectGlobalNav)'));
  assert.ok(route < server.indexOf('app.use(express.static'));
  assert.ok(server.indexOf('app.use(createModuleAccessGuard())') < server.indexOf("app.use('/learning-sites'"));
});

test('Launchpad input requires a module binding and validates editable presentation fields', () => {
  const valid = { title: 'Test', moduleKey: 'example-module', description: 'A school service.', icon: 'hub', sortOrder: '10', visible: 'on' };
  assert.deepEqual(linkInput(valid), {
    title: 'Test', moduleKey: valid.moduleKey, description: valid.description, icon: 'hub', sortOrder: 10, visible: true
  });
  for (const change of [
    { moduleKey: '' }, { moduleKey: '../admin' }, { moduleKey: 'Module' },
    { title: '' }, { description: '' }, { icon: 'toString' }, { sortOrder: '-1' },
    { sortOrder: '1.2' }, { sortOrder: '10000' }, { title: 'x'.repeat(101) },
    { description: 'x'.repeat(501) }, { title: 'Test\nname' }
  ]) assert.throws(() => linkInput({ ...valid, ...change }));
});

test('rendered Launchpad escapes text, excludes hidden cards and uses relative links', () => {
  const links = [{
    title: '<Test & Service>', url: '/launchpad/apps/example-module',
    description: '<script>alert(1)</script>', icon: 'learning', is_visible: true
  }, {
    title: 'Private draft', url: '/launchpad/apps/draft',
    description: 'Not published', icon: 'bus', is_visible: false
  }];
  const output = renderLaunchpad(links);
  assert.match(output, /&lt;Test &amp; Service&gt;/);
  assert.match(output, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(output, /href="\/launchpad\/apps\/example-module"/);
  assert.doesNotMatch(output, /Private draft|LAUNCHPAD_CARDS|<script>alert/i);
  assert.equal((output.match(/<script\b/gi) || []).length, 2);
  assert.match(output, /<script src="\/launchpad-visit\.js" defer><\/script>/);
  assert.match(output, /<script src="\/launchpad-filter\.js" defer><\/script>/);
  assert.equal((output.match(/class="app"/g) || []).length, 1);
  assert.match(renderLaunchpad([]), /No active apps are assigned/);
  assert.throws(() => renderLaunchpad([{ ...links[0], url: 'javascript:alert(1)' }]));
  assert.throws(() => renderLaunchpad([{ ...links[0], group: 'unknown' }]), /unknown group/);
});

test('Launchpad groups authorised cards by navigation category and keeps configured ordering', async () => {
  const modules = [
    { module_key: 'late', display_name: 'Zebra', navigation_category: 'module' },
    { module_key: 'first', display_name: 'Alpha', navigation_category: 'module' },
    { module_key: 'example-project', display_name: 'Project', navigation_category: 'project' },
    { module_key: 'dtech-hub', display_name: 'ClassSystem' },
    { module_key: 'module-builder', display_name: 'Module Builder' },
    { module_key: 'food-room', display_name: 'Food Room' },
    { module_key: 'student-app-example', display_name: 'Student Work', app_moved_to_development_at: null },
    { module_key: 'student-app-released', display_name: 'Released Work', app_moved_to_development_at: new Date(), app_hosted_module_released_at: new Date() },
    { module_key: 'hidden', display_name: 'Hidden' },
    { module_key: 'unassigned', display_name: 'Unassigned', has_access: false }
  ].map(module => ({ is_active: true, has_access: true, ...module }));
  const links = [
    { module_key: 'late', title: 'Zebra', description: 'First by admin order', icon: 'hub', is_visible: true, sort_order: 1 },
    { module_key: 'first', title: 'Alpha', description: 'Second by admin order', icon: 'hub', is_visible: true, sort_order: 20 },
    { module_key: 'dtech-hub', title: 'Custom ClassSystem title', description: 'Core function', icon: 'hub', is_visible: true, sort_order: 1 },
    { module_key: 'hidden', title: 'Hidden', description: 'Not visible', icon: 'hub', is_visible: false, sort_order: 1 }
  ];
  let output;
  await createLaunchpad({ dbQuery: async sql => {
    if (sql.includes('FROM modules m')) return { rows: modules };
    if (sql.includes('FROM module_builder_projects')) return { rows: [{ id: 'dev', slug: 'dev', name: 'Development', app_url: null }] };
    if (sql.includes('FROM launchpad_links')) return { rows: links };
    throw new Error('Unexpected query');
  } })({ user: { id: 'admin', roles: ['ADMIN'] }, query: {} }, {
    set() { return this; }, type() { return this; }, send(value) { output = value; }
  });
  const { parseDocument, DomUtils } = require('htmlparser2');
  const document = parseDocument(output);
  const groups = DomUtils.findAll(node => node.attribs?.['data-app-group'] !== undefined, document.children);
  const names = Object.fromEntries(groups.map(group => [group.attribs['data-group'],
    DomUtils.findAll(node => node.name === 'h4', group.children).map(DomUtils.textContent)]));
  assert.deepEqual(names, {
    modules: ['Zebra', 'Alpha', 'Released Work'], projects: ['Project'],
    development: ['Development'], hubs: ['Food Room'], student: ['Student Work']
  });
  const jumps = DomUtils.findAll(node => node.attribs?.['data-group-link'] !== undefined, document.children);
  assert.deepEqual(jumps.map(link => link.attribs.href), Object.keys(names).map(key => `#group-${key}`));
  assert.equal(DomUtils.findAll(node => node.name === 'button' && node.attribs?.['data-group-all'] !== undefined && node.attribs.hidden !== undefined, document.children).length, 1);
  assert.doesNotMatch(output, /Hidden|Unassigned|Custom ClassSystem title|<h4>Module Builder<\/h4>/);
  assert.match(output, /href="\/launchpad\/apps\/example-project"/);
  assert.match(output, /In development · ADMIN only/);
});

test('Core functions remain launchable when omitted from the Launchpad', async () => {
  const modules = [
    { module_key: 'dtech-hub', path: '/dtech-hub/', is_active: true, has_access: true },
    { module_key: 'module-builder', path: '/module-builder/', is_active: true, has_access: true }
  ];
  const launch = createLaunchApp({ dbQuery: async () => ({ rows: modules }) });
  for (const module of modules) {
    let destination;
    await launch({ user: { id: 'admin', roles: ['ADMIN'] }, params: { moduleKey: module.module_key } },
      { set() {}, redirect(value) { destination = value; } }, error => { throw error; });
    assert.equal(destination, module.path);
  }
});

test('Launchpad category filters combine with search and can restore all groups', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'launchpad-filter.js'), 'utf8');
  const card = (title, description) => ({
    hidden: false,
    querySelector(selector) { return { textContent: selector === 'h4' ? title : description }; }
  });
  const group = (name, ...items) => ({
    dataset: { group: name }, hidden: false, count: { textContent: '' },
    querySelector() { return this.count; }, querySelectorAll() { return items; }
  });
  const first = card('Café Planner', 'Teaching schedule');
  const second = card('Library', 'Learning resources');
  const third = card('Bus App', 'Transport services');
  const groups = [group('modules', first, second), group('hubs', third)];
  const control = () => ({
    hidden: false, attributes: {}, listeners: {},
    setAttribute(name, value) { this.attributes[name] = value; },
    addEventListener(name, listener) { this.listeners[name] = listener; },
    click() {
      const event = { preventDefault() { this.prevented = true; } };
      this.listeners.click(event);
      return event;
    }
  });
  const jumps = { modules: control(), hubs: control() };
  const all = control(); all.hidden = true;
  const input = { value: '', addEventListener(_name, listener) { this.filter = listener; } };
  const panel = { hidden: true }, status = {}, empty = { hidden: true };
  const elements = { 'app-search-panel': panel, 'app-search': input, 'app-search-status': status, 'app-search-empty': empty };
  vm.runInNewContext(source, { document: {
    getElementById(id) { return elements[id]; }, querySelectorAll() { return groups; },
    querySelector(selector) { return selector === '[data-group-all]' ? all : jumps[selector.includes('modules') ? 'modules' : 'hubs']; }
  } });
  assert.equal(panel.hidden, false);
  assert.equal(all.hidden, false);
  assert.equal(all.attributes['aria-pressed'], 'true');
  assert.equal(jumps.hubs.click().prevented, true);
  assert.equal(groups[0].hidden, true);
  assert.equal(groups[1].hidden, false);
  assert.equal(jumps.hubs.attributes['aria-pressed'], 'true');
  assert.equal(status.textContent, '1 app shown');
  input.value = 'cafe'; input.filter();
  assert.equal(empty.hidden, false);
  assert.equal(jumps.hubs.hidden, false);
  assert.equal(jumps.modules.hidden, false);
  jumps.modules.click();
  assert.equal(first.hidden, false);
  assert.equal(groups[0].hidden, false);
  assert.equal(groups[1].hidden, true);
  assert.equal(empty.hidden, true);
  all.click();
  assert.equal(all.attributes['aria-pressed'], 'true');
  assert.equal(groups[1].hidden, true);
  input.value = 'cafe'; input.filter();
  assert.equal(first.hidden, false);
  assert.equal(second.hidden, true);
  assert.equal(groups[1].hidden, true);
  assert.equal(jumps.hubs.hidden, true);
  assert.equal(status.textContent, '1 app shown');
  input.value = 'transport'; input.filter();
  assert.equal(groups[0].hidden, true);
  assert.equal(third.hidden, false);
  input.value = 'not found'; input.filter();
  assert.equal(empty.hidden, false);
  input.value = ''; input.filter();
  assert.equal(empty.hidden, true);
  assert.equal(groups.every(item => !item.hidden), true);
  assert.equal(jumps.hubs.hidden, false);
  assert.equal(status.textContent, '3 apps shown');
  jumps.modules.click();
  assert.equal(groups[1].hidden, true);
  jumps.modules.click();
  assert.equal(groups.every(item => !item.hidden), true);
  let prevented = false;
  jumps.hubs.listeners.keydown({ key: ' ', preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(groups[0].hidden, true);
});

test('Launchpad surfaces database failures rather than serving default service links', async t => {
  const logged = t.mock.method(console, 'error', () => {});
  let status, message, view;
  const response = {
    set() { return this; }, status(code) { status = code; return this; },
    render(template, locals) { view = template; message = locals.title; return this; }
  };
  await createLaunchpad({ dbQuery: async () => { throw new Error('Database unavailable'); } })({ user: { id: 'fixture' } }, response);
  assert.equal(status, 503);
  assert.match(message, /temporarily unavailable/);
  assert.equal(view, 'launchpad-unavailable');
  const failurePage = fs.readFileSync(path.join(__dirname, '..', 'views', 'launchpad-unavailable.ejs'), 'utf8');
  assert.match(failurePage, /href="\/faults\/new">Report a fault/);
  assert.equal(logged.mock.calls.length, 1);
});

test('assignment query excludes global role grants, inactive modules and area-only access', async () => {
  let sql;
  const modules = await accessibleModules({ id: 'fixture' }, async query => {
    sql = query;
    return { rows: [
      { module_key: 'assigned', is_active: true, has_access: true },
      { module_key: 'inactive', is_active: false, has_access: true },
      { module_key: 'unassigned', is_active: true, has_access: false }
    ] };
  });
  assert.deepEqual(modules.map(module => module.module_key), ['assigned']);
  assert.match(sql, /u.is_active=true/);
  assert.match(sql, /teacher_module_assignments/);
  assert.match(sql, /a.area_key IS NULL/);
  assert.match(sql, /p.permission_key='home.view'/);
  assert.match(sql, /m.module_key NOT IN \('core','kamar-uploader','module-builder'\)/);
  assert.doesNotMatch(sql, /FROM role_modules/);
});

test('Student View uses the marked test account only for the configured current admin', async () => {
  const core = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const env = {
    INTERNATIONAL_TEST_STUDENT_ENABLED: 'true', INTERNATIONAL_TEST_STUDENT_CORE_ID: core,
    INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED: 'true', INTERNATIONAL_STUDENT_REPORTS_LIVE_ENABLED: 'true'
  };
  let marked = true, currentAdmin = true, locals;
  const handler = createInternationalSchoolLaunch({
    env, page: 'dashboard',
    dbQuery: async sql => sql.startsWith('SELECT m.*')
      ? { rows: [{ module_key: 'international-app', is_active: true, has_access: true }] }
      : { rows: [{ roles: currentAdmin ? ['ADMIN'] : ['Teacher'], module_roles: ['teacher'] }] },
    serviceFactory: () => ({ isTestStudent: async id => id === core && marked })
  });
  const response = { set() { return this; }, render(view, value) { locals = value; return this; } };
  const request = { user: { id: core, is_active: true, roles: ['ADMIN'] }, query: { view: 'student' }, session: {} };
  const render = async () => handler(request, response, error => { throw error; });
  await render();
  assert.equal(locals.testStudent, true);
  assert.equal(locals.preview, null);
  assert.equal(locals.staff, false);
  assert.equal(locals.reportsAvailable, true);
  marked = false;
  await render();
  assert.equal(locals.testStudent, false);
  assert.equal(locals.preview, 'student');
  marked = true;
  request.user.id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  request.session = {};
  await render();
  assert.equal(locals.preview, 'student');
  request.user.id = core;
  request.session = {};
  currentAdmin = false;
  await render();
  assert.equal(locals.testStudent, false);
  assert.equal(locals.staff, true);
  currentAdmin = true;
  env.INTERNATIONAL_TEST_STUDENT_ENABLED = 'false';
  request.session = {};
  await render();
  assert.equal(locals.preview, 'student');
});

test('authenticated Launchpad, admin cards, stable launch routes and direct module guards stay consistent', async () => {
  const id = 'a0000000-0000-4000-8000-000000000001';
  const modules = [
    { id: 'module', module_key: 'example-module', display_name: 'Example App', description: 'School app', path: '/example/', is_active: true },
    { id: 'external', module_key: 'international-app', display_name: 'International App', path: 'https://whs-international.onrender.com/', is_active: true },
    { id: 'core', module_key: 'core', display_name: 'Administration', path: '/admin', is_active: false },
    { id: 'inactive', module_key: 'inactive', display_name: 'Inactive App', path: '/inactive/', is_active: false }
  ];
  const links = [];
  const assigned = new Set(['example-module']);
  const writes = [];
  let user = null;
  const dbQuery = async (sql, params = []) => {
    if (sql.includes('FROM module_builder_projects')) return { rows: [
      { id: 'b0000000-0000-4000-8000-000000000002', slug: 'whs-techstudent-tracker', name: 'Tracker <Dev>', description: null, app_url: 'https://tracker-development.onrender.com/' },
      { id: 'b0000000-0000-4000-8000-000000000003', slug: 'undeployed', name: 'Undeployed Dev', description: null, app_url: null },
      { id: 'b0000000-0000-4000-8000-000000000004', name: 'International (renamed)', description: null, app_url: 'https://whs-international.onrender.com/' },
      { id: 'b0000000-0000-4000-8000-000000000005', name: 'Example App', description: null, app_url: 'https://other.onrender.com/' }
    ] };
    if (sql.includes('SELECT u.id,u.email,u.display_name,u.avatar_url')) {
      return { rows: user?.internationalRoles ? [{ roles: user.roles, module_roles: user.internationalRoles }] : [] };
    }
    if (sql.includes('FROM modules m')) return { rows: modules.map(module => ({
      ...module, has_access: Boolean(user && user.is_active !== false && (user.roles.includes('ADMIN') || assigned.has(module.module_key)))
    })) };
    if (sql.startsWith('SELECT * FROM modules WHERE')) return { rows: modules.filter(module => module.module_key === params[0]) };
    if (sql.startsWith('SELECT * FROM modules')) return { rows: modules };
    if (sql.startsWith('SELECT id FROM launchpad_links')) return { rows: links.filter(link => link.module_key === params[0] && link.id !== params[1]) };
    if (sql.startsWith('SELECT * FROM launchpad_links')) return { rows: links };
    if (sql.startsWith('SELECT COUNT(*)::text AS browsers')) return { rows: [{ browsers: '2', visits: '5' }] };
    writes.push({ sql, params });
    const [title, url, description, icon, sort_order, is_visible, updated_by, module_key] = params;
    if (sql.startsWith('INSERT')) {
      links.push({ id, title, url, description, icon, sort_order, is_visible, updated_by, module_key });
      return { rowCount: 1 };
    }
    if (sql.startsWith('UPDATE')) {
      const link = links.find(item => item.id === params[8]);
      if (!link) return { rowCount: 0 };
      Object.assign(link, { title, url, description, icon, sort_order, is_visible, updated_by, module_key });
      return { rowCount: 1 };
    }
    throw new Error('Unexpected Launchpad query: ' + sql);
  };
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.urlencoded({ extended: false }));
  app.use(session({ secret: 'launchpad-fixture-only', saveUninitialized: false, resave: false }));
  app.use(injectGlobalNav);
  app.use((req, res, next) => {
    req.user = user;
    req.isAuthenticated = () => Boolean(user);
    res.locals.currentUser = user;
    res.locals.isAdmin = user?.roles.includes('ADMIN') || false;
    res.locals.activeRole = user?.roles[0] || '';
    next();
  });
  app.get(['/', '/launchpad', '/launchpad.html'], createLaunchpad({ dbQuery }));
  app.get('/launchpad/apps/:moduleKey', createLaunchApp({ dbQuery }));
  app.get('/international/school', createInternationalSchoolLaunch({ dbQuery }));
  const internationalEnv = {
    INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED: 'true', INTERNATIONAL_STAFF_READ_LIVE_ENABLED: 'true',
    INTERNATIONAL_CONTENT_REVIEW_LIVE_ENABLED: 'true', INTERNATIONAL_PARENT_LINK_REVIEW_LIVE_ENABLED: 'true'
  };
  const sharedContent = { entries: [{ title: 'Welcome', text: 'Example', language: 'en' }] };
  app.get('/international/dashboard', createInternationalSchoolLaunch({ dbQuery, page: 'dashboard', env: internationalEnv }));
  app.get('/international/content-view', createInternationalSchoolLaunch({ dbQuery, page: 'content-view', env: internationalEnv }));
  app.get('/international/content/:kind', createInternationalSchoolLaunch({
    dbQuery, page: 'shared-content', env: internationalEnv, serviceFactory: () => ({ sharedContent: async () => sharedContent })
  }));
  app.get('/international/map', createInternationalSchoolLaunch({ dbQuery, page: 'map', env: {
    INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED: 'true', INTERNATIONAL_CONTENT_REVIEW_LIVE_ENABLED: 'true'
  } }));
  app.get('/international/map-image', createInternationalSchoolLaunch({ dbQuery, page: 'map-image', env: {
    INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED: 'true', INTERNATIONAL_CONTENT_REVIEW_LIVE_ENABLED: 'true'
  } }));
  app.get('/international/settings', createInternationalSchoolLaunch({ dbQuery, page: 'settings', env: internationalEnv }));
  app.use(createModuleAccessGuard({ dbQuery }));
  app.use('/admin/launchpad', createLaunchpadAdminRouter({ dbQuery }));
  app.get(['/example/', '/inactive/'], (req, res) => res.send('App content'));
  app.use((error, req, res, next) => res.status(500).send(error.message));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    let cookie;
    const call = async (route, data) => {
      const response = await fetch(base + route, {
        method: data ? 'POST' : 'GET', redirect: 'manual',
        headers: { ...(cookie ? { cookie } : {}), ...(data ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
        ...(data ? { body: new URLSearchParams(data) } : {})
      });
      if (response.headers.get('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
      return response;
    };
    for (const route of ['/', '/launchpad', '/launchpad.html']) {
      const response = await call(route);
      const output = await response.text();
      assert.match(output, /Sign in with Google/);
      assert.match(output, /href="\/auth\/google\?next=%2F"/);
        assert.match(output, /<script src="\/launchpad-visit\.js" defer><\/script>/);
      assert.doesNotMatch(output, /whs-international|class="app"/);
      assert.equal(response.headers.get('cache-control'), 'no-store');
    }
    const failed = await (await call('/launchpad?login=failed')).text();
    assert.match(failed, /role="alert">School sign-in did not complete/);
    assert.equal((await call('/launchpad/apps/example-module')).headers.get('location'), '/auth/google?next=%2Flaunchpad%2Fapps%2Fexample-module');
    assert.equal((await call('/international/school')).headers.get('location'), '/auth/google?next=%2Finternational%2Fschool');
    assert.equal((await call('/example/')).status, 302);
    assert.equal((await call('/admin/launchpad')).status, 302);
    user = { id: 'teacher-fixture', roles: ['Teacher'], is_active: true };
    let page = await call('/');
    let output = await page.text();
    assert.match(output, /href="\/launchpad\/apps\/example-module"/);
    assert.doesNotMatch(output, /International App|Inactive App/);
    assert.doesNotMatch(output, /Tracker|Undeployed Dev|In development/, 'development apps are hidden from non-ADMIN users');
    assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.equal((await call('/example/')).status, 200);
    assert.equal((await call('/launchpad/apps/international-app')).status, 403);
    assert.equal((await call('/launchpad/apps/whs-techstudent-tracker')).status, 403, 'unregistered development apps remain ADMIN-only');
    assert.equal((await call('/inactive/')).status, 403);
    assert.equal((await call('/admin/launchpad')).status, 403);
    assigned.clear();
    assert.equal((await call('/example/')).status, 403);
    assert.equal((await call('/%65xample/')).status, 403, 'encoded static paths cannot bypass app access');
    assert.equal((await call('//example/')).status, 403, 'duplicate slashes cannot bypass static app access');
    assert.equal((await call('/%2fexample/')).status, 403);
    assert.equal((await call('/example%5cprivate')).status, 400);
    assert.equal((await call('/launchpad/apps/example-module')).status, 403);
    assert.match(await (await call('/')).text(), /No active apps are assigned/);
    assigned.add('example-module');
    user.is_active = false;
    assert.equal((await call('/')).status, 403);
    assert.equal((await call('/example/')).status, 403);
    assert.equal((await call('/launchpad/apps/example-module')).status, 403);
    user = { id: 'admin-fixture', roles: ['ADMIN'], is_active: true };
    user.internationalRoles = [];
    assert.equal((await call('/launchpad/apps/international-app')).headers.get('location'), '/international/');
    assert.equal((await call('/international/school')).headers.get('location'), '/international/dashboard');
    let internationalDashboard = await (await call('/international/dashboard')).text();
    assert.match(internationalDashboard, /Dashboard \| International Student App/);
    assert.match(internationalDashboard, /href="\/international-school\/reports-view"/);
    assert.match(internationalDashboard, /href="\/international-school\/content-view\?kind=information"/);
    assert.match(internationalDashboard, /href="\/international\/map"/);
    assert.match(internationalDashboard, /href="\/international-school\/students-view"/);
    assert.match(internationalDashboard, /href="\/international-school\/account-reviews" class="action-tile"/);
    assert.match(internationalDashboard, /src="\/global-nav\.js"/);
    assert.doesNotMatch(internationalDashboard, /href="\/international-school\/parent-links"/);
    const adminSettings = await (await call('/international/settings')).text();
    assert.match(adminSettings, /href="\/international-school\/parent-links"/);
    const document = require('htmlparser2').parseDocument(adminSettings);
    const findId = (node, id) => node.attribs?.id === id ? node
      : (node.children || []).map(child => findId(child, id)).find(Boolean);
    const languageBox = findId(document, 'international-language-settings');
    const parentBox = findId(document, 'international-parent-link-settings');
    assert.ok(languageBox && parentBox);
    assert.equal(languageBox.parent, parentBox.parent);
    assert.ok(languageBox.parent.children.indexOf(languageBox) < languageBox.parent.children.indexOf(parentBox));
    assert.match(parentBox.attribs.class, /md:justify-between/);
    internationalEnv.INTERNATIONAL_STUDENT_REPORTS_LIVE_ENABLED = 'true';
    internationalEnv.INTERNATIONAL_STUDENT_CONTENT_LIVE_ENABLED = 'true';
    const studentPreview = await (await call('/international/dashboard?view=student')).text();
    assert.match(studentPreview, /Read-only Student View/);
    assert.match(studentPreview, /href="\/international\/dashboard" class="international-dashboard-home/);
    assert.match(await (await call('/international/dashboard')).text(), /Read-only Student View/);
    assert.match(studentPreview, /id="student-preview-student"/);
    assert.doesNotMatch(studentPreview, /href="\/international-school\/reports-view"|href="\/international-school\/account-reviews"|href="\/international-student\//);
    assert.match(studentPreview, /href="\/international\/map" class="action-tile"/);
    for (const kind of ['information', 'activities', 'calendar']) {
      assert.match(studentPreview, new RegExp(`href="/international/content-view\\?kind=${kind}"`));
      assert.equal((await call(`/international/content-view?kind=${kind}`)).status, 200);
      assert.deepEqual(await (await call(`/international/content/${kind}?language=en`)).json(), sharedContent);
    }
    assert.equal((await call('/international/content/reports?language=en')).status, 400);
    internationalEnv.INTERNATIONAL_SHARED_CONTENT_DISABLED = 'true';
    assert.equal((await call('/international/content/information?language=en')).status, 503);
    delete internationalEnv.INTERNATIONAL_SHARED_CONTENT_DISABLED;
    assert.equal((await call('/international/map')).status, 200);
    const previewMapImage = await call('/international/map-image');
    assert.equal(previewMapImage.status, 200);
    await previewMapImage.arrayBuffer();
    assert.doesNotMatch(await (await call('/international/settings')).text(), /href="\/international-school\/parent-links"/);
    const teacherPreview = await (await call('/international/dashboard?view=teacher')).text();
    assert.match(teacherPreview, /Teacher view preview/);
    assert.match(await (await call('/international/dashboard')).text(), /Teacher view preview/);
    assert.match(teacherPreview, /href="\/international-school\/account-reviews" class="action-tile"/);
    assert.doesNotMatch(await (await call('/international/settings')).text(), /href="\/international-school\/parent-links"/);
    await call('/international/dashboard?view=admin');
    assert.match(await (await call('/international/settings')).text(), /href="\/international-school\/parent-links"/);
    internationalEnv.INTERNATIONAL_STUDENT_REPORTS_LIVE_ENABLED = 'false';
    internationalEnv.INTERNATIONAL_STUDENT_CONTENT_LIVE_ENABLED = 'false';
    const mapPage = await call('/international/map');
    assert.equal(mapPage.status, 200);
    assert.match(await mapPage.text(), /src="\/international-map\.js"/);
    const mapImage = await call('/international/map-image');
    assert.equal(mapImage.status, 200);
    assert.match(mapImage.headers.get('content-type'), /^image\/jpeg/);
    assert.ok((await mapImage.arrayBuffer()).byteLength > 0);
    user = { id: 'student-fixture', roles: ['Student'], is_active: true };
    assert.equal((await call('/launchpad/apps/international-app')).status, 403);
    assert.equal((await call('/international/school')).status, 403);
    assigned.add('international-app');
    assert.equal((await call('/launchpad/apps/international-app')).headers.get('location'), '/international/');
    assert.equal((await call('/international/school')).headers.get('location'), '/international/dashboard');
    internationalDashboard = await (await call('/international/dashboard?view=admin')).text();
    assert.doesNotMatch(internationalDashboard, /href="\/international-school\/reports-view"|href="\/international-school\/students-view"/);
    assert.doesNotMatch(internationalDashboard, /Account Review/);
    assert.match(internationalDashboard, /Currently unavailable/);
    assert.match(internationalDashboard, /href="\/international\/map" class="action-tile"/);
    internationalEnv.INTERNATIONAL_STUDENT_REPORTS_LIVE_ENABLED = 'true';
    internationalEnv.INTERNATIONAL_STUDENT_CONTENT_LIVE_ENABLED = 'true';
    internationalDashboard = await (await call('/international/dashboard')).text();
    for (const kind of ['information', 'activities', 'calendar']) {
      assert.match(internationalDashboard, new RegExp(`href="/international/content-view\\?kind=${kind}"`));
    }
    assert.match(internationalDashboard, /href="\/international\/map"/);
    assert.match(internationalDashboard, /href="\/international-student\/"/);
    const settingsPage = await call('/international/settings');
    assert.equal(settingsPage.status, 200);
    const studentSettings = await settingsPage.text();
    assert.match(studentSettings, /id="languageSwitcher"/);
    assert.doesNotMatch(studentSettings, /href="\/international-school\/parent-links"/);
    internationalEnv.INTERNATIONAL_STUDENT_CONTENT_LIVE_ENABLED = 'false';
    assert.equal((await call('/international/map')).status, 200);
    const studentMapImage = await call('/international/map-image');
    assert.equal(studentMapImage.status, 200);
    await studentMapImage.arrayBuffer();
    user.internationalRoles = ['teacher'];
    assert.equal((await call('/international/school')).headers.get('location'), '/international/dashboard');
    user = { id: 'teacher-fixture', roles: ['Teacher'], internationalRoles: ['lead-teacher'], is_active: true };
    assert.equal((await call('/launchpad/apps/international-app')).headers.get('location'), '/international/');
    assert.equal((await call('/international/school')).headers.get('location'), '/international/dashboard');
    assert.match(await (await call('/international/settings')).text(), /href="\/international-school\/parent-links"/);
    user.internationalRoles = ['teacher'];
    assert.doesNotMatch(await (await call('/international/settings')).text(), /href="\/international-school\/parent-links"/);
    user.internationalRoles = ['lead-teacher'];
    internationalEnv.INTERNATIONAL_PARENT_LINK_REVIEW_LIVE_ENABLED = 'false';
    assert.doesNotMatch(await (await call('/international/settings')).text(), /href="\/international-school\/parent-links"/);
    internationalEnv.INTERNATIONAL_PARENT_LINK_REVIEW_LIVE_ENABLED = 'true';
    user = { id: 'staff-fixture', roles: ['Staff'], is_active: true };
    assert.equal((await call('/launchpad/apps/international-app')).headers.get('location'), '/international/');
    assert.equal((await call('/international/school')).status, 403);
    user.is_active = false;
    assert.equal((await call('/launchpad/apps/international-app')).status, 403);
    assert.equal((await call('/international/school')).status, 403);
    assert.equal((await call('/international/dashboard')).status, 403);
    assert.equal((await call('/international/map')).status, 403);
    assert.equal((await call('/international/content/information?language=en')).status, 403);
    modules[1].is_active = false;
    user = { id: 'admin-fixture', roles: ['ADMIN'], internationalRoles: [], is_active: true };
    assert.equal((await call('/international/school')).status, 403);
    modules[1].is_active = true;
    assigned.delete('international-app');
    user = { id: 'admin-fixture', roles: ['ADMIN'], is_active: true };
    const trackerLaunch = '/launchpad/apps/whs-techstudent-tracker';
    assert.equal((await call(trackerLaunch)).headers.get('location'), 'https://tracker-development.onrender.com/');
    assert.equal((await call('/launchpad/apps/undeployed')).status, 403);
    assert.equal((await call('/launchpad/apps/unknown-app')).status, 403);
    user.is_active = false;
    assert.equal((await call(trackerLaunch)).status, 403, 'inactive ADMIN cannot launch a development app');
    user.is_active = true;
    modules.push({ module_key: 'whs-techstudent-tracker', is_active: false, path: 'https://tracker-development.onrender.com/' });
    assert.equal((await call(trackerLaunch)).status, 403, 'development registration cannot bypass a deactivated module');
    modules.pop();
    assert.equal((await call('/admin/launchpad')).status, 200, 'administrators retain recovery tools when the Core card is inactive');
    const adminHtml = await (await call('/admin/launchpad')).text();
    assert.match(adminHtml, /All-time visits: <strong>5<\/strong>/);
    assert.match(adminHtml, /Estimated browsers: <strong>2<\/strong>/);
    assert.doesNotMatch(adminHtml, /href="\/admin\/launchpad\/download"/);
    assert.equal((await call('/admin/launchpad/download')).status, 410);
    const csrf = /name="csrf" value="([^"]+)"/.exec(adminHtml)[1];
    const data = { csrf, title: 'New module', moduleKey: 'example-module', description: 'New service', icon: 'hub', sortOrder: '20', visible: 'on' };
    assert.equal((await call('/admin/launchpad/save', { ...data, csrf: 'wrong' })).status, 403);
    assert.equal((await call('/admin/launchpad/save', { ...data, moduleKey: 'missing' })).status, 400);
    assert.equal(writes.length, 0);
    assert.equal((await call('/admin/launchpad/save', data)).status, 303);
    assert.equal(writes[0].params[6], user.id);
    assert.equal((await call('/admin/launchpad/save', data)).status, 409);
    output = await (await call('/')).text();
    assert.match(output, /New module/);
    assert.match(output, /International App/);
    assert.doesNotMatch(output, /Inactive App/);
    assert.match(output, /In development · ADMIN only<\/span><h4>Tracker &lt;Dev&gt;<\/h4>/);
    assert.match(output, /href="https:\/\/tracker-development\.onrender\.com\/"/);
    assert.match(output, /href="\/module-builder\/b0000000-0000-4000-8000-000000000003\/setup"/);
    assert.equal((output.match(/class="app app-dev"/g) || []).length, 2, 'apps that already have a Launchpad card are not duplicated');
    const launch = '/launchpad/apps/example-module';
    assert.equal((await call(launch)).headers.get('location'), '/example/');
    modules[0].path = '/moved-example/';
    assert.equal((await call(launch)).headers.get('location'), '/moved-example/');
    modules[0].path = 'https://new-provider.example.school.nz/';
    assert.equal((await call(launch)).headers.get('location'), modules[0].path);
    modules[0].path = 'javascript:alert(1)';
    assert.equal((await call(launch)).status, 500);
    modules[0].path = '/launchpad';
    assert.equal((await call(launch)).status, 500);
    modules[0].path = '/example/';
    assert.equal((await call('/admin/launchpad/save', { ...data, id, visible: '' })).status, 303);
    assert.doesNotMatch(await (await call('/')).text(), /New module/);
    assert.equal((await call(launch)).status, 302, 'hiding a card does not revoke its assignment');
    modules[0].is_active = false;
    assert.equal((await call(launch)).status, 403, 'deactivation applies to ADMIN too');
    assert.equal((await call('/admin/launchpad/save', { ...data, id: 'bad-id' })).status, 400);
    assert.equal((await call('/admin/launchpad/save', { ...data, id: 'ffffffff-ffff-4fff-8fff-ffffffffffff', moduleKey: 'international-app' })).status, 404);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('Launchpad visit counter records random browser IDs and handles rejected or failed requests', async t => {
  const counts = new Map();
  let now = 0;
  const dbQuery = async (sql, params) => {
    assert.match(sql, /ON CONFLICT \(browser_id\) DO UPDATE/);
    assert.match(sql, /last_seen < NOW\(\) - INTERVAL '30 minutes'/);
    assert.equal(params.length, 1);
    const previous = counts.get(params[0]);
    counts.set(params[0], {
      visits: previous ? previous.visits + (now - previous.lastSeen > 30 * 60 ? 1 : 0) : 1,
      lastSeen: now
    });
  };
  const app = express();
  app.post('/launchpad/visit', createLaunchpadVisit({ dbQuery, enabled: true }));
  app.post('/disabled', createLaunchpadVisit({ dbQuery, enabled: false }));
  app.post('/failed', createLaunchpadVisit({ dbQuery: async () => { throw new Error('test database failure'); }, enabled: true }));
  const logged = t.mock.method(console, 'error', () => {});
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = (path, headers = {}) => fetch(base + path, {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: '{}'
    });
    const first = await call('/launchpad/visit');
    assert.equal(first.status, 204);
    const setCookie = first.headers.get('set-cookie');
    assert.match(setCookie, /HttpOnly; SameSite=Lax/);
    assert.match(setCookie, /Path=\/launchpad\/visit/);
    const cookie = setCookie.split(';')[0];
    assert.equal((await call('/launchpad/visit', { cookie })).status, 204);
    now += 31 * 60;
    assert.equal((await call('/launchpad/visit', { cookie })).status, 204);
    assert.equal((await call('/launchpad/visit')).status, 204);
    assert.deepEqual([...counts.values()].map(item => item.visits).sort(), [1, 2]);
    assert.equal((await call('/launchpad/visit', { 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.equal((await call('/launchpad/visit', { 'content-type': 'text/plain' })).status, 403);
    const disabled = await call('/disabled');
    assert.equal(disabled.status, 204);
    assert.equal(disabled.headers.get('set-cookie'), null);
    assert.equal((await call('/failed')).status, 503);
    assert.equal(logged.mock.calls.length, 1);
    assert.deepEqual([...counts.values()].map(item => item.visits).sort(), [1, 2]);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('Launchpad visit migration and visit grouping work in PostgreSQL', {
  skip: !process.env.MODULE_BUILDER_TEST_DATABASE_URL
}, async () => {
  const pool = new Pool({ connectionString: process.env.MODULE_BUILDER_TEST_DATABASE_URL, ssl: false });
  const client = await pool.connect();
  const schema = 'launchpad_visits_' + crypto.randomBytes(8).toString('hex');
  let server;
  try {
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}",public`);
    await client.query(fs.readFileSync(path.join(__dirname, '..', 'migrations', '068_launchpad_visits.sql'), 'utf8'));
    const app = express();
    app.post('/launchpad/visit', createLaunchpadVisit({ dbQuery: (sql, params) => client.query(sql, params), enabled: true }));
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const url = `http://127.0.0.1:${server.address().port}/launchpad/visit`;
    const call = (cookie) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: '{}' });
    const first = await call();
    assert.equal(first.status, 204);
    const cookie = first.headers.get('set-cookie').split(';')[0];
    assert.equal((await call(cookie)).status, 204);
    assert.equal((await client.query('SELECT visits FROM launchpad_visitors')).rows[0].visits, '1');
    await client.query("UPDATE launchpad_visitors SET last_seen = NOW() - INTERVAL '31 minutes'");
    assert.equal((await call(cookie)).status, 204);
    assert.equal((await call()).status, 204);
    const totals = await client.query('SELECT COUNT(*)::text AS browsers, COALESCE(SUM(visits), 0)::text AS visits FROM launchpad_visitors');
    assert.deepEqual(totals.rows[0], { browsers: '2', visits: '3' });
  } finally {
    if (server) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await client.query('SET search_path TO public');
    await client.query(`DROP SCHEMA "${schema}" CASCADE`);
    client.release();
    await pool.end();
  }
});

test('Launchpad migration preserves destinations and assignment checks work in PostgreSQL', {
  skip: !process.env.MODULE_BUILDER_TEST_DATABASE_URL
}, async () => {
  const pool = new Pool({ connectionString: process.env.MODULE_BUILDER_TEST_DATABASE_URL, ssl: false });
  const client = await pool.connect();
  const schema = 'launchpad_' + crypto.randomBytes(8).toString('hex');
  try {
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}",public`);
    await client.query(fs.readFileSync(path.join(__dirname, '..', 'migrations', '001_init.sql'), 'utf8'));
    await client.query(fs.readFileSync(path.join(__dirname, '..', 'migrations', '002_roles_and_module_assignments.sql'), 'utf8'));
    await client.query(`CREATE TABLE student_apps(slug text,hub_key text,moved_to_development_at timestamptz,hosted_module_released_at timestamptz);
      CREATE TABLE hub_roles(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),hub_key text,role_key text);
      CREATE TABLE user_hub_roles(user_id uuid,hub_role_id uuid,area_key text);
      CREATE TABLE hub_permissions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),hub_key text,permission_key text);
      CREATE TABLE hub_role_permissions(hub_role_id uuid,hub_permission_id uuid);
      CREATE TABLE module_builder_projects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),slug text,name text,description text,stage text);
      CREATE TABLE module_builder_environments(project_id uuid,kind text,config jsonb);
      INSERT INTO module_builder_projects(slug,name,stage) VALUES ('teacher-planner','Teacher Planner','development'),
        ('international-app','International App','development'),('bus-controller-app','Bus Controller App','development');
      INSERT INTO module_builder_environments SELECT id,'development',jsonb_build_object('appUrl',CASE slug
        WHEN 'teacher-planner' THEN 'https://teacher-planner-development.onrender.com/'
        WHEN 'international-app' THEN 'https://whs-international.onrender.com/'
        ELSE 'https://whs-buscontroller.onrender.com/' END) FROM module_builder_projects;
      INSERT INTO modules(module_key,display_name,path) VALUES ('learning-sites','Learning','/learning-sites'),
        ('technology-hub','Hub','/technology-hub/'),('student-app-guidance-counsellor-app','Guidance','/student-apps/guidance-counsellor-app/open');`);
    await client.query(fs.readFileSync(path.join(__dirname, '..', 'migrations', '036_launchpad_links.sql'), 'utf8'));
    const before = (await client.query('SELECT url FROM launchpad_links ORDER BY url')).rows;
    await client.query(fs.readFileSync(path.join(__dirname, '..', 'migrations', '038_authenticated_launchpad.sql'), 'utf8'));
    assert.deepEqual((await client.query('SELECT url FROM launchpad_links ORDER BY url')).rows, before);
    assert.equal((await client.query('SELECT * FROM launchpad_links WHERE module_key IS NOT NULL')).rows.length, 6);
    const user = (await client.query("INSERT INTO users(email,display_name) VALUES ('fixture@example.test','Fixture') RETURNING *")).rows[0];
    const dbQuery = (sql, params) => client.query(sql, params);
    assert.deepEqual(await accessibleModules(user, dbQuery), []);
    await client.query(`INSERT INTO teacher_module_assignments SELECT $1,id FROM modules WHERE module_key='teacher-planner'`, [user.id]);
    assert.deepEqual((await accessibleModules(user, dbQuery)).map(module => module.module_key), ['teacher-planner']);
    await client.query(`INSERT INTO hub_roles(hub_key,role_key) VALUES ('bus-controller-app','teacher');
      INSERT INTO hub_permissions(hub_key,permission_key) VALUES ('bus-controller-app','home.view');
      INSERT INTO hub_role_permissions SELECT r.id,p.id FROM hub_roles r JOIN hub_permissions p ON p.hub_key=r.hub_key;`);
    await client.query('INSERT INTO user_hub_roles SELECT $1,id,NULL FROM hub_roles', [user.id]);
    assert.equal((await accessibleModules(user, dbQuery)).length, 2);
    await client.query("UPDATE modules SET is_active=false WHERE module_key='teacher-planner'");
    assert.deepEqual((await accessibleModules(user, dbQuery)).map(module => module.module_key), ['bus-controller-app']);
    await client.query('DELETE FROM user_hub_roles WHERE user_id=$1', [user.id]);
    assert.deepEqual(await accessibleModules(user, dbQuery), []);
    await client.query("INSERT INTO user_roles SELECT $1,id,NOW() FROM roles WHERE name='ADMIN'", [user.id]);
    assert.equal((await accessibleModules(user, dbQuery)).length, 6);
    await client.query('UPDATE users SET is_active=false WHERE id=$1', [user.id]);
    assert.deepEqual(await accessibleModules(user, dbQuery), []);
  } finally {
    await client.query('SET search_path TO public');
    await client.query(`DROP SCHEMA "${schema}" CASCADE`);
    client.release();
    await pool.end();
  }
});
