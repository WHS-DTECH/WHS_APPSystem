const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const sharp = require('sharp');
const JSZip = require('jszip');
const XLSX = require('xlsx');
const { createPublications, seeds, articleDocument, missingFindings } = require('./publications');
const { embeddedImages, fingerprint, compareImages, IMAGE_MIME_TYPES } = require('./publicationImages');
const { createPublicationDrive, ARCHIVE, WORKING_2026, POUNAMU_2026, FOLDER, SHORTCUT, DOCX } = require('./publicationDrive');
const { createModuleRouter } = require('./app');
const { builderInput, buildArticle, suggestions } = require('./articleBuilder');
const { SUMMARY_2026, top10Events } = require('./techEventSummary');

function database() {
  const years = new Map(), rows = new Map();
  const copy = value => structuredClone(value);
  const result = row => ({ rows: row ? [copy(row)] : [] });
  async function query(sql, values = []) {
    if (sql.startsWith('CREATE TABLE')) return result();
    const [id, value, third, fourth, fifth] = values;
    if (sql.startsWith('INSERT INTO la_publication_years')) {
      if (!years.has(id)) years.set(id, { year: id, data: copy(value), version: 0 });
      return result();
    }
    if (sql.startsWith('INSERT INTO la_publication_contributions')) {
      if (!rows.has(id)) rows.set(id, { id, year: value, discipline: third, lead_id: fourth, data: copy(fifth), version: 0 });
      return result();
    }
    if (sql.startsWith('SELECT * FROM la_publication_years')) return result(years.get(id));
    if (sql.startsWith('SELECT * FROM la_publication_contributions WHERE id')) return result(rows.get(id));
    if (sql.startsWith('SELECT * FROM la_publication_contributions WHERE year')) return { rows: [...rows.values()].filter(row => row.year === id).map(copy) };
    if (sql.startsWith('UPDATE la_publication_contributions')) {
      const row = rows.get(id);
      if (!row) return result();
      if (sql.includes('SET data=$2,lead_id=$3')) {
        if (row.lease || row.version !== fourth) return result();
        row.data = copy(value); row.lead_id = third; row.version++; return result(row);
      }
      if (sql.includes('SET lease=$2')) {
        if (row.lease || row.version !== third) return result();
        row.lease = value; return result(row);
      }
      if (sql.includes('SET lease=NULL')) { if (row.lease === value) row.lease = null; return result(); }
      if (row.lease !== value || row.version !== fifth) return result();
      row.lead_id = third; row.data = copy(fourth); row.version++; return result(row);
    }
    if (sql.startsWith('UPDATE la_publication_years')) {
      const row = years.get(id);
      if (!row) return result();
      for (const kind of ['folder', 'mail']) {
        if (sql.includes(`SET ${kind}_lease=$2`)) {
          if (row[kind + '_lease']) return result();
          row[kind + '_lease'] = value; return result(row);
        }
        if (sql.includes(`SET ${kind}_lease=NULL`)) {
          if (row[kind + '_lease'] === value) row[kind + '_lease'] = null;
          return result();
        }
      }
      if (sql.includes('SET data=$2')) {
        if (row.version !== third) return result();
        row.data = copy(value); row.version++; return result(row);
      }
      if (sql.includes("'{tested}'")) {
        if (row.version !== third) return result();
        row.data.tested = JSON.parse(value); row.version++; return result(row);
      }
      if (sql.includes("'{notified}'")) {
        if (row.mail_lease !== third) return result();
        row.data.notified = JSON.parse(value); row.version++; return result(row);
      }
    }
    throw new Error('Unexpected publication query: ' + sql);
  }
  return { query, rows, years };
}

async function imageArticle(image, { external = false } = {}) {
  const zip = await JSZip.loadAsync(await articleDocument('Image article', 'An original story.'));
  zip.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><a:blip r:embed="photo1"/><a:blip r:embed="photo1"/></w:r></w:p></w:body></w:document>`);
  zip.file('word/_rels/document.xml.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="photo1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${external ? 'https://example.invalid/photo.jpg' : 'media/photo1.jpg'}"${external ? ' TargetMode="External"' : ''}/></Relationships>`);
  zip.file('word/media/photo1.jpg', image);
  return zip.generateAsync({ type: 'nodebuffer' });
}

async function fixture() {
  const db = database(), folders = new Map(), files = new Map(), writes = [], mails = [];
  const photo = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#247a51' } }).jpeg().toBuffer();
  const otherPhoto = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#ee6712' } }).jpeg().toBuffer();
  const people = [{ id: 'staff-hola', name: 'Synthetic HOLA', code: 'HLA', departments: ['Technology'], own: true },
    { id: 'staff-teacher', name: 'Synthetic Teacher', code: 'TCH', departments: ['Technology'], own: false }];
  const hola = { user: { id: '11111111-1111-4111-8111-111111111111', email: 'hola@example.invalid', roles: ['Teacher'] },
    canViewStaffOverview: true, team: { myId: 'staff-hola', people, access: { all: false, departments: ['Technology'] }, departments: ['Technology'], unmatched: false } };
  const staff = { user: { id: '22222222-2222-4222-8222-222222222222', email: 'teacher@example.invalid', roles: ['Teacher'] },
    canViewStaffOverview: false, team: { myId: 'staff-teacher', people: [{ ...people[1], own: true }],
      access: { all: false, departments: [] }, departments: ['Technology'], unmatched: false } };
  function add(parent, file) {
    files.set(file.id, file);
    folders.set(parent, [...(folders.get(parent) || []).filter(existing => existing.id !== file.id), file]);
    return file;
  }
  const connection = { access: async req => ({ token: 'token-for-' + req.user.id, connectionId: req.user.id }),
    unchanged: async () => {}, router: express.Router() };
  const drive = {
    top10: async (_token, id) => {
      if (state.failTop10) throw Object.assign(new Error('Synthetic Top10 source unavailable.'), { status: 502 });
      return structuredClone(state.top10[id] || []);
    },
    identity: async (token, user) => assert.equal(token, 'token-for-' + user.id),
    editorFolder: async (_token, id) => { if (id === ARCHIVE) throw new Error('Working tree is not an editor source.'); },
    workingFolder: async (_token, year, discipline, id) => discipline === 'overall'
      ? { id: year === 2026 ? WORKING_2026 : 'working_year_' + year, yearId: year === 2026 ? WORKING_2026 : 'working_year_' + year }
      : { id: 'working_' + id, yearId: 'working_year_' + year, disciplineId: 'working_' + discipline },
    upload: async (token, parent, name, mimeType, buffer, id, expectedVersion) => {
      if (id && expectedVersion && files.get(id)?.version !== expectedVersion) {
        throw Object.assign(new Error('The article changed in Drive.'), { status: 409 });
      }
      writes.push({ token, parent, id, name, expectedVersion });
      return add(parent, { id: id || 'generated_file_' + (files.size + 1), name, mimeType, buffer, version: '1' });
    },
    list: async (_token, id) => folders.get(id) || [],
    check: async (_token, article, siblings, decisions, photosRequired) => {
      const target = article.mimeType === SHORTCUT ? files.get(article.shortcutDetails.targetId) : article;
      const separate = [];
      for (const file of siblings.filter(file => IMAGE_MIME_TYPES.includes(file.mimeType))) separate.push({ id: file.id, name: file.name, ...await fingerprint(file.buffer) });
      return { ...compareImages(await embeddedImages(target.buffer), separate, decisions, photosRequired), articleId: target.id, articleTitle: target.name };
    }
  };
  const state = { failMail: false, currentHola: true, assignments: {}, publicationHola: people[0], top10: {}, failTop10: false }, profiles = [];
  const staffingHistory = { list: async () => structuredClone(profiles) };
  const service = createPublications({ query: db.query, connection, drive, sendEmail: async message => {
    mails.push(message); return state.failMail ? { ok: false, skipped: true } : { ok: true, messageId: 'test-message-' + mails.length };
  }, scheduledIdentity: async () => state.currentHola ? hola : null, staffingHistory,
  holaIdentity: async () => state.publicationHola,
  teachingAssignments: async year => structuredClone(state.assignments[year] || {
    year, status: 'needs-confirmation', coveredTerms: [], warnings: ['No preserved timetable.'], people: [], disciplines: {}
  }) });
  async function assign() {
    state.assignments[2027] ||= {
      year: 2027, status: 'verified', coveredTerms: [1, 2, 3, 4], warnings: [],
      people: [people[1]], disciplines: { dtech: [people[1]] }
    };
    await selectCurrent(2027, ['staff-teacher']);
    const row = (await service.snapshot(hola, 2027)).rows.find(row => row.discipline === 'dtech');
    return service.review(hola, row.id, { version: row.version, leadId: 'staff-teacher', internalDue: '2027-11-25',
      photosRequired: true, review: 'pending', notes: '' });
  }
  async function selectCurrent(year, ids) {
    await service.snapshot(hola, year);
    const row = [...db.rows.values()].find(item => item.year === year && item.discipline === 'overall');
    row.data.builder = { ...builderValues([]), team: ids.map((id, index) => ({
      include: true, staffId: id, name: people.find(person => person.id === id)?.name || 'Selected teacher',
      role: '', order: index + 1
    })) };
  }
  async function settings(year, enabled = false) {
    const current = (await service.snapshot(hola, year)).settings;
    return service.configure(hola, year, { version: current.version, recipient: hola.user.email,
      testRecipient: 'test@example.invalid', deadline: current.deadline, editorFolderId: year === 2026 ? POUNAMU_2026 : 'editor_year_2027', enabled });
  }
  return { db, folders, files, add, connection, drive, state, profiles, staffingHistory,
    photo, otherPhoto, writes, mails, hola, staff, service, assign, selectCurrent, settings };
}

const builderValues = selected => ({
  highlight: { include: true, headline: 'A department highlight', details: 'Confirmed supporting figures.', response: 'Our response.' },
  team: [{ include: true, name: 'Public Team Name', role: 'DTECH', order: 2 },
    { include: false, name: 'NOT SELECTED', role: 'Not public', order: 1 }],
  selected, includeAhead: false, ahead: 'NOT CONFIRMED FOR PUBLICATION'
});
const profile = (id, name, type, year, term, extra = {}) => ({ id, name, version: 1, data: { events: [{
  id: 'event-' + id, type, year, term, role: '', publicationText: '', context: 'PRIVATE CONTEXT',
  confirmed: true, ...extra
}] } });

const contributorTeacher = { id: 'staff-teacher', name: 'Synthetic Teacher', terms: [1, 2, 3] };
const contributorCover = { id: 'staff-cover', name: 'Synthetic Cover Teacher', terms: [4] };
const assignments = (year, people, status = 'verified') => ({
  year, status, coveredTerms: status === 'verified' ? [1, 2, 3, 4] : [1],
  warnings: status === 'verified' ? [] : ['Timetable coverage is incomplete.'], people, disciplines: { text: people }
});
const reviewInput = (row, leadId, extra = {}) => ({ version: row.version, leadId, internalDue: '',
  photosRequired: null, review: 'pending', notes: '', ...extra });
const contributorRequest = (f, id) => ({ ...f.staff, team: { ...f.staff.team, myId: id } });

