const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { groupCards, todayTasks, meetingMetadata, meetingViews, minedStatus, dateKey, refreshData, subscribe,
  configureCompletion, completeCard, writeConnectionMessage } = require('./public/todo-trello');

const card = (id, due = null, extra = {}) => ({ id, due, dueComplete: false, ...extra });

const descendants = node => [node, ...node.children.flatMap(descendants)];
const flush = () => new Promise(resolve => setImmediate(resolve));
function sidebarFixture(preferences = new Map(), initialLists) {
  function make(tag, text = '') {
    const node = { tag, tagName: tag.toUpperCase(), textContent: text, children: [], attrs: {}, events: {}, style: {
      setProperty(key, value) { this[key] = value; }
    }, isConnected: true, hidden: false, open: false, className: '',
    append(...items) {
      for (const item of items) {
        if (item.parentNode) item.parentNode.children = item.parentNode.children.filter(child => child !== item);
        item.parentNode = this; this.children.push(item);
      }
    }, prepend(...items) { this.children.unshift(...items); },
    replaceChildren(...items) { this.children = items; },
    setAttribute(key, value) { this.attrs[key] = value; if (key === 'class') this.className = value; if (key === 'hidden') this.hidden = true; },
    addEventListener(key, handler) { this.events[key] = handler; }, focus() {}, scrollIntoView() {},
    querySelector(selector) { return this.querySelectorAll(selector)[0]; },
    querySelectorAll(selector) {
      const parts = selector.split(' ');
      if (parts.length > 1) return this.querySelectorAll(parts[0]).flatMap(child => child.querySelectorAll(parts.slice(1).join(' ')));
      const match = /^([a-z]+)(?:\[([a-z-]+)="([^"]*)"\])?$/.exec(selector);
      return descendants(this).slice(1).filter(child => selector.startsWith('.') ?
        child.className.split(' ').includes(selector.slice(1)) :
        match && child.tag === match[1] && (!match[2] || child.attrs[match[2]] === match[3]));
    },
    get childNodes() { return this.children; }, get parentElement() { return this.parentNode; }
    };
    node.classList = {
      add(value) { node.className = [...new Set([...node.className.split(' ').filter(Boolean), value])].join(' '); },
      toggle(value, enabled) {
        if (enabled) this.add(value);
        else node.className = node.className.split(' ').filter(name => name !== value).join(' ');
      },
      contains(value) { return node.className.split(' ').includes(value); }
    };
    return node;
  }
  const listeners = new Set(), host = make('div');
  const document = {
    createElement: make, createElementNS: (_namespace, tag) => make(tag), createTextNode: text => make('#text', text),
    addEventListener: (_event, listener) => listeners.add(listener),
    removeEventListener: (_event, listener) => listeners.delete(listener),
    getElementById: () => host, hidden: false
  };
  const now = new Date().toISOString(), item = {
    id: 'a'.repeat(24), title: 'Designated fixture task', labels: [], description: '', due: null,
    dueComplete: false, position: 1, url: 'https://trello.com/c/AbCd1234'
  };
  let completed = false, reads = 0, writes = 0;
  const context = { document, console, Date, Intl, URL, AbortSignal, Set, Map,
    localStorage: { getItem: key => preferences.get(key) || null, setItem: (key, value) => preferences.set(key, value) },
    fetch: async (_url, options) => {
      if (options.method === 'POST') { writes++; completed = true; return { ok: true, json: async () => ({ status: 'ok' }) }; }
      reads++;
      return { ok: true, json: async () => ({ status: 'ok', fetchedAt: now, writeAvailable: true, lists: initialLists || [
        { id: 'b'.repeat(24), name: 'TO DO', role: 'todo', cards: completed ? [] : [item] },
        { id: 'c'.repeat(24), name: 'DONE', role: 'done', cards: completed ? [{ ...item, dueComplete: true,
          completedAt: now, completionActivity: 'verified' }] : [] },
        { id: 'd'.repeat(24), name: 'MEETINGS / APPOINTMENTS', role: 'meetings', cards: [] },
        { id: 'e'.repeat(24), name: 'MINED', role: 'mined', cards: [] }
      ] }) };
    }
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('./public/todo-trello'), 'utf8'), context);
  vm.runInNewContext(fs.readFileSync(require.resolve('./public/todo-dashboard'), 'utf8'), context);
  return { host, make, context, preferences, listeners, get reads() { return reads; }, get writes() { return writes; } };
}

test('assessment-controlled Trello tasks cannot be ticked in Planner', async () => {
  const task = { id: 'a'.repeat(24), title: 'Moderate standard', labels: [], description: '',
    due: null, dueComplete: false, position: 1, url: 'https://trello.com/c/AbCd1234',
    assessmentCompletionMode: 'assessment' };
  const f = sidebarFixture(new Map(), [
    { id: 'b'.repeat(24), name: 'TO DO', role: 'todo', cards: [task] },
    { id: 'c'.repeat(24), name: 'DONE', role: 'done', cards: [] }
  ]);
  const dispose = f.context.plannerTodoTrello.mount(f.host, { api: '/api/', getCsrf: () => 'fixture' });
  await flush();
  const checkbox = descendants(f.host).find(item => item.tag === 'input' &&
    item.attrs['aria-label'] === 'Complete this task in Assessment Manager');
  assert.ok(checkbox);
  assert.equal(checkbox.disabled, true);
  assert.equal(f.writes, 0);
  dispose();
});

