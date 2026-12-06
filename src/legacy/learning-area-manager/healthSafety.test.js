const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const express = require('express');
const { createModuleRouter } = require('./app');
const { renderHealthSafety } = require('./shell');

test('strand tabs show the selected resource panel and support keyboard navigation independently of tracking', () => {
  const html = renderHealthSafety({ baseUrl: '/module/', coreUrl: '', standalone: false });
  assert.equal((html.match(/role="tab" data-safety-tab/g) || []).length, 4);
  assert.equal((html.match(/role="tabpanel"/g) || []).length, 4);
  assert.equal((html.match(/<h3>Safe operating procedures<\/h3>/g) || []).length, 4);
  assert.equal((html.match(/<h3>Substances &amp; emergencies<\/h3>/g) || []).length, 4);
  const panels = {}, tabs = ['wood', 'food', 'text', 'dtech'].map((name, index) => {
    const id = 'safety-panel-' + name;
    panels[id] = { hidden: index !== 0 };
    return { attributes: { 'aria-controls': id, 'aria-selected': String(index === 0) },
      tabIndex: index ? -1 : 0, listeners: {}, focused: false,
      getAttribute(key) { return this.attributes[key]; },
      setAttribute(key, value) { this.attributes[key] = value; },
      addEventListener(event, callback) { this.listeners[event] = callback; },
      focus() { this.focused = true; } };
  });
  vm.runInNewContext(fs.readFileSync(require.resolve('./public/health-safety.js'), 'utf8'), {
    document: { querySelectorAll: () => tabs, getElementById: id => panels[id] || null }
  });
  tabs[1].listeners.click();
  assert.equal(panels['safety-panel-wood'].hidden, true);
  assert.equal(panels['safety-panel-food'].hidden, false);
  assert.equal(tabs[1].attributes['aria-selected'], 'true');
  assert.equal(tabs[0].tabIndex, -1);
  let prevented = false;
  tabs[1].listeners.keydown({ key: 'End', preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(panels['safety-panel-food'].hidden, true);
  assert.equal(panels['safety-panel-dtech'].hidden, false);
  assert.equal(tabs[3].focused, true);
  tabs[3].listeners.keydown({ key: 'ArrowRight', preventDefault() {} });
  assert.equal(panels['safety-panel-wood'].hidden, false);
  assert.equal(tabs[0].tabIndex, 0);
});

test('Technology staff manage versioned safety actions without exposing them to other departments', async () => {
  const rows = new Map();
  let initialized = 0;
  const query = async (sql, params = []) => {
    if (sql.startsWith('CREATE TABLE')) { initialized++; return { rows: [] }; }
    if (sql.startsWith('SELECT')) return { rows: [...rows.values()] };
    if (sql.startsWith('INSERT')) {
      const [id, category, title, owner, due, status, notes] = params;
      const record = { id, category, title, owner, due, status, notes, version: 1 };
      rows.set(id, record);
      return { rows: [record] };
    }
    if (sql.startsWith('UPDATE')) {
      const [category, title, owner, due, status, notes, id, version] = params;
      const current = rows.get(id);
      if (!current || current.version !== version) return { rows: [] };
      const record = { id, category, title, owner, due, status, notes, version: version + 1 };
      rows.set(id, record);
      return { rows: [record] };
    }
    throw new Error('Unexpected query');
  };
  let department = 'Technology', user = { roles: ['Teacher'] }, failDirectory = false;
  const session = {};
  const app = express();
  app.use((req, res, next) => { req.user = user; req.session = session; next(); });
  app.use('/module', createModuleRouter({ documentQuery: query, loadTeam: async () => {
    if (failDirectory) throw new Error('Directory unavailable');
    return { access: { all: false, departments: [] }, departments: [], myId: 'staff-1', unmatched: false,
      people: [{ id: 'staff-1', name: 'Teacher', code: 'TC', own: true, departments: [department] }] };
  } }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}/module/api/health-safety/actions`;
  const send = (method, body, token, suffix = '') => fetch(url + suffix, { method,
    headers: { 'Content-Type': 'application/json', ...(token ? { 'x-health-safety-csrf': token } : {}) },
    body: JSON.stringify(body) });
  try {
    const first = await fetch(url);
    assert.equal(first.status, 200);
    const { csrf, today, records } = await first.json();
    assert.match(today, /^\d{4}-\d{2}-\d{2}$/);
    assert.deepEqual(records, []);
    const action = { category: 'equipment', title: 'Inspect drill', owner: 'Teacher', due: '2027-02-01', status: 'open', notes: '' };
    assert.equal((await send('POST', action)).status, 403);
    assert.equal((await send('POST', { ...action, due: '2027-02-30' }, csrf)).status, 400);
    assert.equal((await send('POST', { ...action, category: 'incident' }, csrf)).status, 400);
    const created = await send('POST', action, csrf);
    assert.equal(created.status, 201);
    const record = (await created.json()).record;
    assert.equal(record.version, 1);
    const updated = await send('PUT', { ...action, status: 'completed', version: 1 }, csrf, '/' + record.id);
    assert.equal((await updated.json()).record.version, 2);
    assert.equal((await send('PUT', { ...action, version: 1 }, csrf, '/' + record.id)).status, 409);
    assert.equal(rows.get(record.id).status, 'completed');
    assert.equal(initialized, 1);
    department = 'English';
    assert.equal((await fetch(url)).status, 403);
    assert.equal((await send('PUT', { ...action, version: 2 }, csrf, '/' + record.id)).status, 403);
    failDirectory = true;
    assert.equal((await fetch(url)).status, 503);
    user = { roles: ['Student'] };
    assert.equal((await fetch(url)).status, 403);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
