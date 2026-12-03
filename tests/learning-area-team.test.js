const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { loadLearningAreaTeam } = require('../src/learningAreaTeam');
const { createModuleIdentityRouter } = require('../src/moduleIdentity');

test('team directory verifies identity, limits department scope and excludes ambiguous assignments', async () => {
  const staff = [
    { id: '1', code: 'LDR', first_name: 'Leader', last_name: 'Example', email_school: 'leader@example.test' },
    { id: '2', code: 'TST', first_name: 'Team', last_name: 'Example', email_school: 'team@example.test' },
    { id: '3', code: 'SCI', first_name: 'Science', last_name: 'Example', email_school: 'science@example.test' },
    { id: '4', code: 'DUP', first_name: 'Ambiguous', last_name: 'Example', email_school: 'ambiguous@example.test' },
    { id: '6', code: 'CON', first_name: 'Conflicting', last_name: 'Example', email_school: 'conflicting@example.test' }
  ];
  const rows = [
    { code: 'LDR', first_name: 'Leader', last_name: 'Example', department: 'Technology',
      leadership_roles: [{ role: 'HOL', department: 'Technology', source: 'reviewed', reviewedOn: '2026-01-01' }] },
    { code: 'TST', first_name: 'Team', last_name: 'Example', department: 'Technology', departments_comma: 'Technology, Science', leadership_roles: [] },
    { code: 'SCI', first_name: 'Science', last_name: 'Example', department: 'Science', leadership_roles: [] },
    { code: 'DUP', first_name: 'Ambiguous', last_name: 'Example', department: 'Technology', leadership_roles: [] },
    { code: 'DUP', first_name: 'Ambiguous', last_name: 'Example', department: 'Technology', leadership_roles: [] },
    { code: 'STALE', first_name: 'Missing', last_name: 'Example', department: 'Technology', leadership_roles: [] },
    { code: 'CON', first_name: 'Conflicting', last_name: 'Example', department: 'Technology', departments_comma: 'Science', leadership_roles: [] }
  ];
  const accounts = {
    'leader@example.test': { id: 'leader', display_name: 'Leader Example', student_account: false },
    'team@example.test': { id: 'team', display_name: 'Team Example', student_account: false }
  };
  const directoryQuery = async sql => {
    assert.match(sql, /FROM staff_upload WHERE status='Current'/);
    return { rows: staff };
  };
  const dbQuery = async (sql, params) => {
    if (sql.includes('FROM public.department')) return { rows };
    if (sql.includes('FROM users u')) return { rows: accounts[params[0]] ? [accounts[params[0]]] : [] };
    throw new Error('Unexpected query');
  };
  const leader = { id: 'leader', email: 'leader@example.test', display_name: 'Leader Example', roles: ['Teacher'] };
  let result = await loadLearningAreaTeam(leader, directoryQuery, dbQuery);
  assert.deepEqual(result.access, { all: false, departments: ['Technology'] });
  assert.deepEqual(result.departments, ['Technology']);
  assert.deepEqual(result.people.map(person => person.id), ['1', '2']);
  assert.deepEqual(result.people.find(person => person.id === '2').departments, ['Technology', 'Science']);
  assert.equal(result.myId, '1');
  assert.equal(result.unmatched, true);
  assert.doesNotMatch(JSON.stringify(result), /example\.test|Science Example/);

  const teacher = { id: 'team', email: 'team@example.test', display_name: 'Team Example', roles: ['Teacher'], module_roles: ['lead-teacher'] };
  result = await loadLearningAreaTeam(teacher, directoryQuery, dbQuery);
  assert.deepEqual(result.people.map(person => person.id), ['2']);
  assert.deepEqual(result.people[0].departments, ['Technology', 'Science']);
  assert.equal(result.myId, '2');
  teacher.display_name = 'Different Person';
  assert.deepEqual((await loadLearningAreaTeam(teacher, directoryQuery, dbQuery)).people, []);
  teacher.display_name = 'Team Example';
  staff.push({ ...staff[1], id: '5' });
  assert.equal((await loadLearningAreaTeam(teacher, directoryQuery, dbQuery)).myId, null);
  staff.pop();
  result = await loadLearningAreaTeam({ roles: ['ADMIN'] }, directoryQuery, dbQuery);
  assert.deepEqual(result.departments, ['Science', 'Technology']);
  assert.deepEqual(result.people.map(person => person.id), ['1', '3', '2']);
  assert.equal(result.myId, null);
});

test('team bridge accepts only the LA Manager client and a current grant', async t => {
  let allowed = true, unavailable = false;
  const app = express(); app.use(express.json());
  app.use('/module-auth', createModuleIdentityRouter({
    dbQuery: async (sql, params) => {
      if (sql.includes('FROM module_builder_projects')) return { rows: [{ id: 'project', slug: params[0], kind: 'development', app_url: 'https://fixture.onrender.com' }] };
      if (sql.includes('FROM module_identity_grants')) return { rows: allowed ? [{ user_id: 'owner' }] : [] };
      if (sql.includes('FROM users u')) return { rows: [{ id: 'owner', email: 'owner@example.test', display_name: 'Owner Example', roles: ['ADMIN'] }] };
      if (sql.includes('FROM public.department')) return { rows: [] };
      throw new Error('Unexpected query');
    },
    directoryQuery: async () => {
      if (unavailable) throw new Error('Directory unavailable');
      return { rows: [] };
    }
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const post = (client = 'whs-learning-area-manager:development', token = 'A'.repeat(43)) => fetch(
    `http://127.0.0.1:${server.address().port}/module-auth/learning-area-management-team`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ client_id: client, user_id: 'forged', all: true })
    });
  assert.equal((await post(undefined, '')).status, 401);
  assert.equal((await post('whs-assessment-manager:development')).status, 403);
  const response = await post();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { access: { all: true, departments: [] }, departments: [], people: [], myId: null, unmatched: false });
  allowed = false; assert.equal((await post()).status, 401);
  allowed = true; unavailable = true; assert.equal((await post()).status, 502);
});
