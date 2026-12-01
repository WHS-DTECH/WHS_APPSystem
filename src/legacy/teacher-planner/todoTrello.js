const express = require('express');
const { cardLink, hasReadOnlyBoardGrant, createTrelloReader, LEGACY_TODO_BOARD } = require('./trelloRead');

const BOARD = LEGACY_TODO_BOARD;
const BOARD_URL = 'https://trello.com/b/QsFC8J3m/school-email-todo';
const excludedTestCards = new Set(['6b07a498a5404bae757ab359', '6b07a49a5c7787a43ecd3efc']);
const ID = /^[0-9a-f]{24}$/i;
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const COLOUR = /^(green|yellow|orange|red|purple|blue|sky|lime|pink|black)(_(light|dark))?$/;
const normalize = value => value.normalize('NFKC').trim().replace(/[\u2013\u2014]/g, '-').replace(/\s+/g, ' ').toUpperCase();
const roles = new Map([
  ['URGENT', 'urgent'], ['TO DO', 'todo'], ['DOING', 'doing'],
  ['WAITING / FOLLOW-UP', 'waiting'], ['MEETINGS / APPOINTMENTS', 'meetings'],
  ['MINED - CURRICULUM UPDATES', 'mined'], ['DONE', 'done'], ['APP BUILD', 'appbuild'],
  ...['RR', 'RS', 'DK', 'NJ', 'EP', 'MR', 'VP'].map(name => ['PGC - ' + name, 'pgc']),
  ...['HOLA', 'TIMETABLE', 'DTECH', 'WHĀNAU', 'PPTA', 'MODERATION', 'MISCELLANEOUS', 'APP BUILD', 'ADMINISTRATION']
    .map(name => ['DONE - ' + name, 'filed'])
]);
const activeRoles = new Set(['urgent', 'todo', 'doing', 'waiting', 'meetings', 'appbuild', 'pgc']);

function writeCredentials(env) {
  const key = env.TEACHER_PLANNER_TRELLO_API_KEY, token = env.TEACHER_PLANNER_TRELLO_WRITE_TOKEN;
  return /^[0-9a-f]{32}$/i.test(key || '') && /^[A-Za-z0-9_-]{32,512}$/.test(token || '') ? { key, token } : null;
}

function hasWriteBoardGrant(grant, board) {
  return Array.isArray(grant?.permissions) && grant.permissions.some(item => item &&
    typeof item.modelType === 'string' && /^boards?$/i.test(item.modelType) &&
    ['*', board].includes(item.idModel) && item.read === true && item.write === true);
}

function writeGrantStatus(grant, board, now = Date.now()) {
  if (!hasWriteBoardGrant(grant, board)) {
    return { writeAvailable: false, writeStatus: 'permission-unavailable', writeExpiresAt: null };
  }
  if (grant.dateExpires === null) {
    return { writeAvailable: true, writeStatus: 'available', writeExpiresAt: null };
  }
  const expiry = typeof grant.dateExpires === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/i.test(grant.dateExpires)
    ? Date.parse(grant.dateExpires) : NaN;
  if (!Number.isFinite(expiry)) {
    return { writeAvailable: true, writeStatus: 'expiry-unknown', writeExpiresAt: null };
  }
  const writeExpiresAt = new Date(expiry).toISOString();
  if (expiry <= now) return { writeAvailable: false, writeStatus: 'expired', writeExpiresAt };
  return { writeAvailable: true, writeStatus: expiry - now <= 7 * 24 * 60 * 60 * 1000 ? 'expiring-soon' : 'available', writeExpiresAt };
}

function validateLists(lists) {
  if (!Array.isArray(lists) || !lists.every(list => list && ID.test(list.id) &&
      typeof list.name === 'string' && typeof list.closed === 'boolean')) throw new Error('Invalid lists.');
  const selected = lists.filter(list => !list.closed && roles.has(normalize(list.name)));
  const names = selected.map(list => normalize(list.name));
  if (new Set(names).size !== names.length || new Set(selected.map(list => list.id)).size !== selected.length) {
    throw new Error('Ambiguous lists.');
  }
  return selected;
}

function validCardState(card, cardId, boardId) {
  return card && card.id === cardId && card.idBoard === boardId && ID.test(card.idList) &&
    typeof card.name === 'string' && typeof card.closed === 'boolean' && typeof card.dueComplete === 'boolean';
}

