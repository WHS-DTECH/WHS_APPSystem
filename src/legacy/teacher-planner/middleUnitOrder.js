const { createHash } = require('node:crypto');

const MARKER = 'Planner order: MiddleDTECH units v1';
const UNIT_ID = /^[a-z0-9][a-z0-9_-]{0,119}$/i;
const problem = (message, status = 409) => Object.assign(new Error(message), { status, juniorPublic: true });

function orderMetadata(card) {
  const lines = card.desc.split(/\r?\n/);
  if (!lines.includes(MARKER)) return null;
  const fields = {};
  for (const line of lines) {
    const match = /^(Year|Semester|Unit ID|Approval):\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    if (Object.hasOwn(fields, match[1])) throw problem('Duplicate unit-order metadata.');
    fields[match[1]] = match[2];
  }
  if (!/^(?:20\d\d|2100)$/.test(fields.Year || '') || !['1', '2'].includes(fields.Semester) ||
      !UNIT_ID.test(fields['Unit ID'] || '') || fields.Approval !== 'Approved') {
    throw problem('The saved unit order has invalid year, semester, unit or approval metadata.');
  }
  return { year: Number(fields.Year), semester: Number(fields.Semester), unitId: fields['Unit ID'] };
}

function teachingLink(value) {
  if (typeof value !== 'string') return null;
  const path = value.startsWith('/learning-pathways/') ? '/dtech-hub' + value : value;
  return /^\/dtech-hub\/learning-pathways\/[a-z0-9-]+\.html(?:[?#][^\s\\]*)?$/i.test(path) ? path : null;
}

function unitLibrary(cards) {
  if (!Array.isArray(cards) || !cards.every(card => card && UNIT_ID.test(card.id || '') &&
      typeof card.title === 'string' && typeof card.summary === 'string')) {
    throw problem('The DTECH-HUB Unit Library could not be verified.', 502);
  }
  if (new Set(cards.map(card => card.id)).size !== cards.length) throw problem('The Unit Library has duplicate IDs.', 502);
  const ordered = items => items.map((item, index) => ({ ...item, index }))
    .sort((a, b) => (a.sequence || a.index + 1) - (b.sequence || b.index + 1));
  return cards.filter(card => card.cardType === 'unit' && card.status !== 'archive').map(card => ({
    id: card.id, kind: 'unit', parent: true, title: card.title, name: card.title,
    sequence: card.yearLevel || 'Year level not specified', sequenceKey: 'unit:' + card.title,
    yearLevel: card.yearLevel || 'Year level not specified', description: card.summary,
    url: '/dtech-hub/learning-pathways/?type=unit#card-' + encodeURIComponent(card.id),
    planUrl: teachingLink(card.href),
    lessons: ordered(cards.filter(lesson => lesson.cardType === 'lesson' && lesson.unit === card.id &&
      lesson.status !== 'archive')).map(lesson => ({
      id: lesson.id, title: lesson.title, summary: lesson.summary, status: lesson.status,
      url: teachingLink(lesson.href),
      cardUrl: '/dtech-hub/learning-pathways/?type=lesson#card-' + encodeURIComponent(lesson.id),
      activities: ordered(cards.filter(activity => activity.cardType === 'activity' && activity.lesson === lesson.id &&
        activity.status !== 'archive')).map(activity => ({
        id: activity.id, title: activity.title, summary: activity.summary, status: activity.status,
        url: teachingLink(activity.href)
      }))
    }))
  }));
}

function createMiddleUnitOrder({ readOrder, readTeachingCatalogue, writer, listId, boardId, origin }) {
  async function load(year, semester) {
    if (!readTeachingCatalogue) throw problem('The DTECH-HUB Unit Library reader is not configured.', 503);
    const [order, catalogue] = await Promise.all([readOrder(), readTeachingCatalogue()]);
    const units = unitLibrary(catalogue.pathways), entries = [], issues = [], drafts = [];
    for (const card of order.cards) {
      let metadata;
      try { metadata = orderMetadata(card); }
      catch (error) { issues.push({ list: 'MiddleDTECH', name: card.name, message: error.message }); continue; }
      if (!metadata) { drafts.push({ id: card.id, name: card.name, url: card.url }); continue; }
      if (metadata.year !== year || metadata.semester !== semester) continue;
      const source = units.find(unit => unit.id === metadata.unitId);
      if (!source || entries.some(entry => entry.source.id === source.id)) {
        issues.push({ list: 'MiddleDTECH', name: card.name, message: 'The selected unit is missing or duplicated in this scope.' });
        continue;
      }
      entries.push({ id: card.id, title: source.title, kind: 'unit', sequence: source.yearLevel, source });
    }
    return { entries, libraries: { units, kits: [] }, issues, drafts, year, semester,
      orderCardCount: entries.length, orderVersion: order.orderVersion };
  }
  async function save(year, semester, body) {
    const { version, unitIds } = body || {};
    if (!/^[0-9a-f]{64}$/.test(version || '') || !Array.isArray(unitIds) || unitIds.length > 200 ||
        !unitIds.every(id => typeof id === 'string' && UNIT_ID.test(id)) ||
        new Set(unitIds).size !== unitIds.length || Object.keys(body || {}).sort().join(',') !== 'unitIds,version') {
      throw problem('The selected unit order is invalid. Your draft has not been saved.', 400);
    }
    const original = await load(year, semester);
    if (original.orderVersion !== version) throw problem('The Trello order changed. Refresh and review your draft before saving.');
    if (original.issues.length || !unitIds.every(id => original.libraries.units.some(unit => unit.id === id))) {
      throw problem('Review the missing or invalid units before saving. Your draft has not been saved.');
    }
    const { read, write } = await writer();
    let started = false;
    async function verifyCard(entry) {
      const card = await read('cards/' + entry.id, { fields: 'id,idBoard,idList,closed,desc' });
      const metadata = orderMetadata(card);
      if (card.id !== entry.id || card.idBoard !== boardId || card.idList !== listId || card.closed !== false ||
          metadata?.year !== year || metadata.semester !== semester || metadata.unitId !== entry.source.id) {
        throw problem('The unit card changed or moved. No further order changes were made.');
      }
    }
    try {
      const targetIds = [];
      for (const [index, id] of unitIds.entries()) {
        const source = original.libraries.units.find(unit => unit.id === id);
        let entry = original.entries.find(item => item.source.id === id);
        const pos = (index + 1) * 16384;
        if (entry) {
          await verifyCard(entry);
          started = true;
          await write('cards/' + entry.id, 'PUT', { pos });
        } else {
          started = true;
          entry = await write('cards', 'POST', { idList: listId, name: source.title,
            desc: [MARKER, 'Year: ' + year, 'Semester: ' + semester, 'Unit ID: ' + id,
              'Approval: Approved', 'Source: ' + new URL(source.url, origin).href].join('\n'), pos });
          if (!/^[a-f0-9]{24}$/.test(entry?.id || '') || entry.idList !== listId) throw problem('The created unit card could not be verified.');
        }
        targetIds.push(entry.id);
      }
      for (const entry of original.entries.filter(item => !unitIds.includes(item.source.id))) {
        await verifyCard(entry);
        started = true;
        await write('cards/' + entry.id, 'PUT', { closed: true });
      }
      const saved = await load(year, semester);
      if (saved.issues.length || JSON.stringify(saved.entries.map(entry => entry.id)) !== JSON.stringify(targetIds) ||
          JSON.stringify(saved.entries.map(entry => entry.source.id)) !== JSON.stringify(unitIds)) {
        throw problem('Trello did not confirm the complete unit order.');
      }
      return saved;
    } catch (error) {
      if (!started) throw error;
      console.error('MiddleDTECH unit order save failed or could not be verified.');
      let recovery;
      try {
        const current = await load(year, semester);
        if (!current.issues.length && current.entries.every(entry => unitIds.includes(entry.source.id) ||
            original.entries.some(item => item.id === entry.id && item.source.id === entry.source.id))) {
          recovery = { orderVersion: current.orderVersion };
        }
      } catch { console.error('MiddleDTECH partial unit order could not be read.'); }
      throw Object.assign(problem('Trello did not confirm the complete order. Your draft is retained; ' +
        (recovery ? 'retry Save order to complete it.' : 'refresh and review before retrying.'), 502), { recovery });
    }
  }
  function planningEntries(order) {
    return order.entries.flatMap(entry => {
      const unit = entry.source;
      const lessons = unit.lessons.length ? unit.lessons : [{ id: unit.id, title: unit.title, summary: unit.description,
        url: unit.planUrl, activities: [] }];
      return lessons.map(lesson => ({
        id: createHash('sha256').update('middle-unit:' + unit.id + ':' + lesson.id).digest('hex').slice(0, 24),
        name: lesson.title, title: lesson.title, kind: 'unit', sequence: unit.title, sequenceKey: 'unit:' + unit.title,
        source: { id: lesson.id, unitId: unit.id, title: lesson.title, kind: 'unit', sequence: unit.title,
          url: new URL(lesson.cardUrl || unit.url, origin).href,
          description: [lesson.summary, lesson.url ? 'Lesson plan: ' + new URL(lesson.url, origin).href : '',
            ...lesson.activities.filter(activity => activity.url).map(activity =>
              activity.title + ': ' + new URL(activity.url, origin).href)].filter(Boolean).join('\n') }
      }));
    });
  }
  return { load, save, planningEntries };
}

module.exports = { createMiddleUnitOrder };
