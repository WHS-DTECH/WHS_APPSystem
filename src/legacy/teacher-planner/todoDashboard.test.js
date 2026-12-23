const test = require('node:test');
const assert = require('node:assert/strict');
globalThis.plannerTodoTrello = require('./public/todo-trello');
const { model, projectFor, responsibilities, matchesResponsibility, matchesCompletionDate, allFilter, unclassifiedFilter } = require('./public/todo-dashboard');

const card = (id, due, labels = [], extra = {}) => ({
  id, due, labels, dueComplete: false, position: 100, title: id, description: '', ...extra
});

test('dashboard summaries use the sidebar outstanding classification and Auckland week', () => {
  const data = { lists: [
    { role: 'urgent', cards: [card('urgent', '2026-11-25T12:00:00Z', [{ name: 'HOLA', color: 'green' }])] },
    { role: 'todo', cards: [card('overdue', '2026-11-24T00:00:00Z', [{ name: 'DTECH', color: 'blue' }]),
      card('future', '2026-11-28T00:00:00Z', [{ name: 'HOLA', color: 'green' }]),
      card('complete', null, [], { dueComplete: true })] },
    { role: 'waiting', cards: [card('waiting', null)] },
    { role: 'meetings', cards: [card('meeting', null)] },
    { role: 'mined', cards: [card('mined', '2026-11-28T00:00:00Z', [{ name: 'HOLA', color: 'green' }])] },
    { role: 'done', cards: [card('done', null, [], { dueComplete: true,
      completedAt: '2026-11-25T12:00:00Z', completionActivity: 'verified' })] },
    { role: 'filed', name: 'DONE - MISCELLANEOUS', cards: [card('filed', null)] }
  ] };
  const result = model(data, '2026-11-26');
  assert.deepEqual(result.summary, { attention: 2, outstanding: 4, today: 1, week: 1 });
  assert.equal(result.summary.outstanding, globalThis.plannerTodoTrello.groupCards(data.lists, '2026-11-26').outstanding);
  assert.deepEqual(result.labels.find(label => label.name === 'HOLA'), { name: 'HOLA', color: 'green', count: 2 });
  assert.deepEqual(result.labels.find(label => label.name === 'DTECH'), { name: 'DTECH', color: 'blue', count: 1 });
  assert.ok(!result.active.some(entry => ['meeting', 'mined', 'done', 'complete', 'filed'].includes(entry.id)));
  assert.equal(result.groups.minedUpcoming.length, 1);
});

test('unclassified includes meetings without responsibilities but not filed responsibility lists', () => {
  const typeOnly = card('meeting', null, [{ name: 'MEETINGS', color: 'purple' }]);
  const named = card('other', null, [{ name: 'MEETINGS' }, { name: 'Other', color: 'blue' }]);
  assert.equal(matchesResponsibility(typeOnly, unclassifiedFilter), true);
  assert.equal(matchesResponsibility(undefined, unclassifiedFilter), true);
  assert.equal(matchesResponsibility(named, unclassifiedFilter), true);
  assert.equal(matchesResponsibility(typeOnly, allFilter), true);
  const described = { ...typeOnly, role: 'meetings', description: 'Responsibility: HOLA' };
  assert.equal(matchesResponsibility(described, 'HOLA'), true);
  assert.equal(matchesResponsibility(described, unclassifiedFilter), false);
  const filed = { ...typeOnly, role: 'filed', listName: 'DONE – MISCELLANEOUS' };
  assert.deepEqual([...responsibilities(filed)], ['MISCELLANEOUS']);
  assert.equal(matchesResponsibility(filed, 'MISCELLANEOUS'), true);
  assert.equal(matchesResponsibility(filed, unclassifiedFilter), false);
});

test('completion date filtering uses verified Auckland dates, never unverified timestamps', () => {
  const verified = { completedAt: '2026-11-25T12:00:00Z', completionActivity: 'verified' };
  assert.equal(matchesCompletionDate(verified, '2026-11-26', '2026-11-26'), true);
  assert.equal(matchesCompletionDate(verified, '2026-11-27', ''), false);
  assert.equal(matchesCompletionDate({ ...verified, completionActivity: 'unknown' }, '2026-11-26', ''), false);
  assert.equal(matchesCompletionDate({ completionActivity: 'unknown' }, '', ''), true);
  assert.equal(matchesCompletionDate(verified, '2026-11-27', '2026-11-26'), false);
});