test('task card expands a simple tickable Trello checklist', async () => {
  const f = sidebarFixture();
  const previousFetch = f.context.fetch;
  f.context.fetch = async (url, options) => {
    if (url.endsWith('/details')) {
      return { ok: true, json: async () => ({ checklists: [{ id: 'd'.repeat(24), name: 'Subjects',
        items: [{ id: 'e'.repeat(24), name: 'DTECH', state: 'complete' },
          { id: 'f'.repeat(24), name: 'DVC', state: 'incomplete' }] }] }) };
    }
    return previousFetch(url, options);
  };
  const dispose = f.context.plannerTodoTrello.mount(f.host, { api: '/api/', getCsrf: () => 'fixture' });
  await flush();
  const title = descendants(f.host).find(n => n.tag === 'button' && n.textContent === 'Designated fixture task');
  assert.equal(title.attrs['aria-expanded'], 'false');
  const task = descendants(f.host).find(n => n.className.split(' ').includes('todo-card'));
  const detailsToggle = descendants(task).find(n => n.textContent === 'Show checklist');
  assert.ok(detailsToggle);
  task.events.click({ target: { closest: () => ({}) } });
  assert.equal(title.attrs['aria-expanded'], 'false', 'interactive controls do not toggle the task');
  task.events.click({ target: { closest: () => null } }); await flush();
  assert.equal(title.attrs['aria-expanded'], 'true');
  assert.ok(descendants(f.host).find(n => n.textContent === 'Hide checklist'));
  assert.ok(descendants(f.host).find(n => n.textContent === '1 of 2 complete'));
  const editor = descendants(f.host).find(n => n.className === 'todo-task-editor');
  for (const event of ['input', 'change', 'focusout']) {
    let stopped = false;
    editor.events[event]({ stopPropagation() { stopped = true; } });
    assert.equal(stopped, true);
  }
  assert.equal(descendants(editor).filter(n => n.tag === 'textarea' || n.tag === 'button').length, 0);
  const rows = descendants(editor).filter(n => n.className === 'todo-checklist-item');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].tag, 'label');
  assert.equal(rows[0].children[0].checked, true);
  assert.equal(rows[0].children[1].textContent, 'DTECH');
  assert.equal(rows[1].children[0].checked, false);
  const currentTitle = descendants(f.host).find(n => n.tag === 'button' && n.textContent === 'Designated fixture task');
  descendants(f.host).find(n => n.textContent === 'Hide checklist').events.click();
  assert.equal(currentTitle.attrs['aria-expanded'], 'false');
  currentTitle.events.click();
  assert.equal(currentTitle.attrs['aria-expanded'], 'true');
  currentTitle.events.click();
  assert.equal(currentTitle.attrs['aria-expanded'], 'false');
  assert.equal(f.writes, 0);
  dispose();
});

test('cards with checklists open automatically when their section opens and remain manually collapsible', async () => {
  const task = { id: 'a'.repeat(24), title: 'Checklist task', labels: [], description: '', hasChecklists: true,
    due: null, dueComplete: false, position: 1, url: 'https://trello.com/c/AbCd1234' };
  const plain = { ...task, id: 'b'.repeat(24), title: 'Plain task', hasChecklists: false };
  const lists = [{ id: 'c'.repeat(24), name: 'TO DO', role: 'todo', cards: [task, plain] },
    { id: 'd'.repeat(24), name: 'DONE', role: 'done', cards: [] }];
  const f = sidebarFixture(new Map(), lists), previousFetch = f.context.fetch;
  let detailReads = 0;
  f.context.fetch = async (url, options) => {
    if (url.endsWith('/details')) {
      detailReads++;
      return { ok: true, json: async () => ({ checklists: [{ id: 'e'.repeat(24), name: 'Checklist',
        items: [{ id: 'f'.repeat(24), name: 'Action', state: 'incomplete' }] }] }) };
    }
    return previousFetch(url, options);
  };
  const dispose = f.context.plannerTodoTrello.mount(f.host, { api: '/api/', getCsrf: () => 'fixture' });
  await flush();
  assert.equal(detailReads, 0, 'collapsed sections do not fetch checklist details');
  const todo = descendants(f.host).find(n => n.tag === 'details' &&
    n.children.some(child => child.tag === 'summary' && child.textContent.startsWith('TO DO')));
  todo.open = true; todo.events.toggle(); await flush(); await flush();
  assert.equal(detailReads, 1);
  const title = () => descendants(f.host).find(n => n.tag === 'button' && n.textContent === 'Checklist task');
  assert.equal(title().attrs['aria-expanded'], 'true');
  assert.ok(descendants(f.host).find(n => n.attrs['aria-label'] === 'Complete checklist item: Action'));
  assert.equal(descendants(f.host).find(n => n.tag === 'button' && n.textContent === 'Plain task').attrs['aria-expanded'], 'false');
  descendants(f.host).find(n => n.textContent === 'Hide checklist').events.click();
  assert.equal(title().attrs['aria-expanded'], 'false');
  await f.context.plannerTodoTrello.refreshData('/api/'); await flush();
  assert.equal(title().attrs['aria-expanded'], 'false');
  assert.equal(detailReads, 1, 'a manually collapsed checklist remains collapsed on refresh');
  dispose();
});

test('dashboard opens checklist cards when the outstanding section becomes visible', async () => {
  const task = { id: 'a'.repeat(24), title: 'Dashboard checklist', labels: [], description: '',
    hasChecklists: true, due: null, dueComplete: false, position: 1, url: 'https://trello.com/c/AbCd1234' };
  const f = sidebarFixture(new Map(), [
    { id: 'b'.repeat(24), name: 'TO DO', role: 'todo', cards: [task] },
    { id: 'c'.repeat(24), name: 'DONE', role: 'done', cards: [] }
  ]), previousFetch = f.context.fetch;
  let detailReads = 0;
  f.context.fetch = async (url, options) => {
    if (url.endsWith('/details')) {
      detailReads++;
      return { ok: true, json: async () => ({ checklists: [{ id: 'd'.repeat(24), name: 'Checklist',
        items: [{ id: 'e'.repeat(24), name: 'Review', state: 'incomplete' }] }] }) };
    }
    return previousFetch(url, options);
  };
  const host = f.make('section');
  const dispose = f.context.plannerTodoDashboard.mount(host, { api: '/api/', getCsrf: () => 'fixture' });
  await flush();
  assert.equal(detailReads, 0);
  const other = descendants(host).find(n => n.tag === 'details' &&
    n.children.some(child => child.tag === 'summary' && child.textContent.startsWith('Other outstanding tasks')));
  other.open = true; other.events.toggle();
  await flush(); await flush();
  assert.equal(detailReads, 1);
  assert.equal(descendants(host).find(n => n.textContent === 'Dashboard checklist').attrs['aria-expanded'], 'true');
  assert.ok(descendants(host).find(n => n.attrs['aria-label'] === 'Complete checklist item: Review'));
  dispose();
});