test('Overall articles always use the verified HOLA, independently of year, timetable coverage or viewer', async () => {
  const f = await fixture();
  for (const year of [2026, 2027]) {
    await f.service.snapshot(f.staff, year);
    const original = seeds(year).find(row => row.discipline === 'overall');
    let row = (await f.service.snapshot(f.hola, year)).rows.find(row => row.discipline === 'overall');
    assert.equal(row.id, original.id);
    assert.equal(row.articleId, original.articleId);
    assert.equal(row.editorEntryId, original.editorEntryId);
    assert.deepEqual(row.editorPresence, original.editorPresence);
    assert.equal(row.leadId, 'staff-hola');
    assert.deepEqual(row.contributors, [{ id: 'staff-hola', name: 'Synthetic HOLA' }]);
    assert.equal(row.leadSource, 'department-hola');
    if (year === 2027) assert.equal(row.nextAction, 'Add a contribution');
    assert.equal((await f.service.snapshot(f.hola, year)).rows.find(item => item.id === row.id).version, row.version);
    for (const lead of [null, 'staff-teacher']) {
      await assert.rejects(f.service.review(f.hola, row.id, reviewInput(row, lead)), /cannot be changed manually/);
    }
    row = await f.service.review(f.hola, row.id, reviewInput(row, 'staff-hola', { notes: 'Review preserved.' }));
    assert.equal(row.leadId, 'staff-hola');
    assert.equal(row.notes, 'Review preserved.');
    await assert.rejects(f.service.get(f.staff, row.id), error => error.status === 404);
  }
  f.state.publicationHola = { id: 'staff-teacher', name: 'New verified HOLA' };
  const changed = (await f.service.snapshot(f.hola, 2027)).rows.find(row => row.discipline === 'overall');
  assert.equal(changed.leadId, 'staff-teacher');
  assert.deepEqual(changed.contributors, [f.state.publicationHola]);
  assert.equal(changed.notes, 'Review preserved.');
  assert.equal((await f.service.snapshot(f.staff, 2027)).rows.some(row => row.id === changed.id), false,
    'A saved staff ID alone never grants HOLA access');
  assert.equal(f.writes.length, 0);
});

test('unverified HOLA leadership retains the saved Overall assignment with an explicit warning, never guessing the viewer', async () => {
  const f = await fixture();
  const saved = (await f.service.snapshot(f.hola, 2026)).rows.find(row => row.discipline === 'overall');
  f.state.publicationHola = null;
  const warned = (await f.service.snapshot(f.hola, 2026)).rows.find(row => row.id === saved.id);
  assert.equal(warned.leadId, saved.leadId);
  assert.deepEqual(warned.editorPresence, saved.editorPresence);
  assert.match(warned.leadWarning, /could not be verified.*retained/);
  assert.equal((await f.service.snapshot(f.hola, 2026)).rows.find(row => row.id === saved.id).version, warned.version);
  await assert.rejects(f.service.review(f.hola, warned.id, reviewInput(warned, 'staff-hola')),
    error => error.status === 503);
  const unassigned = (await f.service.snapshot(f.hola, 2027)).rows.find(row => row.discipline === 'overall');
  assert.equal(unassigned.leadId, null);
  assert.match(unassigned.leadWarning, /needs HOLA confirmation/);
});

test('year-specific contributors join the existing 2026 TEXT article without changing editor handoff', async () => {
  const f = await fixture();
  f.state.assignments[2026] = assignments(2026, [contributorTeacher, contributorCover]);
  f.state.assignments[2027] = assignments(2027, [contributorCover], 'needs-confirmation');
  const original = seeds(2026).find(row => row.discipline === 'text');
  const text = (await f.service.snapshot(f.hola, 2026)).rows.find(row => row.discipline === 'text');
  assert.equal(text.id, original.id);
  assert.equal(text.editorEntryId, original.editorEntryId);
  assert.deepEqual(text.editorPresence, original.editorPresence);
  assert.equal(text.leadId, null);
  assert.deepEqual(text.contributors.map(person => person.id), ['staff-teacher', 'staff-cover']);
  for (const id of ['staff-teacher', 'staff-cover']) {
    const portal = await f.service.snapshot(contributorRequest(f, id), 2026);
    assert.equal(portal.rows.find(row => row.discipline === 'text').id, text.id);
    assert.equal((await f.service.get(contributorRequest(f, id), text.id)).editorEntryId, original.editorEntryId);
  }
  const next = (await f.service.snapshot(f.hola, 2027)).rows.find(row => row.discipline === 'text');
  assert.deepEqual(next.contributors.map(person => person.id), ['staff-cover']);
  assert.equal(next.contributorEvidence.status, 'needs-confirmation');
  assert.equal((await f.service.snapshot(f.staff, 2027)).rows.some(row => row.discipline === 'text'), false);
  await assert.rejects(f.service.get(contributorRequest(f, 'unassigned-staff'), text.id), error => error.status === 404);
  assert.equal(f.writes.length, 0, 'Assignment updates never rewrite Drive articles');
});

test('subject leads require saved current selections and verified same-year teaching while retaining consulting contributors and overrides', async () => {
  const f = await fixture();
  const currentHola = { id: 'staff-hola', name: 'Synthetic HOLA', terms: [1] };
  f.state.assignments[2026] = assignments(2026, [contributorTeacher, contributorCover, currentHola]);
  f.state.assignments[2027] = assignments(2027, [contributorTeacher]);
  await f.selectCurrent(2026, ['staff-teacher', 'staff-cover']);
  let audit = await f.service.snapshot(f.hola, 2026);
  let row = audit.rows.find(item => item.discipline === 'text');
  const original = seeds(2026).find(item => item.discipline === 'text');
  assert.deepEqual(row.leadCandidates.map(person => person.id), ['staff-teacher'], 'historical staff are not current lead choices');
  assert.equal(row.leadId, null, 'one eligible current teacher is still nominated by the HOLA, never automatically');
  const wrongDiscipline = audit.rows.find(item => item.discipline === 'dtech');
  await assert.rejects(f.service.review(f.hola, wrongDiscipline.id, reviewInput(wrongDiscipline, 'staff-teacher')), /verified teaching in this discipline/);
  await assert.rejects(f.service.review(f.hola, row.id, reviewInput(row, 'staff-cover')), /Current Staff ticked and saved/);
  await assert.rejects(f.service.review(f.hola, row.id, reviewInput(row, 'staff-hola')), /Current Staff ticked and saved/);
  row = await f.service.review(f.hola, row.id, reviewInput(row, 'staff-teacher'));
  assert.equal(row.leadId, 'staff-teacher');
  assert.deepEqual(row.contributors.map(person => person.id), ['staff-teacher', 'staff-cover', 'staff-hola']);
  assert.equal(row.editorEntryId, original.editorEntryId);
  assert.deepEqual(row.editorPresence, original.editorPresence);
  assert.equal((await f.service.snapshot(f.hola, 2027)).rows.find(item => item.discipline === 'text').leadCandidates.length, 0, '2026 ticks do not become 2027 selections');

  await f.selectCurrent(2026, ['staff-hola']);
  row = (await f.service.snapshot(f.hola, 2026)).rows.find(item => item.id === row.id);
  assert.equal(row.leadId, 'staff-teacher', 'a saved HOLA nomination is retained');
  assert.match(row.leadWarning, /needs HOLA confirmation/);
  assert.deepEqual(row.leadCandidates.map(person => person.id), ['staff-hola']);
  await f.selectCurrent(2026, []);
  await assert.rejects(f.service.review(f.hola, row.id, reviewInput(row, 'staff-hola')), /Current Staff ticked and saved/, 'eligibility is rechecked after ticks change, not trusted from the earlier audit');
  row = await f.service.review(f.hola, row.id, reviewInput(row, 'staff-teacher', { notes: 'Keep the existing nomination pending confirmation.' }));
  assert.equal(row.leadId, 'staff-teacher');
  f.state.assignments[2026] = assignments(2027, [currentHola]);
  await assert.rejects(f.service.review(f.hola, row.id, reviewInput(row, 'staff-hola')), { status: 503 });
  assert.equal(f.writes.length, 0, 'lead choices never change article files or editor handoffs');
});

test('strand summaries separate annual articles, images and Overall HOLA handoff using saved read-only evidence', async () => {
  const f = await fixture();
  f.state.assignments[2026] = { ...assignments(2026, [contributorTeacher]), disciplines: { dtech: [contributorTeacher] } };
  await f.selectCurrent(2026, ['staff-teacher']);
  let row = (await f.service.snapshot(f.hola, 2026)).rows.find(item => item.discipline === 'dtech');
  row = await f.service.review(f.hola, row.id, reviewInput(row, 'staff-teacher'));
  f.db.rows.get(row.id).data.state = 'draft';
  f.db.rows.get(row.id).data.workingCheck = { articleId: 'current-dtech', status: 'Missing image files', checks: [], separate: [] };
  f.db.rows.get(row.id).data.editorCheck = { articleId: 'annual-dtech', status: 'Missing image files', checks: [], separate: [] };
  const records = [...f.db.rows.values()].filter(item => item.year === 2026);
  const hard = records.find(item => item.discipline === 'hard');
  hard.data.editorCheck = { status: 'Match needs review', separate: [{ id: 'photo', name: 'Photo' }] };
  const text = records.find(item => item.discipline === 'text');
  text.data.editorPresence = { sent: null };
  text.data.editorCheck = { status: 'Matched', countVerified: false, separate: [{ id: 'unverified-photo' }] };
  text.data.workingCheck = { articleId: 'current-text', status: 'Missing image files', checks: [{ sha: 'embedded-text' }], separate: [] };
  records.find(item => item.discipline === 'food').data.photosRequired = false;
  const stored = structuredClone([...f.db.rows.values()]);
  f.drive.list = async () => assert.fail('A strand summary must not access Drive');
  const summary = await f.service.strandSummary(f.hola, 2026);
  assert.deepEqual(summary.subjects.dtech, { lead: 'Synthetic Teacher', articleStatus: 'Submitted',
    imageStatus: 'Not Submitted', textStatus: 'No embedded images',
    working: { embedded: 0, separate: 0 }, pounamu: { embedded: 0, separate: 0 },
    nextAction: 'Add photos', holaStatus: 'Submitted' });
  assert.equal(summary.subjects.wood.imageStatus, 'Submitted (needs confirmation)');
  assert.equal(summary.subjects.text.articleStatus, 'Not verified');
  assert.equal(summary.subjects.text.imageStatus, 'Not verified');
  assert.equal(summary.subjects.text.textStatus, 'Embedded images');
  assert.deepEqual(summary.subjects.text.working, { embedded: 1, separate: 0 });
  assert.deepEqual(summary.subjects.text.pounamu, { embedded: null, separate: null });
  assert.equal(summary.subjects.text.nextAction, 'Add photos');
  assert.equal(summary.subjects.wood.pounamu.separate, 1);
  assert.equal(summary.subjects.food.imageStatus, 'Not required');
  for (const strand of ['text', 'food', 'wood']) {
    assert.equal(Object.hasOwn(summary.subjects[strand], 'holaStatus'), false, 'only DTECH displays the Overall HOLA handoff');
  }
  assert.deepEqual([...f.db.rows.values()], stored, 'summary reads never modify audit versions or contents');
  hard.data.editorCheck.status = 'Matched';
  assert.equal((await f.service.strandSummary(f.hola, 2026)).subjects.wood.imageStatus, 'Submitted');
  text.data.workingCheck = { articleId: 'current-text', status: 'Matched', checks: [{ sha: 'embedded-text' }], separate: [{ id: 'matching-photo' }] };
  text.data.editorPresence = { sent: true };
  text.data.editorCheck = { ...text.data.workingCheck, articleId: 'annual-text' };
  text.data.photosRequired = false;
  const matched = (await f.service.strandSummary(f.hola, 2026)).subjects.text;
  assert.equal(matched.textStatus, 'Embedded images');
  assert.equal(matched.imageStatus, 'Submitted', 'embedded images still need separate files even when no extra photos are required');
  assert.equal(matched.nextAction, 'Handoff recorded; check photo completeness');
  text.data.editorCheck.status = 'Missing image files';
  text.data.editorCheck.separate = [];
  assert.equal((await f.service.strandSummary(f.hola, 2026)).subjects.text.imageStatus, 'Not Submitted',
    'a no-extra-photos setting does not exempt the images already embedded in the article');
  const future = [...f.db.rows.values()].filter(item => item.year === 2027);
  future.find(item => item.discipline === 'overall').data.editorPresence = { sent: false };
  future.find(item => item.discipline === 'dtech').data.editorPresence = { sent: false };
  assert.deepEqual((await f.service.strandSummary(f.hola, 2027)).subjects.dtech, {
    lead: 'Not nominated', articleStatus: 'Not Submitted', imageStatus: 'Not verified', textStatus: 'Not verified',
    working: { embedded: null, separate: null }, pounamu: { embedded: null, separate: null },
    nextAction: 'Assign a lead and add a contribution', holaStatus: 'Not Submitted'
  });
  await assert.rejects(f.service.strandSummary(f.staff, 2026), { status: 403 });
  await assert.rejects(f.service.strandSummary(f.hola, 2028), { status: 400 });
  f.db.rows.delete(future.find(item => item.discipline === 'hard').id);
  await assert.rejects(f.service.strandSummary(f.hola, 2027), { status: 503 });
});

