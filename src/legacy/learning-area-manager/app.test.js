const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const express = require('express');
const { createModuleRouter } = require('./app');
const { renderShell, renderCourseDevelopment } = require('./shell');
const { renderPgc } = require('./pgc');

test('module denies anonymous/student access and accepts a supplied teacher identity', async () => {
  let user;
  const app = express();
  app.use((req, res, next) => { req.user = user; next(); });
  app.use('/module/', createModuleRouter({
    loadTeam: async req => {
      const isHola = req.user.module_roles?.includes('lead-teacher');
      const departments = isHola ? ['Technology'] : [];
      return {
        access: { all: false, departments }, departments, myId: null, unmatched: false, people: []
      };
    }
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}/module/`;
  try {
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await fetch(url + 'course-development')).status, 401);
    user = { roles: ['Student'] };
    assert.equal((await fetch(url)).status, 403);
    assert.equal((await fetch(url + 'course-development')).status, 403);
    user = { roles: ['Teacher'] };
    const response = await fetch(url + '?view=my-work');
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/html/);
    const html = await response.text();
    assert.match(html, /framework\/whs-logo.png/);
    assert.doesNotMatch(html, /Find anything|la-search-panel/);
    assert.match(html, /class="la-team-hero"/);
    assert.match(html, /href="\/module\/course-development">Disciplines &amp; Strands<\/a>/);
    assert.match(html, /class="la-team-home is-active" href="\?view=my-work" aria-label="My Dept Work" title="My Dept Work" aria-current="page"/);
    assert.match(html, /<circle cx="5" cy="19" r="2"\/>/);
    assert.doesNotMatch(html, /M3 10\.5 12 3 9 7\.5/);
    assert.match(html, /id="my-work-heading">My Dept Work<\/h2>/);
    assert.match(html, /Due soon/);
    assert.match(html, /In progress/);
    assert.match(html, /Returned for changes/);
    assert.match(html, /FOOD/);
    assert.match(html, /DTECH/);
    assert.doesNotMatch(html, /Department calendar|calendar-heading/);
    assert.match(html, /id="department-tasks-heading">Department Tasks<\/h2>/);
    assert.match(html, /These are examples, not assigned tasks\./);
    assert.match(html, /Department task records are not connected yet\./);
    assert.match(html, /href="\/module\/staff-development"><h3>Staff development and PGC<\/h3>/);
    for (const [responsibility, example] of [
      ['Unit &amp; Lesson Planning', 'Review the Year 10 WOOD unit plan'],
      ['Assessment and moderation', 'Confirm the internal moderation schedule'],
      ['Reporting and awards', 'Complete the report audit for each subject'],
      ['Staff development and PGC', 'Complete Term 1 lesson observations']
    ]) {
      assert.ok(html.includes(`<h3>${responsibility}</h3><p>Example task: ${example}</p>`));
    }
    assert.doesNotMatch(html, /Department operations/);
    assert.doesNotMatch(html, /Shared knowledge|id="resources-heading"/);
    assert.match(html, /Submissions awaiting review/);
    assert.match(html, /Frequently used folders/);
    assert.match(html, /Department Overview<\/a>/);
    assert.match(html, /Last Updated:/);
    assert.ok(!html.includes('name="whs-global-control"'));
    const courseResponse = await fetch(url + 'course-development');
    assert.equal(courseResponse.status, 200);
    const course = await courseResponse.text();
    assert.match(course, /<h1>Disciplines &amp; Strands<\/h1>/);
    for (const subject of ['all', 'FOOD', 'DTECH', 'TEXT', 'DVC', 'WOOD']) {
      assert.match(course, new RegExp(`data-subject="${subject}"`));
    }
    assert.match(course, /data-context="course">Choose a subject\. Disciplines &amp; Strands resources are not connected yet\./);
    assert.match(course, /framework\/learning-area-manager.js/);
    assert.match(course, /<li>Learning Site<\/li>\s*<li>Practical HUB<\/li>\s*<li>Workbook<\/li>\s*<li>Textbook<\/li>\s*<li>Newsletter<\/li>\s*<li>School magazine<\/li>\s*<li>Budgets<\/li>\s*<li>Health &amp; Safety<\/li>/);
    assert.match(course, /href="\/module\/">&larr; Learning Area Manager<\/a>/);

    user = { roles: ['Teacher'], module_roles: ['lead-teacher'] };
    const defaultOverview = await (await fetch(url)).text();
    assert.match(defaultOverview, /id="department-view" class="la-view" aria-labelledby="department-heading">/);
    assert.match(defaultOverview, /<section class="la-panel" aria-labelledby="overview-members-heading">\s*<h3 id="overview-members-heading">Learning Area Team<\/h3>\s*<section class="la-staff-overview" id="la-staff-overview"[\s\S]*?<\/section>\s*<\/section>\s*<section class="la-panel" aria-labelledby="overview-disciplines-heading">\s*<h3 id="overview-disciplines-heading">Disciplines\/Strands<\/h3>\s*<\/section>/);
    assert.doesNotMatch(defaultOverview, /Your department|View subjects/);
    const overview = await (await fetch(url + '?view=department')).text();
    assert.match(overview, /Department Overview/);
    assert.match(overview, /class="la-view-link is-active" href="\?view=department" aria-current="page">Department Overview/);
    assert.doesNotMatch(overview, /Ready for review|Overdue|Blocked|id="subjects-heading"/);
    assert.match(overview, /id="department-view" class="la-view" aria-labelledby="department-heading"/);
    assert.doesNotMatch(overview, /id="department-view" class="la-view" aria-labelledby="department-heading" hidden/);
    assert.doesNotMatch(overview, /id="department-tasks-heading"|Example task:/);
    assert.doesNotMatch(overview, /Submissions awaiting review|Frequently used folders/);
    assert.match(overview, /aria-label="Department task shortcuts"/);
    assert.match(overview, /href="\/module\/staff-development">Staff development and PGC<\/a>/);
    assert.match(overview, /class="la-team-home" href="\?view=my-work" aria-label="My Dept Work"/);
    const myWork = await (await fetch(url + '?view=my-work')).text();
    assert.match(myWork, /id="my-work-view" class="la-view" aria-labelledby="my-work-heading">/);
    assert.match(myWork, /id="department-view" class="la-view" aria-labelledby="department-heading" hidden/);

    user = { roles: ['ADMIN'] };
    const adminHome = await (await fetch(url)).text();
    assert.match(adminHome, /id="department-view" class="la-view" aria-labelledby="department-heading">/);

    user = { roles: ['Teacher'] };
    const teacherHome = await (await fetch(url)).text();
    assert.match(teacherHome, /id="department-view" class="la-view" aria-labelledby="department-heading">/);
    const teacherOverview = await (await fetch(url + '?view=department')).text();
    assert.match(teacherOverview, /id="department-view" class="la-view" aria-labelledby="department-heading">/);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test('Disciplines & Strands subject choices update selection without claiming connected resources', () => {
  const status = { dataset: { context: 'course' }, textContent: '' };
  const buttons = ['all', 'DTECH'].map(subject => ({
    dataset: { subject }, attributes: {}, classList: { toggle() {} },
    addEventListener(_event, listener) { this.click = listener; },
    setAttribute(name, value) { this.attributes[name] = value; }
  }));
  const document = {
    getElementById: id => id === 'la-subject-status' ? status : null,
    querySelectorAll: () => buttons
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('./public/learning-area-manager.js'), 'utf8'), { document });
  buttons[1].click();
  assert.equal(buttons[1].attributes['aria-pressed'], 'true');
  assert.equal(buttons[0].attributes['aria-pressed'], 'false');
  assert.equal(status.textContent, 'DTECH selected. Disciplines & Strands resources are not connected yet.');
  buttons[0].click();
  assert.equal(status.textContent, 'Choose a subject. Disciplines & Strands resources are not connected yet.');
});

test('Staff Overview reports loading, empty and unavailable states and retries with safe Trello links', async () => {
  function node(dataset = {}) {
    return {
      dataset, children: [], listeners: {}, hidden: false, disabled: false, textContent: '',
      addEventListener(event, listener) { this.listeners[event] = listener; },
      appendChild(child) { this.children.push(child); },
      replaceChildren(...children) { this.children = children; }
    };
  }
  const elements = {
    'la-staff-overview': node({ api: '/module/api/staff-overview' }),
    'la-staff-overview-status': node(),
    'la-staff-overview-cards': node(),
    'la-staff-overview-retry': node()
  };
  const outcomes = [
    new Error('offline'),
    { ok: true, json: async () => ({ cards: [] }) },
    { ok: true, json: async () => ({ cards: [{ title: 'Staff checklist', url: 'https://trello.com/c/card123/staff-checklist' }] }) }
  ];
  const document = {
    getElementById: id => elements[id] || null,
    querySelectorAll: () => [],
    createElement: () => node()
  };
  const fetchImpl = async () => {
    const outcome = outcomes.shift();
    if (outcome instanceof Error) throw outcome;
    return outcome;
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('./public/learning-area-manager.js'), 'utf8'), {
    document, fetch: fetchImpl, URL
  });
  assert.equal(elements['la-staff-overview-status'].textContent, 'Loading Staff Overview...');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(elements['la-staff-overview-status'].textContent, 'Staff Overview is unavailable');
  assert.equal(elements['la-staff-overview-retry'].hidden, false);

  await elements['la-staff-overview-retry'].listeners.click();
  assert.equal(elements['la-staff-overview-status'].textContent, 'No Staff Overview cards.');
  assert.equal(elements['la-staff-overview-retry'].hidden, true);

  await elements['la-staff-overview-retry'].listeners.click();
  const link = elements['la-staff-overview-cards'].children[0];
  assert.equal(elements['la-staff-overview-status'].textContent, '');
  assert.equal(link.textContent, 'Staff checklist');
  assert.equal(link.href, 'https://trello.com/c/card123/staff-checklist');
  assert.equal(link.target, '_blank');
  assert.equal(link.rel, 'noopener noreferrer');
});

test('Staff Overview is visible and retrievable only for its mapped HoLA department', async t => {
  let user = { roles: ['Teacher'], module_roles: ['lead-teacher'] };
  let department = 'Technology';
  let adminDepartments = [], leadershipUnavailable = false;
  const calls = [];
  const env = {
    TEACHER_PLANNER_TRELLO_API_KEY: 'a'.repeat(32),
    TEACHER_PLANNER_TRELLO_TOKEN: 't'.repeat(32)
  };
  const app = express();
  app.use((req, res, next) => { req.user = user; next(); });
  app.use('/module/', createModuleRouter({
    trelloEnv: env,
    loadTeam: async () => ({
      access: { all: user.roles.includes('ADMIN'), departments: user.roles.includes('ADMIN') ? [] : [department] }, departments: [department],
      myId: null, unmatched: false, people: []
    }),
    loadLeadershipDepartments: async () => {
      if (leadershipUnavailable) throw new Error('Directory unavailable');
      return adminDepartments;
    },
    trelloFetch: async (input, options) => {
      const url = new URL(input);
      calls.push({ url, options });
      let body;
      if (url.pathname === '/1/boards/6b020b3780a1adbed48fd7a8') {
        body = { id: '6b020b3780a1adbed48fd7a8', name: 'School Email ToDo', shortLink: 'QsFC8J3m', closed: false };
      } else if (url.pathname === '/1/tokens/' + env.TEACHER_PLANNER_TRELLO_TOKEN) {
        body = { permissions: [{ modelType: 'board', idModel: '6b020b3780a1adbed48fd7a8', read: true, write: false }] };
      } else if (url.pathname === '/1/lists/6b1140cbf127a27aa438d58e') {
        body = { id: '6b1140cbf127a27aa438d58e', idBoard: '6b020b3780a1adbed48fd7a8', name: 'Staff Overview', closed: false };
      } else if (url.pathname === '/1/lists/6b1140cbf127a27aa438d58e/cards') {
        body = [{
          id: '1'.repeat(24), idBoard: '6b020b3780a1adbed48fd7a8',
          idList: '6b1140cbf127a27aa438d58e', name: 'Staff checklist',
          url: 'https://trello.com/c/card123/staff-checklist', closed: false, pos: 1024
        }];
      } else {
        throw new Error('Unexpected Trello request: ' + url.pathname);
      }
      return { ok: true, json: async () => body };
    }
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/module/`;

  let response = await fetch(url);
  let html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /id="la-staff-overview"[^>]+data-api="\/module\/api\/staff-overview"/);
  assert.match(html, /<h4 id="la-staff-overview-heading">Staff Overview<\/h4>/);
  assert.match(html, /id="overview-disciplines-heading">Disciplines\/Strands<\/h3>/);

  response = await fetch(url + 'api/staff-overview');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), {
    cards: [{ title: 'Staff checklist', url: 'https://trello.com/c/card123/staff-checklist' }]
  });
  assert.ok(calls.every(({ options }) => options.method === 'GET'));
  assert.equal(calls.filter(({ url: requestUrl }) => requestUrl.pathname.endsWith('/cards')).length, 1);
  assert.equal(calls.filter(({ url: requestUrl }) => requestUrl.pathname.includes('/lists/')).length, 2);

  department = 'Science';
  html = await (await fetch(url)).text();
  assert.doesNotMatch(html, /id="la-staff-overview"/);
  const callsBeforeDeniedRequest = calls.length;
  assert.equal((await fetch(url + 'api/staff-overview')).status, 403);
  assert.equal(calls.length, callsBeforeDeniedRequest, 'other departments never trigger a Trello read');

  department = '';
  user = { roles: ['ADMIN'] };
  assert.doesNotMatch(await (await fetch(url)).text(), /id="la-staff-overview"/);
  assert.equal((await fetch(url + 'api/staff-overview')).status, 403, 'global admins without the mapped HoLA grant are excluded');
  adminDepartments = ['Technology'];
  assert.match(await (await fetch(url)).text(), /id="la-staff-overview"/);
  assert.equal((await fetch(url + 'api/staff-overview')).status, 200, 'a verified Technology HoLA retains access as administrator');
  adminDepartments = [];
  assert.equal((await fetch(url + 'api/staff-overview')).status, 403, 'leadership is rechecked on every request');
  leadershipUnavailable = true;
  assert.equal((await fetch(url)).status, 503);
  assert.equal((await fetch(url + 'api/staff-overview')).status, 503);
  assert.equal((await fetch(url + 'course-development')).status, 200, 'Disciplines & Strands remains available');
});