test('dashboard groups project tasks once while surfacing urgent and dated tasks', async () => {
  const today = '2026-11-26T01:00:00Z';
  const task = (id, title, description, extra = {}) => ({ id, title, description, labels: [], due: null,
    dueComplete: false, position: 1, url: 'https://trello.com/c/AbCd1234', ...extra });
  const lists = [
    { id: 'todo', name: 'TO DO', role: 'todo', cards: [
      task('ordinary', 'Ordinary task', ''),
      task('board', 'Board lesson', 'WHS Board Game | LP1 — Paper Prototype', { hasChecklists: true }),
      task('kit', 'Licence Kit: Python', ''),
      task('dated', 'Dated project', 'Source: Google Tasks / TH -WHS Board Game', { due: today }),
      task('week', 'This week project', 'Source: Google Tasks / TH - Space/Astronomy', { due: '2026-11-28T01:00:00Z' }),
      task('app', 'App task', 'Source: Google Tasks / WHSAPPs')
    ] },
    { id: 'urgent', name: 'URGENT', role: 'urgent', cards: [
      task('urgent-project', 'Urgent project', 'Source: Google Tasks / TH -WHS Board Game')
    ] },
    { id: 'done', name: 'DONE', role: 'done', cards: [] }
  ];
  const f = sidebarFixture(new Map(), lists), previousFetch = f.context.fetch;
  f.context.Date = class extends Date { static now() { return Date.parse('2026-11-26T00:00:00Z'); } };
  let checklistReads = 0;
  f.context.fetch = async (url, options) => {
    if (url.endsWith('/details')) {
      checklistReads++;
      return { ok: true, json: async () => ({ checklists: [] }) };
    }
    return previousFetch(url, options);
  };
  const host = f.make('section');
  const dispose = f.context.plannerTodoDashboard.mount(host, { api: '/api/', getCsrf: () => 'fixture' });
  await flush();
  const section = name => descendants(host).find(node => node.tag === 'details' &&
    node.children[0]?.tag === 'summary' && node.children[0].textContent.startsWith(name + ' ('));
  assert.equal(section('Curriculum Development').children[0].textContent, 'Curriculum Development (2+?)');
  assert.equal(section('App Building').children[0].textContent, 'App Building (1+?)');
  assert.equal(section('TH – WHS Board Game').open, false);
  assert.equal(section('Licence Kits').open, false);
  assert.equal(section('WHS_APPSystem').open, false);
  assert.equal(checklistReads, 0);
  assert.ok(descendants(section('Needs attention')).some(node => node.textContent === 'Urgent project'));
  assert.ok(descendants(section('Today')).some(node => node.textContent === 'Dated project'));
  assert.ok(descendants(section('This week')).some(node => node.textContent === 'This week project'));
  assert.ok(!descendants(section('Curriculum Development')).some(node =>
    ['Urgent project', 'Dated project', 'This week project'].includes(node.textContent)));
  assert.ok(descendants(section('Other outstanding tasks')).some(node => node.textContent === 'Ordinary task'));
  const project = section('TH – WHS Board Game');
  project.open = true; project.events.toggle();
  await flush(); await flush();
  assert.equal(checklistReads, 1);
  assert.ok(descendants(project).some(node => node.textContent === 'Board lesson'));
  const filter = descendants(host).find(node => node.tag === 'button' && node.textContent === 'CURRICULUM DEVELOPMENT (5+?)');
  assert.ok(filter);
  filter.events.click({ stopPropagation() {} });
  assert.equal(section('TH – WHS Board Game').open, true, 'project expansion survives filtering');
  assert.equal(section('App Building').children[0].textContent, 'App Building (0+?)');
  const search = descendants(host).find(node => node.attrs['aria-label'] === 'Search task titles and descriptions');
  search.value = 'Python'; search.selectionStart = null; search.events.input();
  assert.equal(section('Curriculum Development').children[0].textContent, 'Curriculum Development (1+?)');
  assert.equal(section('Licence Kits').children[0].textContent, 'Licence Kits (1+?)');
  assert.equal(section('TH – WHS Board Game'), undefined);
  assert.equal(f.writes, 0);
  dispose();
});

test('curriculum-list projects are collapsed and dated tasks appear only in priority sections', async () => {
  const task = (id, description, due = null) => ({ id, title: id, description, labels: [], due,
    dueComplete: false, position: 1, url: 'https://trello.com/c/AbCd1234' });
  const f = sidebarFixture(new Map(), [
    { id: 'curriculum', name: 'CURRICULUM DEVELOPMENT', role: 'curriculum', cards: [
      task('Board lesson', 'Source: Google Tasks / TH -WHS Board Game'),
      task('Unmapped curriculum', ''),
      task('Due today', '', '2026-11-26T01:00:00Z')
    ] },
    { id: 'done', name: 'DONE', role: 'done', cards: [] }
  ]);
  f.context.Date = class extends Date { static now() { return Date.parse('2026-11-26T00:00:00Z'); } };
  const host = f.make('section');
  const dispose = f.context.plannerTodoDashboard.mount(host, { api: '/api/', getCsrf: () => 'fixture' });
  await flush();
  const section = name => descendants(host).find(node => node.tag === 'details' &&
    node.children[0]?.tag === 'summary' && node.children[0].textContent.startsWith(name + ' ('));
  assert.equal(section('TH – WHS Board Game').open, false);
  assert.equal(section('Other curriculum tasks').open, false);
  assert.ok(descendants(section('Today')).some(node => node.textContent === 'Due today'));
  assert.ok(!descendants(section('Curriculum Development')).some(node => node.textContent === 'Due today'));
  assert.ok(descendants(host).find(node => node.tag === 'button' && node.textContent === 'CURRICULUM DEVELOPMENT (3)'));
  const project = section('Other curriculum tasks');
  project.open = true; project.events.toggle();
  assert.ok(descendants(project).find(node => node.attrs['aria-label'] === 'Complete: Unmapped curriculum'));
  dispose();
});

