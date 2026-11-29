const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const session = require('express-session');
const { createModuleRouter } = require('./app');
const { parseMetadata } = require('./teachingDayTrello');
const owner = '11111111-1111-4111-8111-111111111111';
const boardId = '6b0286099da18b3599a6940e', listId = '6b02860d27edaa3359a950a5';
const homeLists = [
  { id: '1'.repeat(24), idBoard: boardId, name: '9WHAU', closed: false, cards: [] },
  { id: '2'.repeat(24), idBoard: boardId, name: 'JPI', closed: false, cards: [] },
  { id: '3'.repeat(24), idBoard: boardId, name: 'JSR', closed: false, cards: [] }
];
const metadata = overrides => ({
  schema_version: 1, teaching_date: '2026-11-23', session_slot: 'p2', class_key: 'JPI',
  session_type: 'teaching', display_name: 'JPI - JuniorDTECH', start_time: '10:00', end_time: '11:00',
  lesson_title: 'Binary Piano', preparation_status: 'Ready', home_list: listId, ...overrides
});
const description = value => 'Preparation and activities remain readable.\n\n```whs-teaching-session-v1\n' +
  JSON.stringify(value, null, 2) + '\n```\n\n[Worksheet](https://example.test/worksheet)';
const card = (id, value) => ({ id: id.repeat(24), idList: listId, name: 'A deliberately unrelated card title',
  desc: description(value), url: 'https://trello.com/c/AbCd' + id.repeat(4) + '/teaching',
  closed: false, dateLastActivity: '2026-11-22T05:00:00Z' });
const dashboardDescription = value => '[TEACHING_DASHBOARD_V1]\n' +
  Object.entries(value).map(([key, item]) => `${key}: ${item}`).join('\n') +
  '\n[/TEACHING_DASHBOARD_V1]\n\n## Teaching slots\n\n### SLOT 1 | Activity | ' +
  value.display_title + '\nDetails: Verified preparation content.';
const dashboardCard = (id, idList, value) => ({ id: id.repeat(24), idList,
  name: value.display_title, desc: dashboardDescription(value),
  url: 'https://trello.com/c/AbCd' + id.repeat(4) + '/teaching',
  closed: false, dateLastActivity: '2026-11-26T17:00:00Z' });

