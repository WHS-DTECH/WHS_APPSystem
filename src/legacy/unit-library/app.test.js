const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createModuleRouter } = require('./app');
const { renderShell } = require('./shell');

test('embedded spreadsheet callback returns to the Library, not the Core homepage', async t => {
  const app = express();
  app.use((req, res, next) => {
    req.user = { id: 'admin', roles: ['ADMIN'] };
    req.session = { save: callback => callback() };
    next();
  });
  app.use('/whs-unit-library', createModuleRouter({ automaticSpreadsheet: { finish: async () => {} } }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/whs-unit-library/api/unit-index/automatic/callback`,
    { redirect: 'manual' });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), '/whs-unit-library/#unit-library');
});

test('homepage links Relief Plan to Core for standalone and embedded hosting', () => {
  for (const coreUrl of ['', 'https://core.example.test']) {
    const html = renderShell({ baseUrl: '/library/', coreUrl, standalone: Boolean(coreUrl) });
    assert.ok(html.includes('<h1>WHS Unit Library</h1>'));
    assert.ok(html.includes('<a class="whs-library-button" href="' + coreUrl + '/ReleverPlan/">Relief Plan</a>'));
    assert.ok(!html.includes('/ADMIN/'));
    assert.ok(html.includes('Learning Sites Sync'));
    assert.ok(html.includes('id="library-sync"'));
    assert.match(html, /role="tablist" aria-label="Unit Library pages"/);
    assert.match(html, /id="library-tab-profile" role="tab" data-library-tab aria-controls="library-panel-profile" aria-selected="false" tabindex="-1"/);
    assert.match(html, /id="library-panel-profile" role="tabpanel" aria-labelledby="library-tab-profile" tabindex="0" hidden/);
    assert.match(html, /id="library-tab-outline" role="tab" data-library-tab aria-controls="library-panel-outline" aria-selected="true"/);
    assert.match(html, /id="library-panel-outline" role="tabpanel" aria-labelledby="library-tab-outline" tabindex="0">/);
    assert.match(html, /id="library-tab-themes" role="tab" data-library-tab aria-controls="library-panel-themes"/);
    assert.match(html, /id="library-panel-themes" role="tabpanel" aria-labelledby="library-tab-themes" tabindex="0" hidden/);
    assert.match(html, /id="library-tab-lessons" role="tab" data-library-tab aria-controls="library-panel-lessons"/);
    assert.match(html, /id="library-panel-lessons" role="tabpanel" aria-labelledby="library-tab-lessons" tabindex="0" hidden/);
    assert.match(html, /lesson-activities\.js\?v=[^"]+/);
    assert.match(html, /Junior \(Years 7–8\)[\s\S]*Year 7[\s\S]*Year 8[\s\S]*Middle \(Years 9–10\)[\s\S]*Year 9[\s\S]*Year 10[\s\S]*Senior \(Years 11–13\)[\s\S]*Year 11[\s\S]*Year 12[\s\S]*Year 13/);
    assert.ok(html.indexOf('id="library-year-group"') < html.indexOf('id="library-subject"'));
    assert.ok(html.indexOf('id="library-filters"') < html.indexOf('role="tablist"'));
    assert.ok(html.indexOf('id="library-sync"') < html.indexOf('</section>\n</main>'));
    assert.doesNotMatch(html, /Due Dates and Assessments \/ Tasks|Major Exam Dates/);
    assert.doesNotMatch(html, /Goal Grade|Final Grade/);
    assert.match(html, />Course Overview<\/button>/);
    assert.match(html, /<dt>Time Allocation<\/dt><dd id="outline-allocation">Not confirmed<\/dd>/);
    assert.match(html, /<dt>Instructor<\/dt><dd id="outline-instructor">Not confirmed<\/dd>/);
    assert.match(html, /<dt>Room<\/dt><dd id="outline-room">Not confirmed<\/dd>/);
    assert.match(html, /<h4>Weekly Periods<\/h4><div id="outline-periods">/);
    const [left, right] = html.split('<section class="course-outline-section"><h4>Weekly Periods</h4>');
    assert.match(left, /<\/section>\s*<\/div>\s*<div>\s*$/);
    for (const heading of ['Credit Points &amp; Grade Breakdown', 'Major Due Dates']) {
      assert.ok(left.includes('<h4>' + heading + '</h4>'));
      assert.ok(!right.includes('<h4>' + heading + '</h4>'));
    }
    assert.doesNotMatch(html, /<dt>Time<\/dt>/);
    assert.ok(html.includes('/library/framework/library-tabs.js'));
  }
});

test('module denies anonymous/student access and accepts a supplied teacher identity', async () => {
  let user;
  const app = express();
  app.use((req, res, next) => { req.user = user; next(); });
  app.use('/module/', createModuleRouter());
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}/module/`;
  try {
    assert.equal((await fetch(url)).status, 401);
    user = { roles: ['Student'] };
    assert.equal((await fetch(url)).status, 403);
    user = { roles: ['Teacher'] };
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/html/);
    const html = await response.text();
    assert.match(html, /framework\/whs-logo.png/);
    assert.match(html, /Last Updated:/);
    assert.ok(!html.includes('name="whs-global-control"'));
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test('course evidence proxy requires staff sign-in and forwards only the selection', async t => {
  let user;
  const calls = [];
  const app = express();
  app.use((req, res, next) => { req.user = user; next(); });
  app.use('/library', createModuleRouter({ courseEvidenceRequest: async (req, body) => {
    calls.push(body);
    return { status: 403, json: async () => ({ error: 'Source access required.' }) };
  } }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/library/api/course-evidence`;
  const selection = { year: 2026, area: 'technology', course: '11DTECH', classCode: '11DTECH',
    terms: [1], band: 'senior' };
  const request = () => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...selection, student: 'ignored' }) });
  assert.equal((await request()).status, 401);
  user = { roles: ['Student'] };
  assert.equal((await request()).status, 403);
  assert.equal(calls.length, 0);
  user = { roles: ['Teacher'] };
  const response = await request();
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, 'Source access required.');
  assert.deepEqual(calls, [selection]);
});

test('Learning Area Profile proxy validates year and forwards only staff-authenticated year requests', async t => {
  let user, fail = false;
  const calls = [];
  const app = express();
  app.use((req, res, next) => { req.user = user; next(); });
  app.use('/library', createModuleRouter({ profileRequest: async (req, body) => {
    calls.push(body);
    return { status: fail ? 502 : 200, json: async () => fail ? { error: 'Shared directory unavailable.' } : { year: body.year, departments: [] } };
  } }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/library/api/learning-areas`;
  assert.equal((await fetch(url + '?year=2026')).status, 401);
  user = { roles: ['Student'] };
  assert.equal((await fetch(url + '?year=2026')).status, 403);
  assert.equal(calls.length, 0);
  user = { roles: ['Teacher'] };
  assert.equal((await fetch(url + '?year=bad')).status, 400);
  assert.equal((await fetch(url + '?year=1999')).status, 400);
  const result = await fetch(url + '?year=2026&studentId=ignored&action=profile');
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.deepEqual(calls, [{ year: 2026 }]);
  fail = true;
  const failed = await fetch(url + '?year=2026');
  assert.equal(failed.status, 502);
  assert.match((await failed.json()).error, /directory unavailable/);
});

test('year-group proxy forwards only the selected year and the aggregate request', async t => {
  const calls = [];
  const app = express();
  app.use((req, res, next) => { req.user = { roles: ['Teacher'] }; next(); });
  app.use('/library', createModuleRouter({ profileRequest: async (req, body) => {
    calls.push(body);
    return { status: 200, json: async () => ({ year: body.year, timetableTerm: null, departments: [] }) };
  } }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/library/api/year-groups`;
  assert.equal((await fetch(url + '?year=bad')).status, 400);
  const response = await fetch(url + '?year=2026&studentId=ignored');
  assert.equal(response.status, 200);
  assert.deepEqual(calls, [{ year: 2026, includeYearGroups: true }]);
});

test('Learning Sites Sync saves source data, previews merges and verifies My Standards selections', async t => {
  const calls = [];
  const sources = new Map();
  const key = (code, type) => code + ':' + type;
  const app = express();
  app.use((req, res, next) => {
    req.user = { id: '550e8400-e29b-41d4-a716-446655440000', roles: ['ADMIN'] };
    next();
  });
  app.use('/library', createModuleRouter({
    profileRequest: async (req, body) => {
      calls.push(['profile', body]);
      return { status: 200, ok: true, json: async () => ({
        departments: [{ classes: [{ learningSiteCodes: ['JDTECH', '11DTECH'] }] }],
        learningSites: [{ code: 'JDTECH', status: 'loaded' }, { code: '11DTECH', status: 'loaded' }]
      }) };
    },
    syncRequest: async (req, body) => {
      calls.push(['sync', body]);
      if (body.action === 'access') return { ok: true, json: async () => ({ canSync: true }) };
      if (body.action === 'standards') return { ok: true, json: async () => ({
        standards: [{ number: '91906', title: 'Programming' }]
      }) };
      return { ok: true, json: async () => ({ courses: [{
        courseCode: 'JDTECH', current: [], incoming: body.entries[0].assessments,
        added: body.entries[0].assessments, unchanged: 0
      }] }) };
    },
    sourceStore: {
      get: async (code, type) => ({ items: sources.get(key(code, type)) || [], updatedAt: null }),
      save: async ({ courseCode, type, items }) => {
        sources.set(key(courseCode, type), items);
        return { courseCode, type, items };
      }
    }
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/library/api/sync`;
  const json = (method, body) => ({
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });

  assert.deepEqual(await (await fetch(base + '/access')).json(), { canSync: true });
  const junior = await fetch(base + '/source', json('PUT', {
    courseCode: 'JDTECH', type: 'junior-units', year: 2026, items: ['Digital skills']
  }));
  assert.equal(junior.status, 200);
  assert.deepEqual(await (await fetch(base + '/preview', json('POST', {
    courseCode: 'JDTECH', type: 'junior-units', year: 2026
  }))).json(), { courses: [{
    courseCode: 'JDTECH', current: [], incoming: ['Digital skills'], added: ['Digital skills'], unchanged: 0
  }] });
  const applied = await fetch(base + '/apply', json('POST', {
    courseCode: 'JDTECH', type: 'junior-units', year: 2026, confirm: true
  }));
  assert.equal(applied.status, 200);
  assert.deepEqual(calls.find(([kind, body]) => kind === 'sync' && body.action === 'apply')[1].entries, [{
    courseCode: 'JDTECH', assessments: ['Digital skills']
  }]);

  const senior = await fetch(base + '/source', json('PUT', {
    courseCode: '11DTECH', type: 'senior-standards', year: 2026,
    items: [{ number: '91906', title: 'Programming' }]
  }));
  assert.equal(senior.status, 200);
  const forged = await fetch(base + '/source', json('PUT', {
    courseCode: '11DTECH', type: 'senior-standards', year: 2026,
    items: [{ number: '91907', title: 'Not selected in My Standards' }]
  }));
  assert.equal(forged.status, 400);
  assert.ok(calls.some(([kind, body]) => kind === 'sync' && body.action === 'standards' && body.year === 2026));
  assert.ok(calls.filter(([kind]) => kind === 'profile').every(([, body]) => body.year === 2026));
});
