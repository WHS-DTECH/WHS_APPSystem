const { createHash } = require('node:crypto');
const { cardLink } = require('./trelloRead');

const LEGACY = 'Planner order: MiddleDTECH units v1';
const MANIFEST = 'Planner order: MiddleDTECH lessons v2';
const UNIT_ID = /^[a-z0-9][a-z0-9_-]{0,119}$/i;
const problem = (message, status = 409) => Object.assign(new Error(message), { status, juniorPublic: true });

function metadata(card) {
  const lines = card.desc.split(/\r?\n/);
  const marker = lines.includes(MANIFEST) ? MANIFEST : lines.includes(LEGACY) ? LEGACY : null;
  if (!marker) return null;
  const fields = {};
  for (const line of lines) {
    const match = /^(Year|Semester|Unit ID|Approval|Selection):\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    if (Object.hasOwn(fields, match[1])) throw problem('Duplicate MiddleDTECH order metadata.');
    fields[match[1]] = match[2];
  }
  if (!/^(?:20\d\d|2100)$/.test(fields.Year || '') || !['1', '2'].includes(fields.Semester) ||
      fields.Approval !== 'Approved') throw problem('The saved MiddleDTECH order has invalid scope or approval metadata.');
  const scope = { year: Number(fields.Year), semester: Number(fields.Semester) };
  if (marker === LEGACY) {
    if (!UNIT_ID.test(fields['Unit ID'] || '')) throw problem('The saved unit has an invalid ID.');
    return { ...scope, unitId: fields['Unit ID'], legacy: true };
  }
  let selection;
  try { selection = JSON.parse(fields.Selection); } catch { throw problem('The saved lesson order is invalid.'); }
  if (!validSelection(selection)) throw problem('The saved lesson order is invalid.');
  return { ...scope, ...selection, legacy: false };
}

