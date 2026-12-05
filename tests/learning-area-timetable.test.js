const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { loadLearningAreaTimetable, parseTimetable } = require('../src/learningAreaTimetable');
const { loadPublicationContributors, loadPublicationHola } = require('../src/learningAreaPublicationContributors');
const { createModuleIdentityRouter } = require('../src/moduleIdentity');

function publicationTimetables() {
  const people = [
    { id: '1', code: 'TXT', name: 'Synthetic Textiles Teacher' },
    { id: '2', code: 'COV', name: 'Synthetic Cover Teacher' },
    { id: '3', code: 'SNR', name: 'Synthetic Senior Teacher' }
  ];
  const datasets = {
    2026: [1, 2, 3, 4].map(term => ({ term, payload: {
      headers: ['Teacher', 'D1 P1', 'D1 P1', 'D1 I', 'D1 L'],
      rows: [[term === 4 ? 'COV' : 'TXT', '82A-MTEXT-TT', '', '', ''],
        ['SNR', '6-11DTECH-CW;6-11TEXT-CW;6-12DTECH-CW', '', '', '']]
    } })),
    2027: [{ term: 1, payload: { headers: ['Teacher', 'Mon P1', 'Mon P1'],
      rows: [['TXT', '9MATH', '82A-MTEXT-TT'], ['SNR', '6-11DTECH-CW', '']] } }]
  };
  const query = async (sql, params) => {
    assert.match(sql, /^SELECT /);
    if (sql.includes('FROM staff_upload')) {
      assert.doesNotMatch(sql, /status='Current'/, 'Former staff and verified cover remain eligible');
      return { rows: people };
    }
    if (sql.includes('FROM kamar_datasets')) return { rows: datasets[params[0]] || [] };
    if (sql.includes('FROM timetable_upload')) return { rows: [] };
    if (sql.includes('FROM kamar_record_versions')) return { rows: [] };
    throw new Error('Unexpected publication teaching query');
  };
  return { people, datasets, query };
}

test('Overall publication leadership uses reviewed available HOLA identities, preferring a unique acting leader and never guessing', async () => {
  const staff = [
    { id: '1', code: 'HOL', first_name: 'Leader', last_name: 'Example' },
    { id: '2', code: 'ACT', first_name: 'Acting', last_name: 'Example' }
  ];
  const role = { role: 'HOLA', department: 'Technology', source: 'reviewed', reviewedOn: '2026-01-01' };
  const departments = [
    { ...staff[0], department: 'Technology', leadership_roles: [{ ...role }] },
    { ...staff[1], department: 'Technology', leadership_roles: [] }
  ];
  const directoryQuery = async sql => {
    assert.match(sql, /WHERE status='Current'/);
    return { rows: staff };
  };
  const dbQuery = async sql => {
    assert.match(sql, /FROM public.department/);
    return { rows: departments };
  };
  const read = () => loadPublicationHola(directoryQuery, dbQuery);
  assert.deepEqual(await read(), { id: '1', name: 'Leader Example' });
  departments[0].leadership_roles[0].onLeave = true;
  assert.equal(await read(), null);
  departments[1].leadership_roles = [{ ...role, acting: true }];
  assert.deepEqual(await read(), { id: '2', name: 'Acting Example' });
  departments[0].leadership_roles[0].onLeave = false;
  assert.deepEqual(await read(), { id: '2', name: 'Acting Example' });
  departments[1].leadership_roles[0].acting = false;
  assert.equal(await read(), null);
  departments[0].leadership_roles = [];
  departments[1].leadership_roles[0].reviewedOn = '';
  assert.equal(await read(), null);
  departments[1].leadership_roles[0].reviewedOn = '2026-01-01';
  staff.push({ id: '3', code: 'ACT', first_name: 'Duplicate', last_name: 'Code' });
  assert.equal(await read(), null);
});

