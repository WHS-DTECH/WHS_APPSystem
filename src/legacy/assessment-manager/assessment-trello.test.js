const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createAssessmentTrello, createAssessmentTrelloRouter } = require('./assessmentTrello');

const owner = '11111111-1111-4111-8111-111111111111';
const board = 'a'.repeat(24), todo = 'b'.repeat(24), done = 'c'.repeat(24), filed = 'd'.repeat(24);
const moderationId = '1'.repeat(24), manualId = '2'.repeat(24);
const recordId = '22222222-2222-4222-8222-222222222222';
const env = { TEACHER_PLANNER_TRELLO_OWNER_ID: owner, TEACHER_PLANNER_TRELLO_API_KEY: 'a'.repeat(32),
  TEACHER_PLANNER_TRELLO_TOKEN: 'b'.repeat(64), TEACHER_PLANNER_TRELLO_WRITE_TOKEN: 'c'.repeat(64) };
const description = (key, mode) => `Source module: WHS Assessment Manager\nTask key: assessment-manager:2026:${key}\nResponsibility: MODERATION\nCompletion mode: ${mode}`;

async function fixture(t) {
  const state = {
    user: { id: owner }, calls: [], records: [{ entry_key: recordId, content: {
      standardNumber: '91903', standardTitle: 'Example standard', internal: '{}'
    } }],
    cards: [
      { id: moderationId, idBoard: board, idList: todo, name: 'Moderate 91903 - Example standard',
        desc: description('91903', 'Assessment Manager moderation record'), due: '2026-11-25T10:59:00Z',
        dueComplete: false, closed: false, url: 'https://trello.com/c/guPQV6Wl' },
      { id: manualId, idBoard: board, idList: filed, name: 'Assessment plan',
        desc: description('plan-2027', 'Manual'), due: null,
        dueComplete: true, closed: false, url: 'https://trello.com/c/UWhwm9MD' }
    ],
    lists: [{ id: todo, name: 'TO DO', closed: false }, { id: done, name: 'DONE', closed: false },
      { id: filed, name: 'DONE - MODERATION', closed: false }], checklists: [], actions: []
  };
  const query = async (_sql, params) => {
    if (state.dbFailure) throw new Error('Database unavailable');
    assert.deepEqual(params, [owner, 2026]);
    return { rows: state.records };
  };
  const fetchImpl = async (url, options) => {
    state.calls.push({ url, method: options.method });
    if (state.trelloFailure) return new Response('', { status: 503 });
    const path = new URL(url).pathname;
    if (path.startsWith('/1/tokens/')) {
      const writer = path.endsWith(env.TEACHER_PLANNER_TRELLO_WRITE_TOKEN);
      return Response.json({ permissions: [{ modelType: 'Board', idModel: board, read: true, write: writer }], dateExpires: null });
    }
    if (path === '/1/boards/QsFC8J3m') return Response.json({ id: board, shortLink: 'QsFC8J3m', closed: false });
    if (path === '/1/boards/QsFC8J3m/cards') return Response.json(state.cards);
    if (path === '/1/boards/QsFC8J3m/lists') return Response.json(state.lists);
    const lists = /^\/1\/cards\/([0-9a-f]{24})\/checklists$/.exec(path);
    if (lists) return Response.json(state.checklists.filter(list => list.idCard === lists[1]));
    if (/^\/1\/cards\/[0-9a-f]{24}\/actions$/.test(path)) return Response.json(state.actions);
    const item = /^\/1\/cards\/([0-9a-f]{24})\/checkItem\/([0-9a-f]{24})$/.exec(path);
    if (item && options.method === 'PUT') {
      const entry = state.checklists.filter(list => list.idCard === item[1])
        .flatMap(list => list.checkItems).find(value => value.id === item[2]);
      if (!entry) return new Response('', { status: 404 });
      Object.assign(entry, JSON.parse(options.body));
      return Response.json(entry);
    }
    const match = /^\/1\/cards\/([0-9a-f]{24})$/.exec(path);
    if (match) {
      const card = state.cards.find(value => value.id === match[1]);
      if (!card) return new Response('', { status: 404 });
      if (options.method === 'PUT' && !state.ignoreWrites) Object.assign(card, JSON.parse(options.body));
      return Response.json(card);
    }
    throw new Error('Unexpected mocked Trello endpoint: ' + path);
  };
  const service = createAssessmentTrello({ env, query, fetchImpl });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = state.user; next(); });
  app.use('/tasks', createAssessmentTrelloRouter(service));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/tasks/2026`;
  return { state, request: (path = '', method = 'GET', body) => fetch(base + path, { method,
    ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) }) };
}

test('reads owner tasks across active and filed lists and preserves Trello deadlines', async t => {
  const { state, request } = await fixture(t);
  const response = await request();
  assert.equal(response.status, 200);
  const { tasks } = await response.json();
  assert.equal(tasks.length, 2);
  assert.equal(tasks[0].due, state.cards[0].due);
  assert.equal(tasks[0].recordId, recordId);
  assert.equal(tasks[0].completed, false);
  assert.equal(tasks[1].completed, true);
  state.cards[0].due = '2026-12-01T10:59:00Z';
  assert.equal((await (await request()).json()).tasks[0].due, state.cards[0].due);
  state.user = { id: '33333333-3333-4333-8333-333333333333' };
  const calls = state.calls.length;
  assert.equal((await request()).status, 403);
  assert.equal(state.calls.length, calls);
});

test('moderation requires a unique verified source; direct Trello ticks are flagged, not trusted or reversed', async t => {
  const { state, request } = await fixture(t);
  state.cards[0].dueComplete = true;
  let task = (await (await request()).json()).tasks[0];
  assert.equal(task.completed, false);
  assert.match(task.warning, /not confirmed/);
  assert.equal((await request('/reconcile', 'POST')).status, 200);
  assert.equal(state.cards[0].dueComplete, true);
  state.cards[0].dueComplete = false;
  state.records[0].content.internal = JSON.stringify({ verificationDate: '2026-11-20' });
  state.records.push({ ...state.records[0], entry_key: '44444444-4444-4444-8444-444444444444' });
  task = (await (await request()).json()).tasks[0];
  assert.match(task.warning, /ambiguous/);
  await request('/reconcile', 'POST');
  assert.equal(state.cards[0].dueComplete, false);
  state.records.pop();
  state.cards[0].name = 'Moderate 91903 - Different standard';
  task = (await (await request()).json()).tasks[0];
  assert.match(task.warning, /title/);
  await request('/reconcile', 'POST');
  assert.equal(state.cards[0].dueComplete, false);
  state.cards[0].name = 'Moderate 91903 - Example standard';
  await request('/reconcile', 'POST');
  assert.equal(state.cards[0].dueComplete, true);
  assert.equal(state.cards[0].idList, done);
  const writes = state.calls.filter(call => call.method === 'PUT').length;
  await request('/reconcile', 'POST');
  assert.equal(state.calls.filter(call => call.method === 'PUT').length, writes);
});

test('duplicate task keys and source failures never cause completion', async t => {
  const { state, request } = await fixture(t);
  state.records[0].content.internal = JSON.stringify({ verificationDate: '2026-11-20' });
  state.cards.push({ ...state.cards[0], id: '3'.repeat(24) });
  const tasks = (await (await request()).json()).tasks;
  assert.match(tasks[0].warning, /More than one/);
  await request('/reconcile', 'POST');
  assert.ok(state.cards.filter(card => card.id !== manualId).every(card => !card.dueComplete));
  state.cards.pop();
  state.dbFailure = true;
  assert.equal((await request('/reconcile', 'POST')).status, 502);
  assert.equal(state.cards[0].dueComplete, false);
  state.dbFailure = false; state.trelloFailure = true;
  assert.equal((await request()).status, 503);
});

test('manual completion confirms incomplete checklists and undo restores an active list', async t => {
  const { state, request } = await fixture(t);
  assert.equal((await request('/cards/' + manualId, 'PUT', { expected: true, completed: false })).status, 200);
  assert.equal(state.cards[1].idList, todo);
  assert.equal(state.cards[1].dueComplete, false);
  state.checklists.push({ id: '4'.repeat(24), idCard: manualId, name: 'Steps',
    checkItems: [{ id: '5'.repeat(24), name: 'First step', state: 'incomplete' }] });
  let response = await request('/cards/' + manualId, 'PUT', { expected: false, completed: true });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).incompleteChecklists, true);
  assert.equal(state.cards[1].dueComplete, false);
  response = await request('/cards/' + manualId, 'PUT', { expected: false, completed: true, allowIncomplete: true });
  assert.equal(response.status, 200);
  assert.equal(state.cards[1].idList, done);
  assert.equal(state.cards[1].dueComplete, true);
  assert.equal((await request('/cards/' + manualId, 'PUT', { expected: false, completed: false })).status, 409);
  assert.equal((await request('/cards/' + moderationId, 'PUT', { expected: false, completed: true })).status, 409);
});

test('a Trello write that is not confirmed does not report success', async t => {
  const { state, request } = await fixture(t);
  state.ignoreWrites = true;
  assert.equal((await request('/cards/' + manualId, 'PUT', { expected: true, completed: false })).status, 502);
  assert.equal(state.cards[1].dueComplete, true);
  state.records[0].content.internal = JSON.stringify({ verificationDate: '2026-11-20' });
  assert.equal((await request('/reconcile', 'POST')).status, 502);
  assert.equal(state.cards[0].dueComplete, false);
});

test('checklist operations are restricted to identified Assessment Manager cards and verified after writes', async t => {
  const { state, request } = await fixture(t);
  const checklist = '4'.repeat(24), item = '5'.repeat(24);
  state.checklists.push({ id: checklist, idCard: manualId, name: 'Steps',
    checkItems: [{ id: item, name: 'First step', state: 'incomplete' }] });
  const path = '/cards/' + manualId + '/checklists/' + checklist + '/items/' + item;
  assert.equal((await request('/cards/' + manualId + '/details')).status, 200);
  assert.equal((await request(path, 'PUT', { expectedState: 'incomplete', state: 'complete' })).status, 200);
  assert.equal(state.checklists[0].checkItems[0].state, 'complete');
  assert.equal((await request(path, 'PUT', { expectedState: 'incomplete', state: 'complete' })).status, 409);
  state.cards[1].desc = 'Not an Assessment Manager card';
  assert.equal((await request('/cards/' + manualId + '/details')).status, 409);
});
