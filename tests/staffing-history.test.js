const test = require('node:test');
const assert = require('node:assert/strict');
const { createStaffingHistory, syncStaffingHistory, timetableEvidence } = require('../src/legacy/kamar-uploader/staffingHistory');

function fixture(teachingAssignments) {
  const rows = new Map(), state = { data: {} }, staff = [
    { id: '1', name: 'Existing WHS Teacher', code: 'AA', status: 'Current' },
    { id: '2', name: 'Baseline Technology Teacher', code: 'BB', status: 'Current' }
  ];
  let timetables = [], snapshot;
  const copy = value => structuredClone(value);
  const query = async (sql, values = []) => {
    if (sql.startsWith('CREATE TABLE')) return { rows: [] };
    if (sql === 'BEGIN') { snapshot = { rows: copy(rows), state: copy(state.data) }; return { rows: [] }; }
    if (sql === 'COMMIT') { snapshot = null; return { rows: [] }; }
    if (sql === 'ROLLBACK') {
      rows.clear(); for (const [id, row] of snapshot.rows) rows.set(id, row);
      state.data = snapshot.state; return { rows: [] };
    }
    if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
    if (sql.startsWith('SELECT data FROM kamar_staff_history_state')) return { rows: [copy(state)] };
    if (sql.startsWith('SELECT staff_id::text')) return { rows: [...rows.values()].map(copy) };
    if (sql.startsWith('SELECT id::text')) return { rows: copy(staff) };
    if (sql.startsWith('SELECT teacher,data')) return { rows: copy(timetables.filter(row => row.year === values[0] && row.term === Number(values[1]))) };
    if (sql.startsWith('UPDATE kamar_staff_history_state')) { state.data = copy(values[0]); return { rows: [] }; }
    if (sql.startsWith('INSERT INTO kamar_staff_profiles')) {
      const [id, data, version] = values, row = rows.get(id);
      if (sql.includes('RETURNING version')) {
        if (row && row.version !== version) return { rows: [] };
        rows.set(id, { staff_id: id, data: copy(data), version: (row?.version || 0) + 1 });
        return { rows: [{ version: rows.get(id).version }] };
      }
      if (!row || JSON.stringify(row.data) !== JSON.stringify(data)) {
        rows.set(id, { staff_id: id, data: copy(data), version: (row?.version || 0) + 1 });
      }
      return { rows: [] };
    }
    if (sql.includes('FROM staff_upload s LEFT JOIN')) return { rows: staff.map(person => ({
      ...person, data: copy(rows.get(person.id)?.data || { events: [], alerts: {}, technologyEver: false }),
      version: rows.get(person.id)?.version || 0
    })) };
    assert.fail(sql);
  };
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const service = createStaffingHistory({ pool, teachingAssignments });
  const hola = { canViewStaffOverview: true, user: { id: 'hola' },
    team: { myId: '2', people: [{ id: '2', departments: ['Technology'] }] } };
  const staffUser = { ...hola, canViewStaffOverview: false, team: { myId: '1', people: [] } };
  return { rows, state, staff, service, hola, staffUser,
    timetable(term, entries, numbered = false) {
      timetables = Object.entries(entries).map(([teacher, cell]) => ({
        teacher, data: numbered ? { D1_P1: cell, D1_I: 'Interval', D1_L: 'Lunch' } : { Mon_P1: cell }, year: 2026, term
      }));
    },
    sync: (term, staffImport = true, fullTimetable = false) => syncStaffingHistory(pool,
      { year: 2026, term }, { staffImport, fullTimetable })
  };
}