test('publication contributors use all selected-year terms, including cover and mixed senior Textiles teaching', async () => {
  const f = publicationTimetables();
  const archive = await loadPublicationContributors(2026, f.query);
  assert.equal(archive.status, 'verified');
  assert.deepEqual(archive.coveredTerms, [1, 2, 3, 4]);
  assert.deepEqual(archive.disciplines.text.map(person => person.id).sort(), ['1', '2', '3']);
  assert.deepEqual(archive.disciplines.text.find(person => person.id === '1').terms, [1, 2, 3]);
  assert.deepEqual(archive.disciplines.text.find(person => person.id === '2').terms, [4]);
  assert.deepEqual(archive.disciplines.text.find(person => person.id === '2').teachingAreas, ['Textiles']);
  assert.deepEqual(archive.disciplines.dtech.find(person => person.id === '3').teachingAreas, ['Digital Technology']);
  f.people.push({ id: '4', code: 'DVC', name: 'Synthetic DVC Teacher' });
  f.datasets[2026][0].payload.rows.push(['DVC', '11DVC', '', '', '']);
  assert.deepEqual((await loadPublicationContributors(2026, f.query)).disciplines.hard.find(person => person.id === '4').teachingAreas,
    ['Design & Visual Communication'], 'a DVC-only timetable does not suggest Wood/Furniture');
  const next = await loadPublicationContributors(2027, f.query);
  assert.deepEqual(next.disciplines.text.map(person => person.id), ['1']);
  assert.equal(next.status, 'needs-confirmation');
  assert.match(next.warnings.join(' '), /2027 Term\(s\) 2, 3, 4/);
  f.datasets[2027].push({ term: 2, payload: { headers: ['Teacher', 'Mon P1'],
    rows: [['COV', '82B-MTEXT-TT'], ['SNR', '6-11DTECH-CW']] } });
  assert.deepEqual((await loadPublicationContributors(2027, f.query)).disciplines.text.map(person => person.id).sort(), ['1', '2']);
});

test('ambiguous Staff Profiles and unreadable historical timetables require HOLA confirmation, never guessed contributors', async () => {
  const f = publicationTimetables();
  f.people.push({ id: '4', code: 'TXT', name: 'Ambiguous Profile' });
  f.datasets[2026][3].payload.rows[0].pop();
  const result = await loadPublicationContributors(2026, f.query);
  assert.equal(result.status, 'needs-confirmation');
  assert.deepEqual(result.disciplines.text.map(person => person.id), ['3']);
  assert.match(result.warnings.join(' '), /unambiguous Staff Profile/);
  assert.match(result.warnings.join(' '), /incomplete or unreadable/);
});

function fixture(year = 2026) {
  const staff = [
    { id: '1', code: 'LDR', first_name: 'Leader', last_name: 'Example', email_school: 'leader@example.test' },
    { id: '2', code: 'TST', first_name: 'Team', last_name: 'Example', email_school: 'team@example.test' },
    { id: '3', code: 'SCI', first_name: 'Science', last_name: 'Example', email_school: 'science@example.test' }
  ];
  const departments = [
    { code: 'LDR', first_name: 'Leader', last_name: 'Example', department: 'Technology',
      leadership_roles: [{ role: 'HOL', department: 'Technology', source: 'reviewed', reviewedOn: '2026-01-01' }] },
    { code: 'TST', first_name: 'Team', last_name: 'Example', department: 'Technology', leadership_roles: [] },
    { code: 'SCI', first_name: 'Science', last_name: 'Example', department: 'Science', leadership_roles: [] }
  ];
  const state = { staff, departments, timetableCalls: 0, rows: [{
    data: { Teacher: 'TST', Mon_P1: '11EX-A; Room 2', Tue_P1_2: '9EX', Fri_P2: '10EX' },
    upload_term: 'Term 4', upload_date: '2026-10-12'
  }] };
  const directoryQuery = async (sql, params) => {
    if (sql.includes('FROM timetable_upload')) {
      state.timetableCalls++;
      assert.deepEqual(params, [year, 'TST']);
      assert.match(sql, /status='Current'/);
      return { rows: state.rows };
    }
    if (sql.includes('SELECT id::text AS id FROM staff_upload')) {
      return { rows: state.staff.filter(person => person.code === params[0]).map(person => ({ id: person.id })) };
    }
    if (sql.includes('FROM staff_upload')) return { rows: state.staff };
    throw new Error('Unexpected directory query');
  };
  const dbQuery = async (sql, params) => {
    if (sql.includes('FROM public.department')) return { rows: state.departments };
    if (sql.includes('FROM users u')) return { rows: params[0] === 'leader@example.test'
      ? [{ id: 'leader', display_name: 'Leader Example', student_account: false }]
      : [{ id: 'team', display_name: 'Team Example', student_account: false }] };
    throw new Error('Unexpected Core query');
  };
  return { state, directoryQuery, dbQuery };
}

