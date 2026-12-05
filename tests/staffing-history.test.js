const test = require('node:test');
const assert = require('node:assert/strict');
const { createStaffingHistory, syncStaffingHistory, timetableEvidence } = require('../src/legacy/kamar-uploader/staffingHistory');

function fixture() {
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
  const service = createStaffingHistory({ pool });
  const hola = { canViewStaffOverview: true, user: { id: 'hola' },
    team: { myId: '2', people: [{ id: '2', departments: ['Technology'] }] } };
  const staffUser = { ...hola, canViewStaffOverview: false, team: { myId: '1', people: [] } };
  return { rows, state, staff, service, hola, staffUser,
    timetable(term, entries) {
      timetables = Object.entries(entries).map(([teacher, cell]) => ({
        teacher, data: { Mon_P1: cell }, year: 2026, term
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
      f.timetable(2, { AA: '10DTECH-R1', BB: '10DTECH-R2', CC: '11COMP-R3' });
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
