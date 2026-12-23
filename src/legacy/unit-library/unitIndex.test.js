'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const fs = require('node:fs');
const vm = require('node:vm');
const { validateRows, compare, createUnitIndexStore } = require('./unitIndex');
const { createModuleRouter } = require('./app');

const unit = (id, name = 'Binary & Data') => ({ id, years: '7–8', unit: name, pathway: 'Digital Systems', subtopic: '' });

test('sheet rows require stable unique IDs and complete values', () => {
  assert.deepEqual(validateRows([unit(' j01 ')]), [unit('J01')]);
  assert.throws(() => validateRows([]), /between 1 and 1000/);
  assert.throws(() => validateRows([unit('J01'), unit('j01')]), /unique/);
  assert.throws(() => validateRows([{ ...unit('J02'), pathway: '' }]), /Every topic needs/);
  assert.throws(() => validateRows([{ ...unit('J02'), subtopic: null }]), /Sub-topic/);
  assert.throws(() => validateRows([unit('bad/id')]), /unique/);
});

test('preview distinguishes new, changed, returning and missing units', () => {
  const old = [{ ...unit('J01'), missing: false }, { ...unit('J02', 'Old'), missing: false },
    { ...unit('J03'), missing: true }, { ...unit('J04'), missing: false },
    { ...unit('J06', 'Previously removed'), missing: true, removalConfirmed: true },
    { ...unit('J07', 'Still under review'), missing: true }];
  const result = compare(old, [unit('J01'), unit('J02', 'New'), unit('J03'), unit('J05')]);
  assert.deepEqual(result.added.map(item => item.id), ['J05']);
  assert.deepEqual(result.changed.map(item => item.after.id), ['J02', 'J03']);
  assert.equal(result.unchanged, 1);
  assert.deepEqual(result.missing.map(item => item.id), ['J04', 'J07']);
});

function fakePool() {
  let state = { revision: 0, synced_at: null }, records = new Map(), overviews = new Map(), details = new Map(), snapshot, connectionId;
  let themes = { guides: null, syncedAt: null, lastError: null };
  let activities = { activities: null, syncedAt: null, lastError: null };
  let topicPlans = null;
  const client = {
    async query(sql, params = []) {
      if (sql === 'BEGIN') snapshot = { state: { ...state }, records: new Map([...records].map(([key, value]) => [key, { ...value }])), overviews: new Map(overviews), details: new Map(details), topicPlans };
      else if (sql === 'ROLLBACK') { state = snapshot.state; records = snapshot.records; overviews = snapshot.overviews; details = snapshot.details; topicPlans = snapshot.topicPlans; }
      else if (sql === 'COMMIT') snapshot = null;
      else if (sql.startsWith('SELECT revision, synced_at')) return { rows: [{ ...state }] };
      else if (sql.startsWith('SELECT revision FROM')) return { rows: [{ revision: state.revision }] };
      else if (sql.startsWith('SELECT source_id AS id, details')) return { rows: [...details.values()] };
      else if (sql.startsWith('SELECT source_id')) return { rows: [...records.values()].map(item => ({ ...item })) };
      else if (sql.startsWith('SELECT name, headings')) return { rows: [...overviews.values()] };
      else if (sql.startsWith('SELECT guides, synced_at')) return { rows: [{ ...themes }] };
      else if (sql.startsWith('SELECT activities, synced_at')) return { rows: [{ ...activities }] };
      else if (sql.startsWith('SELECT topics, synced_at')) return { rows: [{ topics: topicPlans }] };
      else if (sql.startsWith('SELECT last_attempt')) return { rows: [] };
      else if (sql.startsWith('SELECT connection_id')) return { rows: connectionId ? [{ connection_id: connectionId }] : [] };
      else if (sql.startsWith('UPDATE library_spreadsheet_connection')) return { rows: [] };
      else if (sql.startsWith('UPDATE library_theme_guides')) {
        if (params[1] !== connectionId) return { rows: [], rowCount: 0 };
        if (sql.includes('guides =')) themes = { guides: JSON.parse(params[0]), syncedAt: '2026-12-19T00:00:00Z', lastError: null };
        else themes.lastError = params[0];
        return { rows: [], rowCount: 1 };
      }
      else if (sql.startsWith('UPDATE library_lesson_activities')) {
        if (params[1] !== connectionId) return { rows: [], rowCount: 0 };
        if (sql.includes('activities =')) activities = { activities: JSON.parse(params[0]), syncedAt: '2026-12-24T00:00:00Z', lastError: null };
        else activities.lastError = params[0];
        return { rows: [], rowCount: 1 };
      }
      else if (sql.startsWith('UPDATE library_topic_unit_plans')) {
        topicPlans = JSON.parse(params[0]);
        return { rows: [], rowCount: 1 };
      }
      else if (sql.startsWith('UPDATE library_unit_index SET missing')) for (const item of records.values()) item.missing = true;
      else if (sql.startsWith('INSERT INTO library_unit_index ')) {
        const [id, years, name, pathway, subtopic] = params;
        records.set(id, { id, years, unit: name, pathway, subtopic, missing: false });
      } else if (sql.startsWith('INSERT INTO library_pathway_overviews ')) {
        const [name, headings, rows] = params;
        overviews.set(name, { name, headings: JSON.parse(headings), rows: JSON.parse(rows), syncedAt: '2026-12-17T00:00:00Z' });
      } else if (sql.startsWith('INSERT INTO library_unit_details ')) {
        const [id, value] = params;
        details.set(id, { id, details: JSON.parse(value), syncedAt: '2026-12-17T00:00:00Z' });
      } else if (sql.startsWith('UPDATE library_unit_index_state')) {
        state.revision++;
        state.synced_at = '2026-12-17T00:00:00Z';
      } else throw new Error('Unexpected query: ' + sql);
      return { rows: [] };
    },
    release() {}
  };
  return { query: client.query, connect: async () => client, setConnection: id => { connectionId = id; },
    confirmRemoval: id => { records.get(id).removalConfirmed = true; } };
}

test('Theme Guide sync retains the last snapshot on errors and rejects replaced connections', async () => {
  await assert.rejects(createUnitIndexStore({ query: async () => ({ rows: [] }) }).readThemeGuides(), /not initialized/);
  const pool = fakePool();
  const store = createUnitIndexStore(pool);
  pool.setConnection('first');
  await store.saveThemeGuides([{ id: 'TH-BOARD' }], 'first');
  await store.failThemeGuides('first');
  const failed = await store.readThemeGuides();
  assert.equal(failed.guides[0].id, 'TH-BOARD');
  assert.match(failed.lastError, /sync failed/);
  pool.setConnection('second');
  await assert.rejects(store.saveThemeGuides([], 'first'), /connection changed/);
  await store.failThemeGuides('first');
  assert.deepEqual(await store.readThemeGuides(), failed);
});

