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
    read('board', 'boards/' + BOARD_ID, { fields: 'id,name,shortLink,closed' }),
    read('grant', 'tokens/' + encodeURIComponent(token), { fields: 'permissions' })
  ]);
  if (board?.id !== BOARD_ID || board.name !== BOARD_NAME || board.shortLink !== BOARD_SHORT_LINK || board.closed !== false) {
    throw Object.assign(new Error('Staff Overview is unavailable.'), { status: 502, code: 'board_mismatch' });
  }
  if (!hasReadOnlyBoardGrant(grant, BOARD_ID)) {
    throw Object.assign(new Error('Staff Overview is unavailable.'), { status: 502, code: 'grant_mismatch' });
  }

  const list = await read('list', 'lists/' + LIST_ID, { fields: 'id,idBoard,name,closed' });
  if (list?.id !== LIST_ID || list.idBoard !== BOARD_ID || list.name !== LIST_NAME || list.closed !== false) {
    throw Object.assign(new Error('Staff Overview is unavailable.'), { status: 502, code: 'list_mismatch' });
  }

  const cards = await read('cards', 'lists/' + LIST_ID + '/cards', {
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
    .map(({ card }) => ({ title: card.name, url: cardLink(card.url) }));
}

module.exports = { BOARD_ID, BOARD_NAME, BOARD_SHORT_LINK, LIST_ID, LIST_NAME, readStaffOverviewCards };