test('responsibility counts deduplicate labels on the same card', () => {
  const result = model({ lists: [{ role: 'todo', cards: [
    card('one', null, [{ name: 'HOLA', color: 'purple' }, { name: 'hola', color: 'purple' }])
  ] }] }, '2026-11-26');
  assert.deepEqual(result.labels.find(label => label.name === 'HOLA'), { name: 'HOLA', color: 'purple', count: 1 });
  assert.equal(result.labels.find(label => label.name === 'MISCELLANEOUS').count, 0);
});

test('weekly commitments include urgent tasks but exclude MINED references', () => {
  const result = model({ lists: [
    { role: 'urgent', cards: [card('urgent', '2026-11-28T00:00:00Z')] },
    { role: 'todo', cards: [card('ordinary', '2026-11-28T00:00:00Z')] },
    { role: 'mined', cards: [card('alert', '2026-11-28T00:00:00Z')] }
  ] }, '2026-11-26');
  assert.equal(result.summary.week, 2);
});

test('APP BUILD and individual PGC lists contribute to task and parent counts without counting completed or reference cards', () => {
  const result = model({ lists: [
    { id: 'a', name: 'APP BUILD', role: 'appbuild', cards: [
      card('render', null, [{ name: 'DTECH' }])] },
    { id: 'b', name: 'PGC – VP', role: 'pgc', cards: [
      card('staff-task', '2026-11-26T01:00:00Z'), card('staff-completed', null, [], { dueComplete: true })] },
    { id: 'c', name: 'MINED – CURRICULUM UPDATES', role: 'mined', cards: [card('reference', '2026-11-26T01:00:00Z')] },
    { id: 'd', name: 'MEETINGS / APPOINTMENTS', role: 'meetings', cards: [
      card('meeting', null, [], { description: 'Start: 2026-11-26T09:00:00+13:00' })] }
  ] }, '2026-11-26');
  assert.deepEqual(result.summary, { attention: 0, today: 2, week: 0, outstanding: 2 });
  assert.equal(result.labels.find(label => label.name === 'APP BUILD').count, 1);
  assert.equal(result.labels.find(label => label.name === 'DTECH').count, 0);
  assert.equal(result.labels.find(label => label.name === 'HOLA').count, 1);
  assert.equal(matchesResponsibility(result.active.find(c => c.id === 'staff-task'), 'PGC - VP'), true);
  assert.equal(matchesResponsibility(result.groups.completedActive[0], 'PGC - VP'), true);
  assert.equal(matchesResponsibility({ role: 'done', labels: [], originResponsibility: 'APP BUILD' }, 'APP BUILD'), true);
});

test('today and this week count meetings and urgent cards once on Auckland calendar boundaries', () => {
  const result = model({ lists: [
    { name: 'URGENT', role: 'urgent', cards: [
      card('today-urgent', '2026-11-26T01:00:00Z'),
      card('overdue-urgent', '2026-11-24T01:00:00Z'),
      card('next-week', '2026-11-29T11:00:00Z')] },
    { name: 'MEETINGS / APPOINTMENTS', role: 'meetings', cards: [
      card('today-meeting', null, [], { description: 'Start: 2026-11-26T09:00:00+13:00' }),
      card('sunday-meeting', null, [], { description: 'Start: 2026-11-29T09:00:00+13:00' }),
      card('next-meeting', null, [], { description: 'Start: 2026-11-30T09:00:00+13:00' })] }
  ] }, '2026-11-26');
  assert.deepEqual(result.summary, { attention: 3, today: 2, week: 1, outstanding: 3 });
});