for (const timetableFirst of [false, true]) {
  test(`Term 2 arrivals use persisted identities, distinguish WHS from Technology and survive repeats (timetable first: ${timetableFirst})`, async () => {
    const f = fixture();
    f.timetable(1, { AA: '10MATH-R1', BB: '10DTECH-R2' });
    await f.sync(1);
    assert.ok([...f.rows.values()].every(row => row.data.events.length === 0), 'baseline dates stay unknown');
    if (timetableFirst) {
      f.timetable(2, { AA: '10DTECH-R1', BB: '10DTECH-R2', CC: '11COMP-R3' }, true);
      await f.sync(2, false, true);
    }
    f.staff.push({ id: '3', name: 'New Staff Teacher', code: 'CC', status: 'Current' });
    await f.sync(2);
    if (!timetableFirst) {
      f.hola.team.people.push({ id: '3', departments: ['Technology'] });
      const person = (await f.service.list(f.hola)).find(row => row.id === '3');
      await f.service.save(f.hola, '3', { version: person.version, events: person.data.events, dismissAlerts: [] });
    }
    f.timetable(2, { AA: '10DTECH-R1', BB: '10DTECH-R2', CC: '11COMP-R3' });
    await f.sync(2, false, true);
    assert.deepEqual(f.rows.get('1').data.events.map(event => [event.type, event.year, event.term]),
      [['technology-start', 2026, 2]], 'an existing WHS teacher gets only a Technology start');
    assert.deepEqual(f.rows.get('3').data.events.map(event => [event.type, event.year, event.term]),
      [['school-start', 2026, 2], ['technology-start', 2026, 2]]);
    assert.deepEqual(f.rows.get('2').data.events, []);
    const saved = structuredClone(f.rows);
    await f.sync(2); await f.sync(2, false, true);
    assert.deepEqual(f.rows, saved, 'repeat files do not duplicate events, advance terms or rewrite unchanged profiles');
  });
}

test('saved term comparisons add reviewable profile evidence without replaying uploads or inventing staffing dates', async () => {
  const source = { year: 2026, coveredTerms: [1, 2, 3, 4], status: 'verified', warnings: [], disciplines: {
    dtech: [{ id: '1', terms: [3, 4] }, { id: '2', terms: [1, 2] }],
    text: [{ id: '1', terms: [4] }, { id: '3', terms: [4] }]
  } };
  const f = fixture(async year => {
    assert.equal(year, 2026);
    return structuredClone(source);
  });
  f.timetable(1, { AA: '10MATH-R1', BB: '10DTECH-R2' });
  await f.sync(1);
  f.staff.push({ id: '3', name: 'Historical Cover Teacher', code: 'CC', status: 'Not Current' });
  f.state.data.technologyPeriod = 2027 * 4 + 1;
  const uploadState = structuredClone(f.state.data);
  const result = await f.service.compare(f.hola, 2026);
  assert.equal(result.changedProfiles, 3);
  assert.deepEqual(f.rows.get('1').data.timetableEvidence[2026].terms, [3, 4], 'combine disciplines on the stable staff identity');
  assert.ok(f.rows.get('1').data.alerts['timetable-first-2026']);
  assert.equal(f.rows.get('2').data.alerts['timetable-first-2026'], undefined, 'baseline staff are not new starters');
  assert.ok(f.rows.get('2').data.alerts['timetable-gap-2026']);
  assert.deepEqual(f.state.data, uploadState, 'historical comparison never rewinds the latest upload state');
  assert.ok([...f.rows.values()].every(row => row.data.events.length === 0), 'appearance alone confirms no joining, leaving or cover date');
  assert.ok((await f.service.list(f.hola)).some(person => person.id === '3'), 'verified historical Technology teachers have Staff Profiles');
  for (const row of f.rows.values()) {
    row.data.timetableEvidence[2026] = Object.fromEntries(Object.entries(row.data.timetableEvidence[2026]).reverse());
  }
  const saved = structuredClone(f.rows);
  assert.equal((await f.service.compare(f.hola, 2026)).changedProfiles, 0);
  assert.deepEqual(f.rows, saved, 'repeat comparisons are stable even after JSONB reorders properties');

  const person = (await f.service.list(f.hola)).find(row => row.id === '1');
  await f.service.save(f.hola, '1', { version: person.version, dismissAlerts: ['timetable-first-2026'], events: [{
    id: '11111111-1111-4111-8111-111111111111', type: 'technology-start', year: 2025, term: 4,
    role: '', context: 'Earlier history confirmed by HOLA', publicationText: ''
  }] });
  await f.service.compare(f.hola, 2026);
  assert.equal(f.rows.get('1').data.alerts['timetable-first-2026'], undefined, 'acknowledged unchanged flags stay dismissed');
  source.disciplines.dtech[0].terms = [2, 3, 4];
  await f.service.compare(f.hola, 2026);
  assert.equal(f.rows.get('1').data.events[0].year, 2025, 'profile corrections remain authoritative');
  assert.equal(f.rows.get('1').data.alerts['timetable-first-2026'], undefined);
  await assert.rejects(f.service.compare(f.staffUser, 2026), { status: 403 });
  await assert.rejects(f.service.compare(f.hola, '2026'), { status: 400 });
});