test('meeting cards with checklists retain meeting details and show their checklist', async () => {
  const meeting = { id: 'a'.repeat(24), title: 'Meeting', labels: [], description: '',
    hasChecklists: true, due: null, dueComplete: false, position: 1, url: 'https://trello.com/c/AbCd1234' };
  const f = sidebarFixture(new Map(), [
    { id: 'b'.repeat(24), name: 'MEETINGS / APPOINTMENTS', role: 'meetings', cards: [meeting] },
    { id: 'c'.repeat(24), name: 'DONE', role: 'done', cards: [] }
  ]), previousFetch = f.context.fetch;
  f.context.fetch = async (url, options) => url.endsWith('/details')
    ? { ok: true, json: async () => ({ checklists: [{ id: 'd'.repeat(24), name: 'Preparation',
      items: [{ id: 'e'.repeat(24), name: 'Read agenda', state: 'incomplete' }] }] }) }
    : previousFetch(url, options);
  const dispose = f.context.plannerTodoTrello.mount(f.host, { api: '/api/', getCsrf: () => 'fixture' });
  await flush();
  const meetings = descendants(f.host).find(n => n.tag === 'details' &&
    n.children.some(child => child.tag === 'summary' && child.textContent.startsWith('MEETINGS')));
  meetings.open = true; meetings.events.toggle(); await flush(); await flush();
  assert.ok(descendants(f.host).find(n => n.attrs['aria-label'] === 'Complete checklist item: Read agenda'));
  const title = descendants(f.host).find(n => n.tag === 'button' && n.textContent === 'Meeting');
  assert.equal(title.attrs['aria-expanded'], undefined);
  title.events.click();
  assert.ok(descendants(f.host).find(n => n.textContent === 'Meeting time not confirmed.'));
  assert.ok(descendants(f.host).find(n => n.textContent === 'Hide checklist'));
  dispose();
});

test('automatic checklist loading reports errors and allows retry', async () => {
  const task = { id: 'a'.repeat(24), title: 'Checklist task', labels: [], description: '', hasChecklists: true,
    due: null, dueComplete: false, position: 1, url: 'https://trello.com/c/AbCd1234' };
  const f = sidebarFixture(new Map(), [{ id: 'b'.repeat(24), name: 'URGENT', role: 'urgent', cards: [task] },
    { id: 'c'.repeat(24), name: 'DONE', role: 'done', cards: [] }]), previousFetch = f.context.fetch;
  let unavailable = true;
  f.context.fetch = async (url, options) => url.endsWith('/details')
    ? unavailable ? { ok: false, json: async () => ({ error: 'Checklist unavailable.' }) }
      : { ok: true, json: async () => ({ checklists: [] }) }
    : previousFetch(url, options);
  const dispose = f.context.plannerTodoTrello.mount(f.host, { api: '/api/', getCsrf: () => 'fixture' });
  await flush(); await flush();
  assert.ok(descendants(f.host).find(n => n.attrs.role === 'alert' && n.textContent === 'Checklist unavailable.'));
  unavailable = false;
  await descendants(f.host).find(n => n.textContent === 'Refresh checklist').events.click();
  assert.ok(descendants(f.host).find(n => n.textContent === 'No checklists on this card.'));
  dispose();
});

test('ticking a checklist item persists without completing the parent task', async () => {
  const f = sidebarFixture(), previousFetch = f.context.fetch, requests = [];
  let items = [{ id: 'e'.repeat(24), name: 'DTECH', state: 'incomplete' }];
  f.context.confirm = () => false;
  f.context.fetch = async (url, options) => {
    if (url.endsWith('/details')) return { ok: true, json: async () => ({ checklists: [
      { id: 'd'.repeat(24), name: 'Subjects', items: items.map(item => ({ ...item })) }
    ] }) };
    if (url.includes('/checklists/')) {
      const body = JSON.parse(options.body); requests.push(body);
      if (body.state) items[0].state = body.state;
      return { ok: true, json: async () => ({ status: 'ok' }) };
    }
    if (url.endsWith('/complete')) {
      requests.push(JSON.parse(options.body));
      return { ok: false, json: async () => ({ incompleteChecklists: true }) };
    }
    return previousFetch(url, options);
  };
  const dispose = f.context.plannerTodoTrello.mount(f.host, { api: '/api/', getCsrf: () => 'fixture' });
  await flush();
  descendants(f.host).find(n => n.textContent === 'Designated fixture task').events.click(); await flush();
  const check = descendants(f.host).find(n => n.attrs['aria-label'] === 'Complete checklist item: DTECH');
  check.checked = true; check.events.change(); await flush(); await flush();
  assert.equal(requests[0].expectedState, 'incomplete');
  assert.ok(descendants(f.host).find(n => n.textContent === '1 of 1 complete'));
  assert.equal(items[0].state, 'complete');
  assert.equal(requests.length, 1);
  const parent = descendants(f.host).find(n => n.attrs['aria-label'] === 'Complete: Designated fixture task');
  parent.checked = true; parent.events.change({ stopPropagation() {} }); await flush(); await flush();
  assert.equal(requests.length, 2);
  assert.ok(descendants(f.host).find(n => /Completion cancelled/.test(n.textContent)));
  dispose();
});

test('a failed checklist tick is reported and can be refreshed', async () => {
  const f = sidebarFixture(), previousFetch = f.context.fetch;
  f.context.fetch = async (url, options) => {
    if (url.endsWith('/details')) return { ok: true, json: async () => ({ checklists: [
      { id: 'd'.repeat(24), name: 'Subjects', items: [{ id: 'e'.repeat(24), name: 'DTECH', state: 'incomplete' }] }
    ] }) };
    if (url.includes('/checklists/')) return { ok: false, json: async () => ({ error: 'Trello update unavailable.' }) };
    return previousFetch(url, options);
  };
  const dispose = f.context.plannerTodoTrello.mount(f.host, { api: '/api/', getCsrf: () => 'fixture' });
  await flush();
  descendants(f.host).find(n => n.textContent === 'Designated fixture task').events.click(); await flush();
  const check = descendants(f.host).find(n => n.attrs['aria-label'] === 'Complete checklist item: DTECH');
  check.checked = true; check.events.change(); await flush(); await flush();
  assert.ok(descendants(f.host).find(n => n.attrs.role === 'alert' && n.textContent === 'Trello update unavailable.'));
  assert.equal(descendants(f.host).find(n => n.attrs['aria-label'] === 'Complete checklist item: DTECH').checked, false);
  await descendants(f.host).find(n => n.textContent === 'Refresh checklist').events.click();
  assert.equal(descendants(f.host).some(n => n.attrs.role === 'alert'), false);
  dispose();
});