async function fixture(t, overrides = {}) {
  const state = { user: { id: owner, roles: ['Teacher'] }, calls: [], queries: [],
    homeLists: homeLists.map(list => ({ ...list, cards: [...list.cards] })),
    cards: [card('a', metadata()), card('b', metadata({ session_slot: 'whanau', class_key: '9WHAU',
      session_type: 'whanau', display_name: 'Whanau 9WHAU', start_time: '08:45', end_time: '09:00', lesson_title: 'Whanau routine' }))],
    env: { TEACHER_PLANNER_TRELLO_OWNER_ID: owner, TEACHER_PLANNER_TRELLO_API_KEY: 'c'.repeat(32),
      TEACHER_PLANNER_TRELLO_TOKEN: 'd'.repeat(64), TEACHER_PLANNER_TEACHING_TRELLO_BOARD_ID: boardId,
      TEACHER_PLANNER_TEACHING_TRELLO_LIST_ID: listId }, ...overrides };
  const app = express();
  app.use(session({ secret: 'synthetic-teaching-day-test', resave: false, saveUninitialized: false }));
  app.use((req, res, next) => { req.user = state.user; next(); });
  app.use(createModuleRouter({ env: state.env, query: async (sql) => { state.queries.push(sql); return { rows: [] }; },
    teachingDayTrello: { fetchImpl: async (url, request) => {
      state.calls.push({ url, request });
      if (state.failure) return new Response('', { status: state.failure });
      if (state.networkFailure) throw new Error(state.env.TEACHER_PLANNER_TRELLO_TOKEN);
      const path = new URL(url).pathname;
      if (path.startsWith('/1/tokens/')) return Response.json({ permissions: [
        { modelType: 'Board', idModel: state.grantedBoard || boardId, read: true, write: Boolean(state.writeToken) }
      ] });
      if (path === '/1/boards/' + boardId) return Response.json({ id: boardId, closed: false });
      if (path === '/1/boards/' + boardId + '/lists') return Response.json([
        { id: listId, idBoard: boardId, name: 'CURRENT TEACHING DAY', closed: false },
        ...state.homeLists.map(({ cards, ...list }) => list)
      ]);
      if (path === '/1/lists/' + listId) return Response.json({ id: listId,
        idBoard: state.wrongBoard ? 'f'.repeat(24) : boardId, name: state.listName || 'CURRENT TEACHING DAY', closed: false });
      const homeList = state.homeLists.find(list => path === '/1/lists/' + list.id);
      if (homeList) return Response.json(homeList);
      if (path === '/1/lists/' + listId + '/cards') return Response.json(state.cards);
      if (homeList && path === '/1/lists/' + homeList.id + '/cards') return Response.json(homeList.cards);
      const homeCards = state.homeLists.find(list => path === '/1/lists/' + list.id + '/cards');
      if (homeCards) return Response.json(homeCards.cards);
      assert.fail('Unexpected Trello read path: ' + path);
    } } }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port + '/api/planner/';
  const auth = await fetch(base + 'session'), { csrf } = await auth.json();
  const headers = { cookie: auth.headers.get('set-cookie').split(';')[0], 'x-planner-csrf': csrf };
  const call = (path = 'teaching-day-trello/2026-11-23', options = {}) => fetch(base + path, { headers, ...options });
  return { state, call };
}

test('versioned teaching metadata is strict, handles CRLF, and preserves the remaining description', () => {
  const parsed = parseMetadata(description(metadata()).replace(/\n/g, '\r\n'));
  assert.equal(parsed.metadata.class_key, 'JPI');
  assert.ok(parsed.description.includes('Preparation and activities'));
  assert.ok(parsed.description.includes('[Worksheet]'));
  assert.ok(!parsed.description.includes('schema_version'));
  for (const value of [
    { schema_version: 2 }, { teaching_date: '2026-02-30' }, { session_slot: 'p6' },
    { session_type: 'meeting' }, { session_type: 'whanau' }, { class_key: 'jpi' },
    { end_time: '09:00' }, { start_time: '24:00' }, { home_list: 'a title instead of an ID' }, { extra: 'not allowed' }
  ]) assert.throws(() => parseMetadata(description(metadata(value))));
  assert.throws(() => parseMetadata('A card title and labels are not metadata.'));
  assert.throws(() => parseMetadata(description(metadata()) + '\n' + description(metadata())));
});

test('existing Teaching Dashboard V1 metadata is accepted and normalised without requiring JSON-only fields', () => {
  const value = { teaching_date: '2026-11-27', session_slot: 'p2', class_key: 'JPI',
    session_type: 'teaching', start_time: '10:00', display_title: 'JuniorDTECH preparation',
    home_list: 'JPI' };
  const parsed = parseMetadata(dashboardDescription(value), listId);
  assert.equal(parsed.metadata.teaching_date, value.teaching_date);
  assert.equal(parsed.metadata.session_slot, value.session_slot);
  assert.equal(parsed.metadata.class_key, value.class_key);
  assert.equal(parsed.metadata.end_time, '11:00');
  assert.equal(parsed.metadata.home_list, listId);
  assert.equal(parsed.description, dashboardDescription(value));
  assert.throws(() => parseMetadata(dashboardDescription({ ...value, session_slot: 'p6' }), listId));
  assert.throws(() => parseMetadata(dashboardDescription({ ...value, class_key: 'jpi' }), listId));
  assert.throws(() => parseMetadata(dashboardDescription({ ...value, teaching_date: '2026-02-30' }), listId));
});

test('read-only feed filters student-facing sessions and sorts by timetable slot, not card title or list order', async t => {
  const { state, call } = await fixture(t);
  state.cards.push(card('e', metadata({ session_type: 'observation' })), card('f', metadata({ teaching_date: '2026-11-24' })));
  const response = await call(), result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(result.cards.map(card => card.metadata.class_key), ['9WHAU', 'JPI']);
  assert.equal(result.cards[1].metadata.lesson_title, 'Binary Piano');
  assert.equal(result.cards[1].resources[0].url, 'https://example.test/worksheet');
  assert.equal(result.issues.length, 1);
  assert.ok(!JSON.stringify(result).includes(state.env.TEACHER_PLANNER_TRELLO_TOKEN));
  assert.equal(result.cards[1].name, state.cards[0].name);
  assert.equal(state.calls.length, 4);
  assert.ok(state.calls.every(({ url, request }) => request.method === 'GET' && request.redirect === 'error' &&
    new URL(url).origin === 'https://api.trello.com' && !new URL(url).searchParams.has('token') &&
    !new URL(url).searchParams.has('key')));
  assert.equal(state.queries.length, 0, 'the feed has no database read/write dependency');
  state.cards[0].desc = description(metadata({ preparation_status: 'Updated outside Planner' }));
  assert.equal((await (await call()).json()).cards[1].metadata.preparation_status, 'Updated outside Planner');
  assert.equal((await call(undefined, { method: 'PUT' })).status, 405);
  assert.equal(state.calls.length, 8, 'refresh reads only; PUT makes no Trello call');
});

test('Friday V1 cards match timetable session references and selected class home lists are searched read-only', async t => {
  const { state, call } = await fixture(t);
  state.cards = [
    dashboardCard('4', listId, { teaching_date: '2026-11-27', session_slot: 'whanau',
      class_key: '9WHAU', session_type: 'whanau', start_time: '08:45',
      display_title: 'Whānau check-in', home_list: '9WHAU' }),
    dashboardCard('5', listId, { teaching_date: '2026-11-27', session_slot: 'p2',
      class_key: 'JPI', session_type: 'teaching', start_time: '10:00',
      display_title: 'JuniorDTECH preparation', home_list: 'JPI' }),
    dashboardCard('6', listId, { teaching_date: '2026-11-27', session_slot: 'p3',
      class_key: 'JSR', session_type: 'teaching', start_time: '11:20',
      display_title: 'JuniorDTECH preparation', home_list: 'JSR' })
  ];
  state.homeLists[1].cards = [dashboardCard('7', state.homeLists[1].id, {
    teaching_date: '2026-11-30', session_slot: 'p2', class_key: 'JPI',
    session_type: 'teaching', start_time: '10:00', display_title: 'Future JPI preparation',
    home_list: 'JPI'
  })];
  const query = new URLSearchParams({
    classKeys: '9WHAU,JPI,JSR',
    classLists: '9WHAU=9WHAU,JPI=JPI,JSR=JSR'
  }).toString();
  const friday = await (await call('teaching-day-trello/2026-11-27?' + query)).json();
  assert.deepEqual(friday.cards.map(item => [item.metadata.session_slot, item.metadata.class_key]), [
    ['whanau', '9WHAU'], ['p2', 'JPI'], ['p3', 'JSR']
  ]);
  assert.equal(friday.issues.length, 0);
  assert.equal(friday.cards[1].metadata.end_time, '11:00');
  assert.ok(friday.cards[1].description.includes('Verified preparation content.'));
  const monday = await (await call('teaching-day-trello/2026-11-30?' + query)).json();
  assert.deepEqual(monday.cards.map(item => [item.metadata.session_slot, item.metadata.class_key]), [['p2', 'JPI']]);
  assert.equal(monday.cards[0].name, 'Future JPI preparation');
  assert.ok(state.calls.some(({ url }) => new URL(url).pathname === '/1/lists/' + state.homeLists[1].id + '/cards'));
  assert.ok(!JSON.stringify(monday).includes(state.env.TEACHER_PLANNER_TRELLO_TOKEN));
});

test('one MDTECH list supplies dated cards for multiple timetable classes without selecting unrelated cards', async t => {
  const { state, call } = await fixture(t);
  state.cards = [];
  const list = { id: '4'.repeat(24), idBoard: boardId, name: 'MDTECH', closed: false, cards: [] };
  state.homeLists.push(list);
  for (const [id, classKey, slot, date] of [['7', '91D', 'p2', '2026-11-27'], ['8', '101D', 'p3', '2026-11-27'],
    ['9', 'OTHER', 'p4', '2026-11-27'], ['a', 'OTHER', 'p2', '2026-11-30']]) {
    list.cards.push(dashboardCard(id, list.id, { teaching_date: date, session_slot: slot, class_key: classKey,
      session_type: 'teaching', start_time: '10:00', display_title: 'Dated ' + classKey, home_list: 'MDTECH' }));
  }
  const params = new URLSearchParams({ classKeys: '91D,101D', classLists: 'MDTECH=91D,MDTECH=101D' });
  const response = await call('teaching-day-trello/2026-11-27?' + params);
  const feed = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(feed.cards.map(item => item.metadata.class_key), ['91D', '101D']);
  assert.deepEqual(feed.issues, []);
  assert.equal(state.calls.filter(({ url }) => new URL(url).pathname === '/1/lists/' + list.id + '/cards').length, 1);
});

test('MDTECH dated cards map a named timetable class without guessing or hiding duplicates', async t => {
  const { state, call } = await fixture(t);
  state.cards = [];
  const list = { id: '4'.repeat(24), idBoard: boardId, name: 'MDTECH', closed: false, cards: [] };
  state.homeLists.push(list);
  const make = (id, slot, time, name, key = 'MDTECH') => ({ ...dashboardCard(id, list.id, {
    teaching_date: '2026-12-01', session_slot: slot, class_key: key, session_type: 'teaching',
    start_time: time, display_title: 'Trello', home_list: 'MDTECH'
  }), name });
  list.cards = [make('7', 'p3', '11:20', '11:20 — MDTECH | 81D — Trello'),
    make('8', 'p4', '12:20', '12:20 — MDTECH | 81D — Trello'),
    make('9', 'p3', '11:20', '11:20 — MDTECH | 91D — Trello')];
  const params = new URLSearchParams({ classKeys: '81D', classLists: 'MDTECH=81D' });
  const read = async () => (await (await call('teaching-day-trello/2026-12-01?' + params)).json());
  let feed = await read();
  assert.deepEqual(feed.cards.map(item => [item.metadata.session_slot, item.metadata.class_key, item.mappedClassKey]),
    [['p3', 'MDTECH', '81D'], ['p4', 'MDTECH', '81D']]);
  assert.deepEqual(feed.issues, []);
  list.cards.push(make('a', 'p3', '11:20', 'Dated Trello'));
  feed = await read();
  assert.match(feed.issues[0].message, /unambiguous class/);
  list.cards.pop();
  list.cards.push(make('b', 'p3', '11:20', '11:20 — MDTECH | 81D — Other'));
  feed = await read();
  assert.deepEqual(feed.cards.map(item => item.metadata.session_slot), ['p4']);
  assert.equal(feed.issues.filter(item => /Duplicate/.test(item.message)).length, 2);
  list.cards.pop();
  list.cards.push(make('c', 'p3', '10:00', '10:00 — MDTECH | 81D — Wrong period'));
  feed = await read();
  assert.match(feed.issues[0].message, /matching period/);
});

test('invalid and duplicate session metadata is reported instead of matching a card by guesswork', async t => {
  const { state, call } = await fixture(t);
  state.cards.push(card('e', metadata()), { ...card('f', metadata()), desc: 'No metadata' });
  const result = await (await call()).json();
  assert.deepEqual(result.cards.map(card => card.metadata.class_key), ['9WHAU']);
  assert.equal(result.issues.length, 3);
  assert.equal(result.issues.filter(issue => issue.message.includes('Duplicate')).length, 2);
  assert.equal(result.unassigned.length, 1);
  assert.equal(result.unassigned[0].name, state.cards.at(-1).name);
  assert.equal(result.unassigned[0].description, 'No metadata');
  assert.ok(!result.unassigned[0].metadata, 'unverified cards have no inferred date or class');
  state.cards = [];
  assert.equal((await (await call()).json()).status, 'empty');
});

test('encoded Whanau card-name slugs remain valid without accepting encoded paths or other origins', async t => {
  const { state, call } = await fixture(t);
  state.cards[1].url = 'https://trello.com/c/AbCd1234/wh%C4%81nau-9whau';
  const result = await (await call()).json();
  assert.equal(result.cards[0].url, state.cards[1].url);
  for (const url of ['https://trello.com/c/AbCd1234/%2Foutside', 'https://trello.com/c/AbCd1234/%5Coutside',
    'https://trello.com/c/AbCd1234/%0Aoutside', 'https://trello.com/c/AbCd1234?token=secret']) {
    state.cards[1].url = url;
    assert.equal((await call()).status, 502);
  }
});

test('Monday pilot uses the two approved stable IDs without changing descriptions or requiring metadata', async t => {
  const { state, call } = await fixture(t);
  state.cards[0].id = '6b02862264674aeee7f041cb';
  state.cards[1].id = '6b02861f8bb8cb32f08f0cc4';
  state.cards.forEach(card => { card.desc = 'Existing preparation\n[Resource](https://example.test/resource)'; });
  const response = await call(), feed = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(feed.cards.map(card => [card.id, card.metadata.session_slot, card.location]), [
    ['6b02861f8bb8cb32f08f0cc4', 'whanau', 'CW'], ['6b02862264674aeee7f041cb', 'p2', 'CW']
  ]);
  assert.equal(feed.cards[0].description, state.cards[1].desc);
  assert.equal(feed.cards[1].name, state.cards[0].name);
  assert.equal(feed.cards[0].resources.length, 1);
  assert.equal(feed.issues.length, 0);
  assert.equal((await (await call('teaching-day-trello/2026-11-24')).json()).cards.length, 0);
  state.cards[0].id = 'e'.repeat(24);
  assert.equal((await (await call()).json()).issues.length, 1, 'unrecognised IDs are not matched by titles');
  assert.equal(state.queries.length, 0);
});

test('anonymous, student and other-owner requests cannot read private cards; absent config makes no upstream requests', async t => {
  const { state, call } = await fixture(t);
  state.user = null; assert.equal((await call()).status, 401);
  state.user = { id: owner, roles: ['Student'] }; assert.equal((await call()).status, 403);
  state.user = { id: '22222222-2222-4222-8222-222222222222', roles: ['ADMIN'] };
  assert.equal((await call()).status, 403);
  state.user = { id: owner, roles: ['Teacher'] };
  delete state.env.TEACHER_PLANNER_TEACHING_TRELLO_BOARD_ID; delete state.env.TEACHER_PLANNER_TEACHING_TRELLO_LIST_ID;
  assert.equal((await (await call()).json()).status, 'not_configured');
  assert.equal((await call('teaching-day-trello/2026-02-30')).status, 400);
  assert.equal(state.calls.length, 0);
});

test('board/list mismatch, write tokens and missing board grants cannot select another list', async t => {
  const { state, call } = await fixture(t);
  state.writeToken = true; assert.equal((await call()).status, 403);
  assert.equal(state.calls.length, 2);
  state.writeToken = false; state.grantedBoard = 'f'.repeat(24);
  assert.equal((await call()).status, 403);
  state.grantedBoard = boardId; state.wrongBoard = true;
  assert.equal((await call()).status, 409);
  state.wrongBoard = false; state.listName = 'TO DO';
  assert.equal((await call()).status, 409);
  assert.ok(!state.calls.some(({ url }) => new URL(url).pathname.endsWith('/cards')));
});

test('upstream and malformed-link failures are explicit, credential-safe, and cannot block original notes', async t => {
  const { state, call } = await fixture(t);
  for (const status of [401, 429]) {
    state.failure = status;
    const response = await call();
    assert.equal(response.status, 502);
    assert.match((await response.json()).error, status === 401 ? /permission.*expired/ : /rate-limiting/);
  }
  state.failure = null; state.networkFailure = true;
  assert.ok(!(await (await call()).text()).includes(state.env.TEACHER_PLANNER_TRELLO_TOKEN));
  state.networkFailure = false; state.cards[0].url = 'https://attacker.example/c/AbCd1234';
  assert.equal((await call()).status, 502);
  const original = await call('2026/period/2026-11-23_p1');
  assert.equal(original.status, 200);
  assert.equal((await original.json()).revision, 0);
  assert.ok(!state.queries.some(sql => /INSERT|UPDATE|DELETE/.test(sql)));
});
