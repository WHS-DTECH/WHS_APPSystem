const { cardLink, hasReadOnlyBoardGrant, createTrelloReader, cardChecklists } = require('../teacher-planner/trelloRead');
const { writeGrantStatus } = require('../teacher-planner/todoTrello');

const BOARD_ID = '6b020b3780a1adbed48fd7a8';
const BOARD_SHORT_LINK = 'QsFC8J3m';
const LIST_ID = '6b1140cbf127a27aa438d58e';
const LIST_NAME = 'Staff Overview';
const ID = /^[0-9a-f]{24}$/i;

async function staffOverviewContext({ env = process.env, fetchImpl = globalThis.fetch } = {}, writable = false) {
  const key = env.TEACHER_PLANNER_TRELLO_API_KEY;
  const token = writable ? env.TEACHER_PLANNER_TRELLO_WRITE_TOKEN : env.TEACHER_PLANNER_TRELLO_TOKEN;
  if (!/^[0-9a-f]{32}$/i.test(key || '') || !/^[A-Za-z0-9_-]{32,512}$/.test(token || '')) {
    throw Object.assign(new Error('Staff Overview is unavailable.'), { status: 503 });
  }

  const trelloRead = createTrelloReader({ key, token, fetchImpl });
  async function read(stage, path, fields) {
    try { return await trelloRead(path, fields); }
    catch (error) {
      throw Object.assign(new Error('Staff Overview is unavailable.'), {
        status: 502, code: stage + '_read_failed',
        upstreamStatus: Number.isInteger(error.status) ? error.status : undefined
      });
    }
  }
  const [board, grant] = await Promise.all([
    read('board', 'boards/' + BOARD_ID, { fields: 'id,shortLink,closed' }),
    read('grant', 'tokens/' + encodeURIComponent(token), { fields: writable ? 'permissions,dateExpires' : 'permissions' })
  ]);
  if (board?.id !== BOARD_ID || board.shortLink !== BOARD_SHORT_LINK || board.closed !== false) {
    throw Object.assign(new Error('Staff Overview is unavailable.'), { status: 502, code: 'board_mismatch' });
  }
  if (!(writable ? writeGrantStatus(grant, BOARD_ID).writeAvailable : hasReadOnlyBoardGrant(grant, BOARD_ID))) {
    throw Object.assign(new Error('Staff Overview is unavailable.'), { status: 502, code: 'grant_mismatch' });
  }

  const list = await read('list', 'lists/' + LIST_ID, { fields: 'id,idBoard,name,closed' });
  if (list?.id !== LIST_ID || list.idBoard !== BOARD_ID || list.name !== LIST_NAME || list.closed !== false) {
    throw Object.assign(new Error('Staff Overview is unavailable.'), { status: 502, code: 'list_mismatch' });
  }
  return { read: (path, fields) => read('cards', path, fields), key, token, fetchImpl };
}

async function readStaffOverviewCards(options) {
  const { read } = await staffOverviewContext(options);
  const cards = await read('lists/' + LIST_ID + '/cards', {
    filter: 'open', fields: 'id,idList,idBoard,name,url,closed,pos'
  });
  if (!Array.isArray(cards) || !cards.every(card =>
    card && ID.test(card.id) && card.idList === LIST_ID && card.idBoard === BOARD_ID &&
    typeof card.name === 'string' && card.name.trim().length > 0 &&
    typeof card.url === 'string' && typeof card.closed === 'boolean' && Number.isFinite(card.pos))) {
    throw Object.assign(new Error('Staff Overview is unavailable.'), { status: 502, code: 'invalid_cards' });
  }

  return cards.map((card, index) => ({ card, index }))
    .filter(({ card }) => !card.closed)
    .sort((left, right) => left.card.pos - right.card.pos || left.index - right.index)
    .map(({ card }) => ({ id: card.id, title: card.name, url: cardLink(card.url) }));
}

async function activeStaffCard(read, cardId) {
  if (!ID.test(cardId)) throw Object.assign(new Error('Invalid staff card.'), { status: 400 });
  const card = await read('cards/' + cardId, { fields: 'id,idList,idBoard,closed' });
  if (card?.id !== cardId || card.idBoard !== BOARD_ID || card.idList !== LIST_ID || card.closed !== false) {
    throw Object.assign(new Error('This card is no longer in Staff Overview. Refresh the page.'), { status: 409 });
  }
}

async function readStaffOverviewChecklists(cardId, options) {
  const { read } = await staffOverviewContext(options);
  await activeStaffCard(read, cardId);
  return cardChecklists(read, cardId);
}

async function updateStaffOverviewItem({ cardId, checklistId, itemId, state, expectedState }, options) {
  if (![cardId, checklistId, itemId].every(value => ID.test(value)) ||
      ![state, expectedState].every(value => ['complete', 'incomplete'].includes(value))) {
    throw Object.assign(new Error('Invalid checklist change.'), { status: 400 });
  }
  const { read, key, token, fetchImpl } = await staffOverviewContext(options, true);
  await activeStaffCard(read, cardId);
  const lists = await cardChecklists(read, cardId);
  const item = lists.find(list => list.id === checklistId)?.checkItems.find(entry => entry.id === itemId);
  if (!item || item.state !== expectedState) {
    throw Object.assign(new Error('The checklist changed in Trello. Refresh it before saving.'), { status: 409 });
  }
  const response = await fetchImpl('https://api.trello.com/1/cards/' + cardId + '/checkItem/' + itemId, {
    method: 'PUT', redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { Accept: 'application/json', 'Content-Type': 'application/json',
      Authorization: `OAuth oauth_consumer_key="${key}", oauth_token="${token}"` },
    body: JSON.stringify({ state })
  });
  if (!response.ok) throw new Error('Trello checklist update failed.');
  await activeStaffCard(read, cardId);
  const saved = await cardChecklists(read, cardId);
  if (saved.find(list => list.id === checklistId)?.checkItems.find(entry => entry.id === itemId)?.state !== state) {
    throw new Error('Trello did not confirm the checklist change.');
  }
  return saved;
}

module.exports = { BOARD_ID, BOARD_SHORT_LINK, LIST_ID, LIST_NAME,
  readStaffOverviewCards, readStaffOverviewChecklists, updateStaffOverviewItem };