test('the existing Trello sidebar control stays in the session toolbar and does not change class or view', async () => {
  const f = sidebarFixture(new Map([['teacher-planner-trello-todo-sidebar', 'closed']]));
  f.context.plannerSessionSchema = require('./public/session-schema');
  vm.runInNewContext(fs.readFileSync(require.resolve('./public/teaching-session'), 'utf8'), f.context);
  const sidebar = f.context.plannerTodoTrello.mount(f.host, { api: '/api/', getCsrf: () => 'fixture' });
  let view = 'notes';
  const selectedClass = 'JSR';
  const workspace = f.context.plannerTeachingSession.mount(f.host, {
    event: { date: '2026-11-27', slot: 'p3', label: 'Period 3', title: 'SRDTECH (JSR)', classKey: selectedClass, source: 'KAMAR' },
    revision: 1, legacy: { content: {} },
    content: { activities: [], note: 'Keep saved Notes', evaluation: '',
      session: { title: 'SRDTECH (JSR)', type: 'teaching', startTime: '', endTime: '' } }
  }, { el: (tag, text, attrs = {}) => {
    const item = f.make(tag, text);
    for (const [key, value] of Object.entries(attrs)) item.setAttribute(key, value);
    return item;
  }, legacy() {}, showTrello() {},
    mountTrelloControl: toolbar => sidebar.setControlHost(toolbar), viewChanged: (_notes, selected) => { view = selected; } });
  await flush();
  const toolbar = descendants(f.host).find(item => item.attrs['aria-label'] === 'Session views');
  const toggle = toolbar.children[2];
  assert.deepEqual(toolbar.children.map(item => item.textContent), ['Notes', 'Trello Planner', 'Show Trello', 'Class Roll']);
  toggle.events.click();
  assert.equal(toggle.textContent, 'Hide Trello');
  assert.equal(toggle.attrs['aria-expanded'], 'true');
  assert.equal(toggle.hidden, false);
  assert.equal(f.host.querySelector('aside').hidden, false);
  assert.equal(view, 'notes');
  workspace.selectView(false);
  toggle.events.click();
  assert.equal(view, 'trello');
  assert.equal(selectedClass, 'JSR');
  assert.equal(toggle.textContent, 'Show Trello');
  assert.equal(toggle.attrs['aria-expanded'], 'false');
  assert.equal(toggle.parentNode, toolbar);
  workspace.selectView(true);
  assert.equal(toggle.parentNode, toolbar);
  assert.equal(workspace.read().note, 'Keep saved Notes');
  sidebar.setControlHost(null);
  assert.equal(toggle.parentNode, f.host);
  sidebar();
});

test('one module sidebar persists across Planner views without refetching or affecting teaching preparation', async () => {
  const f = sidebarFixture();
  Object.assign(f.context, { section: 'cover', dashboardMode: false, week: '2026-11-23',
    api: '/api/', csrf: 'fixture', el: f.make, todoSidebar: undefined });
  const source = fs.readFileSync(require.resolve('./public/planner'), 'utf8');
  vm.runInNewContext(source.slice(source.indexOf('  function updateTodoSidebar()'),
    source.indexOf('  function overviewSchoolEvents(')), f.context);
  f.context.updateTodoSidebar(); await flush();
  const sidebar = f.context.todoSidebar, aside = f.host.querySelector('aside');
  const button = text => descendants(f.host).find(node => node.tag === 'button' && node.textContent === text);
  const width = f.host.querySelector('input');
  width.value = '460'; width.events.input();
  assert.equal(f.host.style['--todo-width'], '460px');
  const groups = f.host.querySelectorAll('details');
  assert.deepEqual(groups.filter(group => group.open).map(group => group.children[0].textContent.split(' (')[0]),
    ['URGENT', 'DUE TODAY']);
  const todo = groups.find(group => group.children[0].textContent.startsWith('TO DO'));
  todo.open = true; todo.events.toggle();
  button('Hide Trello').events.click();
  for (const section of ['year', 'term', 'week', 'period', 'todoDashboard', 'cover']) {
    f.context.section = section; f.context.dashboardMode = section === 'period';
    f.context.updateTodoSidebar();
    assert.equal(f.context.todoSidebar, sidebar);
    assert.equal(aside.hidden, true);
    assert.equal(button('Show Trello').hidden, section === 'todoDashboard');
    assert.equal(f.host.style['--todo-width'], '460px');
  }
  assert.equal(f.reads, 1);
  assert.equal(f.host.querySelectorAll('aside').length, 1);
  button('Show Trello').events.click();
  assert.equal(aside.hidden, false);
  assert.equal(f.host.classList.contains('todo-open'), true);
  assert.equal(f.host.querySelectorAll('details').find(group => group.children[0].textContent.startsWith('TO DO')).open, true);
  sidebar();
  const reloaded = sidebarFixture(f.preferences);
  const dispose = reloaded.context.plannerTodoTrello.mount(reloaded.host, { api: '/api/', getCsrf: () => 'fixture' });
  await flush();
  assert.equal(reloaded.host.querySelector('aside').hidden, false);
  assert.equal(reloaded.host.style['--todo-width'], '460px');
  descendants(reloaded.host).find(node => node.textContent === 'Hide Trello').events.click();
  dispose();
  const hiddenReload = sidebarFixture(f.preferences);
  const hiddenDispose = hiddenReload.context.plannerTodoTrello.mount(hiddenReload.host, { api: '/api/', getCsrf: () => 'fixture' });
  await flush();
  assert.equal(hiddenReload.host.querySelector('aside').hidden, true);
  assert.equal(descendants(hiddenReload.host).find(node => node.textContent === 'Show Trello').hidden, false);
  hiddenDispose();
});

