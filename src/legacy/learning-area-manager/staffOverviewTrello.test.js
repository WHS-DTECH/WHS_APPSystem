const test = require('node:test');
const assert = require('node:assert/strict');
const {
  BOARD_ID, BOARD_SHORT_LINK, LIST_ID, LIST_NAME, readStaffOverviewCards,
  readStaffOverviewChecklists, updateStaffOverviewItem
} = require('./staffOverviewTrello');

const env = {
  TEACHER_PLANNER_TRELLO_API_KEY: 'a'.repeat(32),
  TEACHER_PLANNER_TRELLO_TOKEN: 't'.repeat(32),
  TEACHER_PLANNER_TRELLO_WRITE_TOKEN: 'w'.repeat(32)
};

function trelloFixture() {
  const calls = [];
  const cards = [
    { id: '1'.repeat(24), idBoard: BOARD_ID, idList: LIST_ID, name: 'Later card',
      url: 'https://trello.com/c/later1/later-card', closed: false, pos: 2048 },
    { id: '2'.repeat(24), idBoard: BOARD_ID, idList: LIST_ID, name: 'Earlier card',
      url: 'https://trello.com/c/early1/earlier-card', closed: false, pos: 1024 },
    { id: '3'.repeat(24), idBoard: BOARD_ID, idList: LIST_ID, name: 'Archived card',
      url: 'https://trello.com/c/archive1/archived-card', closed: true, pos: 512 }
  ];
  const checklists = [{ id: '4'.repeat(24), idCard: cards[0].id, name: 'Tasks', pos: 1,
    checkItems: [{ id: '5'.repeat(24), name: 'Review unit', state: 'incomplete', pos: 1 }] }];
  const fetchImpl = async (input, options) => {
    const url = new URL(input);
    calls.push({ url, options });
    let body;
    if (url.pathname === '/1/boards/' + BOARD_ID) {
      body = { id: BOARD_ID, shortLink: BOARD_SHORT_LINK, closed: false };
    } else if (url.pathname === '/1/tokens/' + env.TEACHER_PLANNER_TRELLO_TOKEN) {
      body = { permissions: [{ modelType: 'board', idModel: BOARD_ID, read: true, write: false }] };
    } else if (url.pathname === '/1/tokens/' + env.TEACHER_PLANNER_TRELLO_WRITE_TOKEN) {
      body = { permissions: [{ modelType: 'board', idModel: BOARD_ID, read: true, write: true }], dateExpires: null };
    } else if (url.pathname === '/1/lists/' + LIST_ID) {
      body = { id: LIST_ID, idBoard: BOARD_ID, name: LIST_NAME, closed: false };
    } else if (url.pathname === '/1/lists/' + LIST_ID + '/cards') {
      body = cards;
    } else if (url.pathname === '/1/cards/' + cards[0].id) {
      body = cards[0];
    } else if (url.pathname === '/1/cards/' + cards[0].id + '/checklists') {
      body = checklists;
    } else if (url.pathname === '/1/cards/' + cards[0].id + '/checkItem/' + checklists[0].checkItems[0].id &&
        options.method === 'PUT') {
      checklists[0].checkItems[0].state = JSON.parse(options.body).state;
      body = checklists[0].checkItems[0];
    } else {
      throw new Error('Unexpected Trello request: ' + url.pathname);
    }
    return { ok: true, json: async () => body };
  };
  return { calls, cards, checklists, fetchImpl };
}