test('HOLA-confirmed teaching supplements only the selected year and staff, without editing KAMAR or article prose', async () => {
  const f = await fixture();
  const currentHola = { id: 'staff-hola', name: 'Synthetic HOLA', terms: [1], teachingAreas: ['Food / Hospitality'] };
  f.state.assignments[2026] = assignments(2026, [contributorTeacher, contributorCover]);
  f.state.assignments[2026].disciplines.food = [currentHola];
  const kamar = structuredClone(f.state.assignments[2026]);
  await f.selectCurrent(2026, ['staff-hola', 'staff-teacher']);
  let row = (await f.service.snapshot(f.hola, 2026)).rows.find(item => item.discipline === 'text');
  const original = structuredClone(row);
  await assert.rejects(f.service.review(f.hola, row.id, reviewInput(row, 'staff-hola')), /verified teaching/);
  await assert.rejects(f.service.review(f.hola, row.id, reviewInput(row, null, {
    confirmedTeacherIds: ['staff-cover']
  })), /Current Staff ticked and saved/);
  await assert.rejects(f.service.review(f.staff, row.id, reviewInput(row, null, {
    confirmedTeacherIds: ['staff-teacher']
  })), { status: 403 });
  row = await f.service.review(f.hola, row.id, reviewInput(row, null, { confirmedTeacherIds: ['staff-hola'] }));
  assert.equal(row.leadId, null, 'confirming teaching does not automatically nominate a lead');
  assert.deepEqual(row.confirmedTeachers.map(person => person.id), ['staff-hola']);
  const builder = await f.service.builderSnapshot(f.hola, 2026);
  assert.equal(builder.currentTeam.find(person => person.id === 'staff-hola').role, 'Food / Hospitality, Textiles');
  row = (await f.service.snapshot(f.hola, 2026)).rows.find(item => item.id === row.id);
  assert.deepEqual(row.leadCandidates.map(person => person.id), ['staff-hola', 'staff-teacher']);
  row = await f.service.review(f.hola, row.id, reviewInput(row, 'staff-hola'));
  assert.equal(row.leadId, 'staff-hola');
  assert.deepEqual(row.contributors.map(person => person.id), ['staff-teacher', 'staff-cover', 'staff-hola']);
  assert.equal(row.text, original.text);
  assert.deepEqual(row.editorPresence, original.editorPresence);
  assert.deepEqual(f.state.assignments[2026], kamar, 'confirmed teaching never writes into the imported timetable');
  await f.selectCurrent(2027, ['staff-hola']);
  const nextYear = await f.service.builderSnapshot(f.hola, 2027);
  assert.equal(nextYear.currentTeam.find(person => person.id === 'staff-hola').role, '');
  assert.equal((await f.service.snapshot(f.hola, 2027)).rows.find(item => item.discipline === 'text').leadCandidates.length, 0);
  await f.selectCurrent(2026, ['staff-teacher']);
  row = (await f.service.snapshot(f.hola, 2026)).rows.find(item => item.id === row.id);
  assert.match(row.leadWarning, /needs HOLA confirmation/);
  assert.deepEqual(row.leadCandidates.map(person => person.id), ['staff-teacher']);
  assert.equal(f.writes.length, 0);
});

test('contributors edit one 2027 draft and only the HOLA-nominated lead submits it', async () => {
  const f = await fixture();
  f.state.assignments[2027] = assignments(2027, [contributorTeacher, contributorCover]);
  await f.selectCurrent(2027, ['staff-teacher']);
  let row = (await f.service.snapshot(f.hola, 2027)).rows.find(row => row.discipline === 'text');
  row = await f.service.review(f.hola, row.id, reviewInput(row, 'staff-teacher'));
  const first = await f.service.draft(f.staff, row.id, { version: row.version, title: 'Shared Textiles', text: 'First contribution.' });
  const cover = contributorRequest(f, 'staff-cover');
  assert.equal((await f.service.get(cover, row.id)).articleId, first.articleId);
  const edited = await f.service.draft(cover, row.id, { version: first.version, title: 'Shared Textiles', text: 'Both teachers contributed.' });
  assert.equal(edited.articleId, first.articleId);
  assert.equal((await f.service.get(f.staff, row.id)).text, edited.text);
  await assert.rejects(f.service.submit(cover, row.id, edited.version), error => error.status === 403);
  await assert.rejects(f.service.draft(f.staff, row.id, { version: first.version, title: 'Stale', text: 'Must not overwrite.' }), error => error.status === 409);
  const submitted = await f.service.submit(f.staff, row.id, edited.version);
  assert.equal(submitted.id, row.id);
  assert.equal(submitted.state, 'submitted');
  assert.equal(submitted.review, 'pending');
  assert.notEqual(submitted.editorPresence?.sent, true);
});

test('unchanged contributor refreshes preserve versions after PostgreSQL jsonb reorders object keys', async () => {
  const f = await fixture();
  f.state.assignments[2027] = assignments(2027, [contributorTeacher, contributorCover]);
  const original = (await f.service.snapshot(f.hola, 2027)).rows.find(row => row.discipline === 'text');
  const reorder = value => Array.isArray(value) ? value.map(reorder) : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, reorder(value[key])])) : value;
  for (const row of f.db.rows.values()) row.data = reorder(row.data);
  const refreshed = (await f.service.snapshot(f.staff, 2027)).rows.find(row => row.discipline === 'text');
  assert.equal(refreshed.version, original.version);
  assert.equal((await f.service.draft(f.staff, original.id, {
    version: original.version, title: 'Same shared draft', text: 'No false editing conflict.'
  })).id, original.id);
});

test('new timetable suggestions preserve HOLA contributor/lead overrides and incomplete coverage retains saved members', async () => {
  const f = await fixture();
  f.state.assignments[2027] = assignments(2027, [contributorTeacher]);
  await f.selectCurrent(2027, ['staff-teacher']);
  let row = (await f.service.snapshot(f.hola, 2027)).rows.find(row => row.discipline === 'text');
  row = await f.service.review(f.hola, row.id, reviewInput(row, 'staff-teacher', {
    contributorMode: 'manual', contributorIds: ['staff-teacher']
  }));
  f.state.assignments[2027] = assignments(2027, [contributorTeacher, contributorCover]);
  row = (await f.service.snapshot(f.hola, 2027)).rows.find(row => row.discipline === 'text');
  assert.deepEqual(row.contributors.map(person => person.id), ['staff-teacher']);
  assert.equal(row.contributorEvidence.suggestions.length, 2);
  assert.equal(row.leadId, 'staff-teacher');
  row = await f.service.review(f.hola, row.id, reviewInput(row, 'staff-teacher', { contributorMode: 'timetable' }));
  assert.equal(row.contributors.length, 2);
  f.state.assignments[2027] = assignments(2027, [], 'needs-confirmation');
  row = (await f.service.snapshot(f.hola, 2027)).rows.find(row => row.discipline === 'text');
  assert.equal(row.contributors.length, 2);
  assert.equal(row.leadId, 'staff-teacher');
  assert.equal(row.contributorEvidence.status, 'needs-confirmation');
  await assert.rejects(f.service.review(f.hola, row.id, reviewInput(row, 'staff-teacher', {
    contributorMode: 'manual', contributorIds: ['unknown-staff']
  })), /verified Staff Profiles/);
});

test('builder groups 2026 arrivals by term, describes leave accurately and includes only selected confirmed continuation plans', () => {
  const profiles = [
    profile('arrival3', 'Synthetic Arrival A', 'technology-start', 2026, 3),
    profile('arrival4', 'Synthetic Arrival B', 'technology-start', 2026, 4),
    profile('leave3', 'Holly', 'leave', 2026, 3),
    profile('next1', 'Neve', 'continuation', 2027, 1, { plan: 'continuing' }),
    profile('next2', 'Ema', 'continuation', 2027, 1, { plan: 'continuing' }),
    profile('unconfirmed', 'UNCONFIRMED', 'technology-end', 2026, 4, { confirmed: false })
  ];
  const entries = suggestions(profiles, 2026), data = builderInput(builderValues(entries.map(entry => entry.id)));
  const text = buildArticle(data, entries);
  assert.match(text, /New to Technology\n\nTerm 3\n\nSynthetic Arrival A joined Technology in Term 3\.\n\nTerm 4\n\nSynthetic Arrival B/);
  assert.match(text, /Holly began a period of leave in Term 3\./);
  assert.doesNotMatch(text, /Holly left|PRIVATE|NOT SELECTED|NOT CONFIRMED|UNCONFIRMED/);
  const closing = text.slice(text.indexOf('Looking ahead'));
  assert.match(closing, /Neve is confirmed to continue with the Technology team in 2027\./);
  assert.match(closing, /Ema is confirmed to continue with the Technology team in 2027\./);
  assert.ok(text.indexOf('A department highlight') < text.indexOf('Technology team'));
  assert.ok(text.indexOf('Technology team') < text.indexOf('New to Technology'));
  assert.ok(text.indexOf('Leaving staff') < text.indexOf('Looking ahead'));
});