test('incomplete or failed historical comparisons remain explicit and cannot record departures', async () => {
  let fail = false;
  const source = { coveredTerms: [3, 4], status: 'needs-confirmation',
    warnings: ['Missing Terms 1 and 2.'], disciplines: { text: [{ id: '2', terms: [3] }] } };
  const f = fixture(async () => {
    if (fail) throw new Error('Source unavailable');
    return source;
  });
  const result = await f.service.compare(f.hola, 2026);
  assert.deepEqual(result.warnings, source.warnings);
  assert.equal(f.rows.get('2').data.timetableEvidence[2026].complete, false);
  assert.equal(f.rows.get('2').data.alerts['timetable-gap-2026'], undefined);
  assert.deepEqual(f.rows.get('2').data.events, []);
  const saved = structuredClone(f.rows);
  fail = true;
  await assert.rejects(f.service.compare(f.hola, 2026), /Source unavailable/);
  assert.deepEqual(f.rows, saved);
});

test('HOLA confirms one arrival or cover entry per year, preserves profile context and avoids duplicate saves', async () => {
  const f = fixture();
  const input = { version: 0, type: 'technology-start', year: 2026, term: 3, role: 'Textiles' };
  let person = await f.service.confirmChange(f.hola, '2', input);
  const id = person.data.events[0].id;
  assert.deepEqual(person.data.events.map(event => [event.type, event.year, event.term, event.role, event.confirmed]),
    [['technology-start', 2026, 3, 'Textiles', true]]);
  const repeated = await f.service.confirmChange(f.hola, '2', { ...input, version: person.version });
  assert.equal(repeated.version, person.version);
  assert.equal(repeated.data.events.length, 1);
  person = await f.service.save(f.hola, '2', { version: person.version,
    events: person.data.events.map(event => ({ ...event, context: 'Private context', publicationText: 'Welcome wording' })), dismissAlerts: [] });
  person = await f.service.confirmChange(f.hola, '2', { ...input, version: person.version, type: 'cover', term: 4, role: 'Food / Hospitality' });
  assert.equal(person.data.events[0].id, id);
  assert.equal(person.data.events[0].context, 'Private context');
  assert.equal(person.data.events[0].publicationText, 'Welcome wording');
  assert.equal(person.data.events[0].source, 'HOLA corrected');
  assert.ok(person.data.events.every(event => !event.type.startsWith('school-')), 'department confirmation never changes school employment');
  await assert.rejects(f.service.confirmChange(f.hola, '2', input), { status: 409 });
  const saved = structuredClone(f.rows);
  await assert.rejects(f.service.confirmChange(f.staffUser, '2', input), { status: 403 });
  await assert.rejects(f.service.confirmChange(f.hola, '1', input), { status: 404 });
  await assert.rejects(f.service.confirmChange(f.hola, '2', { ...input, term: 0 }), { status: 400 });
  await assert.rejects(f.service.confirmChange(f.hola, '2', { ...input, role: '' }), { status: 400 });
  assert.deepEqual(f.rows, saved);
});

test('arrival confirmation resolves its first-observed flag but refuses ambiguous multiple cover records', async () => {
  const f = fixture(async () => ({ coveredTerms: [1, 2, 3, 4], status: 'verified', warnings: [],
    disciplines: { text: [{ id: '2', terms: [3, 4] }] } }));
  await f.service.compare(f.hola, 2026);
  let person = (await f.service.list(f.hola)).find(row => row.id === '2');
  person = await f.service.confirmChange(f.hola, '2', { version: person.version, year: 2026, term: 3, type: 'cover', role: 'Textiles' });
  assert.equal(person.data.alerts['timetable-first-2026'], undefined);
  assert.equal(person.data.events[0].source, 'HOLA confirmed');
  person = await f.service.save(f.hola, '2', { version: person.version, dismissAlerts: [],
    events: [...person.data.events, { ...person.data.events[0], id: '11111111-1111-4111-8111-111111111111', term: 4 }] });
  const saved = structuredClone(f.rows);
  await assert.rejects(f.service.confirmChange(f.hola, '2', { version: person.version, year: 2026, term: 3, type: 'cover', role: 'DTECH' }),
    error => error.status === 409 && /multiple/.test(error.message));
  assert.deepEqual(f.rows, saved);
});