test('sidebar and dashboard mounts reuse data and reflect checkbox completion and manual refresh together', async () => {
  const f = sidebarFixture(), shared = f.context.plannerTodoTrello;
  const dispose = shared.mount(f.host, { api: '/api/', getCsrf: () => 'fixture' });
  await flush();
  const dashboardHost = f.make('section');
  const disposeDashboard = f.context.plannerTodoDashboard.mount(dashboardHost, { api: '/api/', getCsrf: () => 'fixture' });
  await flush();
  assert.equal(f.reads, 1, 'mounting the dashboard reuses loaded sidebar data');
  const checkbox = f.host.querySelectorAll('input').find(node => node.attrs['aria-label'] === 'Complete: Designated fixture task');
  assert.equal(checkbox.disabled, false);
  checkbox.checked = true; checkbox.events.change({ stopPropagation() {} });
  await flush(); await flush();
  assert.equal(f.writes, 1);
  assert.equal(f.reads, 2, 'completion refreshes the shared data once');
  for (const host of [f.host, dashboardHost]) {
    const done = descendants(host).find(node => node.tag === 'details' &&
      /^(DONE TODAY|Completed today)/.test(node.children[0].textContent));
    assert.ok(descendants(done).some(node => node.textContent === 'Designated fixture task'));
    assert.ok(!descendants(host).some(node => node.attrs['aria-label'] === 'Complete: Designated fixture task'));
  }
  descendants(f.host).find(node => node.textContent === 'Refresh').events.click(); await flush();
  assert.equal(f.reads, 3);
  disposeDashboard(); dispose();
  assert.equal(f.listeners.size, 0);
});

test('dashboard summary buttons filter and expand commitments while responsibility folders remain independent', async () => {
  const now = new Date().toISOString(), today = dateKey(now);
  const future = new Date(Date.now() + 86400000).toISOString();
  const entry = (id, responsibility, extra = {}) => ({
    id, title: id, description: '', labels: [{ name: responsibility }], due: null,
    dueComplete: false, position: 1, url: 'https://trello.com/c/AbCd1234', ...extra
  });
  const lists = [
    { id: 'urgent', name: 'URGENT', role: 'urgent', cards: [entry('urgent-task', 'DTECH')] },
    { id: 'todo', name: 'TO DO', role: 'todo', cards: [entry('hola-task', 'HOLA')] },
    { id: 'waiting', name: 'WAITING', role: 'waiting', cards: [entry('waiting-task', 'DTECH')] },
    { id: 'meetings', name: 'MEETINGS', role: 'meetings', cards: [entry('hola-meeting', 'MEETINGS', {
      description: 'Start: ' + today + 'T09:00:00+13:00\nResponsibility: HOLA'
    })] },
    { id: 'mined', name: 'MINED', role: 'mined', cards: [entry('hola-deadline', 'HOLA', { due: future })] },
    { id: 'done', name: 'DONE', role: 'done', cards: [] },
    { id: 'filed-hola', name: 'DONE – HOLA', role: 'filed', cards: [entry('filed-card', 'MEETINGS')] }
  ];
  const originalLists = JSON.stringify(lists), f = sidebarFixture(new Map(), lists);
  const disposeSidebar = f.context.plannerTodoTrello.mount(f.host, { api: '/api/', getCsrf: () => 'fixture' });
  await flush();
  const host = f.make('section');
  const disposeDashboard = f.context.plannerTodoDashboard.mount(host, { api: '/api/', getCsrf: () => 'fixture' });
  await flush();
  const button = name => host.querySelectorAll('button').find(node => node.textContent.startsWith(name + ' ('));
  const group = title => host.querySelectorAll('details').find(node => node.children[0].textContent.startsWith(title));
  const summary = () => host.querySelector('.todo-dashboard-summary').children;
  assert.deepEqual(summary().map(node => node.children[1].textContent), ['Needs attention', 'Today', 'This week', 'Outstanding']);
  assert.equal(group('Needs attention').open, true);
  assert.equal(group('Today').open, true);
  assert.equal(group('This week').open, false);
  summary()[1].events.click();
  assert.equal(group('Today').open, true);
  assert.equal(group('Needs attention').open, false);
  assert.ok(descendants(group('Today')).some(node => node.textContent === 'hola-meeting'));
  summary()[3].events.click();
  assert.ok(!descendants(group('Today')).some(node => node.textContent === 'hola-meeting'));
  button('HOLA').events.click({ stopPropagation() {} });
  assert.equal(group('Other outstanding tasks').open, true);
  assert.ok(descendants(group('Other outstanding tasks')).some(node => node.textContent === 'hola-task'));
  assert.ok(!descendants(group('Needs attention')).some(node => node.textContent === 'urgent-task'));
  assert.deepEqual(f.host.querySelectorAll('details').filter(node => node.open)
    .map(node => node.children[0].textContent.split(' (')[0]), ['URGENT', 'DUE TODAY']);
  assert.equal(JSON.stringify(lists), originalLists);
  assert.equal(f.writes, 0);
  disposeDashboard(); disposeSidebar();
});

test('zero attention is neutral and the summary controls select their corresponding sections', async () => {
  const f = sidebarFixture(new Map(), [
    { id: 'todo', name: 'TO DO', role: 'todo', cards: [] },
    { id: 'done', name: 'DONE', role: 'done', cards: [] }
  ]);
  const host = f.make('section');
  const dispose = f.context.plannerTodoDashboard.mount(host, { api: '/api/', getCsrf: () => 'fixture' });
  await flush();
  const buttons = () => host.querySelector('.todo-dashboard-summary').children;
  assert.equal(buttons()[0].className.includes('todo-summary-attention'), false);
  for (const [index, title] of [[0, 'Needs attention'], [1, 'Today'], [2, 'This week'], [3, 'Other outstanding tasks']]) {
    buttons()[index].events.click();
    const section = host.querySelectorAll('details').find(node => node.children[0].textContent.startsWith(title));
    assert.equal(section.open, true);
    assert.equal(buttons()[index].attrs['aria-pressed'], 'true');
  }
  dispose();
});

test('write token status clearly distinguishes approaching expiry, revoked access and unknown expiry', () => {
  assert.match(writeConnectionMessage({ writeStatus: 'expiring-soon', writeExpiresAt: '2026-12-02T11:00:00Z', writeAvailable: true }),
    /expires 3 Dec 2026.*Renew/);
  assert.match(writeConnectionMessage({ writeStatus: 'expired-or-revoked', writeAvailable: false }), /expired or was revoked.*read-only/);
  assert.match(writeConnectionMessage({ writeStatus: 'expiry-unknown', writeAvailable: true }), /expiry could not be verified/);
  assert.equal(writeConnectionMessage({ writeStatus: 'available', writeAvailable: true }), '');
});