test('Lesson Activity sync retains its last snapshot on errors and rejects replaced connections', async () => {
  const pool = fakePool(), store = createUnitIndexStore(pool);
  pool.setConnection('first');
  await store.saveLessonActivities([{ id: 'LA001' }], 'first');
  await store.failLessonActivities('first');
  const failed = await store.readLessonActivities();
  assert.equal(failed.activities[0].id, 'LA001');
  assert.match(failed.lastError, /sync failed/);
  pool.setConnection('second');
  await assert.rejects(store.saveLessonActivities([], 'first'), /connection changed/);
  await store.failLessonActivities('first');
  assert.deepEqual(await store.readLessonActivities(), failed);
});

test('applying preserves missing units and rejects stale previews without modifying records', async () => {
  const pool = fakePool();
  const store = createUnitIndexStore(pool);
  const actor = '00000000-0000-4000-8000-000000000001';
  await store.apply([unit('J01'), unit('J02')], 0, actor);
  const preview = await store.preview([unit('J01', 'Updated')]);
  assert.equal(preview.revision, 1);
  assert.equal(preview.missing[0].id, 'J02');
  const saved = await store.apply([unit('J01', 'Updated')], 1, actor);
  assert.equal(saved.revision, 2);
  assert.equal(saved.items.find(item => item.id === 'J02').missing, true);
  assert.equal((await store.preview([unit('J01', 'Updated')])).missing[0].id, 'J02');
  pool.confirmRemoval('J02');
  assert.deepEqual((await store.preview([unit('J01', 'Updated')])).missing, []);
  await assert.rejects(store.apply([unit('J03')], 1, actor), /changed since this preview/);
  const after = await store.read();
  assert.equal(after.revision, 2);
  assert.deepEqual(after.items.map(item => item.id), ['J01', 'J02']);
  const restored = await store.apply([unit('J01'), unit('J02')], 2, actor);
  assert.equal(restored.items.find(item => item.id === 'J02').missing, false);
  assert.notEqual(restored.items.find(item => item.id === 'J02').removalConfirmed, true);
});

test('manual index sync persists sub-topic changes with the corresponding stable ID', async () => {
  const store = createUnitIndexStore(fakePool());
  const row = { ...unit('J02', 'Programming'), subtopic: 'Binary & Data' };
  await store.apply([row], 0, 'owner');
  const changed = { ...row, subtopic: 'Block Coding' };
  const preview = await store.preview([changed]);
  assert.equal(preview.changed[0].after.subtopic, 'Block Coding');
  const result = await store.apply([changed], preview.revision, 'owner');
  assert.equal(result.items[0].subtopic, 'Block Coding');
});

test('pathway sync requires complete sheets, retains snapshots and rejects stale previews', async () => {
  const store = createUnitIndexStore(fakePool());
  const actor = '00000000-0000-4000-8000-000000000001';
  const rows = [{ ...unit('J01'), pathway: 'Digital Systems; DMI' }];
  const digital = { name: 'Digital Systems', headings: ['Content', 'Year 7'], rows: [['Knowledge', 'Original']] };
  const dmi = { name: 'Design, Make, and Innovate', headings: ['Content', 'Year 7'], rows: [['Scope', 'Summary only']] };
  await assert.rejects(store.preview(rows, [digital]), /Every pathway sheet/);
  await assert.rejects(store.apply(rows, 0, actor, [digital, { ...dmi, rows: [] }]), /missing, empty or invalid/);
  const preview = await store.preview(rows, [digital, dmi]);
  assert.deepEqual(preview.changedOverviews, ['Digital Systems', 'Design, Make, and Innovate']);
  await store.apply(rows, preview.revision, actor, [digital, dmi]);
  const changed = { ...digital, rows: [['Knowledge', 'Updated']] };
  const next = await store.preview(rows, [changed, dmi]);
  assert.deepEqual(next.changedOverviews, ['Digital Systems']);
  await store.apply([unit('J02')], 1, actor);
  await assert.rejects(store.apply(rows, next.revision, actor, [changed, dmi]), /changed since this preview/);
  const saved = await store.read();
  assert.equal(saved.overviews.find(item => item.name === 'Digital Systems').rows[0][1], 'Original');
  assert.ok(saved.overviews.some(item => item.name === dmi.name));
});

test('automatic sync preserves preview revision for unchanged data and rejects a replaced connection', async () => {
  const pool = fakePool();
  pool.setConnection('first');
  const store = createUnitIndexStore(pool);
  const rows = [unit('J01')];
  const overview = [{ name: 'Digital Systems', headings: ['Content', 'Year 7'], rows: [['Knowledge', 'Original']] }];
  const details = [{ id: 'J01', gaps: [{ status: 'Open' }] }];
  const plans = [{ topic: 'Binary & Data', plans: [{ id: 'UP-1' }] }];
  await store.apply(rows, 0, 'owner', overview, details, 'first', plans);
  assert.deepEqual((await store.read()).topicUnitPlans, plans);
  assert.equal((await store.apply(rows, 1, 'owner', overview, details, 'first', plans)).revision, 1);
  const updated = [{ id: 'J01', gaps: [{ status: 'Completed' }] }];
  const updatedPlans = [{ topic: 'Binary & Data', plans: [{ id: 'UP-2' }] }];
  assert.equal((await store.apply(rows, 1, 'owner', overview, updated, 'first', updatedPlans)).revision, 2);
  pool.setConnection('replacement');
  await assert.rejects(store.apply(rows, 2, 'owner', overview, details, 'first', plans), /connection changed/);
  assert.equal((await store.read()).details[0].details.gaps[0].status, 'Completed');
  assert.deepEqual((await store.read()).topicUnitPlans, updatedPlans);
});

