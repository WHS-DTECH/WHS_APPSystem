const express = require('express');
const { createTrelloReader, hasReadOnlyBoardGrant, cardLink, LEGACY_TODO_BOARD } = require('../teacher-planner/trelloRead');
const { writeGrantStatus, undoDestination, validateLists, createTodoTrelloRouter } = require('../teacher-planner/todoTrello');
const { UUID } = require('./moderation');
const { moderationTask } = require('./assessmentHome');

const BOARD = LEGACY_TODO_BOARD;
const ID = /^[0-9a-f]{24}$/i;
const normalize = text => text.normalize('NFKC').toLowerCase().replace(/[\u2013\u2014-]/g, ' ')
  .replace(/\s+/g, ' ').trim();

function metadata(description) {
  const field = name => [...description.matchAll(new RegExp('^[ \\t]*' + name + ':[ \\t]*(.*?)[ \\t]*$', 'gim'))]
    .map(match => match[1].trim());
  const source = field('source module'), key = field('task key'), responsibility = field('responsibility'), mode = field('completion mode');
  if (!source.some(value => value.toLowerCase() === 'whs assessment manager')) return null;
  const match = key.length === 1 && /^assessment-manager:(\d{4}):([a-z0-9-]+)$/i.exec(key[0]);
  if (source.length !== 1 || key.length !== 1 || responsibility.length !== 1 || !responsibility[0] ||
      mode.length !== 1 || !match || !['manual', 'assessment manager moderation record'].includes(mode[0].toLowerCase())) {
    return { error: 'Task metadata is incomplete or ambiguous.' };
  }
  return { key: key[0].toLowerCase(), year: Number(match[1]), identity: match[2],
    responsibility: responsibility[0], mode: mode[0].toLowerCase() === 'manual' ? 'manual' : 'moderation' };
}

function matchModeration(card, meta, records) {
  if (!/^\d{4,8}$/.test(meta.identity)) return { warning: 'The moderation standard is not identified.' };
  const matches = records.filter(record => record.content?.standardNumber === meta.identity);
  if (matches.length !== 1 || !UUID.test(matches[0].entry_key || '')) {
    return { warning: 'The assessment record is missing or ambiguous.' };
  }
  const record = matches[0], title = record.content.standardTitle;
  if (typeof title !== 'string' || !title.trim() ||
      normalize(card.name) !== normalize('Moderate ' + meta.identity + ' ' + title)) {
    return { warning: 'The assessment title does not match the Trello card.' };
  }
  const task = moderationTask(record, '');
  if (!task) return { warning: 'Moderation status is unavailable.' };
  return { recordId: record.entry_key, confirmed: task.done };
}