test('selected reduced allocations are grouped separately and describe acting roles without implying departure', () => {
  const entries = suggestions([
    profile('leave', 'Synthetic Leave Teacher', 'leave', 2026, 4),
    profile('reduction-a', 'Synthetic Acting Teacher A', 'reduced-allocation', 2026, 2,
      { actingRole: 'Deputy Principal', role: 'Food / Hospitality', endYear: 2026, endTerm: 4 }),
    profile('reduction-b', 'Synthetic Acting Teacher B', 'reduced-allocation', 2026, 3, { actingRole: 'APL' }),
    profile('not-selected', 'NOT SELECTED', 'reduced-allocation', 2026, 1, { actingRole: 'Principal' }),
    profile('unconfirmed', 'NOT CONFIRMED', 'reduced-allocation', 2026, 1, { actingRole: 'Principal', confirmed: false }),
    profile('next', 'Synthetic Continuing Teacher', 'continuation', 2027, 1, { plan: 'continuing' })
  ], 2026);
  const selected = entries.filter(entry => entry.staffId !== 'not-selected').map(entry => entry.id);
  const text = buildArticle(builderInput(builderValues(selected)), entries);
  const reduced = text.slice(text.indexOf('Reduced Time Allocation'), text.indexOf('Looking ahead'));
  assert.match(reduced, /Term 2\n\nSynthetic Acting Teacher A \(Food \/ Hospitality\).*through Term 4, 2026 while serving as Acting Deputy Principal/);
  assert.match(reduced, /Term 3\n\nSynthetic Acting Teacher B.*Acting APL/);
  assert.doesNotMatch(reduced, /left|period of leave/);
  assert.doesNotMatch(text, /NOT SELECTED|NOT CONFIRMED|PRIVATE/);
  assert.doesNotMatch(JSON.stringify(entries), /PRIVATE/);
  assert.ok(text.indexOf('Leaving staff') < text.indexOf('Reduced Time Allocation'));
});

test('reduced allocations omit role-only publication wording but preserve acknowledgements and saved inputs', () => {
  const entries = suggestions([
    profile('principal', 'Synthetic Acting Teacher A', 'reduced-allocation', 2026, 1,
      { actingRole: 'Principal', publicationText: 'Acting Principal' }),
    profile('assistant', 'Synthetic Acting Teacher B', 'reduced-allocation', 2026, 1,
      { actingRole: 'Assistant Principal', publicationText: 'Original acknowledgement.' })
  ], 2026);
  const input = builderInput({
    ...builderValues(entries.map(entry => entry.id)),
    wording: { [entries[1].id]: '  acting   assistant principal.  ' }
  });
  const originalEntries = structuredClone(entries);
  const originalInput = structuredClone(input);
  const text = buildArticle(input, entries);
  assert.equal((text.match(/Acting Principal/g) || []).length, 1);
  assert.equal((text.match(/Acting Assistant Principal/gi) || []).length, 1);
  assert.deepEqual(entries, originalEntries, 'profile publication wording remains untouched');
  assert.deepEqual(input, originalInput, 'draft wording remains untouched');
  input.wording[entries[0].id] = 'Thank you for supporting the team as Acting Principal.';
  input.wording[entries[1].id] = '';
  const edited = buildArticle(input, entries);
  assert.match(edited, /Thank you for supporting the team as Acting Principal\./);
  assert.doesNotMatch(edited, /Original acknowledgement/);
});

test('Top10 reads the verified preamble and ID schema, retains source order and dates, and refuses ambiguous identities', async () => {
  const values = [
    ['', '2026 Technology highlights'], ['', 'Choose candidates'],
    ['', 'HOLA decision', 'ID', 'Discipline', 'Candidate highlight', 'What happened', 'Missing information', 'Source'],
    ['', 'For review', 'H01', 'FOOD', 'Food demand', '40 applications for 24 places.', 'Date still needs checking', 'https://example.invalid/evidence'],
    ['', 'For review', 'H02', 'TEXT', 'Repurposed materials', 'Items were made.'],
    ['', 'Capture gaps to resolve for 2027']
  ];
  const events = top10Events(values, SUMMARY_2026);
  assert.deepEqual(events.map(event => event.id), [SUMMARY_2026 + '/H01', SUMMARY_2026 + '/H02']);
  assert.equal(events[0].date, '', 'missing-information text is never treated as an activity date');
  assert.equal(events[0].term, '');
  assert.equal(events[0].response, '', 'a department response is not invented from what happened');
  assert.equal(events[0].details, '40 applications for 24 places.');
  const reordered = top10Events([values[2], values[4], values[3]], SUMMARY_2026);
  assert.deepEqual(reordered.map(event => event.id), [events[1].id, events[0].id]);
  const dated = top10Events([['Event ID', 'Event title', 'Activity date', 'Term', 'Department response'],
    ['H03', 'Dated practical', '2026-08-12', 'Term 3', 'Confirmed response']], SUMMARY_2026);
  assert.equal(dated[0].date, '2026-08-12');
  assert.equal(dated[0].term, 'Term 3');
  assert.equal(dated[0].response, 'Confirmed response');
  assert.throws(() => top10Events([values[2], values[3], values[3]], SUMMARY_2026), /unique, stable ID/);
  assert.throws(() => top10Events([['Title'], ['No stable ID']], SUMMARY_2026), /needs an ID/);
  const requests = [];
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(values), 'Top10');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['Not exposed']]), 'January');
  const exported = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
  const reader = createPublicationDrive({ fetchImpl: async (url, options) => {
    requests.push({ url, options }); return new Response(exported);
  } });
  assert.deepEqual(await reader.top10('synthetic-token', SUMMARY_2026), events);
  assert.match(requests[0].url, /googleapis\.com\/drive\/v3\/files\/.*\/export\?mimeType=/);
  assert.equal(requests[0].options.headers.Authorization, 'Bearer synthetic-token');
  assert.equal(requests[0].options.method, undefined, 'the source is read-only');
  const unavailable = createPublicationDrive({ fetchImpl: async () => new Response('', { status: 403 }) });
  await assert.rejects(unavailable.top10('synthetic-token', SUMMARY_2026), /HTTP 403/);
  const noTab = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(noTab, XLSX.utils.aoa_to_sheet(values), 'Wrong tab');
  const missing = createPublicationDrive({ fetchImpl: async () => new Response(XLSX.write(noTab, { type: 'buffer', bookType: 'xlsx' })) });
  await assert.rejects(missing.top10('synthetic-token', SUMMARY_2026), /tab named exactly Top10/);
});

test('Top10 selections and independent edited wording survive save, reload, reordering and source failures; only included highlights build', async () => {
  const f = await fixture();
  const events = top10Events([['ID', 'Candidate highlight', 'What happened'],
    ['H01', 'Original first title', 'Source first details'], ['H02', 'Original second title', 'Source second details'],
    ['H03', 'Third candidate', 'Third source details']], SUMMARY_2026);
  f.state.top10[SUMMARY_2026] = events;
  let current = await f.service.builderSnapshot(f.hola, 2026);
  assert.equal(current.row.builder, undefined);
  const builder = { ...builderValues([]), highlight: { include: false, headline: '', details: '', response: '' }, team: [],
    topHighlights: events.slice(0, 2).map((event, index) => ({ ...event, include: index === 0,
      headline: 'Edited headline ' + index, details: 'Edited details ' + index, response: 'Edited response ' + index })) };
  const saved = await f.service.saveBuilder(f.hola, 2026, { version: current.row.version,
    builder, title: current.row.title, text: 'Unchanged independently edited prose' });
  f.state.top10[SUMMARY_2026] = [...events].reverse().map(event => ({ ...event, title: 'Source title changed ' + event.id }));
  current = await f.service.builderSnapshot(f.hola, 2026);
  assert.deepEqual(current.row.builder.topHighlights.map(event => [event.id, event.headline, event.details, event.response]),
    builder.topHighlights.map(event => [event.id, event.headline, event.details, event.response]));
  assert.equal(current.techEvents.events[0].id, events[2].id);
  const preview = await f.service.builderPreview(f.hola, 2026, { version: saved.version, builder: current.row.builder });
  assert.equal(preview.text, 'Edited headline 0\n\nEdited details 0\n\nEdited response 0');
  assert.equal((await f.service.get(f.hola, saved.id)).text, 'Unchanged independently edited prose');
  const settings2027 = (await f.service.snapshot(f.hola, 2027)).settings;
  const source2027 = 'synthetic_sheet_2027';
  f.state.top10[source2027] = top10Events([['ID', 'Event title'], ['H01', 'Different 2027 event']], source2027);
  await f.service.configureTechEvents(f.hola, 2027, { version: settings2027.version, spreadsheetId: source2027 });
  const current2027 = await f.service.builderSnapshot(f.hola, 2027);
  const event2027 = current2027.techEvents.events[0];
  const builder2027 = { ...builderValues([]), topHighlights: [{ ...event2027, include: true,
    headline: 'Edited 2027 headline', details: 'Edited 2027 details', response: '' }] };
  await f.service.saveBuilder(f.hola, 2027, { version: current2027.row.version, builder: builder2027,
    title: current2027.row.title, text: 'Separate 2027 prose' });
  assert.equal((await f.service.builderSnapshot(f.hola, 2027)).row.builder.topHighlights[0].id, source2027 + '/H01');
  assert.deepEqual((await f.service.builderSnapshot(f.hola, 2026)).row.builder.topHighlights, saved.builder.topHighlights);
  assert.throws(() => builderInput({ ...builder, topHighlights: [...builder.topHighlights, { ...builder.topHighlights[0], id: events[2].id }] }), /zero, one or two/);
  assert.throws(() => builderInput({ ...builder, topHighlights: [builder.topHighlights[0], { ...builder.topHighlights[0], id: builder.topHighlights[0].id + ' ' }] }), /distinct/);
  f.state.failTop10 = true;
  current = await f.service.builderSnapshot(f.hola, 2026);
  assert.equal(current.techEvents.status, 'unavailable');
  assert.match(current.techEvents.warning, /unavailable/);
  assert.deepEqual(current.row.builder.topHighlights, saved.builder.topHighlights);
  const resaved = await f.service.saveBuilder(f.hola, 2026, { version: saved.version, builder: current.row.builder,
    title: saved.title, text: saved.text });
  assert.deepEqual(resaved.builder.topHighlights, saved.builder.topHighlights, 'source outages do not erase saved selections');
  assert.equal((await f.service.builderPreview(f.hola, 2026, { version: resaved.version, builder: resaved.builder })).text, preview.text);
  const olderClient = { ...resaved.builder };
  delete olderClient.topHighlights;
  const legacySave = await f.service.saveBuilder(f.hola, 2026, { version: resaved.version, builder: olderClient,
    title: resaved.title, text: resaved.text });
  assert.deepEqual(legacySave.builder.topHighlights, saved.builder.topHighlights, 'already-open older clients cannot accidentally erase saved Top10 choices');
});

