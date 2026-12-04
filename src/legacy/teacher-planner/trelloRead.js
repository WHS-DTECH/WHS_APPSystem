const LEGACY_TODO_BOARD = 'QsFC8J3m';

function cardLink(value) {
  const url = new URL(value);
  if (url.origin !== 'https://trello.com' || url.username || url.password || url.search || url.hash ||
    !/^\/c\/[A-Za-z0-9]+(?:\/[^/]+)?$/.test(url.pathname)) throw new Error('Invalid Trello card link.');
  const slug = url.pathname.split('/')[3];
  if (slug && /[/\\\u0000-\u001f\u007f]/.test(decodeURIComponent(slug))) throw new Error('Invalid Trello card link.');
  return url.href;
}

function hasReadOnlyBoardGrant(grant, board) {
  const permissions = grant?.permissions;
  return Array.isArray(permissions) && permissions.length > 0 &&
    permissions.every(item => item && item.write === false) &&
    permissions.some(item => typeof item.modelType === 'string' && /^boards?$/i.test(item.modelType) &&
      ['*', board].includes(item.idModel) && item.read === true);
}

function createTrelloReader({ key, token, fetchImpl = globalThis.fetch }) {
  return async (path, fields) => {
    const url = new URL('https://api.trello.com/1/' + path);
    for (const [name, value] of Object.entries(fields)) url.searchParams.set(name, value);
    const response = await fetchImpl(url.href, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { Accept: 'application/json', Authorization: `OAuth oauth_consumer_key="${key}", oauth_token="${token}"` }
    });
    if (!response.ok) throw Object.assign(new Error('Trello read failed.'), { status: response.status });
    return response.json();
  };
}

async function cardChecklists(read, cardId) {
  const lists = await read('cards/' + cardId + '/checklists', {
    fields: 'id,idCard,name,pos', checkItems: 'all', checkItem_fields: 'id,name,state,pos'
  });
  const id = /^[0-9a-f]{24}$/i;
  if (!Array.isArray(lists) || !lists.every(list => list && id.test(list.id) && list.idCard === cardId &&
      typeof list.name === 'string' && Array.isArray(list.checkItems) && list.checkItems.every(item =>
        item && id.test(item.id) && typeof item.name === 'string' && ['complete', 'incomplete'].includes(item.state)))) {
    throw new Error('Invalid checklist data.');
  }
  return lists;
}

module.exports = { cardLink, hasReadOnlyBoardGrant, createTrelloReader, cardChecklists, LEGACY_TODO_BOARD };