test('department cards link through Global Control for embedded and standalone hosting', () => {
  const paths = [
    ['whs-unit-library', 'Unit &amp; Lesson Planning', 'Open WHS Unit Library'],
    ['whs-assessment-manager', 'Assessment and moderation', 'Open Assessment Manager'],
    ['whs-techstudent-tracker', 'Reporting and awards', 'Open Student Tracker / Awards']
  ];
  for (const [standalone, coreUrl] of [[false, ''], [true, 'https://core.example.test']]) {
    const html = renderShell({ baseUrl: '/module/', coreUrl, standalone, activeView: 'my-work' });
    const team = { people: [], myId: null, access: { all: false, departments: [] }, departments: [], unmatched: false };
    const dashboard = renderPgc({ baseUrl: '/module/', coreUrl, standalone, team, canViewDepartment: false, activeView: 'my-work' });
    const course = renderCourseDevelopment({ baseUrl: '/module/', coreUrl, standalone });
    assert.match(course, /href="\/module\/framework\/learning-area-manager.css"/);
    if (standalone) assert.match(course, /href="https:\/\/core.example.test\/contact"/);
    for (const [key, heading, label] of paths) {
      assert.ok(html.includes(`href="${coreUrl}/launchpad/apps/${key}"><h3>${heading}</h3>`));
      assert.ok(html.includes(`<span>${label}</span>`));
      assert.ok(html.includes(`href="${coreUrl}/launchpad/apps/${key}">${heading}</a>`));
      assert.ok(dashboard.includes(`href="${coreUrl}/launchpad/apps/${key}">${heading}</a>`));
    }
    assert.match(html, /aria-label="Department task shortcuts"/);
    assert.match(html, /href="\/module\/staff-development">Staff development and PGC<\/a>/);
    assert.match(dashboard, /aria-label="Department task shortcuts"/);
    assert.match(dashboard, /href="\/module\/staff-development">Staff development and PGC<\/a>/);
    assert.match(dashboard, /href="\/module\/course-development">Disciplines &amp; Strands<\/a>/);
    assert.doesNotMatch(dashboard, /Department operations/);
    assert.match(html, /These are examples, not assigned tasks\./);
  }
});