test('Tech Event Summary configuration and selections are year-specific, HOLA-only and version checked, with manual fallback', async () => {
  const f = await fixture();
  let current = await f.service.builderSnapshot(f.hola, 2027);
  assert.equal(current.techEvents.warning, 'No Tech Event Summary configured for 2027');
  assert.equal(current.techEvents.url, '');
  assert.equal((await f.service.builderPreview(f.hola, 2027, { version: current.row.version,
    builder: { ...builderValues([]), team: [] } })).text, 'A department highlight\n\nConfirmed supporting figures.\n\nOur response.');
  const before = (await f.service.snapshot(f.hola, 2027)).settings;
  const id = 'synthetic_sheet_2027';
  f.state.top10[id] = top10Events([['ID', 'Event title'], ['H01', '2027-specific event']], id);
  await assert.rejects(f.service.configureTechEvents(f.staff, 2027, { version: before.version, spreadsheetId: id }), { status: 403 });
  await f.service.configureTechEvents(f.hola, 2027, { version: before.version, spreadsheetId: id });
  await assert.rejects(f.service.configureTechEvents(f.hola, 2027, { version: before.version, spreadsheetId: '' }), { status: 409 });
  current = await f.service.builderSnapshot(f.hola, 2027);
  assert.equal(current.techEvents.events[0].title, '2027-specific event');
  assert.match(current.techEvents.url, /synthetic_sheet_2027/);
  assert.match((await f.service.snapshot(f.hola, 2026)).techEventSource.url, new RegExp(SUMMARY_2026));
  const otherYear = { ...builderValues([]), topHighlights: [{
    id: SUMMARY_2026 + '/H01', title: 'Other year', include: true, headline: 'Not permitted', details: '', response: ''
  }] };
  await assert.rejects(f.service.builderPreview(f.hola, 2027, { version: current.row.version, builder: otherYear }), { status: 409 });
  const after = (await f.service.snapshot(f.hola, 2027)).settings;
  assert.equal(after.deadline, before.deadline);
  assert.equal(after.tested, before.tested);
  await f.service.configureTechEvents(f.hola, 2027, { version: after.version, spreadsheetId: '' });
  assert.equal((await f.service.builderSnapshot(f.hola, 2027)).techEvents.warning, 'No Tech Event Summary configured for 2027');
  assert.equal(f.writes.length, 0, 'source configuration and previews never write article files');
});

test('2026 builder preserves the annual Pounamu article independently of newer working drafts', async () => {
  const f = await fixture();
  const original = seeds(2026).find(row => row.discipline === 'overall');
  f.add(POUNAMU_2026, { id: original.editorEntryId, name: 'Historical article', mimeType: DOCX,
    buffer: await articleDocument('Historical article', 'Original content') });
  const current = await f.service.builderSnapshot(f.hola, 2026);
  assert.equal(current.workingYearId, WORKING_2026);
  const row = await f.service.saveBuilder(f.hola, 2026, { version: current.row.version,
    builder: builderValues([]), title: '2026 Overall Technology', text: 'HOLA-edited prose.' });
  assert.equal(row.id, original.id);
  assert.equal(row.archiveOriginal.editorEntryId, original.editorEntryId);
  assert.equal(row.editorEntryId, original.editorEntryId);
  assert.equal(row.editorPresence.sent, true);
  assert.equal(f.writes[0].id, undefined, 'no original 2026 article is overwritten');
  assert.equal(f.writes[0].parent, WORKING_2026, 'the inherited editor shortcut is never used as the draft destination');
  assert.equal(row.workingFolderId, WORKING_2026);
  const submitted = await f.service.submit(f.hola, row.id, row.version);
  assert.equal(submitted.state, 'submitted');
  assert.equal(submitted.editorPresence.sent, true);
  const stored = f.db.rows.get(row.id);
  delete stored.data.editorEntryId;
  stored.data.editorPresence = { sent: false };
  stored.data.editorCheck = null;
  let audit = await f.service.refresh(f.hola, 2026);
  let checked = audit.rows.find(item => item.id === row.id);
  assert.equal(checked.editorPresence.sent, true, 'archiveOriginal recovers handoffs cleared by earlier builder saves');
  assert.equal(checked.editorPresence.articleId, original.editorEntryId);
  assert.equal(checked.editorEntryId, original.editorEntryId);
  f.add(POUNAMU_2026, { id: 'new_builder_shortcut', name: 'Overall Technology', mimeType: SHORTCUT,
    shortcutDetails: { targetId: row.articleId, targetMimeType: DOCX } });
  audit = await f.service.refresh(f.hola, 2026);
  assert.equal(audit.rows.find(item => item.id === row.id).editorPresence.sent, true);
  assert.equal(f.writes.length, 1);
  const earlierFile = structuredClone(f.files.get(row.articleId));
  const latest = await f.service.saveBuilder(f.hola, 2026, {
    version: audit.rows.find(item => item.id === row.id).version,
    builder: builderValues([]), title: row.title, text: 'The next visible draft.'
  });
  assert.notEqual(latest.articleId, row.articleId);
  assert.equal(latest.archiveOriginal.editorEntryId, original.editorEntryId);
  assert.equal(latest.editorPresence.sent, true);
  assert.deepEqual(latest.editorCheck, audit.rows.find(item => item.id === row.id).editorCheck);
  assert.deepEqual(structuredClone(f.files.get(row.articleId)), earlierFile);
  audit = await f.service.refresh(f.hola, 2026);
  checked = audit.rows.find(item => item.id === row.id);
  assert.equal(checked.editorPresence.sent, true, 'an annual article still present confirms the year, not the latest working file');
  assert.equal(checked.nextAction, 'Review image correspondence and captions', 'annual file presence leaves photo checks independent, not a submit-for-review instruction');
  assert.equal(f.writes[1].name, row.title + ' - Draft ' + latest.version + '.docx');
  assert.equal(f.writes[1].id, undefined);
});

test('annual handoffs find earlier builder files, stay year-scoped and are cleared when those articles leave Pounamu', async () => {
  const f = await fixture();
  await f.settings(2027);
  const current = await f.service.builderSnapshot(f.hola, 2027);
  let row = await f.service.saveBuilder(f.hola, 2027, { version: current.row.version,
    builder: builderValues([]), title: '2027 Technology', text: 'First annual article.' });
  const firstId = row.articleId;
  f.add('editor_year_2027', { id: 'annual_article_shortcut', mimeType: SHORTCUT,
    shortcutDetails: { targetId: firstId, targetMimeType: DOCX } });
  row = await f.service.saveBuilder(f.hola, 2027, { version: row.version,
    builder: builderValues([]), title: row.title, text: 'A newer working draft.' });
  assert.deepEqual(row.previousArticleIds, [firstId]);
  let audit = await f.service.refresh(f.hola, 2027);
  row = audit.rows.find(item => item.id === row.id);
  assert.equal(row.editorPresence.sent, true, 'a first refresh recognises an earlier saved file, even after a newer draft was saved');
  assert.equal(row.editorEntryId, 'annual_article_shortcut');
  assert.equal(row.review, 'pending', 'file presence never approves an article');
  const editorCheck = structuredClone(row.editorCheck);
  row = await f.service.saveBuilder(f.hola, 2027, { version: row.version,
    builder: builderValues([]), title: row.title, text: 'Another working version.' });
  assert.equal(row.editorPresence.sent, true);
  assert.deepEqual(row.editorCheck, editorCheck);
  f.folders.set('editor_year_2027', []);
  f.add(POUNAMU_2026, { id: 'annual_article_shortcut', mimeType: SHORTCUT,
    shortcutDetails: { targetId: firstId, targetMimeType: DOCX } });
  f.add('editor_year_2027', { id: 'similar_name', name: '2027 Technology', mimeType: DOCX,
    buffer: await articleDocument('2027 Technology', 'An unrelated document.') });
  audit = await f.service.refresh(f.hola, 2027);
  row = audit.rows.find(item => item.id === row.id);
  assert.equal(row.editorPresence.sent, false, 'a file in another year or a similar name is not a verified annual handoff');
  assert.equal(row.editorCheck, null);
  const realList = f.drive.list;
  f.drive.list = async (token, folder) => {
    if (folder === 'editor_year_2027') throw new Error('Pounamu folder unavailable');
    return realList(token, folder);
  };
  audit = await f.service.refresh(f.hola, 2027);
  row = audit.rows.find(item => item.id === row.id);
  assert.equal(row.editorPresence.sent, null);
  assert.match(row.editorPresence.error, /Pounamu folder unavailable/);
  assert.equal(f.writes.length, 3, 'refresh never writes into Pounamu');
});

test('2027 builder reopens the latest numbered draft, preserves earlier Drive edits and previews rebuilds without saving', async () => {
  const f = await fixture();
  f.profiles.push(profile('arrival', 'Synthetic Teacher', 'technology-start', 2027, 2));
  f.profiles.push(profile('departure', 'Synthetic Leaving Teacher', 'technology-end', 2027, 4));
  let current = await f.service.builderSnapshot(f.hola, 2027);
  const builder = builderValues(current.suggestions.map(entry => entry.id));
  builder.wording = { [current.suggestions[0].id]: 'A publication-specific welcome.' };
  let row = await f.service.saveBuilder(f.hola, 2027, {
    version: current.row.version, builder, title: '2027 Technology', text: 'My carefully edited prose.'
  });
  const firstId = row.id, fileId = row.articleId;
  const earlierFile = f.files.get(fileId);
  earlierFile.version = '99';
  earlierFile.buffer = await articleDocument('An earlier Drive edit', 'Do not overwrite this file.');
  const earlierContents = Buffer.from(earlierFile.buffer);
  assert.equal(earlierFile.name, row.title + ' - Draft ' + row.version + '.docx');
  assert.equal(f.writes[0].parent, 'working_year_2027', 'Overall drafts are saved directly in the selected year folder');
  f.profiles[0].data.events[0].term = 3;
  current = await f.service.builderSnapshot(f.hola, 2027);
  assert.equal(current.row.id, firstId);
  assert.equal(current.row.text, 'My carefully edited prose.');
  assert.equal(current.suggestions[0].term, 3);
  const preview = await f.service.builderPreview(f.hola, 2027, { version: row.version, builder });
  assert.match(preview.text, /joined Technology in Term 3/);
  assert.match(preview.text, /A publication-specific welcome/);
  assert.equal(f.profiles[0].data.events[0].publicationText, '', 'publication wording does not duplicate or change profile facts');
  assert.match(preview.text, /Synthetic Leaving Teacher left the Technology team in Term 4/);
  assert.equal((await f.service.builderSnapshot(f.hola, 2027)).row.text, 'My carefully edited prose.');
  row = await f.service.saveBuilder(f.hola, 2027, { version: row.version, builder, title: row.title, text: preview.text + '\nHOLA final edits.' });
  assert.equal(row.id, firstId);
  assert.notEqual(row.articleId, fileId);
  assert.equal(f.files.get(fileId).version, '99');
  assert.deepEqual(f.files.get(fileId).buffer, earlierContents, 'saving the visible draft never overwrites an earlier Drive edit');
  assert.equal(f.writes[1].id, undefined);
  assert.equal(f.writes[1].expectedVersion, undefined);
  assert.equal(f.files.get(row.articleId).name, row.title + ' - Draft ' + row.version + '.docx');
  const savedXml = await (await JSZip.loadAsync(f.files.get(row.articleId).buffer)).file('word/document.xml').async('string');
  assert.match(savedXml, /HOLA final edits\./);
  assert.equal(f.writes[1].parent, f.writes[0].parent);
  const reopened = await f.service.builderSnapshot(f.hola, 2027);
  assert.equal(reopened.row.articleId, row.articleId);
  assert.deepEqual(reopened.row.builder, row.builder);
  assert.match(reopened.row.text, /HOLA final edits/);
  await assert.rejects(f.service.saveBuilder(f.hola, 2027, { version: 0, builder, title: row.title, text: 'Stale edits' }), { status: 409 });
  f.profiles[0].data.events[0].confirmed = false;
  await assert.rejects(f.service.builderPreview(f.hola, 2027, { version: row.version, builder }), { status: 409 });
  await assert.rejects(f.service.builderSnapshot(f.staff, 2027), { status: 403 });
});