test('a card in DONE without its completion flag remains actionable', () => {
  const result = model({ lists: [{ role: 'done', name: 'DONE', cards: [
    card('incomplete', '2026-11-25T01:00:00Z'),
    card('complete', null, [], { dueComplete: true })
  ] }] }, '2026-11-26');
  assert.deepEqual(result.summary, { attention: 1, today: 0, week: 0, outstanding: 1 });
  assert.equal(result.active[0].id, 'incomplete');
});

test('project classification uses existing source and explicit project evidence without guessing', () => {
  const project = (title, description = '', labels = [], role = 'todo') =>
    projectFor({ title, description, labels: labels.map(name => ({ name })), role });
  assert.deepEqual(project('Activity', 'Source: Google Tasks / TH -WHS Board Game'),
    { category: 'curriculum', name: 'TH – WHS Board Game' });
  assert.deepEqual(project('Activity', 'WHS Board Game | LP1 — Paper Prototype | Years 9–10'),
    { category: 'curriculum', name: 'TH – WHS Board Game' });
  assert.deepEqual(project('DTECH — WHS Board Game resource: Teaching material'),
    { category: 'curriculum', name: 'TH – WHS Board Game' });
  assert.deepEqual(project('Licence Kit: Python'), { category: 'curriculum', name: 'Licence Kits' });
  assert.deepEqual(project('Task', 'Source: Google Tasks / WHSAPPs'),
    { category: 'appbuilding', name: 'WHS_APPSystem' });
  assert.deepEqual(project('Task', '', ['Food-HUB']), { category: 'appbuilding', name: 'Food-HUB' });
  assert.deepEqual(project('DTECH-HUB: Fix navigation', '', [], 'appbuild'),
    { category: 'appbuilding', name: 'DTECH-HUB' });
  assert.deepEqual(project('Task', 'Source: Google Tasks / TH -WHS Board Game', [], 'appbuild'),
    { category: 'appbuilding', name: 'Other app-building tasks' });
  assert.deepEqual(project('Task', 'Source: Google Tasks / TH -WHS Board Game', ['APP BUILD']),
    { category: 'appbuilding', name: 'Other app-building tasks' });
  assert.equal(project('Task', '', ['TH -WHS Board Game', 'Licence Kits']), null);
  assert.equal(project('A game lesson with Python'), null);
  assert.equal(projectFor({ role: 'pgc', title: 'Licence Kit: Python' }), null);
});

test('curriculum-list tasks retain projects and count only actionable cards', () => {
  const result = model({ lists: [{ id: 'curriculum', name: 'CURRICULUM DEVELOPMENT', role: 'curriculum', cards: [
    card('project', null, [], { description: 'Source: Google Tasks / TH -WHS Board Game' }),
    card('unknown', null, [{ name: 'APP BUILD' }]),
    card('today', '2026-11-26T01:00:00Z', [], { title: 'Licence Kit: Python' }),
    card('week', '2026-11-28T01:00:00Z'),
    card('completed', null, [], { dueComplete: true })
  ] }] }, '2026-11-26');
  assert.deepEqual(result.summary, { attention: 0, outstanding: 4, today: 1, week: 1 });
  assert.equal(result.labels.find(label => label.name === 'CURRICULUM DEVELOPMENT').count, 4);
  assert.equal(result.labels.find(label => label.name === 'APP BUILD').count, 0);
  assert.deepEqual(projectFor(result.active.find(item => item.id === 'project')),
    { category: 'curriculum', name: 'TH – WHS Board Game' });
  assert.deepEqual(projectFor(result.active.find(item => item.id === 'unknown')),
    { category: 'curriculum', name: 'Other curriculum tasks' });
  assert.equal(matchesResponsibility(result.groups.completedActive[0], 'CURRICULUM DEVELOPMENT'), true);
  assert.equal(matchesResponsibility({ role: 'done', labels: [], originResponsibility: 'CURRICULUM DEVELOPMENT' },
    'CURRICULUM DEVELOPMENT'), true);
  assert.deepEqual(projectFor({ role: 'curriculum', title: 'DTECH-HUB: Task',
    description: 'Source: Google Tasks / WHSAPPs', labels: [] }),
  { category: 'curriculum', name: 'Other curriculum tasks' });
});