function createAssessmentTrello({ query, env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const active = new Set();
  function authorised(user) {
    return UUID.test(env.TEACHER_PLANNER_TRELLO_OWNER_ID || '') && user?.id === env.TEACHER_PLANNER_TRELLO_OWNER_ID;
  }
  function credentials(write = false) {
    const key = env.TEACHER_PLANNER_TRELLO_API_KEY;
    const token = write ? env.TEACHER_PLANNER_TRELLO_WRITE_TOKEN : env.TEACHER_PLANNER_TRELLO_TOKEN;
    if (!/^[0-9a-f]{32}$/i.test(key || '') || !/^[A-Za-z0-9_-]{32,512}$/.test(token || '')) {
      throw new Error('Trello access is not configured.');
    }
    return { key, token };
  }
  async function connect(write = false) {
    const access = credentials(write);
    const read = createTrelloReader({ ...access, fetchImpl });
    const [board, grant] = await Promise.all([
      read('boards/' + BOARD, { fields: 'id,shortLink,closed' }),
      read('tokens/' + encodeURIComponent(access.token), { fields: write ? 'permissions,dateExpires' : 'permissions' })
    ]);
    if (!board || !ID.test(board.id) || board.shortLink !== BOARD || board.closed !== false ||
        !(write ? writeGrantStatus(grant, board.id).writeAvailable : hasReadOnlyBoardGrant(grant, board.id))) {
      throw new Error('Trello board permission is unavailable.');
    }
    const update = async (cardId, fields) => {
      const response = await fetchImpl('https://api.trello.com/1/cards/' + cardId, {
        method: 'PUT', redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { Accept: 'application/json', 'Content-Type': 'application/json',
          Authorization: `OAuth oauth_consumer_key="${access.key}", oauth_token="${access.token}"` },
        body: JSON.stringify(fields)
      });
      if (!response.ok) throw new Error('Trello update failed.');
    };
    return { board: board.id, read, update };
  }
  async function snapshot(user, year, connection) {
    if (!authorised(user)) throw Object.assign(new Error('Trello tasks are available only to the authorised board owner.'), { status: 403 });
    const { board, read } = connection || await connect();
    const [cards, records] = await Promise.all([
      read('boards/' + BOARD + '/cards', { filter: 'open', fields: 'id,idBoard,idList,name,desc,due,dueComplete,url,closed' }),
      query(`SELECT entry_key,content FROM assessment_records
        WHERE owner_id=$1 AND year=$2 AND entry_key<>'main' AND parent_record IS NULL`, [user.id, year])
    ]);
    if (!Array.isArray(cards) || !Array.isArray(records.rows)) throw new Error('Trello or assessment records are invalid.');
    const result = [];
    for (const card of cards) {
      if (!card || typeof card.desc !== 'string') throw new Error('Trello card data is invalid.');
      const meta = metadata(card.desc);
      if (!meta) continue;
      if (!ID.test(card.id || '') || card.idBoard !== board || !ID.test(card.idList || '') ||
          typeof card.name !== 'string' || typeof card.dueComplete !== 'boolean' || card.closed !== false ||
          !(card.due === null || typeof card.due === 'string' && Number.isFinite(Date.parse(card.due)))) {
        throw new Error('Assessment Trello card data is invalid.');
      }
      if (meta.error) {
        result.push({ card, meta, warning: meta.error });
        continue;
      }
      if (meta.year !== year) continue;
      const matched = meta.mode === 'moderation' ? matchModeration(card, meta, records.rows) : {};
      result.push({ card, meta, ...matched });
    }
    const counts = new Map();
    for (const entry of result) if (entry.meta.key) counts.set(entry.meta.key, (counts.get(entry.meta.key) || 0) + 1);
    for (const entry of result) {
      if (entry.meta.key && counts.get(entry.meta.key) > 1) {
        entry.warning = 'More than one Trello card has this task key.';
        delete entry.recordId; delete entry.confirmed;
      }
    }
    return result;
  }
  function publicTask(entry) {
    const { card, meta, warning, recordId, confirmed } = entry;
    const conflict = meta.mode === 'moderation' && card.dueComplete && confirmed === false;
    return { id: card.id, title: card.name, description: card.desc, due: card.due,
      completed: meta.mode === 'manual' && !warning ? card.dueComplete : confirmed === true,
      trelloCompleted: card.dueComplete, mode: meta.mode || 'unknown',
      responsibility: meta.responsibility || '', url: cardLink(card.url),
      ...(recordId ? { recordId } : {}),
      ...(warning || conflict ? { warning: warning || 'Trello is marked complete, but moderation is not confirmed.' } : {}) };
  }
  async function reconcile(user, year) {
    if (!authorised(user)) return { skipped: true };
    const connection = await connect(true);
    const entries = await snapshot(user, year, connection);
    const eligible = entries.filter(entry => entry.meta.mode === 'moderation' && !entry.warning && entry.confirmed === true);
    if (!eligible.length) return { status: 'ok' };
    const lists = validateLists(await connection.read('boards/' + BOARD + '/lists', { filter: 'open', fields: 'id,name,closed' }));
    for (const entry of eligible) {
      const source = lists.find(list => list.id === entry.card.idList);
      if (!source) throw new Error('The moderation task list is unavailable.');
      const sourceName = normalize(source.name);
      if (entry.card.dueComplete && (sourceName === 'done' || sourceName.startsWith('done ') || sourceName.startsWith('pgc '))) continue;
      if (active.has(entry.card.id)) throw new Error('A Trello task is already being updated.');
      active.add(entry.card.id);
      try {
        const fresh = await snapshot(user, year, connection);
        const current = fresh.find(item => item.card.id === entry.card.id);
        if (!current || current.warning || current.confirmed !== true || current.meta.key !== entry.meta.key ||
            current.card.idList !== entry.card.idList || current.card.dueComplete !== entry.card.dueComplete) {
          throw new Error('Moderation or its Trello card changed before updating.');
        }
        let destination = source.id;
        if (sourceName !== 'done' && !sourceName.startsWith('done ') && !sourceName.startsWith('pgc ')) {
          const done = lists.find(list => normalize(list.name) === 'done');
          if (!done) throw new Error('The DONE list is unavailable.');
          destination = done.id;
        }
        await connection.update(current.card.id, { dueComplete: true,
          ...(destination !== current.card.idList ? { idList: destination } : {}) });
        const verified = await connection.read('cards/' + current.card.id, { fields: 'id,idBoard,idList,name,desc,dueComplete,closed' });
        if (verified.id !== current.card.id || verified.idBoard !== connection.board ||
            verified.closed !== false || verified.idList !== destination || verified.dueComplete !== true ||
            metadata(verified.desc)?.key !== current.meta.key) {
          throw new Error('The Trello moderation update could not be verified.');
        }
      } finally { active.delete(entry.card.id); }
    }
    return { status: 'ok' };
  }
  async function manual(user, year, id, expected, completed, allowIncomplete) {
    if (!authorised(user)) throw Object.assign(new Error('Trello tasks are available only to the authorised board owner.'), { status: 403 });
    if (!ID.test(id) || typeof expected !== 'boolean' || typeof completed !== 'boolean' ||
        typeof allowIncomplete !== 'boolean') {
      throw Object.assign(new Error('Invalid task update.'), { status: 400 });
    }
    if (active.has(id)) throw Object.assign(new Error('This task is already being updated.'), { status: 409 });
    active.add(id);
    try {
      const connection = await connect(true), entries = await snapshot(user, year, connection);
      const entry = entries.find(item => item.card.id === id);
      if (!entry || entry.warning || entry.meta.mode !== 'manual' || entry.card.dueComplete !== expected) {
        throw Object.assign(new Error('This task changed or cannot be completed manually. Refresh before retrying.'), { status: 409 });
      }
      if (completed) {
        const lists = await connection.read('cards/' + id + '/checklists', {
          fields: 'id,idCard,name', checkItems: 'all', checkItem_fields: 'id,name,state'
        });
        if (!Array.isArray(lists) || !lists.every(list => list.idCard === id && Array.isArray(list.checkItems) &&
          list.checkItems.every(item => ['complete', 'incomplete'].includes(item.state)))) throw new Error('Trello checklists are unavailable.');
        if (!allowIncomplete && lists.some(list => list.checkItems.some(item => item.state === 'incomplete'))) {
          throw Object.assign(new Error('This task has incomplete checklist items. Confirm completion to continue.'),
            { status: 409, incompleteChecklists: true });
        }
      }
      const lists = validateLists(await connection.read('boards/' + BOARD + '/lists', { filter: 'open', fields: 'id,name,closed' }));
      const source = lists.find(list => list.id === entry.card.idList);
      if (!source) throw Object.assign(new Error('The task list is unavailable. Refresh before retrying.'), { status: 409 });
      const name = normalize(source.name);
      let destination = source.id;
      if (!completed && (name === 'done' || name.startsWith('done '))) {
        destination = await undoDestination(connection.read, entry.card, lists);
      } else if (completed && !name.startsWith('pgc ') && name !== 'done' && !name.startsWith('done ')) {
        const done = lists.find(list => normalize(list.name) === 'done');
        if (!done) throw Object.assign(new Error('The DONE list is unavailable.'), { status: 409 });
        destination = done.id;
      }
      const current = await connection.read('cards/' + id, { fields: 'id,idBoard,idList,name,desc,dueComplete,closed' });
      if (current.id !== id || current.idBoard !== connection.board || current.closed !== false ||
          current.idList !== entry.card.idList || current.dueComplete !== expected ||
          current.name !== entry.card.name || current.desc !== entry.card.desc) {
        throw Object.assign(new Error('This task changed in Trello. Refresh before retrying.'), { status: 409 });
      }
      if (expected !== completed || destination !== entry.card.idList) {
        await connection.update(id, { dueComplete: completed, ...(destination !== entry.card.idList ? { idList: destination } : {}) });
      }
      const saved = await connection.read('cards/' + id, { fields: 'id,idBoard,idList,name,desc,dueComplete,closed' });
      if (saved.id !== id || saved.idBoard !== connection.board || saved.closed !== false ||
          saved.idList !== destination || saved.dueComplete !== completed || metadata(saved.desc)?.key !== entry.meta.key) {
        throw new Error('The Trello update could not be verified.');
      }
      return { status: 'ok' };
    } finally { active.delete(id); }
  }
  function startReconciliation() {
    if (!UUID.test(env.TEACHER_PLANNER_TRELLO_OWNER_ID || '')) return;
    let running = false;
    const timer = setInterval(async () => {
      if (running) return;
      running = true;
      try {
        const owner = { id: env.TEACHER_PLANNER_TRELLO_OWNER_ID };
        const result = await query('SELECT DISTINCT year FROM assessment_records WHERE owner_id=$1 AND parent_record IS NULL', [owner.id]);
        if (!Array.isArray(result.rows)) throw new Error('Assessment years are unavailable.');
        for (const row of result.rows) {
          const year = Number(row.year);
          if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new Error('An assessment year is invalid.');
          await reconcile(owner, year);
        }
      } catch (error) {
        console.warn('Scheduled Assessment Trello reconciliation failed:', error.message);
      } finally { running = false; }
    }, 15 * 60 * 1000);
    timer.unref();
  }
  return { authorised, snapshot, publicTask, reconcile, manual,
    startReconciliation, checklistRouter: createTodoTrelloRouter({ env, fetchImpl }) };
}

function createAssessmentTrelloRouter(service) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!service.authorised(req.user)) return res.status(403).json({ error: 'Trello tasks are available only to the authorised board owner.' });
    next();
  });
  const year = value => /^\d{4}$/.test(value) && Number(value) >= 2000 && Number(value) <= 2100;
  const handle = work => async (req, res) => {
    if (!year(req.params.year)) return res.status(400).json({ error: 'Choose a valid assessment year.' });
    try { return res.json(await work(req)); }
    catch (error) {
      console.warn('Assessment Trello operation failed:', error.message);
      return res.status(error.status || 502).json({ error: error.status ? error.message :
        'Trello synchronisation is unavailable. Refresh and check the card before retrying.',
        ...(error.incompleteChecklists ? { incompleteChecklists: true } : {}) });
    }
  };
  router.get('/:year', handle(async req => ({ tasks: (await service.snapshot(req.user, Number(req.params.year))).map(service.publicTask) })));
  router.post('/:year/reconcile', handle(req => service.reconcile(req.user, Number(req.params.year))));
  router.put('/:year/cards/:id', handle(req => service.manual(req.user, Number(req.params.year), req.params.id,
    req.body?.expected, req.body?.completed, req.body?.allowIncomplete === undefined ? false : req.body.allowIncomplete)));
  router.use('/:year', async (req, res, next) => {
    const details = /^\/cards\/([0-9a-f]{24})\/details$/i.exec(req.path);
    const item = /^\/cards\/([0-9a-f]{24})\/checklists\/[0-9a-f]{24}\/items\/[0-9a-f]{24}$/i.exec(req.path);
    if (!(req.method === 'GET' && details || req.method === 'PUT' && item)) return res.sendStatus(404);
    if (!year(req.params.year)) return res.status(400).json({ error: 'Choose a valid assessment year.' });
    try {
      const entries = await service.snapshot(req.user, Number(req.params.year));
      const entry = entries.find(value => value.card.id === (details || item)[1]);
      if (!entry || entry.warning) return res.status(409).json({ error: 'This Assessment Manager task is unavailable or ambiguous.' });
      return next();
    } catch (error) {
      console.warn('Assessment Trello checklist access failed:', error.message);
      return res.status(502).json({ error: 'Trello task verification is unavailable. Refresh before retrying.' });
    }
  }, service.checklistRouter);
  return router;
}

module.exports = { createAssessmentTrello, createAssessmentTrelloRouter, metadata, matchModeration };