test('builder exposes selected-year timetable evidence separately from confirmed publishable history', async () => {
  const f = await fixture(), person = profile('unconfirmed', 'Synthetic Teacher', 'technology-start', 2027, 2, { confirmed: false });
  person.data.timetableEvidence = { 2026: { firstTerm: 3, terms: [3, 4], coveredTerms: [1, 2, 3, 4], complete: true, warnings: [] } };
  f.profiles.push(person);
  const prior = await f.service.builderSnapshot(f.hola, 2026);
  assert.equal(prior.staffingEvidence[0].firstTerm, 3);
  assert.deepEqual(prior.suggestions, [], 'observations alone cannot enter an article');
  const next = await f.service.builderSnapshot(f.hola, 2027);
  assert.deepEqual(next.staffingEvidence, [], 'do not reuse previous-year appearances');
  assert.deepEqual(next.suggestions, []);
  person.data.events[0] = { ...person.data.events[0], confirmed: true, year: 2025, term: 4 };
  assert.deepEqual((await f.service.builderSnapshot(f.hola, 2026)).staffingEvidence, [],
    'a known earlier Technology start is not a new unconfirmed arrival');
});

test('builder prefills exact selected-year teaching areas while preserving staff identity and HOLA-edited team wording', async () => {
  const f = await fixture();
  const teacher = { ...contributorTeacher, teachingAreas: ['Textiles'] };
  f.state.assignments[2026] = assignments(2026, [teacher, contributorCover]);
  f.state.assignments[2026].disciplines.dtech = [{ ...teacher, teachingAreas: ['Digital Technology'] }];
  f.profiles.push(profile(teacher.id, teacher.name, 'technology-start', 2026, 3));
  let current = await f.service.builderSnapshot(f.hola, 2026);
  assert.equal(current.people.find(person => person.id === teacher.id).role, 'Digital Technology, Textiles');
  assert.deepEqual(current.currentTeam.map(person => person.id), ['staff-hola', 'staff-teacher']);
  assert.equal(current.currentTeam.find(person => person.id === teacher.id).role, 'Digital Technology, Textiles');
  assert.ok(current.people.some(person => person.id === contributorCover.id), 'historical teachers remain available for staffing review');
  assert.ok(!current.currentTeam.some(person => person.id === contributorCover.id), 'year-specific cover evidence does not establish current team membership');
  assert.equal(current.profileVersions[teacher.id], 1);
  const builder = builderValues([]);
  builder.team = [{ include: true, staffId: teacher.id, name: 'Edited public name', role: 'HOLA public role', order: 1 }];
  await f.service.saveBuilder(f.hola, 2026, { version: current.row.version, builder, title: 'Team draft', text: 'Edited prose' });
  teacher.teachingAreas = ['Food / Hospitality'];
  current = await f.service.builderSnapshot(f.hola, 2026);
  assert.equal(current.row.builder.team[0].staffId, teacher.id);
  assert.equal(current.row.builder.team[0].role, 'HOLA public role');
  assert.equal(current.row.text, 'Edited prose');
  assert.equal((await f.service.builderSnapshot(f.hola, 2027)).people.find(person => person.id === teacher.id).role, '',
    '2027 never inherits 2026 teaching areas');
  assert.equal((await f.service.builderSnapshot(f.hola, 2027)).currentTeam.find(person => person.id === teacher.id).role, '');
  f.state.assignments[2027] = assignments(2027, [{ ...teacher, teachingAreas: ['Food / Hospitality'] }]);
  assert.equal((await f.service.builderSnapshot(f.hola, 2027)).currentTeam.find(person => person.id === teacher.id).role, 'Food / Hospitality');
  f.hola.team.unmatched = true;
  assert.match((await f.service.builderSnapshot(f.hola, 2026)).currentTeamWarning, /memberships could not be verified/);
});

test('2026 audit seeds all five verified handoffs, independent pending reviews, DTECH missing photos and six Hard Materials JPGs', async () => {
  const f = await fixture();
  let audit = await f.service.snapshot(f.hola, 2026);
  assert.equal(audit.rows.length, 5);
  assert.equal(audit.rows.filter(row => row.editorPresence.sent).length, 5);
  assert.ok(audit.rows.every(row => row.review === 'pending'));
  assert.equal(audit.deadline, '2026-12-03T03:00:00.000Z');
  assert.equal(new Intl.DateTimeFormat('en-NZ', { timeZone: 'Pacific/Auckland', hour: 'numeric', minute: 'numeric', hour12: false }).format(new Date(audit.deadline)), '16:00');
  assert.equal(audit.rows.find(row => row.discipline === 'dtech').editorCheck.status, 'Missing image files');
  assert.equal(audit.rows.find(row => row.discipline === 'hard').editorCheck.separate.length, 6);
  for (const row of audit.rows) {
    const buffer = await imageArticle(f.photo);
    const target = { id: 'target_article_' + row.discipline, name: row.title, mimeType: DOCX, buffer };
    f.files.set(target.id, target);
    const article = row.discipline === 'hard' ? { id: row.editorEntryId, mimeType: SHORTCUT, shortcutDetails: { targetId: target.id } }
      : { ...target, id: row.editorEntryId };
    const parent = row.editorPresence.folderId;
    if (parent !== POUNAMU_2026 && !f.folders.get(POUNAMU_2026)?.some(file => file.id === parent)) f.add(POUNAMU_2026, { id: parent, mimeType: FOLDER });
    f.add(parent, article);
    if (row.articleId) f.add(row.workingFolderId, { ...target, id: row.articleId });
    if (row.discipline === 'hard') for (const image of row.editorCheck.separate) f.add(parent, { ...image, mimeType: 'image/jpeg', buffer: f.photo });
  }
  audit = await f.service.refresh(f.hola, 2026);
  assert.equal(audit.rows.filter(row => row.editorPresence.sent).length, 5);
  assert.equal(audit.rows.find(row => row.discipline === 'dtech').editorCheck.missing, 1);
  assert.equal(audit.rows.find(row => row.discipline === 'hard').editorCheck.separate.length, 6);
  assert.equal(f.writes.length, 0, 'refresh never modifies original working or Pounamu files');
});

test('assigned staff save text, add photos later and submit the same record; only actual Pounamu shortcut placement marks handoff', async () => {
  const f = await fixture();
  let row = await f.assign();
  assert.equal((await f.service.snapshot(f.staff, 2027)).rows.length, 1);
  row = await f.service.draft(f.staff, row.id, { version: row.version, title: 'Our technology story', text: 'Saved today.' });
  const id = row.id, articleId = row.articleId;
  assert.equal(row.state, 'draft');
  assert.equal(row.editorPresence, undefined);
  row = await f.service.image(f.staff, id, { version: String(row.version), caption: 'Making a prototype', names: '', cleared: 'unknown' },
    { mimetype: 'image/jpeg', originalname: 'prototype.jpg', buffer: f.photo });
  row = await f.service.imageDetails(f.staff, id, row.images[0].id, { version: row.version, caption: 'Finished prototype', names: 'With publication consent', cleared: 'yes' });
  row = await f.service.submit(f.staff, id, row.version);
  assert.equal(row.id, id);
  assert.equal(row.articleId, articleId);
  assert.equal(row.state, 'submitted');
  assert.equal(row.review, 'pending');
  const holaRow = (await f.service.snapshot(f.hola, 2027)).rows.find(row => row.id === id);
  assert.equal(holaRow.text, 'Saved today.');
  assert.equal(holaRow.images[0].caption, 'Finished prototype');
  row = await f.service.review(f.hola, id, { ...row, review: 'ready' });
  assert.equal(row.editorPresence, undefined, 'approval is not a handoff');
  await f.settings(2027);
  f.add('editor_year_2027', { id: 'editor_dtech_2027', mimeType: FOLDER });
  f.add('editor_dtech_2027', { id: 'editor_article_shortcut', mimeType: SHORTCUT, shortcutDetails: { targetId: articleId } });
  let audit = await f.service.refresh(f.hola, 2027);
  row = audit.rows.find(row => row.id === id);
  assert.equal(row.editorPresence.sent, true);
  assert.equal(row.review, 'ready');
  assert.equal(row.editorCheck.status, 'Missing image files', 'filing an article does not file its photos');
  assert.ok(f.writes.every(write => write.parent.startsWith('working_')));
  row = await f.service.review(f.hola, id, { ...row, review: 'changes', notes: 'Please expand the conclusion.' });
  row = await f.service.draft(f.staff, id, { version: row.version, title: row.title, text: 'Revised conclusion.' });
  assert.equal(row.id, id);
  assert.equal(row.articleId, articleId);
  assert.equal(row.images.length, 1);
  assert.equal((await f.service.submit(f.staff, id, row.version)).state, 'submitted');
  await assert.rejects(f.service.draft(f.staff, id, { version: 0, title: 'Stale', text: 'Old draft' }), { status: 409 });
  const outsider = { ...f.staff, team: { ...f.staff.team, myId: 'other-staff' } };
  await assert.rejects(f.service.get(outsider, id), { status: 404 });
  await assert.rejects(f.service.review(f.staff, id, { ...row, review: 'ready' }), { status: 403 });
});

test('image content, not matching counts, resolves missing photos; manual confirmations expire when the file changes', async () => {
  const f = await fixture();
  const embedded = await embeddedImages(await imageArticle(f.photo));
  assert.equal(embedded.length, 1, 'repeated uses of the same embedded photo count once');
  const unrelated = { id: 'unrelated_image', name: 'unrelated.jpg', ...await fingerprint(f.otherPhoto) };
  const wrong = compareImages(embedded, [unrelated]);
  assert.notEqual(wrong.status, 'Matched');
  const correct = { id: 'correct_image', name: 'correct.jpg', ...await fingerprint(f.photo) };
  assert.equal(compareImages(embedded, [unrelated, correct]).status, 'Matched');
  const reencoded = { id: 'png_copy_image', name: 'same-photo.png', ...await fingerprint(await sharp(f.photo).png().toBuffer()) };
  assert.equal(compareImages(embedded, [reencoded]).status, 'Matched', 'identical decoded pixels match across JPG/PNG encodings');
  const ambiguous = compareImages(embedded, [{ ...unrelated, perceptual: embedded[0].perceptual }]);
  assert.equal(ambiguous.status, 'Match needs review');
  assert.equal(ambiguous.missing, 1, 'a visually similar but unconfirmed file does not clear an unresolved embedded photo');
  const confirmed = { [embedded[0].sha]: { fileId: unrelated.id, sha: unrelated.sha } };
  assert.equal(compareImages(embedded, [unrelated], confirmed).status, 'Matched');
  assert.notEqual(compareImages(embedded, [{ ...unrelated, sha: 'changed-bytes', pixels: 'changed-pixels' }], confirmed).status, 'Matched');
  assert.equal(compareImages(embedded, [], { [embedded[0].sha]: { exempt: true } }).status, 'Matched');
  await assert.rejects(embeddedImages(await imageArticle(f.photo, { external: true })), /externally linked/);
  await assert.rejects(fingerprint(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), /genuine JPG, PNG or TIF/);
});

