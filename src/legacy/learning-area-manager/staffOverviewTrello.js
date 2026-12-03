const { cardLink, hasReadOnlyBoardGrant, createTrelloReader } = require('../teacher-planner/trelloRead');

const BOARD_ID = '6b020b3780a1adbed48fd7a8';
const BOARD_NAME = 'School Email ToDo';
const BOARD_SHORT_LINK = 'QsFC8J3m';
const LIST_ID = '6b1140cbf127a27aa438d58e';
const LIST_NAME = 'Staff Overview';
const ID = /^[0-9a-f]{24}$/i;

async function readStaffOverviewCards({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const key = env.TEACHER_PLANNER_TRELLO_API_KEY;
  const token = env.TEACHER_PLANNER_TRELLO_TOKEN;
  if (!/^[0-9a-f]{32}$/i.test(key || '') || !/^[A-Za-z0-9_-]{32,512}$/.test(token || '')) {
    throw Object.assign(new Error('Staff Overview is unavailable.'), { status: 503 });
  }

  const read = createTrelloReader({ key, token, fetchImpl });
  const [board, grant] = await Promise.all([
    read('boards/' + BOARD_ID, { fields: 'id,name,shortLink,closed' }),
    read('tokens/' + encodeURIComponent(token), { fields: 'permissions' })
  ]);
  if (board?.id !== BOARD_ID || board.name !== BOARD_NAME || board.shortLink !== BOARD_SHORT_LINK || board.closed !== false ||
      !hasReadOnlyBoardGrant(grant, BOARD_ID)) {
    throw Object.assign(new Error('Staff Overview is unavailable.'), { status: 502 });
  }

  const list = await read('lists/' + LIST_ID, { fields: 'id,idBoard,name,closed' });
  if (list?.id !== LIST_ID || list.idBoard !== BOARD_ID || list.name !== LIST_NAME || list.closed !== false) {
    throw Object.assign(new Error('Staff Overview is unavailable.'), { status: 502 });
  }

  const cards = await read('lists/' + LIST_ID + '/cards', {
    filter: 'open', fields: 'id,idList,idBoard,name,url,closed,pos'
  });
  if (!Array.isArray(cards) || cards.length > 200 || !cards.every(card =>
    card && ID.test(card.id) && card.idList === LIST_ID && card.idBoard === BOARD_ID &&
    typeof card.name === 'string' && card.name.trim().length > 0 && card.name.length <= 1000 &&
    typeof card.url === 'string' && typeof card.closed === 'boolean' && Number.isFinite(card.pos))) {
    throw Object.assign(new Error('Staff Overview is unavailable.'), { status: 502 });
  }

  return cards.map((card, index) => ({ card, index }))
    .filter(({ card }) => !card.closed)
    .sort((left, right) => left.card.pos - right.card.pos || left.index - right.index)
    .map(({ card }) => ({ title: card.name, url: cardLink(card.url) }));
}

module.exports = { BOARD_ID, BOARD_NAME, BOARD_SHORT_LINK, LIST_ID, LIST_NAME, readStaffOverviewCards };