function validDue(value) {
  if (value === null) return true;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === (value.includes('.') ? value : value.replace(/Z$/, '.000Z'));
}

function sameDue(left, right) {
  return left === null || right === null ? left === right : Date.parse(left) === Date.parse(right);
}

function assessmentCompletionMode(description) {
  if (typeof description !== 'string') throw new Error('Invalid card description.');
  const fields = name => [...description.matchAll(new RegExp('^\\s*' + name + ':[ \\t]*(.*?)[ \\t]*$', 'gim'))]
    .map(match => match[1].trim().toLowerCase());
  const sources = fields('source module');
  if (!sources.includes('whs assessment manager')) return null;
  const modes = fields('completion mode');
  return sources.length === 1 && modes.length === 1 && modes[0] === 'manual' ? 'manual' : 'assessment';
}

function validChecklists(value, cardId) {
  return Array.isArray(value) && value.every(list => list && ID.test(list.id) && list.idCard === cardId &&
    typeof list.name === 'string' && Array.isArray(list.checkItems) && list.checkItems.every(item =>
      item && ID.test(item.id) && typeof item.name === 'string' && ['complete', 'incomplete'].includes(item.state)));
}

async function undoDestination(read, card, selected) {
  const todo = selected.find(list => normalize(list.name) === 'TO DO');
  if (!todo) throw Object.assign(new Error('The TO DO list is unavailable. Check Trello before retrying.'), { status: 409 });
  let destination = todo.id, currentList = card.idList;
  for (let page = 0; page < 10; page++) {
    const actions = await read('cards/' + card.id + '/actions', {
      filter: 'updateCard', fields: 'type,date,data', limit: '100', page: String(page)
    });
    if (!Array.isArray(actions) || !actions.every(action => action?.type === 'updateCard' && action.data?.card?.id === card.id)) {
      throw new Error('Invalid card activity.');
    }
    let found = false;
    for (const action of actions) {
      const before = action.data.listBefore, after = action.data.listAfter;
      if (!before || !after || after.id !== currentList || !ID.test(before.id || '')) continue;
      currentList = before.id;
      const original = selected.find(list => list.id === currentList && activeRoles.has(roles.get(normalize(list.name))));
      if (original) { destination = original.id; found = true; break; }
    }
    if (found || actions.length < 100) break;
  }
  return destination;
}

async function cardChecklists(read, cardId) {
  const lists = await read('cards/' + cardId + '/checklists', {
    fields: 'id,idCard,name,pos', checkItems: 'all', checkItem_fields: 'id,name,state,pos'
  });
  if (!validChecklists(lists, cardId)) throw new Error('Invalid checklist data.');
  return lists;
}

async function completionToday(read, card, now = new Date()) {
  if (!card.dueComplete) return { completedAt: null, completionActivity: 'unknown' };
  const dateKey = value => new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Pacific/Auckland', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(value);
  const today = dateKey(now);
  let completion = { completedAt: null, completionActivity: 'unknown' };
  let observedMove = false, originResponsibility = null;
  const result = () => originResponsibility ? { ...completion, originResponsibility } : completion;
  for (let page = 0; page < 10; page++) {
    const actions = await read('cards/' + card.id + '/actions', {
      filter: 'updateCard', fields: 'type,date,data', limit: '100', page: String(page)
    });
    if (!Array.isArray(actions) || !actions.every(action => action && action.type === 'updateCard' &&
      typeof action.date === 'string' && Number.isFinite(Date.parse(action.date)) &&
      action.data && action.data.card && action.data.card.id === card.id)) throw new Error('Invalid card activity.');
    for (const action of actions) {
      if (dateKey(new Date(action.date)) !== today) return result();
      if (!observedMove && action.data.listBefore && action.data.listAfter &&
          typeof action.data.listBefore.name === 'string' && typeof action.data.listAfter.name === 'string') {
        observedMove = true;
        if (normalize(action.data.listBefore.name) === 'APP BUILD' && normalize(action.data.listAfter.name) === 'DONE') {
          originResponsibility = 'APP BUILD';
        }
      }
      if (completion.completionActivity === 'unknown' && action.data.old && Object.hasOwn(action.data.old, 'dueComplete')) {
        completion = action.data.old.dueComplete === false && action.data.card.dueComplete === true
          ? { completedAt: action.date, completionActivity: 'verified' }
          : { completedAt: null, completionActivity: 'unknown' };
        if (completion.completionActivity === 'unknown') return result();
      }
      if (completion.completionActivity === 'verified' && observedMove) return result();
    }
    if (actions.length < 100) break;
  }
  return result();
}