test('team dashboard and profiles enforce current scope and fail closed', async t => {
  let user = { roles: ['Teacher'], module_roles: ['lead-teacher'] };
  let team = {
    access: { all: false, departments: [] }, departments: [], myId: '1', unmatched: false,
    people: [
      { id: '1', name: 'Synthetic <Teacher>', code: 'TST', departments: ['Technology'], own: true },
      { id: '2', name: 'Another Person', code: 'OTH', departments: ['Technology', 'Science'], own: false },
      { id: '3', name: 'Science Person', code: 'SCI', departments: ['Science'], own: false },
      { id: '4', name: 'Admin Person', code: 'ADM', departments: ['Administration'], own: false }
    ]
  };
  let failed = false, timetableFailed = false, timetableCalls = 0;
  const app = express();
  app.use((req, res, next) => { req.user = user; next(); });
  app.use('/module/', createModuleRouter({
    loadTeam: async () => {
      if (failed) throw new Error('Directory unavailable');
      return structuredClone(team);
    },
    loadTimetable: async (req, id) => {
      timetableCalls++;
      if (timetableFailed) throw Object.assign(new Error('No current timetable found.'), { code: 'timetable_not_found' });
      return { year: 2026, term: 'Term 4', uploadedOn: '2026-10-12', periods: [
        { label: 'Period 1', cells: [id + ' <Class>; Room 1', '', '', '', ''] }
      ] };
    }
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/module/staff-development`;

  let response = await fetch(url);
  let html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /My profile/);
  assert.doesNotMatch(html, /Department Overview<\/a>/);
  assert.match(html, /Synthetic &lt;Teacher&gt;/);
  assert.match(html, /aria-label="Staff code TST">TST<\/span>/);
  assert.doesNotMatch(html, /Another Person|Science Person/);
  assert.equal((await fetch(url + '?view=department')).status, 403, 'module Lead Teacher alone is not HOLA');
  assert.equal((await fetch(url + '/profile/2')).status, 404);
  assert.equal(timetableCalls, 0, 'unauthorised profiles never request a timetable');
  response = await fetch(url + '/profile/1');
  html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /Synthetic &lt;Teacher&gt;/);
  assert.match(html, /class="la-avatar la-avatar-large" role="img" aria-label="Staff code TST">TST<\/span>/);
  for (const section of ['PGC check-ins', 'Lesson observation', 'Observation feedback', 'Next steps']) assert.ok(html.includes(section));
  assert.match(html, /Feedback is a separate step/);
  assert.match(html, /aria-label="PGC document sections"/);
  assert.match(html, /document=pgc" class="is-active" aria-current="page" data-document-tab="pgc">PGC form/);
  assert.match(html, /Document import is not available in this workspace/);
  const observationHtml = await (await fetch(url + '/profile/1?document=observation')).text();
  assert.match(observationHtml, /document=observation" class="is-active" aria-current="page" data-document-tab="observation">Lesson observation/);
  assert.match(html, /Not connected/);
  assert.match(html, /<h2 id="timetable-heading">Timetable<\/h2>/);
  assert.match(html, /1 &lt;Class&gt;<br>Room 1/);
  assert.match(html, /2026 &middot; Term 4 &middot; uploaded 2026-10-12/);
  team.people[0].code = '';
  html = await (await fetch(url)).text();
  assert.match(html, /aria-label="Staff code unavailable">&mdash;<\/span>/);
  team.people[0].code = 'TST';
  timetableFailed = true;
  html = await (await fetch(url + '/profile/1')).text();
  assert.match(html, /No current timetable found/);
  timetableFailed = false;

  team.access = { all: false, departments: ['Technology'] };
  team.departments = ['Technology'];
  response = await fetch(url);
  html = await response.text();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.match(html, /Department Overview/);
  assert.match(html, /<option value="dept:Technology" selected>Technology<\/option>/);
  assert.doesNotMatch(html, /<option value="dept:Science">/);
  assert.match(html, /Synthetic &lt;Teacher&gt;/);
  assert.match(html, /Another Person/);
  assert.match(html, /Technology \/ Science/);
  assert.doesNotMatch(html, /Science Person/);
  assert.match(html, /href="\/module\/staff-development\/profile\/2\?department=dept%3ATechnology"/);
  assert.equal((await fetch(url + '/profile/2')).status, 200);
  html = await (await fetch(url + '/profile/2?department=dept%3ATechnology')).text();
  assert.match(html, /href="\/module\/staff-development\?view=department&amp;department=dept%3ATechnology"/);
  assert.equal((await fetch(url + '/profile/3')).status, 404);
  team.unmatched = true;
  assert.match(await (await fetch(url)).text(), /could not be matched uniquely/);
  user = { roles: ['ADMIN'] }; team.access = { all: true, departments: [] };
  team.departments = ['Administration', 'Science', 'Technology'];
  html = await (await fetch(url + '?view=department')).text();
  assert.match(html, /Science Person/);
  assert.match(html, /data-name="science person"[^>]* hidden>/);
  assert.match(html, /<option value="dept:Technology" selected>/);
  assert.equal((await fetch(url + '/profile/3')).status, 200);
  team.people[0].departments = ['Technology', 'Science'];
  html = await (await fetch(url)).text();
  assert.match(html, /<option value="" selected>Choose a department<\/option>/);
  assert.match(html, /<option value="mine">All my departments<\/option>/);
  assert.match(html, /data-name="synthetic &lt;teacher&gt;"[^>]* hidden>/);
  html = await (await fetch(url + '?department=mine')).text();
  assert.match(html, /<option value="mine" selected>/);
  assert.match(html, />3 team members<\/p>/);
  assert.match(html, /data-name="admin person"[^>]* hidden>/);
  html = await (await fetch(url + '?department=all')).text();
  assert.match(html, />4 team members<\/p>/);
  html = await (await fetch(url + '?department=dept%3AScience')).text();
  assert.match(html, /<option value="dept:Science" selected>/);
  assert.match(html, />3 team members<\/p>/);
  team.people[0].own = false; team.myId = null;
  html = await (await fetch(url)).text();
  assert.match(html, /Your department could not be verified/);
  assert.match(html, /<option value="" selected>/);
  failed = true;
  assert.equal((await fetch(url)).status, 503);
  assert.equal((await fetch(url + '/profile/1')).status, 503);
  failed = false; team.access = { all: true, departments: 'invalid' };
  assert.equal((await fetch(url)).status, 503, 'malformed authority must fail closed');
  user = null;
  assert.equal((await fetch(url)).status, 401);
});