test('TIFF files are genuine separate images for Drive matching and working-folder uploads', async () => {
  const f = await fixture();
  const tiff = await sharp(f.photo).tiff({ compression: 'none' }).toBuffer();
  const article = { id: 'article_document_id', mimeType: DOCX, name: 'Article.docx', version: '1' };
  const photo = { id: 'separate_tiff_image', mimeType: 'image/tiff', name: 'Photo.tif', version: '1' };
  const articleBuffer = await imageArticle(f.photo);
  const drive = createPublicationDrive({ fetchImpl: async (input, options) => {
    assert.equal(options.method, undefined, 'document checks never write to Drive');
    const url = new URL(input);
    const id = url.pathname.split('/').pop();
    assert.ok([article.id, photo.id].includes(id));
    return url.searchParams.get('alt') === 'media' ? new Response(id === article.id ? articleBuffer : tiff)
      : Response.json(id === article.id ? article : photo);
  } });
  const check = await drive.check('synthetic-token', article, [article, photo], {}, true);
  assert.equal(check.status, 'Matched');
  assert.equal(check.separate[0].id, photo.id);
  assert.equal((await embeddedImages(await imageArticle(tiff))).length, 1);
  let row = await f.assign();
  row = await f.service.draft(f.staff, row.id, { version: row.version, title: 'TIFF contribution', text: 'Text only.' });
  row = await f.service.image(f.staff, row.id, { version: row.version, caption: '', names: '', cleared: 'unknown' },
    { mimetype: 'image/tiff', originalname: 'Photo.tif', buffer: tiff });
  assert.equal(f.files.get(row.images[0].id).mimeType, 'image/tiff');
});

test('email findings require embedded images and a verified empty image folder, including drafts and Pounamu copies', () => {
  const check = { articleId: 'checked_article', status: 'Missing image files', countVerified: true,
    checks: [{ sha: 'embedded-photo', status: 'Missing image files' }], separate: [] };
  const row = { id: 'current-record', discipline: 'text', title: 'Current draft', state: 'draft',
    workingFolderId: 'working_folder', editorPresence: { folderId: 'editor_folder' },
    workingCheck: check, editorCheck: { ...check, articleId: 'annual_article' } };
  assert.deepEqual(missingFindings([row]).map(item => item.location), ['working', 'editor']);
  row.editorCheck = null;
  row.workingCheck = { ...check, checks: [], missing: 1 };
  assert.equal(missingFindings([row]).length, 0, 'expected photos without embedded pictures do not trigger this email');
  row.workingCheck = { ...check, separate: [{ id: 'separate_photo' }] };
  assert.equal(missingFindings([row]).length, 0, 'an unconfirmed match remains in the audit, not an empty-folder email');
  row.workingCheck = { ...check, countVerified: false };
  assert.equal(missingFindings([row]).length, 0, 'an unverified folder cannot be reported empty');
  row.workingCheck = { ...check, status: 'Unable to check' };
  assert.equal(missingFindings([row]).length, 0);
});

test('HOLA email is previewed and test-gated, consolidates changed missing findings and suppresses unchanged scheduled alerts', async () => {
  const f = await fixture();
  let row = await f.assign();
  row = await f.service.draft(f.staff, row.id, { version: row.version, title: 'Email <story>', text: 'Draft text.' });
  const article = f.files.get(row.articleId);
  article.buffer = await imageArticle(f.photo);
  await f.settings(2027);
  await assert.rejects(f.settings(2027, true), /successfully send a test/);
  f.state.failMail = true;
  await assert.rejects(f.service.testEmail(f.hola, 2027), /not delivered/);
  await assert.rejects(f.settings(2027, true), /successfully send a test/);
  f.state.failMail = false;
  await f.service.testEmail(f.hola, 2027);
  await f.settings(2027, true);
  f.mails.length = 0;
  row = (await f.service.refresh(f.hola, 2027)).rows.find(item => item.id === row.id);
  assert.equal(row.state, 'draft');
  assert.equal(f.mails.length, 1, 'a current working draft is checked before submission');
  row = await f.service.submit(f.staff, row.id, row.version);
  assert.equal(row.workingCheck.missing, 1);
  assert.equal(f.mails.length, 1);
  assert.match(f.mails[0].text, /1 embedded image\(s\), but no separate JPG\/PNG\/TIF files/);
  assert.match(f.mails[0].text, /matching separate JPG\/PNG\/TIF files for the images in the article/);
  assert.match(f.mails[0].text, /Images may remain in the article/);
  assert.doesNotMatch(f.mails[0].text, /image-free/);
  assert.match(f.mails[0].html, /Email &lt;story&gt;/);
  assert.doesNotMatch(f.mails[0].html, /Email <story>/);
  await f.service.scheduled();
  assert.equal(f.mails.length, 1, 'unchanged findings do not send again');
  f.add(row.workingFolderId, { id: 'unrelated_jpeg_file', mimeType: 'image/jpeg', name: 'Unrelated.jpg', buffer: f.otherPhoto });
  let audit = await f.service.refresh(f.hola, 2027);
  row = audit.rows.find(item => item.id === row.id);
  assert.notEqual(row.workingCheck.status, 'Matched');
  assert.equal(missingFindings(audit.rows).length, 0, 'the folder is no longer empty; correspondence still needs audit review');
  assert.equal(f.mails.length, 1);
  f.add(row.workingFolderId, { id: 'correct_jpeg_file', mimeType: 'image/jpeg', name: 'Correct.jpg', buffer: f.photo });
  audit = await f.service.refresh(f.hola, 2027);
  row = audit.rows.find(item => item.id === row.id);
  assert.equal(row.workingCheck.status, 'Matched');
  assert.equal(missingFindings(audit.rows).length, 0);
  assert.equal(f.mails.length, 1);
  f.folders.set(row.workingFolderId, [article]);
  await f.service.refresh(f.hola, 2027);
  assert.equal(f.mails.length, 2, 'the absence returning after separate files existed is a changed finding');
  await f.service.scheduled();
  assert.equal(f.mails.length, 2, 'hourly checks do not produce hourly repeat emails');
  f.state.currentHola = false;
  await assert.rejects(f.service.scheduled(), /no longer verified/);
});

test('publication Drive lists every page directly and refuses Pounamu, shortcut escapes and moved-file writes', async () => {
  const calls = [];
  const parent = { id: 'working_folder_id', mimeType: FOLDER, parents: [ARCHIVE], capabilities: { canAddChildren: true } };
  const archive = { id: ARCHIVE, mimeType: FOLDER, capabilities: { canAddChildren: true } };
  const editor = { id: POUNAMU_2026, mimeType: FOLDER, capabilities: { canAddChildren: true } };
  const entries = new Map([[parent.id, parent], [ARCHIVE, archive], [POUNAMU_2026, editor],
    ['folder_shortcut', { id: 'folder_shortcut', mimeType: SHORTCUT, shortcutDetails: { targetId: parent.id } }],
    ['changed_article_id', { id: 'changed_article_id', mimeType: DOCX, version: '2', parents: [parent.id], capabilities: { canEdit: true } }],
    ['moved_article_id', { id: 'moved_article_id', mimeType: DOCX, parents: [POUNAMU_2026], capabilities: { canEdit: true } }]]);
  const drive = createPublicationDrive({ fetchImpl: async (input, options) => {
    const url = new URL(input); calls.push({ url, options });
    if (url.pathname === '/upload/drive/v3/files') {
      assert.equal(options.method, 'POST');
      assert.match(options.headers['Content-Type'], /^multipart\/related; boundary=publication_/);
      assert.ok(options.body.includes(Buffer.from('"parents":["working_folder_id"]')));
      assert.ok(options.body.includes(Buffer.from('"mimeType":"' + DOCX + '"')));
      return Response.json({ id: 'new_working_article', mimeType: DOCX, version: '1', parents: [parent.id] });
    }
    if (url.pathname === '/drive/v3/files') {
      assert.equal(url.searchParams.get('q'), `'${parent.id}' in parents and trashed=false`);
      return Response.json(url.searchParams.get('pageToken') ? { files: [{ id: 'second_image_file', parents: [parent.id] }] } :
        { nextPageToken: 'next-page', files: [{ id: 'first_image_file', parents: [parent.id] }] });
    }
    const file = entries.get(url.pathname.split('/').pop());
    assert.ok(file, 'only configured metadata is requested');
    return Response.json(file);
  } });
  assert.equal((await drive.list('token', parent.id)).length, 2);
  assert.equal(calls.filter(call => call.url.pathname === '/drive/v3/files').length, 2);
  await assert.rejects(drive.upload('token', POUNAMU_2026, 'Never.docx', DOCX, Buffer.from('not sent')), /only inside/);
  await assert.rejects(drive.upload('token', 'folder_shortcut', 'Never.docx', DOCX, Buffer.from('not sent')), /only inside/);
  await assert.rejects(drive.upload('token', parent.id, 'Moved.docx', DOCX, Buffer.from('not sent'), 'moved_article_id'), /no longer editable/);
  await assert.rejects(drive.upload('token', parent.id, 'Changed.docx', DOCX, Buffer.from('not sent'), 'changed_article_id', '1'), { status: 409 });
  await assert.rejects(drive.editorFolder('token', parent.id), /outside the Technology working archive/);
  assert.ok(calls.every(call => !call.options.method || call.options.method === 'GET'), 'all prohibited writes are blocked before upload');
  const uploaded = await drive.upload('token', parent.id, 'Working.docx', DOCX, await articleDocument('Working', 'An original draft.'));
  assert.equal(uploaded.id, 'new_working_article');
  assert.equal(uploaded.version, '1');
});