function createTodoTrelloRouter({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const router = express.Router();
  router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  router.get('/', async (req, res) => {
    const owner = env.TEACHER_PLANNER_TRELLO_OWNER_ID;
    if (!UUID.test(owner || '')) {
      console.warn('ToDo Trello owner is not configured.');
      return res.status(503).json({ error: 'Trello ToDo is not configured for an authorised school account.' });
    }
    if (!req.user || req.user.id !== owner) {
      console.warn('ToDo Trello board access denied.');
      return res.status(403).json({ error: 'Trello ToDo is available only to its authorised school account.' });
    }
    const key = env.TEACHER_PLANNER_TRELLO_API_KEY, token = env.TEACHER_PLANNER_TRELLO_TOKEN;
    if (!/^[0-9a-f]{32}$/i.test(key || '') || !/^[A-Za-z0-9_-]{32,512}$/.test(token || '')) {
      console.warn('ToDo Trello credentials are not configured.');
      return res.status(503).json({ error: 'Trello ToDo needs a read-only key and token configured securely in Render.' });
    }
    let failure = 'Trello ToDo is unavailable. Retry shortly.';
    const read = createTrelloReader({ key, token, fetchImpl });
    try {
      const [board, grant] = await Promise.all([
        read('boards/' + BOARD, { fields: 'id,shortLink,closed' }),
        read('tokens/' + encodeURIComponent(token), { fields: 'permissions' })
      ]);
      if (!board || !ID.test(board.id) || board.shortLink !== BOARD || board.closed !== false) throw new Error('Invalid board.');
      if (!hasReadOnlyBoardGrant(grant, board.id)) {
        failure = 'Trello ToDo requires a read-only board token.';
        throw new Error('Invalid grant.');
      }
      const lists = await read('boards/' + BOARD + '/lists', { filter: 'open', fields: 'id,name,closed' });
      let selected;
      try { selected = validateLists(lists); }
      catch (error) {
        if (error.message === 'Ambiguous lists.') failure = 'Trello ToDo has duplicate list names. Resolve the ambiguity in Trello before refreshing.';
        throw error;
      }
      const names = selected.map(list => normalize(list.name));
      if (!['URGENT', 'TO DO', 'DONE'].every(name => names.includes(name))) {
        failure = 'Trello ToDo requires one URGENT, TO DO and DONE list. Check the board list names.';
        throw new Error('Missing lists.');
      }
      const result = [];
      for (const list of selected) {
        const role = roles.get(normalize(list.name));
        const cards = await read('lists/' + list.id + '/cards', {
          filter: 'open', fields: 'id,idList,idBoard,name,desc,due,start,dueComplete,url,closed,labels,pos,idChecklists'
        });
        if (!Array.isArray(cards) || !cards.every(card => card && ID.test(card.id) &&
          card.idList === list.id && card.idBoard === board.id && typeof card.name === 'string' &&
          typeof card.desc === 'string' && typeof card.closed === 'boolean' &&
          typeof card.dueComplete === 'boolean' && Number.isFinite(card.pos) &&
          Array.isArray(card.idChecklists) && card.idChecklists.every(item => {
            const id = typeof item === 'string' ? item : item?.id;
            return typeof id === 'string' && ID.test(id);
          }) &&
          Array.isArray(card.labels) && card.labels.every(label => label && typeof label.name === 'string' &&
            (label.color === null || typeof label.color === 'string' && COLOUR.test(label.color))) &&
          ['due', 'start'].every(field => card[field] === null ||
            typeof card[field] === 'string' && Number.isFinite(Date.parse(card[field]))))) throw new Error('Invalid cards.');
        const visibleCards = cards.filter(card => !card.closed && !excludedTestCards.has(card.id) &&
          normalize(card.name) !== 'TEST - CHATGPT TRELLO CONNECTION');
        const mappedCards = [];
        for (const card of visibleCards) {
          let completion = { completedAt: null, completionActivity: 'unknown' };
          if (role === 'done' || role === 'pgc' && card.dueComplete) {
            try { completion = await completionToday(read, card); }
            catch {
              console.warn('ToDo Trello completion activity unavailable.');
              completion = { completedAt: null, completionActivity: 'unavailable' };
            }
          }
          mappedCards.push({ id: card.id, title: card.name, description: card.desc, due: card.due, start: card.start,
            assessmentCompletionMode: assessmentCompletionMode(card.desc),
            hasChecklists: card.idChecklists.length > 0,
            dueComplete: card.dueComplete, position: card.pos, url: cardLink(card.url),
            labels: role === 'pgc' ? [] : card.labels.map(label => ({ name: label.name, color: label.color })), ...completion });
        }
        result.push({
          id: list.id, name: list.name, role,
          cards: mappedCards
        });
      }
      let writeAvailable = false;
      let writeStatus = env.TEACHER_PLANNER_TRELLO_WRITE_TOKEN ? 'invalid-configuration' : 'not-configured';
      let writeExpiresAt = null;
      const credentials = writeCredentials(env);
      if (credentials) {
        try {
          const writerRead = createTrelloReader({ ...credentials, fetchImpl });
          const writeGrant = await writerRead('tokens/' + encodeURIComponent(credentials.token), { fields: 'permissions,dateExpires' });
          ({ writeAvailable, writeStatus, writeExpiresAt } = writeGrantStatus(writeGrant, board.id));
          if (!writeAvailable) console.warn('ToDo Trello write permission unavailable.');
        } catch (error) {
          writeStatus = error.status === 401 ? 'expired-or-revoked' : 'permission-check-failed';
          console.warn('ToDo Trello write permission check failed.');
        }
      }
      return res.json({ status: 'ok', boardUrl: BOARD_URL, fetchedAt: new Date().toISOString(), writeAvailable, writeStatus, writeExpiresAt, lists: result });
    } catch (error) {
      if ([401, 403].includes(error.status)) failure = 'Trello permission is missing or its read-only token expired.';
      if (error.status === 429) failure = 'Trello is rate-limiting requests. Wait briefly and retry.';
      console.warn('ToDo Trello read failed.');
      return res.status(502).json({ error: failure });
    }
  });

  const inFlight = new Set();
  async function accessCard(req, cardId, writable) {
    if (!UUID.test(env.TEACHER_PLANNER_TRELLO_OWNER_ID || '') ||
        req.user?.id !== env.TEACHER_PLANNER_TRELLO_OWNER_ID) throw Object.assign(new Error('Trello access denied.'), { status: 403 });
    if (!ID.test(cardId)) throw Object.assign(new Error('Invalid card identifier.'), { status: 400 });
    const credentials = writable ? writeCredentials(env) : {
      key: env.TEACHER_PLANNER_TRELLO_API_KEY, token: env.TEACHER_PLANNER_TRELLO_TOKEN
    };
    if (!credentials || !/^[0-9a-f]{32}$/i.test(credentials.key || '') ||
        !/^[A-Za-z0-9_-]{32,512}$/.test(credentials.token || '')) {
      throw Object.assign(new Error('Trello access is not configured.'), { status: 503 });
    }
    const read = createTrelloReader({ ...credentials, fetchImpl });
    const [board, grant, lists] = await Promise.all([
      read('boards/' + BOARD, { fields: 'id,shortLink,closed' }),
      read('tokens/' + encodeURIComponent(credentials.token), { fields: writable ? 'permissions,dateExpires' : 'permissions' }),
      read('boards/' + BOARD + '/lists', { filter: 'open', fields: 'id,name,closed' })
    ]);
    if (!board || !ID.test(board.id) || board.shortLink !== BOARD || board.closed !== false ||
        !(writable ? writeGrantStatus(grant, board.id).writeAvailable : hasReadOnlyBoardGrant(grant, board.id))) {
      throw Object.assign(new Error('Trello board permission is unavailable.'), { status: 503 });
    }
    const selected = validateLists(lists);
    const getCard = () => read('cards/' + cardId, { fields: 'id,idBoard,idList,name,desc,due,closed,dueComplete' });
    const card = await getCard();
    const list = selected.find(item => item.id === card?.idList);
    const role = list && roles.get(normalize(list.name));
    if (!validCardState(card, cardId, board.id) || card.closed || typeof card.desc !== 'string' ||
        !list || !(activeRoles.has(role) || role === 'done' || role === 'filed') ||
        excludedTestCards.has(cardId) || normalize(card.name) === 'TEST - CHATGPT TRELLO CONNECTION') {
      throw Object.assign(new Error('This card is not an available task on the authorised board.'), { status: 409 });
    }
    const update = async (path, method, fields) => {
      const response = await fetchImpl('https://api.trello.com/1/' + path, {
        method, redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { Accept: 'application/json', 'Content-Type': 'application/json',
          Authorization: `OAuth oauth_consumer_key="${credentials.key}", oauth_token="${credentials.token}"` },
        body: JSON.stringify(fields)
      });
      if (!response.ok) throw new Error('Trello update failed.');
      return response.json();
    };
    return { card, list, role, selected, read, getCard, update };
  }
  function reportCardError(res, error) {
    console.warn('ToDo Trello card operation failed:', error.message);
    return res.status(error.status || 502).json({ error: error.status ? error.message :
      'Trello could not confirm the change. Refresh and check the card before retrying.' });
  }
  router.get('/cards/:id/details', async (req, res) => {
    try {
      const context = await accessCard(req, req.params.id, false);
      const checklists = await cardChecklists(context.read, context.card.id);
      return res.json({ checklists: checklists.map(list => ({ id: list.id, name: list.name,
        items: list.checkItems.map(item => ({ id: item.id, name: item.name, state: item.state })) })) });
    } catch (error) { return reportCardError(res, error); }
  });
  router.put('/cards/:id/details', async (req, res) => {
    const body = req.body;
    if (!body || Object.keys(body).sort().join(',') !== 'description,due,expectedDescription,expectedDue' ||
        typeof body.description !== 'string' || body.description.length > 16384 ||
        typeof body.expectedDescription !== 'string' ||
        ![body.due, body.expectedDue].every(validDue)) {
      return res.status(400).json({ error: 'Invalid description or due date.' });
    }
    try {
      const context = await accessCard(req, req.params.id, true);
      if (context.card.desc !== body.expectedDescription || !sameDue(context.card.due, body.expectedDue)) {
        return res.status(409).json({ error: 'The card changed in Trello. Copy your draft and refresh before saving.' });
      }
      const metadata = text => [...text.matchAll(/^[ \t]*(?:source module|task key|responsibility|completion mode):[ \t]*.*$/gim)]
        .map(match => match[0]);
      if (JSON.stringify(metadata(body.description)) !== JSON.stringify(metadata(context.card.desc))) {
        return res.status(409).json({ error: 'Source and responsibility metadata must be preserved. Change these in Trello.' });
      }
      const updates = {};
      if (body.description !== context.card.desc) updates.desc = body.description;
      if (!sameDue(body.due, context.card.due)) updates.due = body.due;
      if (Object.keys(updates).length) await context.update('cards/' + context.card.id, 'PUT', updates);
      const saved = await context.getCard();
      if (saved.desc !== body.description || !sameDue(saved.due, body.due) || saved.idList !== context.card.idList) {
        throw new Error('Card update was not verified.');
      }
      return res.json({ status: 'ok' });
    } catch (error) { return reportCardError(res, error); }
  });
  router.post('/cards/:id/checklists/:checklist/items', async (req, res) => {
    if (!ID.test(req.params.checklist) || !req.body || Object.keys(req.body).join(',') !== 'name' ||
        typeof req.body.name !== 'string' || !req.body.name.trim() || req.body.name.length > 16384) {
      return res.status(400).json({ error: 'Enter a valid checklist item.' });
    }
    try {
      const context = await accessCard(req, req.params.id, true);
      const lists = await cardChecklists(context.read, context.card.id);
      if (!lists.some(list => list.id === req.params.checklist)) return res.status(409).json({ error: 'The checklist is no longer on this card.' });
      const created = await context.update('checklists/' + req.params.checklist + '/checkItems', 'POST', { name: req.body.name });
      if (!ID.test(created.id || '')) throw new Error('Checklist item creation was not confirmed.');
      const saved = await cardChecklists(context.read, context.card.id);
      if (!saved.some(list => list.id === req.params.checklist &&
          list.checkItems.some(item => item.id === created.id && item.name === req.body.name))) throw new Error('Checklist item was not verified.');
      return res.json({ status: 'ok' });
    } catch (error) { return reportCardError(res, error); }
  });
  router.put('/cards/:id/checklists/:checklist/items/:item', async (req, res) => {
    const body = req.body;
    const keys = body && Object.keys(body).sort().join(',');
    if (!ID.test(req.params.checklist) || !ID.test(req.params.item) || !body ||
        !['expectedName,name', 'expectedState,state'].includes(keys) ||
        ('name' in body && (typeof body.name !== 'string' || !body.name.trim() || body.name.length > 16384 ||
          typeof body.expectedName !== 'string')) ||
        ('state' in body && (!['complete', 'incomplete'].includes(body.state) ||
          !['complete', 'incomplete'].includes(body.expectedState)))) {
      return res.status(400).json({ error: 'Enter a valid checklist change.' });
    }
    try {
      const context = await accessCard(req, req.params.id, true);
      const lists = await cardChecklists(context.read, context.card.id);
      const item = lists.find(list => list.id === req.params.checklist)?.checkItems.find(entry => entry.id === req.params.item);
      if (!item) return res.status(409).json({ error: 'The checklist item is no longer on this card.' });
      const field = 'name' in body ? 'name' : 'state';
      if (item[field] !== body[field === 'name' ? 'expectedName' : 'expectedState']) {
        return res.status(409).json({ error: 'The checklist item changed in Trello. Refresh the checklist before saving.' });
      }
      const update = { [field]: body[field] };
      await context.update('cards/' + context.card.id + '/checkItem/' + req.params.item, 'PUT', update);
      const saved = await cardChecklists(context.read, context.card.id);
      if (!saved.some(list => list.id === req.params.checklist && list.checkItems.some(item =>
        item.id === req.params.item && item[field] === body[field]))) {
        throw new Error('Checklist update was not verified.');
      }
      return res.json({ status: 'ok' });
    } catch (error) { return reportCardError(res, error); }
  });
  router.post('/cards/:id/complete', async (req, res) => {
    const owner = env.TEACHER_PLANNER_TRELLO_OWNER_ID;
    if (!UUID.test(owner || '') || !req.user || req.user.id !== owner) {
      return res.status(403).json({ error: 'Trello completion is available only to its authorised school account.' });
    }
    const cardId = req.params.id, expectedList = req.body?.listId;
    if (!ID.test(cardId) || typeof expectedList !== 'string' || !ID.test(expectedList) ||
        Object.keys(req.body || {}).some(key => !['listId', 'allowIncomplete'].includes(key)) ||
        req.body.allowIncomplete !== undefined && typeof req.body.allowIncomplete !== 'boolean') {
      return res.status(400).json({ error: 'Invalid card or list identifier.' });
    }
    const credentials = writeCredentials(env);
    if (!credentials) return res.status(503).json({ error: 'Trello completion is unavailable; read-only access remains available.' });
    if (inFlight.has(cardId)) return res.status(409).json({ error: 'This card is already being completed. Refresh before retrying.' });
    inFlight.add(cardId);
    const read = createTrelloReader({ ...credentials, fetchImpl });
    let boardId, doneId, actual;
    try {
      const [board, grant, lists] = await Promise.all([
        read('boards/' + BOARD, { fields: 'id,shortLink,closed' }),
        read('tokens/' + encodeURIComponent(credentials.token), { fields: 'permissions,dateExpires' }),
        read('boards/' + BOARD + '/lists', { filter: 'open', fields: 'id,name,closed' })
      ]);
      if (!board || !ID.test(board.id) || board.shortLink !== BOARD || board.closed !== false ||
          !writeGrantStatus(grant, board.id).writeAvailable) {
        return res.status(503).json({ error: 'Trello write permission is unavailable; read-only access remains available.' });
      }
      boardId = board.id;
      const selected = validateLists(lists);
      const source = selected.find(list => list.id === expectedList);
      const done = selected.find(list => normalize(list.name) === 'DONE');
      if (!source || !(activeRoles.has(roles.get(normalize(source.name))) || normalize(source.name) === 'DONE') || !done) {
        return res.status(409).json({ error: 'The original task list or general DONE list is unavailable. Refresh before retrying.' });
      }
      const keepInList = roles.get(normalize(source.name)) === 'pgc';
      doneId = done.id;
      const getCard = () => read('cards/' + cardId, { fields: 'id,idBoard,idList,name,desc,closed,dueComplete' });
      actual = await getCard();
      if (!validCardState(actual, cardId, boardId) || actual.closed ||
          normalize(actual.name) === 'TEST - CHATGPT TRELLO CONNECTION') {
        return res.status(409).json({ error: 'This card is not an available operational card on the authorised board.' });
      }
      if (assessmentCompletionMode(actual.desc) === 'assessment') {
        return res.status(409).json({ error: 'This task must be completed from the Assessment Manager moderation record.' });
      }
      if (actual.idList !== expectedList && (keepInList || actual.idList !== done.id)) {
        return res.status(409).json({ error: 'The card moved to another list. Refresh before retrying.' });
      }
      if (normalize(source.name) === 'DONE' && actual.idList !== done.id) {
        return res.status(409).json({ error: 'The card is no longer in DONE. Refresh before retrying.' });
      }
      const checklists = await cardChecklists(read, cardId);
      if (!req.body.allowIncomplete && checklists.some(list => list.checkItems.some(item => item.state === 'incomplete'))) {
        return res.status(409).json({ error: 'This task has incomplete checklist items. Confirm completion to continue.', incompleteChecklists: true });
      }
      const update = async fields => {
        const url = 'https://api.trello.com/1/cards/' + cardId;
        const response = await fetchImpl(url, {
          method: 'PUT', redirect: 'error', signal: AbortSignal.timeout(10000),
          headers: { Accept: 'application/json', 'Content-Type': 'application/json',
            Authorization: `OAuth oauth_consumer_key="${credentials.key}", oauth_token="${credentials.token}"` },
          body: JSON.stringify(fields)
        });
        if (!response.ok) throw new Error('Trello update failed.');
      };
      if (!actual.dueComplete) {
        await update({ dueComplete: true });
        actual = await getCard();
        if (!validCardState(actual, cardId, boardId) || actual.closed || !actual.dueComplete ||
            actual.idList !== expectedList && (keepInList || actual.idList !== done.id)) throw new Error('Completion was not verified.');
      }
      if (!keepInList && actual.idList !== done.id) {
        await update({ idList: done.id });
      }
      actual = await getCard();
      if (!validCardState(actual, cardId, boardId) || actual.closed ||
          actual.idList !== (keepInList ? expectedList : done.id) || !actual.dueComplete) throw new Error('Trello update was not verified.');
      return res.json({ status: 'ok' });
    } catch {
      console.warn('ToDo Trello completion failed or could not be verified.');
      let cardState = 'unavailable';
      if (boardId) {
        try {
          const card = await read('cards/' + cardId, { fields: 'id,idBoard,idList,name,closed,dueComplete' });
          if (validCardState(card, cardId, boardId)) {
            const location = card.idList === doneId ? 'general DONE' :
              card.idList === expectedList ? 'the original list' : 'another list';
            cardState = (card.closed ? 'archived; ' : '') +
              (card.dueComplete ? 'marked complete' : 'not marked complete') + ' in ' + location;
          }
        } catch { console.warn('ToDo Trello card state could not be retrieved.'); }
      }
      return res.status(502).json({ error: 'Completion could not be verified. Actual card state: ' + cardState +
        '. Refresh and check Trello before retrying.' });
    } finally {
      inFlight.delete(cardId);
    }
  });
  router.post('/cards/:id/undo', async (req, res) => {
    const cardId = req.params.id;
    if (!req.body || Object.keys(req.body).join(',') !== 'listId' || !ID.test(req.body.listId || '')) {
      return res.status(400).json({ error: 'Invalid card list identifier.' });
    }
    if (inFlight.has(cardId)) return res.status(409).json({ error: 'This card is already being updated. Refresh before retrying.' });
    inFlight.add(cardId);
    try {
      const context = await accessCard(req, cardId, true);
      const { card, role, selected, read, update, getCard } = context;
      if (card.idList !== req.body.listId) return res.status(409).json({ error: 'The card moved to another list. Refresh before retrying.' });
      if (assessmentCompletionMode(card.desc) === 'assessment') {
        return res.status(409).json({ error: 'This task is controlled by its Assessment Manager moderation record.' });
      }
      let destination = card.idList;
      if (role === 'done' || role === 'filed') {
        destination = await undoDestination(read, card, selected);
      }
      await update('cards/' + cardId, 'PUT', { dueComplete: false, ...(destination !== card.idList ? { idList: destination } : {}) });
      const saved = await getCard();
      if (!validCardState(saved, cardId, card.idBoard) || saved.closed || saved.dueComplete || saved.idList !== destination) {
        throw new Error('Undo was not verified.');
      }
      return res.json({ status: 'ok' });
    } catch (error) { return reportCardError(res, error); }
    finally { inFlight.delete(cardId); }
  });
  return router;
}

module.exports = { createTodoTrelloRouter, completionToday, writeGrantStatus, assessmentCompletionMode, undoDestination, validateLists };
