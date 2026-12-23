const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const session = require('express-session');
const { createTodoTrelloRouter, completionToday, writeGrantStatus, assessmentCompletionMode } = require('./todoTrello');
const { createModuleRouter } = require('./app');

const owner = '11111111-1111-4111-8111-111111111111';
const board = 'a'.repeat(24), urgent = 'b'.repeat(24), todo = 'c'.repeat(24), done = 'd'.repeat(24);
const env = { TEACHER_PLANNER_TRELLO_OWNER_ID: owner, TEACHER_PLANNER_TRELLO_API_KEY: 'e'.repeat(32),
  TEACHER_PLANNER_TRELLO_TOKEN: 'f'.repeat(64) };
const makeCard = (id, idList, name) => ({ id, idList, idBoard: board, name, desc: 'Private task',
  due: null, start: null, dueComplete: false, pos: 100, url: 'https://trello.com/c/AbCd1234/task',
  closed: false, idChecklists: [], labels: [{ name: 'HOLA', color: 'green' }] });

async function fixture(t) {
  const state = {
    env: { ...env },
    user: { id: owner }, calls: [], permissions: [{ modelType: 'Board', idModel: '*', read: true, write: false }],
    writePermissions: [{ modelType: 'Board', idModel: board, read: true, write: true }],
    writeExpiry: null,
    lists: [{ id: urgent, name: 'URGENT', closed: false }, { id: todo, name: 'TO DO', closed: false },
      { id: done, name: 'DONE', closed: false }, { id: '1'.repeat(24), name: 'TERM 4 — 2026', closed: false }],
    cards: [makeCard('2'.repeat(24), todo, 'Task'), makeCard('3'.repeat(24), todo, 'TEST — ChatGPT Trello Connection')],
    checklists: [], actions: []
  };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = state.user; next(); });
  app.use('/todo', createTodoTrelloRouter({ env: state.env, fetchImpl: async (url, options) => {
    state.calls.push({ url, options });
    if (state.failure) return new Response('', { status: state.failure });
    const path = new URL(url).pathname;
    if (path.startsWith('/1/tokens/')) {
      const isWriter = path.endsWith(state.env.TEACHER_PLANNER_TRELLO_WRITE_TOKEN || '!');
      if (isWriter && state.writeFailure) return new Response('', { status: state.writeFailure });
      return Response.json({ permissions: isWriter ? state.writePermissions : state.permissions,
        ...(isWriter ? { dateExpires: state.writeExpiry } : {}) });
    }
    if (path === '/1/boards/QsFC8J3m') return Response.json({ id: board, shortLink: 'QsFC8J3m', closed: false });
    if (path === '/1/boards/QsFC8J3m/lists') return Response.json(state.lists);
    const checklistsMatch = /^\/1\/cards\/([0-9a-f]{24})\/checklists$/.exec(path);
    if (checklistsMatch) return Response.json(state.checklists.filter(list => list.idCard === checklistsMatch[1]));
    if (/^\/1\/cards\/[0-9a-f]{24}\/actions$/.test(path)) return Response.json(state.actions);
    const itemMatch = /^\/1\/cards\/([0-9a-f]{24})\/checkItem\/([0-9a-f]{24})$/.exec(path);
    if (itemMatch && options.method === 'PUT') {
      const item = state.checklists.filter(list => list.idCard === itemMatch[1])
        .flatMap(list => list.checkItems).find(entry => entry.id === itemMatch[2]);
      if (!item) return new Response('', { status: 404 });
      Object.assign(item, JSON.parse(options.body));
      return Response.json(item);
    }
    const createItem = /^\/1\/checklists\/([0-9a-f]{24})\/checkItems$/.exec(path);
    if (createItem && options.method === 'POST') {
      const list = state.checklists.find(entry => entry.id === createItem[1]);
      if (!list) return new Response('', { status: 404 });
      const item = { id: 'e'.repeat(24), name: JSON.parse(options.body).name, state: 'incomplete' };
      list.checkItems.push(item);
      return Response.json(item);
    }
    const cardMatch = /^\/1\/cards\/([0-9a-f]{24})$/.exec(path);
    if (cardMatch) {
      const card = state.cards.find(item => item.id === cardMatch[1]);
      if (!card) return new Response('', { status: 404 });
      if (options.method === 'PUT') {
        if (state.holdWrite) await state.holdWrite;
        const values = JSON.parse(options.body);
        if ('dueComplete' in values && !state.ignoreComplete) card.dueComplete = values.dueComplete;
        if ('idList' in values) card.idList = values.idList;
        if ('desc' in values) card.desc = values.desc;
        if ('due' in values) card.due = state.trelloNoMilliseconds && values.due
          ? values.due.replace('.000Z', 'Z') : values.due;
        if (state.partial === 'move' && 'idList' in values) card.dueComplete = false;
        if (state.partial === 'complete' && 'dueComplete' in values ||
            state.partial === 'move' && 'idList' in values || state.lostResponse && 'idList' in values) {
          return new Response('', { status: 503 });
        }
      }
      return Response.json(card);
    }
    const match = /^\/1\/lists\/([0-9a-f]{24})\/cards$/.exec(path);
    assert.ok(match);
    return Response.json(state.cards.filter(card => card.idList === match[1]));
  } }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/todo`;
  return { state, call: (options = {}) => fetch(base, options),
    request: (path, method, body) => fetch(base + path, { method,
      headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }),
    complete: (id, listId, options = {}) => fetch(base + '/cards/' + id + '/complete', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ listId }), ...options
    }) };
}

test('owner can read selected lists without reference lists, test cards, credentials or writes', async t => {
  const { state, call } = await fixture(t);
  const response = await call();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const body = await response.json();
  assert.deepEqual(body.lists.map(list => [list.role, list.cards.length]), [['urgent', 0], ['todo', 1], ['done', 0]]);
  assert.equal(body.lists[1].cards[0].description, 'Private task');
  assert.ok(!JSON.stringify(body).includes(env.TEACHER_PLANNER_TRELLO_TOKEN));
  assert.ok(state.calls.every(call => call.options.method === 'GET'));
  assert.ok(!state.calls.some(call => call.url.includes('1'.repeat(24) + '/cards')));
  const count = state.calls.length;
  assert.equal((await call({ method: 'POST' })).status, 404);
  assert.equal(state.calls.length, count);
});

test('task list identifies checklists, including empty checklists, without exposing their identifiers', async t => {
  const { state, call } = await fixture(t);
  state.cards[0].idChecklists = ['7'.repeat(24)];
  state.cards.push({ ...makeCard('8'.repeat(24), todo, 'Another task'), idChecklists: [{ id: '9'.repeat(24) }] },
    makeCard('a'.repeat(24), todo, 'No checklist'));
  const response = await call();
  assert.equal(response.status, 200);
  const cards = (await response.json()).lists.find(list => list.role === 'todo').cards;
  assert.deepEqual(cards.map(item => item.hasChecklists), [true, true, false]);
  assert.ok(cards.every(item => !Object.hasOwn(item, 'idChecklists')));
  const listCall = state.calls.find(call => new URL(call.url).pathname === '/1/lists/' + todo + '/cards');
  assert.ok(new URL(listCall.url).searchParams.get('fields').split(',').includes('idChecklists'));
  state.cards[0].idChecklists = null;
  assert.equal((await call()).status, 502);
});

test('only the designated completion test cards are excluded from all Planner lists', async t => {
  const { state, call } = await fixture(t);
  const filed = '5'.repeat(24);
  state.lists.push({ id: filed, name: 'DONE – HOLA', closed: false });
  state.cards.push(makeCard('6b07a498a5404bae757ab359', todo, 'Renamed test task'),
    makeCard('6b07a49a5c7787a43ecd3efc', filed, 'Renamed test meeting'),
    makeCard('6'.repeat(24), done, 'TEST — Phase 4 Task Completion'));
  const body = await (await call()).json();
  const cards = body.lists.flatMap(list => list.cards);
  assert.deepEqual(cards.map(card => card.id), ['2'.repeat(24), '6'.repeat(24)]);
});

test('other accounts, including administrators, and write-capable tokens cannot read tasks', async t => {
  const { state, call } = await fixture(t);
  state.user = { id: '22222222-2222-4222-8222-222222222222', roles: ['ADMIN'] };
  assert.equal((await call()).status, 403);
  assert.equal(state.calls.length, 0);
  state.user = { id: owner };
  state.permissions[0].write = true;
  assert.equal((await call()).status, 502);
  assert.equal(state.calls.length, 2);
});

test('filed MISCELLANEOUS tasks remain accessible without entering outstanding lists', async t => {
  const { state, call } = await fixture(t);
  const filed = '5'.repeat(24);
  state.lists.push({ id: filed, name: 'DONE – MISCELLANEOUS', closed: false });
  state.cards.push(makeCard('6'.repeat(24), filed, 'Filed task'));
  const body = await (await call()).json();
  const list = body.lists.find(item => item.id === filed);
  assert.equal(list.role, 'filed');
  assert.equal(list.cards[0].title, 'Filed task');
});

test('PGC cards retain their list on completion and expose descriptions but not labels', async t => {
  const { state, call, complete } = await fixture(t);
  const pgc = '7'.repeat(24), id = '8'.repeat(24);
  state.env.TEACHER_PLANNER_TRELLO_WRITE_TOKEN = '9'.repeat(64);
  state.lists.push({ id: pgc, name: 'PGC – VP', closed: false });
  const item = makeCard(id, pgc, 'Review letter of offer');
  item.desc = 'Confidential staff documentation'; state.cards.push(item);
  const before = (await (await call()).json()).lists.find(list => list.id === pgc);
  assert.equal(before.role, 'pgc');
  assert.equal(before.cards[0].description, item.desc);
  assert.deepEqual(before.cards[0].labels, []);
  const result = await complete(id, pgc);
  assert.equal(result.status, 200);
  assert.equal(item.idList, pgc);
  assert.equal(item.dueComplete, true);
  const updates = state.calls.filter(call => call.options.method === 'PUT').map(call => JSON.parse(call.options.body));
  assert.deepEqual(updates, [{ dueComplete: true }]);
  const after = (await (await call()).json()).lists.find(list => list.id === pgc);
  assert.equal(after.cards[0].dueComplete, true);
  assert.equal(after.cards[0].title, 'Review letter of offer');
});

test('assessment-controlled tasks cannot be completed through the Planner endpoint', async t => {
  const { state, complete } = await fixture(t);
  state.env.TEACHER_PLANNER_TRELLO_WRITE_TOKEN = '9'.repeat(64);
  const card = state.cards[0];
  card.desc = 'Source module: WHS Assessment Manager\nCompletion mode: Assessment Manager moderation record';
  const result = await complete(card.id, todo);
  assert.equal(result.status, 409);
  assert.match((await result.json()).error, /Assessment Manager moderation record/);
  assert.equal(card.dueComplete, false);
  assert.equal(card.idList, todo);
  assert.equal(state.calls.filter(call => call.options.method === 'PUT').length, 0);
  card.desc = 'Source module: WHS Assessment Manager\nCompletion mode: Manual';
  assert.equal((await complete(card.id, todo)).status, 200);
});

test('assessment completion metadata rejects ambiguous or missing completion modes', () => {
  assert.equal(assessmentCompletionMode('Source module: WHS Assessment Manager\nCompletion mode: Manual'), 'manual');
  assert.equal(assessmentCompletionMode('Source module: WHS Assessment Manager'), 'assessment');
  assert.equal(assessmentCompletionMode('Source module: WHS Assessment Manager\nCompletion mode: Manual\nCompletion mode: Manual'), 'assessment');
  assert.equal(assessmentCompletionMode('Source module: Other\nCompletion mode: Manual'), null);
});

test('task details and checklist changes are verified and preserve source metadata', async t => {
  const { state, request } = await fixture(t);
  state.env.TEACHER_PLANNER_TRELLO_WRITE_TOKEN = '9'.repeat(64);
  const card = state.cards[0], listId = '7'.repeat(24), itemId = '8'.repeat(24);
  card.desc = 'Source module: WHS Assessment Manager\nCompletion mode: Manual\nOriginal notes';
  state.checklists.push({ id: listId, idCard: card.id, name: 'Steps',
    checkItems: [{ id: itemId, name: 'First step', state: 'incomplete' }] });
  const base = '/cards/' + card.id;
  const details = await (await request(base + '/details', 'GET')).json();
  assert.equal(details.checklists[0].items[0].name, 'First step');
  const updated = card.desc.replace('Original notes', 'Updated notes');
  const fields = { description: updated, expectedDescription: card.desc, due: null, expectedDue: null };
  assert.equal((await request(base + '/details', 'PUT', fields)).status, 200);
  assert.equal(card.desc, updated);
  assert.equal((await request(base + '/details', 'PUT', fields)).status, 409);
  assert.equal((await request(base + '/details', 'PUT', { ...fields, expectedDescription: updated,
    description: 'Other notes' })).status, 409);
  assert.equal((await request(base + '/checklists/' + listId + '/items/' + itemId, 'PUT',
    { state: 'complete', expectedState: 'incomplete' })).status, 200);
  assert.equal((await request(base + '/checklists/' + listId + '/items/' + itemId, 'PUT',
    { name: 'Renamed', expectedName: 'First step' })).status, 200);
  assert.equal((await request(base + '/checklists/' + listId + '/items/' + itemId, 'PUT',
    { name: 'Stale edit', expectedName: 'First step' })).status, 409);
  assert.equal(state.checklists[0].checkItems[0].name, 'Renamed');
  assert.equal((await request(base + '/checklists/' + listId + '/items', 'POST', { name: 'Second step' })).status, 200);
  assert.equal((await request(base + '/checklists/' + '6'.repeat(24) + '/items/' + itemId, 'PUT',
    { state: 'complete', expectedState: 'incomplete' })).status, 409);
  assert.equal(state.checklists[0].checkItems.length, 2);
  assert.equal(card.dueComplete, false);
  state.user = { id: '22222222-2222-4222-8222-222222222222' };
  assert.equal((await request(base + '/details', 'GET')).status, 403);
});

test('task details accept Trello due dates with or without milliseconds', async t => {
  const { state, request } = await fixture(t);
  state.env.TEACHER_PLANNER_TRELLO_WRITE_TOKEN = '9'.repeat(64);
  const card = state.cards[0];
  state.trelloNoMilliseconds = true;
  card.due = '2026-12-10T10:59:00Z';
  const path = '/cards/' + card.id + '/details';
  const fields = { description: 'Updated', expectedDescription: card.desc,
    due: '2026-12-11T10:59:00.000Z', expectedDue: card.due };
  assert.equal((await request(path, 'PUT', fields)).status, 200);
  assert.equal(card.desc, 'Updated');
  assert.equal(card.due, '2026-12-11T10:59:00Z');
  assert.equal((await request(path, 'PUT', { ...fields, expectedDescription: 'Updated',
    expectedDue: '2026-12-10T10:59:00.000Z' })).status, 409);
  assert.equal((await request(path, 'PUT', { ...fields, expectedDescription: 'Updated',
    expectedDue: '2026-12-11T10:59:00.000Z' })).status, 200);
});

test('completion requires explicit confirmation for incomplete checklist items', async t => {
  const { state, request } = await fixture(t);
  state.env.TEACHER_PLANNER_TRELLO_WRITE_TOKEN = '9'.repeat(64);
  const card = state.cards[0];
  state.checklists.push({ id: '7'.repeat(24), idCard: card.id, name: 'Steps',
    checkItems: [{ id: '8'.repeat(24), name: 'Unfinished', state: 'incomplete' }] });
  const path = '/cards/' + card.id + '/complete';
  const blocked = await request(path, 'POST', { listId: todo });
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).incompleteChecklists, true);
  assert.equal(card.dueComplete, false);
  assert.equal((await request(path, 'POST', { listId: todo, allowIncomplete: true })).status, 200);
  assert.equal(card.dueComplete, true);
});

test('undo restores the verified original active list or falls back to TO DO', async t => {
  const { state, request } = await fixture(t);
  state.env.TEACHER_PLANNER_TRELLO_WRITE_TOKEN = '9'.repeat(64);
  const card = state.cards[0], doing = '7'.repeat(24);
  state.lists.push({ id: doing, name: 'DOING', closed: false });
  card.idList = done; card.dueComplete = true;
  state.actions = [{ type: 'updateCard', data: { card: { id: card.id },
    listBefore: { id: doing }, listAfter: { id: done } } }];
  assert.equal((await request('/cards/' + card.id + '/undo', 'POST', { listId: done })).status, 200);
  assert.equal(card.idList, doing); assert.equal(card.dueComplete, false);
  card.idList = done; card.dueComplete = true; state.actions = [];
  assert.equal((await request('/cards/' + card.id + '/undo', 'POST', { listId: done })).status, 200);
  assert.equal(card.idList, todo); assert.equal(card.dueComplete, false);
  card.desc = 'Source module: WHS Assessment Manager\nCompletion mode: Assessment Manager moderation record';
  card.idList = done; card.dueComplete = true;
  assert.equal((await request('/cards/' + card.id + '/undo', 'POST', { listId: done })).status, 409);
  assert.equal(card.dueComplete, true);
});

test('undo keeps completed PGC tasks in their staff list', async t => {
  const { state, request } = await fixture(t);
  state.env.TEACHER_PLANNER_TRELLO_WRITE_TOKEN = '9'.repeat(64);
  const card = state.cards[0], pgc = '7'.repeat(24);
  state.lists.push({ id: pgc, name: 'PGC - VP', closed: false });
  card.idList = pgc; card.dueComplete = true;
  assert.equal((await request('/cards/' + card.id + '/undo', 'POST', { listId: pgc })).status, 200);
  assert.equal(card.idList, pgc);
  assert.equal(card.dueComplete, false);
});

test('APP BUILD and its filed list are read without requiring a label', async t => {
  const { state, call, complete } = await fixture(t);
  const app = '7'.repeat(24), filed = '8'.repeat(24);
  state.env.TEACHER_PLANNER_TRELLO_WRITE_TOKEN = '9'.repeat(64);
  state.lists.push({ id: app, name: 'APP BUILD', closed: false }, { id: filed, name: 'DONE – APP BUILD', closed: false });
  const active = makeCard('a'.repeat(24), app, 'Render memory');
  active.labels = [];
  state.cards.push(active, makeCard('b'.repeat(24), filed, 'Filed application task'));
  const lists = (await (await call()).json()).lists;
  assert.equal(lists.find(list => list.id === app).role, 'appbuild');
  assert.equal(lists.find(list => list.id === app).cards[0].title, 'Render memory');
  assert.equal(lists.find(list => list.id === filed).role, 'filed');
  assert.equal((await complete(active.id, app)).status, 200);
  assert.equal(active.dueComplete, true);
  assert.equal(active.idList, done);
});

test('curriculum lists are discovered by name, support task operations, and exclude planning references', async t => {
  const { state, call, request, complete } = await fixture(t);
  const curriculum = '7'.repeat(24), reference = '8'.repeat(24);
  state.env.TEACHER_PLANNER_TRELLO_WRITE_TOKEN = '9'.repeat(64);
  state.lists.push({ id: curriculum, name: 'Curriculum Development', closed: false },
    { id: reference, name: 'PLANNING REFERENCE', closed: false });
  const active = makeCard('a'.repeat(24), curriculum, 'Curriculum task');
  const completed = { ...makeCard('b'.repeat(24), curriculum, 'Completed curriculum'), dueComplete: true };
  const referenceCard = makeCard('4'.repeat(24), reference, 'Reference');
  state.cards.push(active, completed, referenceCard,
    { ...makeCard('5'.repeat(24), reference, 'Completed reference'), dueComplete: true });
  const checklistId = '6'.repeat(24), itemId = '0'.repeat(24);
  state.checklists.push({ id: checklistId, idCard: active.id, name: 'Steps',
    checkItems: [{ id: itemId, name: 'Review', state: 'incomplete' }] });
  const lists = (await (await call()).json()).lists;
  assert.deepEqual(lists.find(list => list.id === curriculum).cards.map(card => card.dueComplete), [false, true]);
  assert.equal(lists.find(list => list.id === curriculum).role, 'curriculum');
  assert.ok(!lists.some(list => list.id === reference));
  assert.ok(!state.calls.some(call => new URL(call.url).pathname === '/1/lists/' + reference + '/cards'));
  assert.equal((await request('/cards/' + referenceCard.id + '/details', 'GET')).status, 409);
  assert.equal((await request('/cards/' + active.id + '/details', 'GET')).status, 200);
  assert.equal((await request('/cards/' + active.id + '/checklists/' + checklistId + '/items/' + itemId, 'PUT',
    { state: 'complete', expectedState: 'incomplete' })).status, 200);
  assert.equal((await complete(active.id, curriculum)).status, 200);
  assert.equal(active.idList, done);
  assert.equal(active.dueComplete, true);
  state.actions = [{ type: 'updateCard', data: { card: { id: active.id },
    listBefore: { id: curriculum }, listAfter: { id: done } } }];
  assert.equal((await request('/cards/' + active.id + '/undo', 'POST', { listId: done })).status, 200);
  assert.equal(active.idList, curriculum);
  assert.equal(active.dueComplete, false);
});

test('MINED reference cards are returned only through the authorised read-only board reader', async t => {
  const { state, call } = await fixture(t);
  const mined = '7'.repeat(24), reference = makeCard('8'.repeat(24), mined, 'Consultation');
  reference.due = '2026-11-26T10:59:00Z';
  reference.desc = 'Type: MINED DEADLINE\nStatus: Optional';
  state.lists.push({ id: mined, name: 'MINED – CURRICULUM UPDATES', closed: false });
  state.cards.push(reference);
  const response = await call();
  assert.equal(response.status, 200);
  const list = (await response.json()).lists.find(item => item.role === 'mined');
  assert.equal(list.cards[0].due, reference.due);
  assert.equal(list.cards[0].description, reference.desc);
  assert.ok(state.calls.every(call => call.options.method === 'GET'));
  state.user = { id: '22222222-2222-4222-8222-222222222222', roles: ['ADMIN'] };
  assert.equal((await call()).status, 403);
});

test('write access is separate, owner-only, and preserves read-only fallback', async t => {
  const { state, call, complete } = await fixture(t);
  const id = state.cards[0].id;
  let result = await (await call()).json();
  assert.equal(result.writeAvailable, false);
  assert.equal(result.writeStatus, 'not-configured');
  assert.equal((await complete(id, todo)).status, 503);
  state.env.TEACHER_PLANNER_TRELLO_WRITE_TOKEN = 'invalid';
  assert.equal((await (await call()).json()).writeStatus, 'invalid-configuration');
  state.env.TEACHER_PLANNER_TRELLO_WRITE_TOKEN = '9'.repeat(64);
  state.writePermissions[0].write = false;
  result = await (await call()).json();
  assert.equal(result.writeAvailable, false);
  assert.equal(result.writeStatus, 'permission-unavailable');
  assert.equal((await complete(id, todo)).status, 503);
  state.writePermissions[0].write = true;
  result = await (await call()).json();
  assert.equal(result.writeAvailable, true);
  assert.equal(result.writeStatus, 'available');
  state.user = { id: '22222222-2222-4222-8222-222222222222', roles: ['ADMIN'] };
  const count = state.calls.length;
  assert.equal((await complete(id, todo)).status, 403);
  assert.equal(state.calls.length, count);
  assert.ok(!state.calls.some(call => call.options.method === 'PUT'));
});

test('write expiry uses the exact seven-day threshold and never assumes an unknown expiry', () => {
  const now = Date.parse('2026-11-26T00:00:00Z');
  const grant = { permissions: [{ modelType: 'Board', idModel: board, read: true, write: true }] };
  const status = expiry => writeGrantStatus({ ...grant, dateExpires: expiry }, board, now);
  assert.equal(status('2026-12-03T00:00:00.001Z').writeStatus, 'available');
  assert.equal(status('2026-12-03T00:00:00Z').writeStatus, 'expiring-soon');
  assert.equal(status('2026-11-26T00:00:00Z').writeStatus, 'expired');
  assert.equal(status('2026-11-26T00:00:00Z').writeAvailable, false);
  assert.equal(status(null).writeStatus, 'available');
  assert.equal(status(undefined).writeStatus, 'expiry-unknown');
  assert.equal(status('invalid').writeStatus, 'expiry-unknown');
});

test('write expiry and rejected tokens are reported without disrupting read-only data', async t => {
  const { state, call, complete } = await fixture(t);
  state.env.TEACHER_PLANNER_TRELLO_WRITE_TOKEN = '9'.repeat(64);
  state.writeExpiry = new Date(Date.now() + 6 * 86400000).toISOString();
  let response = await call(), result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.writeStatus, 'expiring-soon');
  assert.equal(result.writeExpiresAt, state.writeExpiry);
  assert.equal(result.writeAvailable, true);
  state.writeExpiry = new Date(Date.now() - 1000).toISOString();
  result = await (await call()).json();
  assert.equal(result.writeStatus, 'expired');
  assert.equal(result.writeAvailable, false);
  assert.equal((await complete(state.cards[0].id, todo)).status, 503);
  assert.ok(state.calls.every(call => call.options.method !== 'PUT'));
  state.writeFailure = 401;
  response = await call(); result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.writeStatus, 'expired-or-revoked');
  assert.equal(result.writeAvailable, false);
  assert.equal(result.lists.find(list => list.role === 'todo').cards.length, 1);
  assert.ok(!JSON.stringify(result).includes(state.env.TEACHER_PLANNER_TRELLO_WRITE_TOKEN));
});

test('tasks and meetings are completed in place while preserving all other card data', async t => {
  const { state, complete } = await fixture(t);
  state.env.TEACHER_PLANNER_TRELLO_WRITE_TOKEN = '9'.repeat(64);
  const meetingList = '1'.repeat(24);
  state.lists.push({ id: meetingList, name: 'MEETINGS / APPOINTMENTS', closed: false });
  const meeting = makeCard('4'.repeat(24), meetingList, 'Meeting');
  meeting.desc = 'Start: 2026-11-27T09:00:00+13:00\nSource: https://example.test';
  meeting.attachments = ['attachment']; meeting.checklists = ['checklist']; meeting.comments = ['comment'];
  state.cards.push(meeting);
  for (const card of [state.cards[0], meeting]) {
    const before = structuredClone(card);
    const response = await complete(card.id, card.idList);
    assert.equal(response.status, 200);
    assert.deepEqual(card, { ...before, dueComplete: true, idList: done });
  }
  const writes = state.calls.filter(call => call.options.method === 'PUT');
  assert.equal(writes.length, 4);
  assert.ok(writes.every(call => !call.url.includes(state.env.TEACHER_PLANNER_TRELLO_WRITE_TOKEN) &&
    !call.url.includes(state.env.TEACHER_PLANNER_TRELLO_API_KEY)));
  assert.equal((await complete(meeting.id, meetingList)).status, 200);
  assert.equal(state.calls.filter(call => call.options.method === 'PUT').length, 4);
});

test('MINED, filed, changed-list and foreign-board cards cannot be completed', async t => {
  const { state, complete } = await fixture(t);
  state.env.TEACHER_PLANNER_TRELLO_WRITE_TOKEN = '9'.repeat(64);
  const mined = '7'.repeat(24), filed = '5'.repeat(24);
  state.lists.push({ id: mined, name: 'MINED – CURRICULUM UPDATES', closed: false },
    { id: filed, name: 'DONE – HOLA', closed: false });
  const reference = makeCard('8'.repeat(24), mined, 'Reference');
  state.cards.push(reference);
  assert.equal((await complete(reference.id, mined)).status, 409);
  assert.equal((await complete(reference.id, todo)).status, 409);
  assert.equal((await complete(reference.id, filed)).status, 409);
  state.cards[0].idBoard = '6'.repeat(24);
  assert.equal((await complete(state.cards[0].id, todo)).status, 409);
  assert.equal(state.calls.filter(call => call.options.method === 'PUT').length, 0);
});

test('partial and uncertain writes report actual state and retry without duplicate cards', async t => {
  const { state, complete } = await fixture(t);
  state.env.TEACHER_PLANNER_TRELLO_WRITE_TOKEN = '9'.repeat(64);
  const card = state.cards[0], id = card.id;
  state.partial = 'complete';
  let response = await complete(id, todo);
  assert.equal(response.status, 502);
  assert.match((await response.json()).error, /marked complete in the original list/);
  state.partial = '';
  assert.equal((await complete(id, todo)).status, 200);
  assert.equal(card.idList, done);
  assert.equal(card.dueComplete, true);
  assert.equal(state.cards.filter(item => item.id === id).length, 1);
  card.idList = todo; card.dueComplete = false; state.partial = 'move';
  response = await complete(id, todo);
  assert.match((await response.json()).error, /not marked complete in general DONE/);
  state.partial = '';
  assert.equal((await complete(id, done)).status, 200);
  assert.equal(card.dueComplete, true);
  card.idList = todo; card.dueComplete = false; state.lostResponse = true;
  response = await complete(id, todo);
  assert.match((await response.json()).error, /marked complete in general DONE/);
  state.lostResponse = false;
  const writes = state.calls.filter(call => call.options.method === 'PUT').length;
  assert.equal((await complete(id, todo)).status, 200);
  assert.equal(state.calls.filter(call => call.options.method === 'PUT').length, writes);
});

test('duplicate completion requests for one card are rejected while a write is in flight', async t => {
  const { state, complete } = await fixture(t);
  state.env.TEACHER_PLANNER_TRELLO_WRITE_TOKEN = '9'.repeat(64);
  let release;
  state.holdWrite = new Promise(resolve => { release = resolve; });
  const first = complete(state.cards[0].id, todo);
  while (!state.calls.some(call => call.options.method === 'PUT')) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal((await complete(state.cards[0].id, todo)).status, 409);
  release();
  assert.equal((await first).status, 200);
  assert.equal(state.calls.filter(call => call.options.method === 'PUT').length, 2);
});

test('a card is never moved if Trello does not confirm its completion flag', async t => {
  const { state, complete } = await fixture(t);
  state.env.TEACHER_PLANNER_TRELLO_WRITE_TOKEN = '9'.repeat(64);
  state.ignoreComplete = true;
  const response = await complete(state.cards[0].id, todo);
  assert.equal(response.status, 502);
  assert.match((await response.json()).error, /not marked complete in the original list/);
  assert.equal(state.cards[0].idList, todo);
  assert.equal(state.calls.filter(call => call.options.method === 'PUT').length, 1);
});

test('completion endpoint inherits the Planner session CSRF check', async t => {
  const app = express();
  app.use(session({ secret: 'mock-csrf-completion-test', resave: false, saveUninitialized: false }));
  app.use((req, _res, next) => { req.user = { id: owner, roles: ['Teacher'] }; next(); });
  app.use(createModuleRouter({ env: { ...env }, query: async () => ({ rows: [] }) }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/planner/`;
  const auth = await fetch(base + 'session'), csrf = (await auth.json()).csrf;
  const cookie = auth.headers.get('set-cookie').split(';')[0];
  const call = token => fetch(base + 'todo-trello/cards/' + '2'.repeat(24) + '/complete', {
    method: 'POST', headers: { cookie, 'Content-Type': 'application/json', 'x-planner-csrf': token },
    body: JSON.stringify({ listId: todo })
  });
  assert.equal((await call('wrong')).status, 403);
  assert.equal((await call(csrf)).status, 503);
});