test('only Global administrators can preview and apply spreadsheet sync', async t => {
  let user = { id: '00000000-0000-4000-8000-000000000001', roles: ['Teacher'] };
  const store = createUnitIndexStore(fakePool());
  const app = express();
  app.use((req, res, next) => { req.user = user; next(); });
  app.use(createModuleRouter({ unitIndexStore: store, googleClientId: 'client-id' }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/api/unit-index`;
  const post = (action, body) => fetch(url + '/' + action, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  let read = await (await fetch(url)).json();
  assert.equal(read.googleClientId, null);
  assert.equal((await post('preview', { rows: [unit('J01')] })).status, 403);
  assert.equal((await post('apply', { rows: [unit('J01')], revision: 0 })).status, 403);
  assert.equal((await fetch(url + '/automatic/connect')).status, 403);
  assert.equal((await fetch(url + '/automatic/callback')).status, 403);
  assert.equal((await post('automatic/disconnect', {})).status, 403);
  assert.equal((await fetch(url.replace('unit-index', 'theme-guides'))).status, 200);
  assert.equal((await fetch(url.replace('unit-index', 'lesson-activities'))).status, 200);
  assert.deepEqual(read.overviews, []);
  user = { ...user, roles: ['ADMIN'] };
  read = await (await fetch(url)).json();
  assert.equal(read.googleClientId, 'client-id');
  const preview = await (await post('preview', { rows: [unit('J01')] })).json();
  assert.equal(preview.added.length, 1);
  const overview = { name: 'Digital Systems', headings: ['Content', 'Year 7'], rows: [['Knowledge', 'Example']] };
  assert.equal((await post('apply', { rows: [unit('J01')], overviews: [overview], revision: preview.revision })).status, 200);
  assert.equal((await post('apply', { rows: [unit('J01')], revision: preview.revision })).status, 409);
  assert.equal((await post('preview', { rows: [] })).status, 400);
  user = { ...user, roles: ['Teacher'] };
  read = await (await fetch(url)).json();
  assert.equal(read.overviews[0].rows[0][1], 'Example');
  user = { ...user, roles: ['Student'] };
  assert.equal((await fetch(url)).status, 403);
  assert.equal((await fetch(url.replace('unit-index', 'theme-guides'))).status, 403);
  assert.equal((await fetch(url.replace('unit-index', 'lesson-activities'))).status, 403);
});

test('topic spreadsheet plans drive links and unmatched year information stays on the sub-topic', async () => {
  class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.value = ''; this.listeners = {}; this.text = ''; }
    set textContent(value) { this.text = value; this.children = []; }
    get textContent() { return this.text + this.children.map(child => child.textContent).join(''); }
    get firstChild() { return this.children[0]; }
    setAttribute(name, value) { this[name] = value; }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.text = ''; this.children = nodes; }
    addEventListener(name, callback) { this.listeners[name] = callback; }
  }
  const names = ['rows', 'status', 'admin', 'sync', 'sync-status', 'automatic-status', 'automatic-connect', 'automatic-disconnect', 'preview', 'apply', 'search', 'years', 'pathway', 'list', 'overview', 'overview-title', 'overview-status', 'overview-units', 'overview-content', 'topic', 'topic-back', 'topic-kind', 'topic-parent', 'topic-title', 'topic-content', 'unit', 'unit-title', 'unit-back', 'unit-content'];
  const nodes = Object.fromEntries(names.map(name => ['unit-index-' + name, new Element(name)]));
  nodes['library-tab-units'] = { click() {} };
  const items = [
    { ...unit('M02', 'Programming'), years: '9–10', pathway: 'Programming & Algorithms', subtopic: 'Python' },
    { ...unit('M12', 'Programming'), years: '9–10', pathway: 'Programming & Algorithms', subtopic: 'JavaScript' },
    { ...unit('M13', 'Programming'), years: '11', pathway: 'Programming & Algorithms' },
    { ...unit('M14', 'Other'), years: '9–10', pathway: 'Programming & Algorithms' }
  ];
  const details = items.map(item => ({ id: item.id, syncedAt: '2026-12-17T00:00:00Z', details: {
    ...item, summary: {}, gaps: [], hub: [], drive: [], audit: [], unitPlans: []
  } }));
  const topicGuide = { url: 'https://docs.google.com/spreadsheets/d/example/edit', status: 'Draft',
    sections: [{ title: 'Topic overview', content: 'Programming principles\nAcross all years' }] };
  details.slice(0, 3).forEach(entry => { entry.details.topicGuide = topicGuide; });
  const subtopicGuide = { url: topicGuide.url, status: 'Draft',
    sections: [{ title: 'Sub-topic overview', content: 'Python concepts across years' }] };
  details[0].details.spreadsheetUnitPlan = { url: topicGuide.url, documentId: 'UP-PYTHON', status: 'Draft',
    sections: [{ title: 'Teaching sequence', content: 'Python stages', guidance: 'Review timing' }] };
  details[1].details.spreadsheetUnitPlan = null;
  const sharedResource = { topic: 'Programming', title: 'Shared slides', url: 'https://example.test/shared' };
  const pythonResource = { topic: 'Programming', subtopic: 'Python', title: 'Python slides',
    url: 'https://example.test/python', description: 'Functions', status: 'Text inspected' };
  details.forEach(entry => {
    entry.details.topicResources = entry.details.unit === 'Programming' ? [sharedResource] : [];
    entry.details.subtopicResources = [];
    entry.details.unassignedResources = [{ topic: 'Unknown', title: 'Unassigned resource', url: 'https://example.test/unknown' }];
  });
  details[0].details.subtopicResources = [pythonResource];
  details[0].details.subtopicGuide = subtopicGuide;
  details[1].details.subtopicGuide = { url: topicGuide.url, status: 'Planned', planned: true };
  details[2].details.subtopicGuide = null;
  details[2].details.topicPlanChecked = true;
  details[2].details.spreadsheetUnitPlan = null;
  const plan = { pathway: 'Programming & Algorithms', topic: 'Programming',
    unit: { title: 'Python', url: 'https://example.test/plan' },
    lesson: { title: '1. Python lesson', url: 'https://example.test/lesson' },
    activity: { title: 'Practice', url: '' }, evidence: '' };
  const unassigned = { ...plan, unit: { title: 'Unassigned plan', url: '' },
    lesson: { title: 'Unassigned lesson', url: '' } };
  const lessons = Array.from({ length: 4 }, (_, i) => ({
    ...plan, lesson: { title: `${i + 1}. Python lesson`, url: `https://example.test/lesson${i + 1}` }
  }));
  details[0].details.unitPlans = [...lessons, unassigned];
  details[1].details.unitPlans = [...lessons, unassigned];
  details[0].details.hub = [
    { type: 'unit', title: 'Python' },
    ...Array.from({ length: 6 }, (_, i) => ({
      type: 'lesson', title: `Future lesson ${i + 1}`, sequence: String(i + 5), status: 'Planning card in source'
    }))
  ];
  details[0].details.gaps = [{ unit: 'Programming', year: '9', status: 'Partial', type: 'Knowledge',
    action: 'Develop Python exercise', resources: 'Existing resource' }];
  details[1].details.gaps = [{ unit: 'Programming', year: '10', status: 'Open', type: 'Practices',
    action: 'Develop JavaScript exercise' }];
  details[3].details.unit = 'Previous name';
  const document = { body: { dataset: { libraryApi: '/api/' } }, getElementById: id => nodes[id],
    createElement: tag => new Element(tag), head: { append() {} } };
  const window = { location: { hash: '' }, addEventListener(name, callback) { this[name] = callback; } };
  const topicUnitPlans = [{ topic: 'Programming', plans: [
    { topic: 'Programming', id: 'UP-PYTHON', title: 'Python', subtopic: 'Python', years: '9–10', ...details[0].details.spreadsheetUnitPlan },
    { topic: 'Programming', id: 'UP-PYTHON-7', title: 'Python', subtopic: 'Python', years: '7–8', ...topicGuide },
    { topic: 'Programming', id: 'UP-PYTHON-11', title: 'Python', subtopic: 'Python', years: '11',
      issue: 'Unit Plan worksheet unavailable.' },
    { topic: 'Programming', id: 'UP-PARENT', title: 'Programming', subtopic: '', years: '12',
      ...topicGuide },
    { topic: 'Programming', id: 'UP-NEW', title: 'Robotics', subtopic: 'Robotics', years: '7–8',
      ...topicGuide }
  ] }, { topic: 'Other', plans: [] }];
  const fetch = async () => ({ ok: true, json: async () => ({ items, details, overviews: [],
    topicUnitPlans, automaticConfigured: true, automatic: { lastSuccess: '2026-12-17T00:00:00Z' } }) });
  vm.runInNewContext(fs.readFileSync(require.resolve('./public/unit-index.js'), 'utf8'), { document, fetch, window, URL, URLSearchParams });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(nodes['unit-index-rows'].textContent, /TopicYear Group Unit Plans/);
  const rows = nodes['unit-index-rows'].children[0].children[1].children[1].children;
  assert.equal(rows[0].children[0].textContent, 'Programming');
  assert.equal(rows[0].children[1].children[0].children[0].href, '#plan=UP-PARENT&topic=Programming');
  assert.equal(rows[1].children[0].textContent, 'Python');
  assert.equal(rows[1].children[0]['aria-label'], 'Sub-topic: Python');
  assert.equal(rows[1].children[1].children[0].children[0].href, '#plan=UP-PYTHON&topic=Programming');
  assert.match(rows[1].children[1].children[0].children[0]['aria-label'], /Python/);
  assert.equal(rows[2].children[0].textContent, 'JavaScript');
  assert.equal(rows[2].children[1].children.length, 0);
  assert.equal(rows[3].children[0].textContent, 'Robotics');
  assert.equal(rows[3].children[1].children[0].children[0].href, '#plan=UP-NEW&topic=Programming');
  assert.equal(rows[4].children[1].children.length, 0);
  assert.doesNotMatch(nodes['unit-index-rows'].textContent, /Stale/);
  assert.match(nodes['unit-index-rows'].textContent, /Resources awaiting topic assignment.*Unassigned resource/);
  nodes['unit-index-search'].value = 'python';
  nodes['unit-index-search'].listeners.input();
  assert.match(nodes['unit-index-rows'].textContent, /Python/);
  assert.doesNotMatch(nodes['unit-index-rows'].textContent, /Sub-topic|See sub-topics/i);
  assert.doesNotMatch(nodes['unit-index-rows'].textContent, /JavaScript/);
  nodes['unit-index-search'].value = 'robotics';
  nodes['unit-index-search'].listeners.input();
  assert.match(nodes['unit-index-rows'].textContent, /Robotics.*7–8/);
  assert.doesNotMatch(nodes['unit-index-rows'].textContent, /Python|JavaScript/);
  nodes['unit-index-search'].value = '';
  nodes['unit-index-search'].listeners.input();
  window.location.hash = '#topic=Programming&pathway=Programming%20%26%20Algorithms';
  window.hashchange();
  const topicRows = nodes['unit-index-topic-content'].children[0].children[2].children[0].children[1].children;
  assert.equal(nodes['unit-index-topic-kind'].textContent, 'Topic');
  assert.equal(nodes['unit-index-topic-parent'].hidden, true);
  assert.deepEqual(topicRows.map(row => row.children[0].textContent), ['Python', 'Not specified', 'Robotics', 'JavaScript']);
  assert.deepEqual(topicRows[0].children.map(cell => cell['data-label']), ['Sub-topic', 'Year group', 'Pathway']);
  const pythonYears = topicRows[0].children[1].children[0].children;
  assert.deepEqual(pythonYears.map(group => group.textContent), ['9–10', '7–8', '11 (Unit Plan unavailable)']);
  assert.equal(pythonYears[0].children[0].href, '#plan=UP-PYTHON&topic=Programming&pathway=Programming%20%26%20Algorithms');
  assert.equal(pythonYears[1].children[0].href, '#plan=UP-PYTHON-7&topic=Programming&pathway=Programming%20%26%20Algorithms');
  assert.equal(topicRows[3].children[1].children.length, 0);
  assert.equal(topicRows[0].children[2].children[0].href, '#pathway=Programming%20%26%20Algorithms');
  const topicContent = nodes['unit-index-topic-content'].textContent;
  assert.match(topicContent, /Python: Unit Plan worksheet unavailable/);
  assert.match(topicContent, /Topic Content Gaps.*Python.*Develop Python exercise.*JavaScript.*Develop JavaScript exercise/);
  assert.match(topicContent, /Topic Overview.*Spreadsheet status: Draft.*Topic overview.*Programming principles\nAcross all years.*Topic Content Gaps/s);
  assert.match(topicContent, /Topic Index gap reference: not provided/);
  assert.match(topicContent, /Topic resources.*Shared slides/);
  assert.doesNotMatch(topicContent, /Python slides/);
  assert.match(topicContent, /Unit plans awaiting assignment.*Unassigned plan/);
  assert.doesNotMatch(topicContent, /1\. Python lesson/);
  window.location.hash = '#topic=Programming&subtopic=JavaScript';
  window.hashchange();
  assert.match(nodes['unit-index-topic-content'].textContent, /Spreadsheet status: Planned.*no worksheet is available yet/);
  assert.match(nodes['unit-index-topic-content'].textContent, /No Unit Plans are recorded.*Topic Content Gaps.*Develop JavaScript exercise.*Additional information — Years 9 & 10/s);
  window.location.hash = topicRows[0].children[0].children[0].href;
  window.hashchange();
  assert.equal(nodes['unit-index-topic-title'].textContent, 'Python');
  assert.equal(nodes['unit-index-topic-kind'].textContent, 'Sub-topic');
  assert.equal(nodes['unit-index-topic-parent'].textContent, 'Part of Programming');
  assert.equal(nodes['unit-index-topic-parent'].hidden, false);
  assert.match(nodes['unit-index-topic-content'].textContent, /Year Group Unit Plans.*9–10.*Sub-topic Overview.*Python concepts across years/);
  assert.match(nodes['unit-index-topic-content'].textContent, /Sub-topic resources.*Python slides.*Functions.*Text inspected/);
  assert.doesNotMatch(nodes['unit-index-topic-content'].textContent, /1\. Python lesson/);
  const subtopicYear = nodes['unit-index-topic-content'].children[0].children[1].children[0].href;
  window.location.hash = subtopicYear;
  window.hashchange();
  assert.equal(nodes['unit-index-unit-back'].textContent, '← Back to Python');
  assert.equal(nodes['unit-index-unit-back'].href, topicRows[0].children[0].children[0].href);
  assert.match(nodes['unit-index-unit-content'].textContent, /1\. Python lesson/);
  assert.match(nodes['unit-index-unit-content'].textContent, /Unit Plan.*Spreadsheet status: Draft.*Teaching sequence.*Python stages.*Guidance: Review timing/);
  assert.match(nodes['unit-index-unit-content'].textContent, /Resources.*Python slides/);
  window.location.hash = '#unit=M02';
  window.hashchange();
  assert.equal(nodes['unit-index-unit-title'].textContent, 'Python - Years 9 & 10');
  const yearContent = nodes['unit-index-unit-content'].children.find(child => child.className === 'topic-unit-library').textContent;
  assert.match(yearContent, /1\. Python lesson.*4\. Python lesson.*Not Live Lessons.*Future lesson 6/);
  assert.equal((yearContent.match(/\d\. Python lesson/g) || []).length, 4);
  assert.equal((yearContent.match(/Future lesson \d/g) || []).length, 6);
  assert.match(nodes['unit-index-unit-content'].textContent, /Unit Index does not specify a year group/);
  assert.doesNotMatch(nodes['unit-index-unit-content'].textContent, /Unassigned plan/);
  details[0].details.unitPlans = [];
  window.hashchange();
  assert.match(nodes['unit-index-unit-content'].textContent, /Unit Plan.*Python stages/);
  assert.doesNotMatch(nodes['unit-index-unit-content'].textContent, /No unit plan can be matched/);
  details[0].details.unitPlans = [...lessons, unassigned];
  window.location.hash = '#plan=UP-PARENT&topic=Programming';
  window.hashchange();
  assert.equal(nodes['unit-index-unit-title'].textContent, 'Programming - Year 12');
  assert.match(nodes['unit-index-unit-content'].textContent, /Programming principles/);
  window.location.hash = '#topic=Programming&subtopic=Robotics';
  window.hashchange();
  assert.match(nodes['unit-index-topic-content'].textContent, /7–8.*No Curriculum Map details/);
  window.location.hash = '#unit=M02';
  items[0].years = '11';
  window.hashchange();
  assert.equal(nodes['unit-index-unit-title'].textContent, 'Python - Year 11');
  items[0].years = '11–13';
  window.hashchange();
  assert.equal(nodes['unit-index-unit-title'].textContent, 'Python - Years 11–13');
  items[0].years = '9–10';
  const duplicate = { ...items[0], id: 'M15', years: '11–13' };
  items.push(duplicate);
  details.push({ id: duplicate.id, syncedAt: '2026-12-17T00:00:00Z', details: {
    ...duplicate, summary: {}, gaps: [], hub: [], drive: [], audit: [], unitPlans: [plan], topicGuide, subtopicGuide,
    topicResources: [sharedResource], subtopicResources: [pythonResource], unassignedResources: []
  } });
  window.hashchange();
  assert.doesNotMatch(nodes['unit-index-unit-content'].textContent, /1\. Python lesson/);
  window.location.hash = '#topic=Programming';
  window.hashchange();
  assert.match(nodes['unit-index-topic-content'].textContent, /Unit plans awaiting assignment.*1\. Python lesson/);
  details[2].details.spreadsheetUnitPlan = { url: topicGuide.url, status: 'Draft',
    sections: [{ title: 'Overview', content: 'Standalone topic plan' }] };
  nodes['unit-index-search'].value = '';
  nodes['unit-index-search'].listeners.input();
  assert.match(nodes['unit-index-rows'].textContent, /Year Group Unit Plans.*12/);
  window.location.hash = '#unit=M13';
  window.hashchange();
  assert.match(nodes['unit-index-unit-content'].textContent, /Unit Plan.*Standalone topic plan/);
  assert.match(nodes['unit-index-unit-content'].textContent, /Topic Content Gaps/);
  details[2].details.spreadsheetUnitPlan = { url: topicGuide.url, error: 'Unable to load the Unit Plan.' };
  nodes['unit-index-search'].listeners.input();
  assert.match(nodes['unit-index-rows'].textContent, /12/);
  window.hashchange();
  assert.match(nodes['unit-index-unit-content'].textContent, /Unable to load the Unit Plan/);
  window.location.hash = '#topic=Programming';
  window.hashchange();
  details[1].details.topicGuide = { url: topicGuide.url, error: 'Unable to load the Topic Guide. Check spreadsheet access and format.' };
  window.hashchange();
  assert.match(nodes['unit-index-topic-content'].textContent, /Topic Overview details do not agree/);
  details.filter(entry => entry.details.unit === 'Programming').forEach(entry => {
    entry.details.topicGuide = details[1].details.topicGuide;
  });
  window.hashchange();
  assert.match(nodes['unit-index-topic-content'].textContent, /Unable to load the Topic Guide/);
  assert.doesNotMatch(nodes['unit-index-topic-content'].textContent, /Programming principles/);
});