test('confirmed leave and departure remain distinct from arrivals and each other, with repeat saves staying stable', async () => {
  const f = fixture();
  const input = { year: 2026, term: 1, type: 'technology-start', role: 'Textiles' };
  let person = await f.service.confirmChange(f.hola, '2', { ...input, version: 0 });
  const arrivalId = person.data.events[0].id;
  f.rows.get('2').data.alerts = { 'timetable-gap-2026': { year: 2026, term: 4, message: 'Missing teaching' },
    'missing-school': { year: 2026, term: 4, message: 'Confirm school employment' } };
  person = await f.service.confirmChange(f.hola, '2', { ...input, version: person.version, type: 'leave', term: 3 });
  assert.equal(person.data.events[0].id, arrivalId);
  assert.deepEqual(person.data.events.map(event => [event.type, event.term]), [['technology-start', 1], ['leave', 3]]);
  assert.equal(person.data.alerts['timetable-gap-2026'], undefined);
  assert.ok(person.data.alerts['missing-school'], 'leave never silently resolves school departure evidence');
  assert.ok(person.data.events.every(event => !event.type.startsWith('school-')));
  const repeated = await f.service.confirmChange(f.hola, '2', { ...input, version: person.version, type: 'leave', term: 3 });
  assert.equal(repeated.version, person.version);
  person = await f.service.confirmChange(f.hola, '2', { ...input, version: person.version, type: 'technology-end', term: 4 });
  assert.deepEqual(person.data.events.map(event => event.type), ['technology-start', 'leave', 'technology-end']);
  const departureId = person.data.events[2].id;
  person = await f.service.confirmChange(f.hola, '2', { ...input, version: person.version, type: 'school-end', term: 4 });
  assert.equal(person.data.events[2].id, departureId);
  assert.notEqual(person.data.events[3].id, departureId, 'leaving WHS never replaces leaving Technology');
  assert.deepEqual(person.data.events.map(event => event.type), ['technology-start', 'leave', 'technology-end', 'school-end']);
  assert.equal((await f.service.confirmChange(f.hola, '2', { ...input, version: person.version, type: 'school-end', term: 4 })).version, person.version);
});

test('reduced allocations require an acting role, preserve other history and review flags, and retain corrected periods', async () => {
  const f = fixture();
  let person = await f.service.confirmChange(f.hola, '2', { version: 0, year: 2027, term: 1, type: 'cover', role: 'Food / Hospitality' });
  person = await f.service.confirmChange(f.hola, '2', { version: person.version, year: 2027, term: 3, type: 'leave', role: 'Food / Hospitality' });
  f.rows.get('2').data.alerts['timetable-gap-2027'] = { year: 2027, term: 4, message: 'Review missing teaching' };
  const input = { version: person.version, year: 2027, term: 2, type: 'reduced-allocation', role: 'Food / Hospitality' };
  const before = structuredClone(f.rows);
  await assert.rejects(f.service.confirmChange(f.hola, '2', input), { status: 400 });
  await assert.rejects(f.service.confirmChange(f.hola, '2', { ...input, actingRole: 'Unknown role' }), { status: 400 });
  assert.deepEqual(f.rows, before);
  person = await f.service.confirmChange(f.hola, '2', { ...input, actingRole: 'Principal' });
  const id = person.data.events[2].id;
  assert.deepEqual(person.data.events.map(event => event.type), ['cover', 'leave', 'reduced-allocation']);
  assert.ok(person.data.alerts['timetable-gap-2027'], 'reduced time does not resolve missing-class evidence');
  assert.equal((await f.service.confirmChange(f.hola, '2', { ...input, version: person.version, actingRole: 'Principal' })).version, person.version);
  await assert.rejects(f.service.confirmChange(f.hola, '2', { ...input, actingRole: 'Principal' }), { status: 409 });
  person = await f.service.save(f.hola, '2', { version: person.version, dismissAlerts: [],
    events: person.data.events.map(event => event.id === id ? { ...event, endYear: 2027, endTerm: 4,
      context: 'Private staffing context', publicationText: 'Publication acknowledgement' } : event) });
  person = await f.service.confirmChange(f.hola, '2', { ...input, version: person.version, actingRole: 'Assistant Principal' });
  const entry = person.data.events[2];
  assert.equal(entry.id, id);
  assert.equal(entry.actingRole, 'Assistant Principal');
  assert.equal(entry.role, 'Food / Hospitality', 'acting role does not overwrite teaching area');
  assert.equal(entry.endTerm, 4);
  assert.equal(entry.context, 'Private staffing context');
  assert.equal(entry.publicationText, 'Publication acknowledgement');
  assert.equal(entry.source, 'HOLA corrected');
  assert.deepEqual(person.data.events.slice(0, 2), before.get('2').data.events);
});