test('ambiguous lists, unsafe cards, expired tokens and rate limits fail explicitly', async t => {
  const { state, call } = await fixture(t);
  state.lists.push({ id: '4'.repeat(24), name: 'to do', closed: false });
  assert.match((await (await call()).json()).error, /duplicate/);
  state.lists.pop();
  state.cards[0].url = 'https://example.com/c/AbCd1234';
  assert.equal((await call()).status, 502);
  state.failure = 401;
  assert.match((await (await call()).json()).error, /expired/);
  state.failure = 429;
  assert.match((await (await call()).json()).error, /rate-limiting/);
});

test('completion today requires a matching, current Trello completion action', async () => {
  const id = '1'.repeat(24), now = new Date('2026-11-26T04:00:00Z');
  const action = { type: 'updateCard', date: '2026-11-25T12:00:00Z',
    data: { card: { id, dueComplete: true }, old: { dueComplete: false } } };
  assert.deepEqual(await completionToday(async () => [action], { id, dueComplete: true }, now),
    { completedAt: action.date, completionActivity: 'verified' });
  assert.equal((await completionToday(async () => [{ ...action, date: '2026-11-24T12:00:00Z' }],
    { id, dueComplete: true }, now)).completionActivity, 'unknown');
  assert.equal((await completionToday(async () => [action], { id, dueComplete: false }, now)).completionActivity, 'unknown');
  await assert.rejects(completionToday(async () => [{ ...action, data: { card: { id: '2'.repeat(24) } } }],
    { id, dueComplete: true }, now), /Invalid card activity/);
});