test('cards have one primary group and preserve other status information', () => {
  const today = '2026-11-26';
  const lists = [
    { role: 'urgent', cards: [card('1', '2026-11-26T01:00:00Z')] },
    { role: 'todo', cards: [card('2', '2026-11-26T01:00:00Z'),
      card('3', '2026-11-28T01:00:00Z'), card('4', '2026-11-25T01:00:00Z'),
      card('5', null, { dueComplete: true })] },
    { role: 'waiting', cards: [card('6')] },
    { role: 'done', cards: [card('7', null, { completionActivity: 'verified', completedAt: '2026-11-25T12:00:00Z' }),
      card('8', null, { completionActivity: 'unknown' })] },
    { role: 'filed', cards: [card('9')] }
  ];
  const { groups, outstanding } = groupCards(lists, today);
  assert.equal(outstanding, 5);
  assert.deepEqual(Object.fromEntries(Object.entries(groups).filter(([, values]) => values.length)
    .map(([name, values]) => [name, values.map(value => value.id)])),
  { urgent: ['1'], today: ['2'], upcoming: ['3'], todo: ['4'], waiting: ['6'],
    doneToday: ['7'], doneOther: ['8'], completedActive: ['5'] });
  assert.equal(groups.urgent[0].dueDate, today);
  assert.deepEqual(todayTasks(groups, today).map(entry => entry.id), ['1', '2']);
  assert.equal(dateKey('2026-11-25T12:00:00Z'), today, 'uses Auckland, not UTC');
});
test('duplicate card IDs fail rather than displaying conflicting cards', () => {
  assert.throws(() => groupCards([{ role: 'urgent', cards: [card('1')] },
    { role: 'todo', cards: [card('1')] }], '2026-11-26'), /more than one list/);
});

test('MINED deadlines use Auckland dates and never enter task, meeting or completion groups', () => {
  const lists = [
    { role: 'todo', cards: [card('task')] },
    { role: 'mined', cards: [
      card('today', '2026-11-25T11:00:00Z'),
      card('future', '2026-11-26T11:00:00Z', { dueComplete: true }),
      card('past', '2026-11-25T10:59:00Z'),
      card('undated')
    ] }
  ];
  const { groups, outstanding } = groupCards(lists, '2026-11-26');
  assert.equal(outstanding, 1);
  assert.deepEqual(groups.minedToday.map(entry => entry.id), ['today']);
  assert.deepEqual(groups.minedUpcoming.map(entry => entry.id), ['future']);
  assert.deepEqual(groups.todo.map(entry => entry.id), ['task']);
  assert.equal(groups.meetings.length, 0);
  assert.equal(groups.completedActive.length, 0);
  assert.equal(lists[1].cards.length, 4);
});

test('MINED status uses only a single explicit mandatory or optional field', () => {
  assert.equal(minedStatus({ description: 'Type: MINED DEADLINE\nStatus: Optional\nNot a mandatory requirement.' }), 'Optional');
  assert.equal(minedStatus({ description: 'Status: mandatory' }), 'Mandatory');
  assert.equal(minedStatus({ description: 'This may be optional.' }), '');
  assert.match(minedStatus({ description: 'Status: Optional\nStatus: Mandatory' }), /unclear/i);
  assert.match(minedStatus({ description: 'Status: Pending' }), /unclear/i);
});

test('meeting cards use structured Trello metadata and Auckland day, not Trello due dates', () => {
  const today = '2026-11-26';
  const groups = groupCards([{ role: 'meetings', cards: [
    card('today', null, { position: 2, description: 'Start: 2026-11-25T11:30:00Z\nEnd: 2026-11-26T01:00:00+13:00\nLocation: Room 1\nResponsibility: HOLA\nSource: https://calendar.google.com/calendar/event?eid=example' }),
    card('later', null, { position: 1, description: 'Start: 2026-12-10T09:00:00+13:00\nEnd: unspecified' }),
    card('unknown', '2026-11-25T23:00:00Z', { position: 3, start: '2026-11-25T23:00:00Z', description: 'Discussion at 10am' }),
    card('past', null, { position: 4, description: 'Start: 2026-11-25T09:00:00+13:00' })
  ] }], today).groups;
  const view = meetingViews(groups, today);
  assert.deepEqual(view.all.map(meeting => meeting.id), ['past', 'today', 'later', 'unknown']);
  assert.deepEqual(view.today.map(meeting => meeting.id), ['today']);
  assert.deepEqual(view.upcoming.map(meeting => meeting.id), ['today', 'later']);
  assert.equal(view.today[0].location, 'Room 1');
  assert.equal(view.today[0].responsibility, 'HOLA');
  assert.equal(view.today[0].url, 'https://calendar.google.com/calendar/event?eid=example');
  assert.equal(view.today[0].end, '2026-11-26T01:00:00+13:00');
  assert.equal(view.all[3].start, null);
  assert.deepEqual(meetingMetadata({ description: 'Start: 2026-11-26T09:00:00+13:00\nEnd: Unconfirmed' }).errors, []);
  assert.equal(meetingMetadata({ description: 'Start: 2026-11-26T09:00:00+13:00\nEnd: Unconfirmed' }).provisional, true);
  assert.equal(meetingMetadata({ description: 'Start: 2026-11-26T09:00:00+13:00\nStatus: Tentative' }).provisional, true);
  assert.equal(meetingMetadata({ description: 'Start: 2026-11-26T09:00:00+13:00\nEnd: unspecified' }).provisional, false);
});