test('only an authorised profile can read a uniquely matched current staff timetable', async () => {
  const { state, directoryQuery, dbQuery } = fixture();
  const teacher = { id: 'team', email: 'team@example.test', display_name: 'Team Example', roles: ['Teacher'] };
  const load = (user, id) => loadLearningAreaTimetable(user, id, directoryQuery, dbQuery, 2026);
  const timetable = await load(teacher, '2');
  assert.deepEqual(timetable, { year: 2026, term: 'Term 4', uploadedOn: '2026-10-12', periods: [
    { label: 'Period 1', cells: ['11EX-A; Room 2', '', '', '', ''] },
    { label: 'Period 1 (second slot)', cells: ['', '9EX', '', '', ''] },
    { label: 'Period 2', cells: ['', '', '', '', '10EX'] }
  ] });
  assert.doesNotMatch(JSON.stringify(timetable), /email|Teacher|SCI/);
  const before = state.timetableCalls;
  await assert.rejects(load(teacher, '3'), error => error.status === 404 && error.code === 'profile_not_found');
  assert.equal(state.timetableCalls, before);
  const leader = { id: 'leader', email: 'leader@example.test', display_name: 'Leader Example', roles: ['Teacher'] };
  assert.equal((await load(leader, '2')).year, 2026);
  await assert.rejects(load(leader, '3'), error => error.status === 404);
  assert.equal((await load({ roles: ['ADMIN'] }, '2')).year, 2026);
  state.staff.push({ ...state.staff[1], id: '4', email_school: 'other@example.test' });
  await assert.rejects(load(teacher, '2'), error => error.status === 409 && error.code === 'ambiguous_staff');
  state.staff.pop();
  state.rows = [];
  await assert.rejects(load(teacher, '2'), error => error.status === 404 && error.code === 'timetable_not_found');
  state.rows = [{ data: { Mon_P1: 'A' } }, { data: { Mon_P1: 'B' } }];
  await assert.rejects(load(teacher, '2'), error => error.status === 409 && error.code === 'ambiguous_timetable');
  await assert.rejects(load(teacher, '../2'), error => error.status === 400);
});

test('timetable parsing keeps distinct period slots and rejects ambiguous or unsupported columns', () => {
  assert.deepEqual(parseTimetable({ D1_P1: 'A', D1_P1_2: 'B', D5_P3: 'C', D1_I: 'Interval duty', D5_L: 'Lunch duty' }), [
    { label: 'Period 1', cells: ['A', '', '', '', ''] },
    { label: 'Period 1 (second slot)', cells: ['B', '', '', '', ''] },
    { label: 'Interval', cells: ['Interval duty', '', '', '', ''] },
    { label: 'Period 3', cells: ['', '', '', '', 'C'] },
    { label: 'Lunch', cells: ['', '', '', '', 'Lunch duty'] }
  ]);
  assert.throws(() => parseTimetable({ Mon_P1: 'A', D1_P1: 'B' }), /ambiguous period/);
  assert.throws(() => parseTimetable({ Mon_I: 'A', D1_I: 'B' }), /ambiguous period/);
  assert.throws(() => parseTimetable({ D6_P1: 'A' }), /unsupported period/);
  assert.throws(() => parseTimetable({ Mon_P1: 'A', Tue_P6: 'B' }), /unsupported period/);
  assert.throws(() => parseTimetable({ Teacher: 'TST' }), /no recognised period/);
  assert.throws(() => parseTimetable({ Mon_P1: ['A'] }), /ambiguous period/);
});

test('timetable bridge checks client and grant and ignores a caller-supplied year', async t => {
  const year = Number(new Intl.DateTimeFormat('en-NZ', { timeZone: 'Pacific/Auckland', year: 'numeric' }).format(new Date()));
  const { state, directoryQuery, dbQuery } = fixture(year);
  let allowed = true;
  const app = express(); app.use(express.json());
  app.use('/module-auth', createModuleIdentityRouter({
    directoryQuery,
    dbQuery: async (sql, params) => {
      if (sql.includes('FROM module_builder_projects')) return { rows: [{ id: 'project', slug: params[0], kind: 'development', app_url: 'https://fixture.onrender.com' }] };
      if (sql.includes('FROM module_identity_grants')) return { rows: allowed ? [{ user_id: 'team' }] : [] };
      if (sql.includes('CASE WHEN EXISTS') && sql.includes('FROM users u')) return { rows: [
        { id: 'team', email: 'team@example.test', display_name: 'Team Example', roles: ['Teacher'] }
      ] };
      return dbQuery(sql, params);
    }
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const post = (client = 'whs-learning-area-manager:development', token = 'A'.repeat(43), id = '2') => fetch(
    `http://127.0.0.1:${server.address().port}/module-auth/learning-area-management-timetable`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ client_id: client, staff_id: id, year: 1900 })
    });
  assert.equal((await post(undefined, '')).status, 401);
  assert.equal((await post('whs-assessment-manager:development')).status, 403);
  assert.equal((await post(undefined, undefined, '3')).status, 404);
  assert.equal(state.timetableCalls, 0);
  const response = await post();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal((await response.json()).year, year);
  allowed = false; assert.equal((await post()).status, 401);
  allowed = true; state.rows = [];
  const missing = await post();
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).code, 'timetable_not_found');
});