test('completion activity follows pages until it finds a verified transition', async () => {
  const id = '1'.repeat(24), date = '2026-11-26T04:00:00Z', pages = [];
  const unrelated = { type: 'updateCard', date, data: { card: { id }, old: { name: 'previous' } } };
  const result = await completionToday(async (_path, query) => {
    pages.push(query.page);
    return query.page === '0' ? Array.from({ length: 100 }, () => unrelated) :
      [{ type: 'updateCard', date, data: { card: { id, dueComplete: true }, old: { dueComplete: false } } }];
  }, { id, dueComplete: true }, new Date(date));
  assert.deepEqual(pages, ['0', '1']);
  assert.equal(result.completionActivity, 'verified');
});

test('same-day moves from project lists to DONE retain their verified responsibility', async () => {
  const id = '1'.repeat(24), date = '2026-11-26T04:00:00Z';
  for (const origin of ['APP BUILD', 'CURRICULUM DEVELOPMENT']) {
    const actions = [
      { type: 'updateCard', date, data: { card: { id }, listBefore: { name: origin }, listAfter: { name: 'DONE' } } },
      { type: 'updateCard', date, data: { card: { id, dueComplete: true }, old: { dueComplete: false } } }
    ];
    assert.deepEqual(await completionToday(async () => actions, { id, dueComplete: true }, new Date(date)),
      { completedAt: date, completionActivity: 'verified', originResponsibility: origin });
  }
});