test('completion is shared, suppresses duplicate clicks and refreshes verified cards', async () => {
  const originalFetch = globalThis.fetch;
  const updates = [], dashboard = [];
  const unsubscribe = subscribe(state => updates.push({ completing: state.completing.size, data: state.data, error: state.actionError }));
  const unsubscribeDashboard = subscribe(state => dashboard.push({ completing: state.completing.size, data: state.data, error: state.actionError }));
  const item = { id: 'a'.repeat(24), listId: 'b'.repeat(24) };
  const now = new Date().toISOString();
  let release, writes = 0, reads = 0, completed = false;
  globalThis.fetch = async (_url, options) => {
    if (options.method === 'POST') {
      writes++;
      assert.equal(options.headers['x-planner-csrf'], 'test-csrf');
      assert.deepEqual(JSON.parse(options.body), { listId: item.listId });
      await new Promise(resolve => { release = resolve; });
      completed = true;
      return { ok: true, json: async () => ({ status: 'ok' }) };
    }
    reads++;
    return { ok: true, json: async () => ({ status: 'ok', fetchedAt: now, writeAvailable: true,
      lists: completed ? [{ role: 'done', id: 'c'.repeat(24), cards: [{ ...item, dueComplete: true,
        completedAt: now, completionActivity: 'verified' }] }] : [] }) };
  };
  try {
    configureCompletion('/api/', () => 'test-csrf');
    await refreshData('/api/');
    const first = completeCard(item), duplicate = completeCard(item);
    await Promise.resolve();
    assert.equal(writes, 1);
    assert.equal(updates.at(-1).completing, 1);
    assert.equal(dashboard.at(-1).completing, 1);
    release();
    await Promise.all([first, duplicate]);
    assert.equal(reads, 2);
    assert.equal(updates.at(-1).error, '');
    assert.equal(dashboard.at(-1).data.lists[0].cards[0].id, item.id);
    assert.equal(dashboard.at(-1).completing, 0);
  } finally {
    unsubscribe(); unsubscribeDashboard(); globalThis.fetch = originalFetch;
  }
});

test('failed completion refreshes actual state and reports the failure to both views', async () => {
  const originalFetch = globalThis.fetch, originalWarn = console.warn;
  const updates = [], dashboard = [];
  const unsubscribe = subscribe(state => updates.push({ data: state.data, error: state.actionError }));
  const unsubscribeDashboard = subscribe(state => dashboard.push({ data: state.data, error: state.actionError }));
  const item = { id: 'a'.repeat(24), listId: 'b'.repeat(24) };
  let writes = 0;
  globalThis.fetch = async (_url, options) => {
    if (options.method === 'POST') {
      writes++;
      return { ok: false, json: async () => ({ error: 'Not marked complete in general DONE. Refresh and retry.' }) };
    }
    return { ok: true, json: async () => ({ status: 'ok', fetchedAt: new Date().toISOString(), writeAvailable: true,
      lists: [{ id: 'c'.repeat(24), role: 'done', cards: [{ ...item, dueComplete: false }] }] }) };
  };
  console.warn = () => {};
  try {
    configureCompletion('/api/', () => 'test-csrf');
    await refreshData('/api/');
    await completeCard(item);
    assert.equal(writes, 1);
    assert.match(updates.at(-1).error, /Not marked complete/);
    assert.equal(dashboard.at(-1).error, updates.at(-1).error);
    assert.equal(dashboard.at(-1).data.lists[0].cards[0].dueComplete, false);
    globalThis.fetch = async () => ({ ok: true, json: async () => ({
      status: 'ok', fetchedAt: new Date().toISOString(), writeAvailable: false, lists: []
    }) });
    await refreshData('/api/');
    await completeCard(item);
    assert.equal(writes, 1, 'read-only fallback does not send a completion request');
  } finally {
    unsubscribe(); unsubscribeDashboard(); globalThis.fetch = originalFetch; console.warn = originalWarn;
  }
});

test('ambiguous and malformed structured metadata is flagged without guessing', () => {
  const parsed = meetingMetadata({ description: [
    'Start: 2026-02-30T09:00:00+13:00', 'End: 2026-11-26T08:00:00+13:00',
    'Location: Room 1', 'Location: Room 2', 'Source: https://user:password@example.com'
  ].join('\n') });
  assert.equal(parsed.start, null);
  assert.equal(parsed.end, null);
  assert.equal(parsed.location, '');
  assert.equal(parsed.url, null);
  assert.deepEqual(parsed.errors, ['Duplicate location field', 'Invalid start timestamp',
    'End requires a valid earlier start', 'Invalid source URL']);
  const duplicate = meetingMetadata({ description: 'Start: 2026-11-26T09:00:00+13:00\nStart: 2026-11-26T10:00:00+13:00' });
  assert.equal(duplicate.start, null);
  assert.deepEqual(duplicate.errors, ['Duplicate start field']);
  assert.equal(meetingMetadata({ description: 'Start: 2026-11-26T09:00:00' }).start, null);
  assert.equal(meetingMetadata({ description: 'Start: 2026-11-26T24:00:00+13:00' }).start, null);
});

test('sidebar and dashboard share one refresh and failures do not look like empty tasks', async () => {
  const originalFetch = globalThis.fetch;
  const originalWarn = console.warn;
  const updates = [], dashboardUpdates = [];
  let resolve, calls = 0;
  globalThis.fetch = () => { calls++; return new Promise(done => { resolve = done; }); };
  console.warn = () => {};
  const unsubscribe = subscribe(state => updates.push({ ...state }));
  const unsubscribeDashboard = subscribe(state => dashboardUpdates.push({ ...state }));
  try {
    const first = refreshData('/api/'), second = refreshData('/api/');
    await Promise.resolve();
    assert.equal(calls, 1);
    resolve({ ok: true, json: async () => ({ status: 'ok', fetchedAt: '2026-11-26T00:00:00Z', lists: [] }) });
    await Promise.all([first, second]);
    assert.equal(updates.at(-1).data.status, 'ok');
    assert.equal(dashboardUpdates.at(-1).lastRefresh, updates.at(-1).lastRefresh);
    const failed = refreshData('/api/');
    await Promise.resolve();
    resolve({ ok: false, json: async () => ({ error: 'Token expired' }) });
    await failed;
    assert.equal(updates.at(-1).data, null);
    assert.equal(dashboardUpdates.at(-1).error, 'Token expired');
    assert.ok(updates.at(-1).lastRefresh);
  } finally {
    unsubscribe(); unsubscribeDashboard();
    globalThis.fetch = originalFetch; console.warn = originalWarn;
  }
});