test('leave confirmation does not resolve joining evidence or guess between multiple leave periods', async () => {
  const f = fixture(async () => ({ coveredTerms: [1, 2, 3, 4], status: 'verified', warnings: [],
    disciplines: { text: [{ id: '2', terms: [3, 4] }] } }));
  await f.service.compare(f.hola, 2026);
  let person = (await f.service.list(f.hola)).find(row => row.id === '2');
  person = await f.service.confirmChange(f.hola, '2', { version: person.version, year: 2026, term: 3, type: 'leave', role: 'Textiles' });
  assert.ok(person.data.alerts['timetable-first-2026'], 'leave does not confirm a joining date');
  person = await f.service.save(f.hola, '2', { version: person.version, dismissAlerts: [],
    events: [...person.data.events, { ...person.data.events[0], id: '11111111-1111-4111-8111-111111111111', term: 4 }] });
  const saved = structuredClone(f.rows);
  await assert.rejects(f.service.confirmChange(f.hola, '2', { version: person.version, year: 2026, term: 3, type: 'leave', role: 'Textiles' }),
    error => error.status === 409 && /multiple/.test(error.message));
  assert.deepEqual(f.rows, saved);
});

test('missing staff and Technology classes create review flags, never departure or leave facts', async () => {
  const f = fixture();
  f.timetable(1, { AA: '10MATH-R1', BB: '10DTECH-R2' });
  await f.sync(1);
  f.staff[0].status = 'Not Current';
  f.timetable(2, { BB: '10MATH-R2' });
  await f.sync(2);
  await f.sync(2, false, true);
  assert.ok(f.rows.get('1').data.alerts['missing-school']);
  assert.ok(f.rows.get('2').data.alerts['missing-technology']);
  assert.ok([...f.rows.values()].every(row => row.data.events.length === 0));
  assert.equal(timetableEvidence(f.staff[1], f.staff, [{ teacher: 'BB', data: { Mon_P1: '10DTECH-R2' } }]).value, true);
  assert.equal(timetableEvidence(f.staff[1], [...f.staff, { code: 'BB' }], []).value, null, 'ambiguous codes cannot confirm membership');
  const saved = structuredClone(f.rows);
  await f.sync(2);
  assert.deepEqual(f.rows, saved);
});

test('profile corrections persist, private context remains scoped and acknowledging a flag does not infer a departure', async () => {
  const f = fixture();
  f.timetable(1, { AA: '10MATH-R1', BB: '10DTECH-R2' });
  await f.sync(1);
  f.timetable(2, { AA: '10DTECH-R1', BB: '10DTECH-R2' });
  await f.sync(2);
  let person = (await f.service.list(f.hola)).find(row => row.id === '1');
  assert.ok(person);
  const updated = await f.service.save(f.hola, '1', { version: person.version,
    events: person.data.events.map(event => ({ ...event, year: 2025, term: 4, context: 'Private profile context' })),
    dismissAlerts: [] });
  assert.equal(updated.data.events[0].source, 'HOLA corrected');
  await f.sync(2);
  assert.equal(f.rows.get('1').data.events[0].year, 2025);
  assert.deepEqual((await f.service.list(f.staffUser)).map(row => row.id), ['1']);
  await assert.rejects(f.service.save(f.staffUser, '1', { version: updated.version }), { status: 403 });
  await assert.rejects(f.service.save(f.hola, '1', { version: person.version, events: [], dismissAlerts: [] }), { status: 409 });
  f.staff[0].status = 'Not Current';
  await f.sync(3);
  person = (await f.service.list(f.hola)).find(row => row.id === '1');
  assert.ok(person, 'historical Technology profiles remain available to the verified HOLA');
  const acknowledged = await f.service.save(f.hola, '1', {
    version: person.version, events: person.data.events, dismissAlerts: ['missing-school']
  });
  assert.deepEqual(acknowledged.data.alerts, {});
  assert.ok(acknowledged.data.events.every(event => event.type === 'technology-start'));
  f.staff.push({ id: '4', name: 'Unrelated Staff', code: 'DD', status: 'Current' });
  assert.ok(!(await f.service.list(f.hola)).some(row => row.id === '4'));
  await assert.rejects(f.service.save(f.hola, '4', { version: 0 }), { status: 404 });
});