test('tab reads only requested columns and previews before applying', async () => {
  class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.value = ''; this.listeners = {}; this.hidden = false; this.disabled = false; this.text = ''; }
    set textContent(value) { this.text = value; this.children = []; }
    get textContent() { return this.text + this.children.map(child => child.textContent).join(''); }
    get firstChild() { return this.children[0]; }
    setAttribute() {}
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.text = ''; this.children = nodes; }
    addEventListener(name, callback) { this.listeners[name] = callback; }
  }
  const names = ['rows', 'status', 'admin', 'sync', 'sync-status', 'automatic-status', 'automatic-connect', 'automatic-disconnect', 'preview', 'apply', 'search', 'years', 'pathway', 'list', 'overview', 'overview-title', 'overview-status', 'overview-units', 'overview-content', 'topic', 'topic-back', 'topic-kind', 'topic-parent', 'topic-title', 'topic-content', 'unit', 'unit-title', 'unit-back', 'unit-content'];
  const nodes = Object.fromEntries(names.map(name => ['unit-index-' + name, new Element(name)]));
  nodes['library-tab-units'] = { click() {} };
  const calls = [], store = createUnitIndexStore(fakePool());
  let tokenOptions, script, failPathwayRead = false;
  const record = { id: 'J01', summary: { gapReference: '2', role: 'Core' },
    gaps: [{ unit: 'Binary', year: '8', type: 'Practice', status: 'Open', statement: 'Teach data',
      action: 'Create activity', resources: 'Piano; Encoding', source: 'Curriculum PDF', page: '17' },
    { unit: 'Encoding', year: '7', type: 'Knowledge', status: 'Completed', action: 'Reviewed' }],
    hub: [{ title: 'Lesson', url: 'https://example.test/lesson', type: 'lesson' },
      { title: 'Unsafe', url: 'javascript:alert(1)' }], drive: [], audit: [] };
  const unitPlans = [
    { pathway: 'Digital Systems', topic: 'Shared unit', unit: { title: 'Example unit', url: 'https://example.test/unit' },
      lesson: { title: 'Binary Piano', url: 'https://example.test/lesson' },
      activity: { title: 'Build piano', url: '' }, evidence: 'Activity URL pending.' },
    { pathway: 'Digital Systems', topic: 'Shared unit', unit: { title: 'Example unit', url: 'https://example.test/unit' },
      lesson: { title: 'Binary Piano', url: 'https://example.test/lesson' },
      activity: { title: 'Play piano', url: 'https://example.test/activity' }, evidence: 'Earlier audit.' },
    { pathway: 'Digital Systems', topic: 'Shared unit', unit: { title: 'Example unit', url: 'https://example.test/unit' },
      lesson: { title: '6. Parity Game', url: '' }, activity: { title: 'Game', url: '' }, evidence: '' }
  ];
  const unitHub = [...record.hub,
    { type: 'unit', title: 'Example unit', status: 'Linked page' },
    { type: 'lesson', title: 'Binary Piano', sequence: '1', status: 'Planning card in source' },
    { type: 'lesson', title: 'Parity Game', sequence: '6', status: 'Catalogue card only' },
    { type: 'lesson', title: 'ASCII', sequence: '7', status: 'Planning card in source', notes: 'Build activity.' },
    { type: 'lesson', title: 'Text Compression', sequence: '5', status: 'Catalogue card only' },
    { type: 'lesson', title: 'Unclear', sequence: '8', status: 'Linked page' }];
  const document = {
    body: { dataset: { libraryApi: '/api/' } },
    getElementById: id => nodes[id],
    createElement: tag => new Element(tag),
    head: { append: value => { script = value; } }
  };
  const fetch = async (url, options = {}) => {
    calls.push({ url, options });
    if (url === '/api/unit-index') return { ok: true, json: async () => ({
      ...(await store.read()), isAdmin: true, googleClientId: 'client',
      automaticConfigured: true, automatic: { lastSuccess: '2026-12-17T00:00:00Z' },
      topicUnitPlans: [{ topic: 'Shared unit', plans: [{ id: 'UP-SHARED', topic: 'Shared unit', subtopic: '',
        title: 'Shared unit', years: '7–10', url: 'https://example.test/sheet',
        status: 'Draft', sections: [{ title: 'Overview', content: 'Shared content' }] }] },
      ...['Middle unit', 'Senior unit', 'Year 12 unit', 'Unclear years'].map(topic => ({ topic, plans: [] }))],
      details: [{ id: 'J01', details: { ...record, ...unit('J01', 'Junior unit') }, syncedAt: '2026-12-17T00:00:00Z' },
        { id: 'J02', details: { ...record, ...unit('J02', 'Shared unit'), years: '7–10', pathway: 'Digital Systems; DMI', hub: unitHub, unitPlans }, syncedAt: '2026-12-17T00:00:00Z' },
        { id: 'M02', details: { ...record, ...unit('M02', 'Shared unit'), years: '9–10', hub: unitHub, unitPlans }, syncedAt: '2026-12-17T00:00:00Z' }],
      items: [
        { ...unit('J01', 'Junior unit'), years: '7–8', missing: true },
        { ...unit('J02', 'Shared unit'), years: '7–10', pathway: 'Digital Systems; DMI' },
        { ...unit('M02', 'Shared unit'), years: '9–10', pathway: 'Digital Systems', missing: true },
        { ...unit('M01', 'Middle unit'), years: '9–10' },
        { ...unit('S01', 'Senior unit'), years: '11-13' },
        { ...unit('S02', 'Year 12 unit'), years: 'Year 12' },
        { ...unit('X01', 'Unclear years'), years: 'Unknown' },
        { ...unit('X02', 'Archived unit'), years: '6', pathway: 'Archived pathway', missing: true, removalConfirmed: true }
      ]
    }) };
    if (url.startsWith('https://sheets.googleapis.com/') && !url.includes('Topic+Index') && failPathwayRead) {
      return { ok: false, status: 400 };
    }
    if (url.startsWith('https://sheets.googleapis.com/')) return { ok: true, json: async () => ({ valueRanges:
      url.includes('Topic+Index') ? [
        { values: [['Topic ID', 'Years', 'Topics', 'Sub-topic', 'Role in 2027', 'Pathway'],
          ['J02', '7–8', 'Programming', 'Binary & Data', 'Core', 'Digital Systems; DMI']] }
      ] : [
        { values: [['Content', 'Year 7', 'Source'], ['Knowledge', 'An example', 'Source document']] },
        { values: [['Content', 'Year 7'], ['Scope', 'Summary only']] }
      ]
    }) };
    const body = JSON.parse(options.body);
    if (url.endsWith('/preview')) return { ok: true, json: async () => store.preview(body.rows, body.overviews) };
    if (url.endsWith('/apply')) return { ok: true, json: async () => store.apply(body.rows, body.revision, '00000000-0000-4000-8000-000000000001', body.overviews) };
    throw new Error('Unexpected request: ' + url);
  };
  const google = { accounts: { oauth2: { initTokenClient: options => {
    tokenOptions = options;
    return { requestAccessToken: () => options.callback({ access_token: 'fixture-token' }) };
  } } } };
  const window = { location: { hash: '' }, addEventListener(name, callback) { this[name] = callback; } };
  vm.runInNewContext(fs.readFileSync(require.resolve('./public/unit-index.js'), 'utf8'), { document, fetch, google, window, URL, URLSearchParams });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(nodes['unit-index-years'].children.slice(0, 11).map(option => option.textContent), [
    'All years', 'Junior School', 'Year 7', 'Year 8', 'Middle School', 'Year 9',
    'Year 10', 'Senior School', 'Year 11', 'Year 12', 'Year 13'
  ]);
  assert.deepEqual(nodes['unit-index-pathway'].children.map(option => option.textContent), [
    'All pathways', 'Design, Make, and Innovate', 'Digital Systems'
  ]);
  const grouped = () => nodes['unit-index-rows'].children;
  assert.equal(grouped().length, 2);
  assert.equal(grouped()[0].children[1].children[0].children[0].children[0].textContent, 'Topic');
  assert.match(grouped()[0].textContent, /Design, Make, and Innovate.*Shared unit/);
  assert.match(grouped()[1].textContent, /Digital Systems.*Shared unit/);
  assert.doesNotMatch(grouped()[1].textContent, /Junior unit/);
  assert.doesNotMatch(nodes['unit-index-pathway'].textContent, /Archived pathway/);
  assert.doesNotMatch(nodes['unit-index-years'].textContent, /6/);
  for (const [index, group] of grouped().entries()) {
    const rows = group.children[1].children[1].children;
    const shared = rows.filter(row => row.children[0].textContent === 'Shared unit');
    assert.equal(shared.length, 1);
    assert.equal(shared[0].children[0].children[0].href, '#topic=Shared%20unit');
    const years = shared[0].children[1].children;
    assert.deepEqual(years.map(year => year.children[0].textContent), ['7–10']);
    assert.deepEqual(years.map(year => year.children[0].href), ['#plan=UP-SHARED&topic=Shared%20unit']);
  }
  nodes['unit-index-pathway'].value = 'Design, Make, and Innovate';
  nodes['unit-index-pathway'].listeners.input();
  assert.equal(grouped().length, 1);
  assert.match(grouped()[0].textContent, /Shared unit/);
  assert.doesNotMatch(grouped()[0].textContent, /Junior unit/);
  nodes['unit-index-pathway'].value = '';
  nodes['unit-index-pathway'].listeners.input();
  const filterYears = value => {
    nodes['unit-index-years'].value = value;
    nodes['unit-index-years'].listeners.input();
    return nodes['unit-index-rows'].textContent;
  };
  for (const value of ['junior', '7', '8']) {
    const text = filterYears(value);
    assert.doesNotMatch(text, /Junior unit/);
    assert.match(text, /Shared unit/);
    assert.doesNotMatch(text, /Middle unit|Senior unit|Unclear years/);
  }
  for (const value of ['middle', '9', '10']) {
    const text = filterYears(value);
    assert.match(text, /Middle unit/);
    assert.match(text, /Shared unit/);
    assert.doesNotMatch(text, /Junior unit|Senior unit|Unclear years/);
  }
  for (const value of ['senior', '11', '12', '13']) {
    const text = filterYears(value);
    assert.match(text, /Senior unit/);
    assert.equal(text.includes('Year 12 unit'), value === 'senior' || value === '12');
    assert.doesNotMatch(text, /Junior unit|Middle unit|Unclear years/);
  }
  assert.match(filterYears('source:Unknown'), /Unclear years/);
  assert.doesNotMatch(filterYears('source:7–8'), /Shared unit/);
  filterYears('7');
  const filteredShared = grouped()[0].children[1].children[1].children.find(row => row.children[0].textContent === 'Shared unit');
  assert.equal(filteredShared.children[1].children.length, 1);
  assert.equal(filteredShared.children[1].children[0].children[0].href, '#plan=UP-SHARED&topic=Shared%20unit');
  filterYears('');
  window.location.hash = '#pathway=Digital%20Systems';
  window.hashchange();
  assert.doesNotMatch(nodes['unit-index-overview-units'].textContent, /Junior unit/);
  assert.match(nodes['unit-index-overview-units'].textContent, /Shared unit/);
  assert.equal(nodes['unit-index-overview-units'].children[0].textContent, 'Topics');
  const topicRows = nodes['unit-index-overview-units'].children[2].children[1].children;
  const sharedTopic = topicRows.find(row => row.children[0].textContent === 'Shared unit');
  assert.equal(sharedTopic.children[0].children[0].href, '#topic=Shared%20unit&pathway=Digital%20Systems');
  assert.equal(sharedTopic.children[1].children.length, 1);
  assert.equal(sharedTopic.children[1].children[0].children[0].href, '#plan=UP-SHARED&topic=Shared%20unit&pathway=Digital%20Systems');
  assert.match(nodes['unit-index-overview-status'].textContent, /No overview has been synced/);
  window.location.hash = sharedTopic.children[0].children[0].href;
  window.hashchange();
  assert.equal(nodes['unit-index-overview'].hidden, true);
  assert.equal(nodes['unit-index-topic'].hidden, false);
  assert.equal(nodes['unit-index-topic-title'].textContent, 'Shared unit');
  assert.equal(nodes['unit-index-topic-back'].href, '#pathway=Digital%20Systems');
  const unitsSection = nodes['unit-index-topic-content'].children.find(child => child.className === 'topic-unit-library');
  assert.match(unitsSection.textContent, /Units, lessons and activities.*earlier audit/);
  const unitCard = unitsSection.children[2];
  assert.equal(unitCard.children[2].href, 'https://example.test/unit');
  assert.equal(unitCard.children[3].textContent, 'Linked lessons');
  const lessons = unitCard.children[4].children;
  assert.equal(lessons.length, 1);
  assert.equal(lessons[0].children[0].children[0].href, 'https://example.test/lesson');
  assert.match(lessons[0].textContent, /Build piano.*Link not provided.*Activity URL pending.*Play piano/);
  assert.equal(lessons[0].children[2].children[1].children[0].href, 'https://example.test/activity');
  const notLive = unitCard.children[5];
  assert.match(notLive.textContent, /Not Live Lessons.*Text Compression.*Parity Game.*ASCII.*Build activity/);
  assert.doesNotMatch(notLive.textContent, /Binary Piano|Unclear/);
  assert.equal(notLive.children[2].children.length, 3);
  assert.equal(notLive.children[2].children[0].children[0].textContent, '5. Text Compression');
  unitPlans.push({ pathway: 'Digital Systems', topic: 'Shared unit', unit: unitPlans[0].unit,
    lesson: { title: '5. Text Compression', url: 'https://example.test/compression' },
    activity: { title: '', url: '' }, evidence: '' });
  window.hashchange();
  const updatedCard = nodes['unit-index-topic-content'].children.find(child => child.className === 'topic-unit-library').children[2];
  assert.match(updatedCard.children[4].textContent, /Text Compression/);
  assert.doesNotMatch(updatedCard.children[5].textContent, /Text Compression/);
  unitPlans.pop();
  unitPlans.push({ pathway: 'Digital Systems', topic: 'Shared unit',
    unit: { title: 'Example unit', url: 'https://example.test/other-unit' },
    lesson: { title: '', url: '' }, activity: { title: '', url: '' }, evidence: '' });
  window.hashchange();
  const ambiguousCard = nodes['unit-index-topic-content'].children.find(child => child.className === 'topic-unit-library').children[2];
  assert.match(ambiguousCard.textContent, /Parity Game/);
  assert.doesNotMatch(ambiguousCard.textContent, /Text Compression|ASCII/);
  unitPlans.pop();
  const topicYearRows = nodes['unit-index-topic-content'].children[0].children[2].children[0].children[1].children;
  assert.equal(topicYearRows.length, 1);
  assert.equal(topicYearRows[0].children[0].children[0].children[0].children[0].href, '#plan=UP-SHARED&topic=Shared%20unit&pathway=Digital%20Systems');
  window.location.hash = topicYearRows[0].children[0].children[0].children[0].children[0].href;
  window.hashchange();
  assert.equal(nodes['unit-index-topic'].hidden, true);
  assert.equal(nodes['unit-index-unit-title'].textContent, 'Shared unit - Years 7–10');
  assert.equal(nodes['unit-index-unit-back'].href, '#topic=Shared%20unit&pathway=Digital%20Systems');
  window.location.hash = '#topic=Shared%20unit';
  window.hashchange();
  assert.equal(nodes['unit-index-topic-back'].href, '#unit-library');
  assert.equal(nodes['unit-index-topic-content'].children[0].children[2].children[0].children[1].children.length, 1);
  window.location.hash = '#topic=Shared%20unit&pathway=Design%2C%20Make%2C%20and%20Innovate';
  window.hashchange();
  const otherPathwayYear = nodes['unit-index-topic-content'].children[0].children[2].children[0].children[1].children[0].children[0].children[0].children[0].children[0];
  window.location.hash = otherPathwayYear.href;
  window.hashchange();
  assert.equal(nodes['unit-index-unit-back'].href, '#topic=Shared%20unit&pathway=Design%2C%20Make%2C%20and%20Innovate');
  window.location.hash = '#topic=Unknown';
  window.hashchange();
  assert.equal(nodes['unit-index-topic-title'].textContent, 'Topic not found');
  assert.match(nodes['unit-index-topic-content'].textContent, /not available/);
  window.location.hash = '#topic=Junior%20unit';
  window.hashchange();
  assert.equal(nodes['unit-index-topic-title'].textContent, 'Topic not found');
  window.location.hash = '#pathway=Archived%20pathway';
  window.hashchange();
  assert.match(nodes['unit-index-overview-units'].textContent, /No topics are listed/);
  window.location.hash = '#unit=J02&topic=Unrelated';
  window.hashchange();
  assert.equal(nodes['unit-index-unit-back'].href, '#unit-library');
  window.location.hash = '#pathway=Design%2C%20Make%2C%20and%20Innovate';
  window.hashchange();
  assert.match(nodes['unit-index-overview-units'].textContent, /Shared unit/);
  assert.doesNotMatch(nodes['unit-index-overview-units'].textContent, /Junior unit/);
  window.location.hash = '#unit=J01&pathway=Digital%20Systems';
  window.hashchange();
  assert.match(nodes['unit-index-unit-content'].textContent, /Not in the latest spreadsheet sync/);
  assert.match(nodes['unit-index-unit-content'].textContent, /Topic details last synced/);
  const gaps = nodes['unit-index-unit-content'].children.find(child => child.className === 'unit-content-gaps');
  assert.equal(gaps.children[0].textContent, 'Topic Content Gaps');
  assert.ok(nodes['unit-index-unit-content'].children.some(child => child.children[0]?.textContent === 'Topic details'));
  const cards = gaps.children[1].children;
  assert.equal(cards.length, 2);
  assert.match(cards[0].textContent, /Binary.*Open.*Year 8.*Create activity.*Piano.*Encoding.*Teach data.*Curriculum PDF.*Page 17/);
  assert.equal(cards[0].children.find(child => child.tag === 'details').children[0].tag, 'summary');
  assert.match(cards[1].textContent, /Encoding.*Completed.*Year 7.*Reviewed/);
  const hub = nodes['unit-index-unit-content'].children.find(child => child.textContent.includes('HUB Topics & Lessons and HUB Kit Activities'));
  assert.equal(hub.children[1].children[0].children[0].href, 'https://example.test/lesson');
  assert.notEqual(hub.children[1].children[1].children[0].tag, 'a');
  assert.equal(nodes['unit-index-unit-back'].href, '#pathway=Digital%20Systems');
  window.location.hash = '#unit=UNKNOWN&pathway=Digital%20Systems';
  window.hashchange();
  assert.equal(nodes['unit-index-unit-title'].textContent, 'Topic not found');
  assert.equal(nodes['unit-index-unit-back'].href, '#unit-library');
  window.location.hash = '#unit=X02';
  window.hashchange();
  assert.equal(nodes['unit-index-unit-title'].textContent, 'Topic not found');
  assert.doesNotMatch(nodes['unit-index-unit-content'].textContent, /Archived unit/);
  window.location.hash = '#unit-library';
  window.hashchange();
  await store.apply([unit('X02', 'Retired topic')], 0, '00000000-0000-4000-8000-000000000001');
  script.onload();
  assert.match(tokenOptions.scope, /spreadsheets\.readonly$/);
  nodes['unit-index-sync'].listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(nodes['unit-index-preview'].textContent, /Programming.*Binary & Data/);
  assert.match(nodes['unit-index-preview'].textContent, /Design, Make, and Innovate/);
  assert.match(nodes['unit-index-preview'].textContent, /Retired topic/);
  assert.match(nodes['unit-index-preview'].textContent, /hidden from the library and can return/);
  assert.doesNotMatch(nodes['unit-index-preview'].textContent, /Core delivery/);
  assert.equal((await store.read()).items.length, 1, 'preview does not save');
  await nodes['unit-index-apply'].listeners.click();
  assert.match(nodes['unit-index-rows'].textContent, /Programming.*Binary & Data/);
  assert.equal((await store.read()).items.find(item => item.id === 'J02').subtopic, 'Binary & Data');
  assert.equal((await store.read()).items.find(item => item.id === 'X02').missing, true);
  assert.doesNotMatch(nodes['unit-index-rows'].textContent, /Retired topic/);
  const link = nodes['unit-index-rows'].children[0].children[0].children[0];
  assert.equal(link.href, '#pathway=Design%2C%20Make%2C%20and%20Innovate');
  window.location.hash = link.href;
  window.hashchange();
  assert.equal(nodes['unit-index-list'].hidden, true);
  assert.match(nodes['unit-index-overview-units'].textContent, /Programming.*Binary & Data/);
  const subtopicRow = nodes['unit-index-overview-units'].children[2].children[1].children[1];
  assert.equal(subtopicRow.children[1].children.length, 0);
  assert.match(nodes['unit-index-overview-content'].textContent, /Summary only/);
  window.location.hash = '#unit=J02&pathway=Design%2C%20Make%2C%20and%20Innovate';
  window.hashchange();
  assert.equal(nodes['unit-index-overview'].hidden, true);
  assert.equal(nodes['unit-index-unit'].hidden, false);
  assert.equal(nodes['unit-index-unit-title'].textContent, 'Binary & Data - Years 7 & 8');
  assert.match(nodes['unit-index-unit-content'].textContent, /7–8.*Digital Systems.*DMI/);
  assert.equal(nodes['unit-index-unit-back'].href, '#pathway=Design%2C%20Make%2C%20and%20Innovate');
  window.location.hash = '#unit=J02';
  window.hashchange();
  assert.equal(nodes['unit-index-unit-back'].href, '#unit-library');
  window.location.hash = '#unit-library';
  window.hashchange();
  assert.equal(nodes['unit-index-list'].hidden, false);
  failPathwayRead = true;
  nodes['unit-index-sync'].listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(nodes['unit-index-sync-status'].textContent, /could not read every pathway sheet/);
  assert.equal(nodes['unit-index-apply'].hidden, true);
  assert.equal((await store.read()).overviews.length, 2);
  const sent = calls.filter(call => call.url.startsWith('/api/'));
  assert.ok(sent.every(call => !JSON.stringify(call.options).includes('fixture-token')));
  nodes['unit-index-search'].value = 'unmatched';
  nodes['unit-index-search'].listeners.input();
  assert.match(nodes['unit-index-rows'].textContent, /No topics match/);
});