test('reads only the configured Staff Overview list, returns active cards in Trello order, and refreshes', async () => {
  const fixture = trelloFixture();
  const cards = await readStaffOverviewCards({ env, fetchImpl: fixture.fetchImpl });
  assert.deepEqual(cards, [
    { id: '2'.repeat(24), title: 'Earlier card', url: 'https://trello.com/c/early1/earlier-card' },
    { id: '1'.repeat(24), title: 'Later card', url: 'https://trello.com/c/later1/later-card' }
  ]);
  assert.ok(fixture.calls.every(({ options }) => options.method === 'GET'));
  const cardCalls = fixture.calls.filter(({ url }) => url.pathname.includes('/cards'));
  assert.equal(cardCalls.length, 1);
  assert.equal(cardCalls[0].url.pathname, '/1/lists/' + LIST_ID + '/cards');
  assert.equal(cardCalls[0].url.searchParams.get('filter'), 'open');

  fixture.cards[0].name = 'Changed in Trello';
  const refreshed = await readStaffOverviewCards({ env, fetchImpl: fixture.fetchImpl });
  assert.equal(refreshed[1].title, 'Changed in Trello');
});

test('fails closed when the verified list identity or read-only grant does not match', async () => {
  const fixture = trelloFixture();
  const invalidListFetch = async (input, options) => {
    const url = new URL(input);
    if (url.pathname === '/1/lists/' + LIST_ID) {
      return { ok: true, json: async () => ({ id: LIST_ID, idBoard: BOARD_ID, name: 'Different list', closed: false }) };
    }
    return fixture.fetchImpl(input, options);
  };
  await assert.rejects(readStaffOverviewCards({ env, fetchImpl: invalidListFetch }), /unavailable/);

  const invalidGrantFetch = async (input, options) => {
    const url = new URL(input);
    if (url.pathname === '/1/tokens/' + env.TEACHER_PLANNER_TRELLO_TOKEN) {
      return { ok: true, json: async () => ({ permissions: [{ modelType: 'board', idModel: BOARD_ID, read: true, write: true }] }) };
    }
    return fixture.fetchImpl(input, options);
  };
  await assert.rejects(readStaffOverviewCards({ env, fetchImpl: invalidGrantFetch }), /unavailable/);
});

test('reports missing server-side credentials without making a Trello request', async () => {
  let called = false;
  await assert.rejects(readStaffOverviewCards({
    env: {},
    fetchImpl: async () => { called = true; }
  }), error => error.status === 503 && /unavailable/.test(error.message));
  assert.equal(called, false);
});

test('upstream failures identify the read stage without exposing credentials or upstream messages', async () => {
  await assert.rejects(readStaffOverviewCards({
    env, fetchImpl: async () => { throw Object.assign(new Error(env.TEACHER_PLANNER_TRELLO_TOKEN), { status: 404 }); }
  }), error => {
    assert.equal(error.code, 'board_read_failed');
    assert.equal(error.upstreamStatus, 404);
    assert.ok(!error.message.includes(env.TEACHER_PLANNER_TRELLO_TOKEN));
    return true;
  });

});

test('board identity uses immutable identifiers rather than a mutable display name', async () => {
  const fixture = trelloFixture();
  const fetchImpl = async (input, options) => {
    if (new URL(input).pathname === '/1/boards/' + BOARD_ID) {
      return { ok: true, json: async () => ({
        id: BOARD_ID, shortLink: BOARD_SHORT_LINK, name: 'Renamed board', closed: false
      }) };
    }
    return fixture.fetchImpl(input, options);
  };
  assert.equal((await readStaffOverviewCards({ env, fetchImpl })).length, 2);
  for (const change of [{ id: 'f'.repeat(24) }, { shortLink: 'different' }, { closed: true }]) {
    await assert.rejects(readStaffOverviewCards({ env, fetchImpl: async (input, options) =>
      new URL(input).pathname === '/1/boards/' + BOARD_ID
        ? { ok: true, json: async () => ({ id: BOARD_ID, shortLink: BOARD_SHORT_LINK, closed: false, ...change }) }
        : fixture.fetchImpl(input, options)
    }), error => error.code === 'board_mismatch');
  }
});