function validSelection(value) {
  return value && Object.keys(value).sort().join(',') === 'lessons,units' &&
    Array.isArray(value.units) && value.units.length <= 200 &&
    value.units.every(id => typeof id === 'string' && UNIT_ID.test(id)) &&
    new Set(value.units).size === value.units.length &&
    Array.isArray(value.lessons) && value.lessons.length <= 200 &&
    value.lessons.every(item => item && Object.keys(item).sort().join(',') === 'lessonId,unitId' &&
      typeof item.unitId === 'string' && typeof item.lessonId === 'string' &&
      UNIT_ID.test(item.unitId) && UNIT_ID.test(item.lessonId) && value.units.includes(item.unitId)) &&
    new Set(value.lessons.map(item => item.unitId + ':' + item.lessonId)).size === value.lessons.length;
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

function lessonMetadata(card) {
  const fields = {};
  for (const line of card.desc.split(/\r?\n/)) {
    const match = /^(Type|Unit ID|Lesson|Lesson sequence|Year|Semester):\s*(.*?)\s*$/i.exec(line);
    if (!match) continue;
    const key = match[1].toLowerCase();
    if (Object.hasOwn(fields, key)) throw problem('Duplicate lesson metadata.');
    fields[key] = match[2];
  }
  if ((fields.type || '').toLowerCase() !== 'unit lesson' ||
      (!Object.hasOwn(fields, 'unit id') && !Object.hasOwn(fields, 'lesson sequence'))) return null;
  if (!UNIT_ID.test(fields['unit id'] || '') || !fields.lesson || fields.lesson.length > 200 ||
      !/^(?:20\d\d|2100)$/.test(fields.year || '') || !['1', '2'].includes(fields.semester) ||
      !/^[1-9]\d{0,5}$/.test(fields['lesson sequence'] || '')) {
    throw problem('Lesson requires a valid Unit ID, Lesson, Year, Semester and Lesson sequence.');
  }
  return { unitId: fields['unit id'], title: fields.lesson, year: Number(fields.year),
    semester: Number(fields.semester), sequence: Number(fields['lesson sequence']) };
}

function createMiddleUnitOrder({ readOrder, readTeachingCatalogue, writer, listId, boardId, origin }) {
  function entry(unit, lesson) {
    const id = createHash('sha256').update('middle-unit:' + unit.id + ':' + lesson.id).digest('hex').slice(0, 24);
    return { id, title: lesson.title, kind: 'unit', sequence: unit.title, sequenceKey: 'unit:' + unit.title,
      source: { ...lesson, lessonUrl: lesson.url, id: lesson.id, unitId: unit.id, title: lesson.title, kind: 'unit', sequence: unit.title,
        url: new URL(lesson.cardUrl || unit.url, origin).href,
        description: [lesson.description || lesson.summary, lesson.url ? 'Lesson plan: ' + new URL(lesson.url, origin).href : '',
          ...lesson.activities.filter(activity => activity.url).map(activity =>
            activity.title + ': ' + new URL(activity.url, origin).href)].filter(Boolean).join('\n') } };
  }
  async function load(year, semester) {
    if (!readTeachingCatalogue) throw problem('The DTECH-HUB Unit Library reader is not configured.', 503);
    const [order, catalogue] = await Promise.all([readOrder(), readTeachingCatalogue()]);
    const catalogueUnits = unitLibrary(catalogue.pathways), issues = [], drafts = [], legacy = [], manifests = [], lessonCards = [];
    for (const card of order.cards) {
      let info;
      try { info = metadata(card); }
      catch (error) { issues.push({ list: 'MiddleDTECH', name: card.name, message: error.message }); continue; }
      if (!info) {
        let lesson;
        try { lesson = lessonMetadata(card); }
        catch (error) { issues.push({ list: 'MiddleDTECH', name: card.name, message: error.message }); continue; }
        if (lesson) {
          if (lesson.year === year && lesson.semester === semester) lessonCards.push({ card, lesson });
        } else drafts.push({ id: card.id, name: card.name, url: card.url });
        continue;
      }
      if (info.year !== year || info.semester !== semester) continue;
      (info.legacy ? legacy : manifests).push({ card, info });
    }
    if (manifests.length > 1) issues.push({ list: 'MiddleDTECH', name: 'Lesson order', message: 'Duplicate saved lesson orders require review.' });
    const selection = manifests[0]?.info || {
      units: legacy.map(item => item.info.unitId),
      lessons: legacy.flatMap(item => {
        const unit = catalogueUnits.find(source => source.id === item.info.unitId);
        return (unit?.lessons || []).map(lesson => ({ unitId: unit.id, lessonId: lesson.id }));
      })
    };
    if (new Set(selection.units).size !== selection.units.length) issues.push({ list: 'MiddleDTECH', name: 'Units', message: 'Duplicate selected units require review.' });
    const normal = value => value.trim().toLocaleLowerCase('en-NZ');
    const units = catalogueUnits.map(unit => {
      const cards = lessonCards.filter(item => item.lesson.unitId === unit.id);
      if (!cards.length) return unit;
      const counts = new Map();
      for (const item of cards) counts.set(item.lesson.sequence, (counts.get(item.lesson.sequence) || 0) + 1);
      const lessons = cards.sort((a, b) => a.lesson.sequence - b.lesson.sequence).flatMap(({ card, lesson }) => {
        if (counts.get(lesson.sequence) !== 1) {
          issues.push({ list: 'MiddleDTECH', name: card.name, message: 'Duplicate lesson sequence within this unit requires review.' });
          return [];
        }
        const matches = unit.lessons.filter(item => normal(item.title) === normal(lesson.title));
        const hub = matches.length === 1 ? matches[0] : null;
        return [{ id: card.id, catalogueId: hub?.id || null, title: lesson.title, summary: card.desc.split(/\r?\n\r?\n/).slice(1).join('\n\n'),
          description: card.desc, status: hub?.status || 'planning', url: hub?.url || null,
          cardUrl: cardLink(card.url), activities: hub?.activities || [] }];
      });
      return { ...unit, lessons };
    });
    const findLesson = (unitId, lessonId) =>
      units.find(unit => unit.id === unitId)?.lessons.find(lesson => lesson.id === lessonId) ||
      catalogueUnits.find(unit => unit.id === unitId)?.lessons.find(lesson => lesson.id === lessonId);
    const selectedUnits = selection.units.map(id => units.find(unit => unit.id === id)).filter(Boolean);
    for (const id of selection.units) if (!units.some(unit => unit.id === id)) {
      issues.push({ list: 'MiddleDTECH', name: id, message: 'The selected unit is missing from the library.' });
    }
    const entries = [];
    for (const item of selection.lessons) {
      const unit = selectedUnits.find(source => source.id === item.unitId);
      const lesson = unit && findLesson(item.unitId, item.lessonId);
      if (!unit || !lesson) issues.push({ list: 'MiddleDTECH', name: item.lessonId, message: 'A saved lesson is missing from the selected unit.' });
      else entries.push(entry(unit, lesson));
    }
    return { entries, selectedUnits, libraries: { units, kits: [] }, issues, drafts, year, semester,
      orderCardCount: entries.length, orderVersion: order.orderVersion, manifestId: manifests[0]?.card.id || null,
      catalogueUnits };
  }
  async function save(year, semester, body) {
    const { version, unitIds, lessons } = body || {};
    if (!/^[0-9a-f]{64}$/.test(version || '') || Object.keys(body || {}).sort().join(',') !== 'lessons,unitIds,version' ||
        !validSelection({ units: unitIds, lessons })) throw problem('The selected lesson order is invalid. Your draft has not been saved.', 400);
    const original = await load(year, semester);
    if (original.orderVersion !== version) throw problem('The Trello order changed. Refresh and review your draft before saving.');
    if (original.issues.length || !unitIds.every(id => original.libraries.units.some(unit => unit.id === id)) ||
        !lessons.every(item => [original.libraries.units, original.catalogueUnits].some(units =>
          units.find(unit => unit.id === item.unitId)?.lessons.some(lesson => lesson.id === item.lessonId)))) {
      throw problem('Review missing or invalid units and lessons before saving. Your draft has not been saved.');
    }
    const identities = lessons.map(item => {
      const current = original.libraries.units.find(unit => unit.id === item.unitId)?.lessons || [];
      const matched = current.find(lesson => lesson.id === item.lessonId || lesson.catalogueId === item.lessonId);
      return item.unitId + ':' + (matched?.id || item.lessonId);
    });
    if (new Set(identities).size !== identities.length) throw problem('A lesson appears more than once in the order. Your draft has not been saved.', 400);
    const { read, write } = await writer();
    const desc = [MANIFEST, 'Year: ' + year, 'Semester: ' + semester, 'Approval: Approved',
      'Selection: ' + JSON.stringify({ units: unitIds, lessons })].join('\n');
    if (desc.length > 16384) throw problem('This order exceeds Trello’s card description limit. Your draft has not been saved.', 400);
    let started = false;
    try {
      if ((await readOrder()).orderVersion !== version) throw problem('The Trello order changed. Refresh and review your draft before saving.');
      if (original.manifestId) {
        const card = await read('cards/' + original.manifestId, { fields: 'id,idBoard,idList,closed,desc' });
        const info = metadata(card);
        if (card.id !== original.manifestId || card.idBoard !== boardId || card.idList !== listId || card.closed !== false ||
            info?.legacy !== false || info.year !== year || info.semester !== semester ||
            JSON.stringify(info.units) !== JSON.stringify(original.selectedUnits.map(unit => unit.id)) ||
            JSON.stringify(info.lessons) !== JSON.stringify(original.entries.map(item => ({ unitId: item.source.unitId, lessonId: item.source.id })))) {
          throw problem('The lesson order card changed or moved.');
        }
        started = true;
        await write('cards/' + card.id, 'PUT', { desc });
      } else {
        started = true;
        const card = await write('cards', 'POST', { idList: listId, name: 'MiddleDTECH ' + year + ' Semester ' + semester + ' lesson order', desc });
        if (!/^[a-f0-9]{24}$/.test(card?.id || '') || card.idList !== listId) throw problem('The lesson order card could not be verified.');
      }
      const saved = await load(year, semester);
      if (saved.issues.length || JSON.stringify(saved.selectedUnits.map(unit => unit.id)) !== JSON.stringify(unitIds) ||
          JSON.stringify(saved.entries.map(item => ({ unitId: item.source.unitId, lessonId: item.source.id }))) !== JSON.stringify(lessons)) {
        throw problem('Trello did not confirm the complete lesson order.');
      }
      return saved;
    } catch (error) {
      if (!started) throw error;
      console.error('MiddleDTECH lesson order save failed or could not be verified.');
      let recovery;
      try {
        const current = await load(year, semester);
        const savedUnits = current.selectedUnits.map(unit => unit.id);
        const savedLessons = current.entries.map(item => ({ unitId: item.source.unitId, lessonId: item.source.id }));
        const matches = (units, items) => JSON.stringify(savedUnits) === JSON.stringify(units) &&
          JSON.stringify(savedLessons) === JSON.stringify(items);
        const oldLessons = original.entries.map(item => ({ unitId: item.source.unitId, lessonId: item.source.id }));
        if (!current.issues.length && (matches(unitIds, lessons) || matches(original.selectedUnits.map(unit => unit.id), oldLessons))) {
          recovery = { orderVersion: current.orderVersion };
        }
      } catch { console.error('MiddleDTECH lesson order recovery could not be read.'); }
      throw Object.assign(problem('Trello did not confirm the order. Your draft is retained; ' +
        (recovery ? 'retry Save order to verify it.' : 'refresh and review the saved order before retrying.'), 502), { recovery });
    }
  }
  return { load, save, planningEntries: order => order.entries };
}

module.exports = { createMiddleUnitOrder };