test('publication API rechecks HOLA/assigned identities, requires CSRF and rejects oversized uploads explicitly', async t => {
  const f = await fixture();
  let row = await f.assign(), identity = f.staff;
  const session = {};
  const app = express();
  app.use((req, _res, next) => { req.user = identity.user; req.session = session; next(); });
  app.use('/module', createModuleRouter({
    loadTeam: async () => structuredClone(identity.team), publications: f.service, publicationConnection: f.connection
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/module/api/publications/`;
  const snapshot = await (await fetch(base + '2027')).json();
  assert.equal(snapshot.rows.length, 1);
  assert.equal(snapshot.settings, undefined);
  assert.equal((await fetch(base + '2027/stories', { method: 'POST' })).status, 403);
  assert.equal((await fetch(base + '2027/refresh', { method: 'POST', headers: { 'x-publication-csrf': snapshot.csrf } })).status, 403);
  identity = { ...f.staff, team: { ...f.staff.team, myId: null, people: [], unmatched: true } };
  assert.equal((await (await fetch(base + '2027')).json()).rows.length, 0);
  assert.equal((await fetch(base + 'contributions/' + row.id)).status, 404);
  identity = f.staff;
  const form = new FormData();
  form.set('version', String(row.version)); form.set('cleared', 'unknown');
  form.set('image', new Blob([Buffer.alloc(8 * 1024 * 1024 + 1)], { type: 'image/jpeg' }), 'too-large.jpg');
  const response = await fetch(base + 'contributions/' + row.id + '/images', {
    method: 'POST', headers: { 'x-publication-csrf': snapshot.csrf }, body: form
  });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /under 8 MB/);
});

test('article builder pages and APIs recheck Technology leadership, reject missing CSRF and preserve preview-only semantics', async t => {
  const f = await fixture(), session = {};
  let comparisons = 0;
  f.staffingHistory.compare = async (req, year) => {
    assert.equal(req.canViewStaffOverview, true);
    assert.equal(year, 2026);
    comparisons++;
    return { year, coveredTerms: [1, 2, 3, 4], warnings: [], changedProfiles: 2 };
  };
  let arrivalSaves = 0;
  f.staffingHistory.confirmChange = async (req, id, input) => {
    assert.equal(req.canViewStaffOverview, true);
    assert.equal(id, 'staff-teacher');
    assert.equal(input.role, 'Textiles');
    arrivalSaves++;
    return profile(id, 'Synthetic Teacher', input.type, input.year, input.term, { role: input.role, actingRole: input.actingRole });
  };
  let identity = f.staff;
  const app = express();
  app.use((req, _res, next) => { req.user = identity.user; req.session = session; next(); });
  app.use('/module', createModuleRouter({
    loadTeam: async () => structuredClone(identity.team), publications: f.service,
    loadLeadershipDepartments: async () => [], publicationConnection: f.connection, staffingHistory: f.staffingHistory
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/module/`;
  assert.equal((await fetch(base + 'technology-publications/my-dept-work')).status, 403);
  assert.equal((await fetch(base + 'api/publications/2027/builder')).status, 403);
  identity = { ...f.hola, team: { ...f.hola.team, access: { all: true, departments: ['Technology'] } } };
  assert.equal((await fetch(base + 'api/publications/2027/builder')).status, 403, 'broad administrator grants do not establish leadership');
  identity = f.hola;
  const builderPage = await fetch(base + 'technology-publications/my-dept-work');
  assert.equal(builderPage.status, 200);
  const html = await builderPage.text();
  const hero = html.indexOf('<section class="la-team-hero">');
  const heroEnd = html.indexOf('</section>', hero);
  const tabs = html.indexOf('<nav class="la-budget-tabs" aria-label="School magazine views">');
  assert.ok(hero >= 0 && heroEnd > hero && tabs > heroEnd && tabs < html.indexOf('id="la-article-builder"'));
  assert.match(html, /id="pub-audit-tab" href="\/module\/technology-publications\?tab=audit"/);
  assert.match(html, /id="pub-sources-tab" href="\/module\/technology-publications\?tab=sources"/);
  assert.match(html, /id="pub-dept-work"[^>]+class="is-active" aria-current="page"/);
  assert.match(html, /role="tablist" aria-label="Overall Technology article sections"/);
  assert.match(html, /id="work-tab-team"[^>]+aria-controls="work-panel-team"/);
  assert.match(html, /id="work-panel-team"[^>]+role="tabpanel"[^>]+hidden/);
  assert.ok(html.indexOf('id="work-team"') > html.indexOf('id="work-panel-team"') &&
    html.indexOf('id="work-departures"') < html.indexOf('id="work-panel-ahead"'));
  assert.ok(html.indexOf('id="work-text"') > html.indexOf('id="work-panel-ahead"'));
  assert.ok(html.indexOf('id="work-current-staff"') < html.indexOf('id="work-person"') &&
    html.indexOf('id="work-team"') < html.indexOf('id="work-changes-heading"'));
  assert.match(html, /<pre id="work-preview"[^>]+aria-labelledby="work-preview-label"[^>]+tabindex="0"><\/pre>/);
  assert.doesNotMatch(html, /<textarea id="work-preview"/);
  assert.doesNotMatch(html, /id="work-submit"|Submit saved draft for HOLA review/);
  assert.match(html, /id="work-build">Build article<\/button>\s*<button type="submit">Save draft<\/button><\/div>\s*<p id="work-save-status" role="status" aria-live="polite"><\/p>/);
  assert.ok(html.indexOf('id="work-top-events"') < html.indexOf('id="work-highlight-include"'));
  const current = await (await fetch(base + 'api/publications/2027/builder')).json();
  const comparisonUrl = base + 'api/publications/staffing/compare';
  const comparisonBody = JSON.stringify({ year: 2026 });
  assert.equal((await fetch(comparisonUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: comparisonBody })).status, 403);
  assert.equal(comparisons, 0);
  const comparison = await fetch(comparisonUrl, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-publication-csrf': current.csrf }, body: comparisonBody });
  assert.equal(comparison.status, 200);
  assert.equal((await comparison.json()).changedProfiles, 2);
  assert.equal(comparisons, 1);
  const arrivalUrl = base + 'api/publications/staffing/profiles/staff-teacher/arrival';
  const arrivalBody = JSON.stringify({ version: 0, year: 2027, term: 2, type: 'technology-start', role: 'Textiles' });
  assert.equal((await fetch(arrivalUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: arrivalBody })).status, 403);
  assert.equal(arrivalSaves, 0);
  const arrival = await fetch(arrivalUrl, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-publication-csrf': current.csrf }, body: arrivalBody });
  assert.equal(arrival.status, 200);
  const saved = await arrival.json();
  assert.equal(saved.suggestions[0].role, 'Textiles');
  assert.equal(saved.suggestions[0].term, 2);
  assert.equal(saved.version, 1);
  assert.equal(arrivalSaves, 1);
  assert.doesNotMatch(JSON.stringify(saved), /PRIVATE CONTEXT/);
  const leave = await fetch(base + 'api/publications/staffing/profiles/staff-teacher/change', { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-publication-csrf': current.csrf },
    body: JSON.stringify({ version: 0, year: 2027, term: 3, type: 'leave', role: 'Textiles' }) });
  assert.equal(leave.status, 200);
  assert.equal((await leave.json()).suggestions[0].type, 'leave');
  const reduction = await fetch(base + 'api/publications/staffing/profiles/staff-teacher/change', { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-publication-csrf': current.csrf },
    body: JSON.stringify({ version: 0, year: 2027, term: 2, type: 'reduced-allocation', role: 'Textiles', actingRole: 'Deputy Principal' }) });
  assert.equal(reduction.status, 200);
  assert.equal((await reduction.json()).suggestions[0].actingRole, 'Deputy Principal');
  const body = JSON.stringify({ version: current.row.version, builder: builderValues([]) });
  const url = base + 'api/publications/2027/builder/preview';
  assert.equal((await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })).status, 403);
  const preview = await fetch(url, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-publication-csrf': current.csrf }, body });
  assert.equal(preview.status, 200);
  assert.match((await preview.json()).text, /A department highlight/);
  assert.equal((await (await fetch(base + 'api/publications/2027/builder')).json()).row.text, '');
  const sourceUrl = base + 'api/publications/2027/tech-event-source';
  const yearSettings = (await (await fetch(base + 'api/publications/2027')).json()).settings;
  const sourceBody = JSON.stringify({ version: yearSettings.version, spreadsheetId: '' });
  assert.equal((await fetch(sourceUrl, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: sourceBody })).status, 403);
  assert.equal((await fetch(sourceUrl, { method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'x-publication-csrf': current.csrf }, body: sourceBody })).status, 200);
  identity = f.staff;
  assert.equal((await fetch(sourceUrl, { method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'x-publication-csrf': current.csrf }, body: sourceBody })).status, 403);
});

test('publication Drive supports verified year-folder drafts and protected in-place updates', async () => {
  const recordId = '11111111-1111-4111-8111-111111111111';
  const nodes = new Map([
    [ARCHIVE, { id: ARCHIVE, mimeType: FOLDER, capabilities: { canAddChildren: false } }],
    [WORKING_2026, { id: WORKING_2026, name: '2026', mimeType: FOLDER, parents: [ARCHIVE], capabilities: { canAddChildren: true } }],
    ['working_year_2027', { id: 'working_year_2027', name: '2027', mimeType: FOLDER, parents: [ARCHIVE], capabilities: { canAddChildren: true } }]
  ]);
  const writes = [];
  let expectedParent, expectedFile;
  const drive = createPublicationDrive({ fetchImpl: async (input, options) => {
    const url = new URL(input);
    if (url.pathname.startsWith('/upload/drive/v3/files')) {
      writes.push(options.method);
      if (options.method === 'POST') {
        assert.ok(options.body.includes(Buffer.from('"parents":["' + expectedParent + '"]')));
        nodes.set(expectedFile, { id: expectedFile, mimeType: DOCX, parents: [expectedParent], version: '1', capabilities: { canEdit: true } });
      } else {
        assert.equal(options.method, 'PATCH');
        assert.equal(url.pathname.split('/').pop(), expectedFile);
        nodes.get(expectedFile).version = '2';
      }
      return Response.json(nodes.get(expectedFile));
    }
    assert.ok(!options.method || options.method === 'GET', 'no discipline or record subfolders are created');
    if (url.pathname === '/drive/v3/files') {
      const parent = /^'([^']+)'/.exec(url.searchParams.get('q'))[1];
      return Response.json({ files: [...nodes.values()].filter(node => node.parents?.includes(parent)) });
    }
    const node = nodes.get(url.pathname.split('/').pop());
    assert.ok(node, 'only the real working archive and year folder are visited');
    return Response.json(node);
  } });
  for (const year of [2026, 2027]) {
    expectedParent = year === 2026 ? WORKING_2026 : 'working_year_2027';
    expectedFile = 'overall_article_' + year;
    assert.deepEqual(await drive.workingFolder('token', year, 'overall', recordId), { id: expectedParent, yearId: expectedParent });
    const saved = await drive.upload('token', expectedParent, 'Overall Technology.docx', DOCX, await articleDocument('Overall Technology', 'Edited prose.'));
    const updated = await drive.upload('token', expectedParent, 'Overall Technology.docx', DOCX, await articleDocument('Overall Technology', 'Revised prose.'), saved.id, saved.version);
    assert.equal(updated.id, saved.id);
    assert.equal(updated.version, '2');
  }
  nodes.get(WORKING_2026).capabilities.canAddChildren = false;
  await assert.rejects(drive.workingFolder('token', 2026, 'overall', recordId), { status: 403 });
  assert.deepEqual(writes, ['POST', 'PATCH', 'POST', 'PATCH']);
});

test('staff reuse existing year and discipline folders without needing to create folders at the archive root', async () => {
  const recordId = '11111111-1111-4111-8111-111111111111';
  const nodes = [
    { id: ARCHIVE, name: 'School Magazine Articles', mimeType: FOLDER, capabilities: { canAddChildren: false } },
    { id: 'existing_year_folder', name: '2027', mimeType: FOLDER, parents: [ARCHIVE], capabilities: { canAddChildren: false } },
    { id: 'existing_dtech_folder', name: 'DTECH & COMP', mimeType: FOLDER, parents: ['existing_year_folder'], capabilities: { canAddChildren: true } },
    { id: 'existing_contribution', name: recordId, mimeType: FOLDER, parents: ['existing_dtech_folder'], capabilities: { canAddChildren: true } }
  ];
  const drive = createPublicationDrive({ fetchImpl: async (input, options) => {
    assert.ok(!options.method || options.method === 'GET', 'reusing existing folders never creates or changes permissions');
    const url = new URL(input);
    if (url.pathname === '/drive/v3/files') {
      const parent = /^'([^']+)'/.exec(url.searchParams.get('q'))[1];
      return Response.json({ files: nodes.filter(node => node.parents?.includes(parent)) });
    }
    return Response.json(nodes.find(node => node.id === url.pathname.split('/').pop()));
  } });
  assert.deepEqual(await drive.workingFolder('token', 2027, 'dtech', recordId), {
    id: 'existing_contribution', yearId: 'existing_year_folder', disciplineId: 'existing_dtech_folder'
  });
});