test('checklists read original items and tick and untick only the verified Staff Overview card', async () => {
  const fixture = trelloFixture();
  const options = { env, fetchImpl: fixture.fetchImpl };
  const cardId = fixture.cards[0].id, checklistId = fixture.checklists[0].id;
  const itemId = fixture.checklists[0].checkItems[0].id;
  assert.equal((await readStaffOverviewChecklists(cardId, options))[0].checkItems[0].state, 'incomplete');
  const change = { cardId, checklistId, itemId, state: 'complete', expectedState: 'incomplete' };
  assert.equal((await updateStaffOverviewItem(change, options))[0].checkItems[0].state, 'complete');
  await updateStaffOverviewItem({ ...change, state: 'incomplete', expectedState: 'complete' }, options);
  const writes = fixture.calls.filter(call => call.options.method !== 'GET');
  assert.equal(writes.length, 2);
  assert.deepEqual(writes.map(call => JSON.parse(call.options.body)), [{ state: 'complete' }, { state: 'incomplete' }]);
  assert.ok(writes.every(call => call.url.pathname === '/1/cards/' + cardId + '/checkItem/' + itemId));
  assert.ok(writes.every(call => call.options.headers.Authorization.includes(env.TEACHER_PLANNER_TRELLO_WRITE_TOKEN)));
});

test('checklist writes reject stale state, other cards, moved or archived cards and missing writer', async () => {
  const fixture = trelloFixture();
  const options = { env, fetchImpl: fixture.fetchImpl };
  const change = { cardId: fixture.cards[0].id, checklistId: fixture.checklists[0].id,
    itemId: fixture.checklists[0].checkItems[0].id, state: 'complete', expectedState: 'complete' };
  await assert.rejects(updateStaffOverviewItem(change, options), error => error.status === 409);
  change.expectedState = 'incomplete';
  await assert.rejects(updateStaffOverviewItem({ ...change, itemId: '6'.repeat(24) }, options), error => error.status === 409);
  fixture.cards[0].idList = 'f'.repeat(24);
  await assert.rejects(readStaffOverviewChecklists(change.cardId, options), error => error.status === 409);
  await assert.rejects(updateStaffOverviewItem(change, options), error => error.status === 409);
  fixture.cards[0].idList = LIST_ID;
  fixture.cards[0].closed = true;
  await assert.rejects(updateStaffOverviewItem(change, options), error => error.status === 409);
  fixture.cards[0].closed = false;
  await assert.rejects(updateStaffOverviewItem(change, {
    ...options, env: { ...env, TEACHER_PLANNER_TRELLO_WRITE_TOKEN: '' }
  }), error => error.status === 503);
  for (const grant of [
    { permissions: [{ modelType: 'board', idModel: BOARD_ID, read: true, write: false }], dateExpires: null },
    { permissions: [{ modelType: 'board', idModel: BOARD_ID, read: true, write: true }], dateExpires: '2000-01-01T00:00:00Z' }
  ]) {
    await assert.rejects(updateStaffOverviewItem(change, { env, fetchImpl: (input, config) =>
      new URL(input).pathname === '/1/tokens/' + env.TEACHER_PLANNER_TRELLO_WRITE_TOKEN
        ? Promise.resolve({ ok: true, json: async () => grant }) : fixture.fetchImpl(input, config)
    }), error => error.code === 'grant_mismatch');
  }
  assert.equal(fixture.calls.filter(call => call.options.method !== 'GET').length, 0);
});

test('a checklist write must be confirmed by a fresh Trello read', async () => {
  const fixture = trelloFixture();
  await assert.rejects(updateStaffOverviewItem({
    cardId: fixture.cards[0].id, checklistId: fixture.checklists[0].id,
    itemId: fixture.checklists[0].checkItems[0].id, state: 'complete', expectedState: 'incomplete'
  }, { env, fetchImpl: (input, options) => options.method === 'PUT'
    ? Promise.resolve({ ok: true }) : fixture.fetchImpl(input, options) }), /did not confirm/);
});
