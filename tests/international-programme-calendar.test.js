const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { candidates, sourceDate, createInternationalProgrammeCalendar } = require('../src/internationalProgrammeCalendar');

test('programme candidates preserve AM/PM context, flag unknown dates, and reject failed imports', () => {
  const rows = [
    ['', '', 'Term 4 Alternative Programme'],
    ['Wed 4th Nov', 'AM', 'Activity and private note'],
    ['', 'PM', 'Second activity'],
    ['Week 5', '', ''],
    ['', '12:20PM', 'Uncertain date'],
    ['', '', 'Weekend']
  ];
  const result = candidates(rows, 2026);
  assert.deepEqual(result.map(item => [item.row, item.date]), [
    [2, '2026-11-04'], [3, '2026-11-04'], [5, null]
  ]);
  assert.notEqual(result[0].fingerprint, result[1].fingerprint);
  assert.equal(sourceDate('4 Nov 2027', 2026), null);
  assert.throws(() => candidates([['#REF!']], 2026), /import is not available/);
});

function fixture() {
  const state = { rows: [['Wed 4th Nov', 'AM', 'Source text with private notes']], records: [], calls: [], failCreate: false };
  const pool = {
    async query(sql, params = []) {
      if (sql.startsWith('SELECT') && sql.includes('source_fingerprint=$1')) {
        return { rows: state.records.filter(record => record.source_fingerprint === params[0] && record.state !== 'removed') };
      }
      if (sql.startsWith('SELECT') && sql.includes('WHERE id=$1')) {
        return { rows: state.records.filter(record => record.id === params[0] && record.state === 'published') };
      }
      if (sql.startsWith('SELECT')) return { rows: state.records.filter(record => record.state !== 'removed') };
      if (sql.startsWith('INSERT')) {
        const [id, source_row, source_fingerprint, source_date, source_session, source_activity,
          calendar_id, google_event_id, title, start_date, end_date, approved_by] = params;
        const record = { id, source_row, source_fingerprint, source_date, source_session, source_activity,
          calendar_id, google_event_id, title, start_date, end_date, approved_by, state: 'pending' };
        state.records.push(record);
        return { rows: [record] };
      }
      if (sql.includes("SET state='published'")) {
        const record = state.records.find(item => item.id === params[0] && item.state === 'pending');
        if (record) record.state = 'published';
        return { rows: record ? [{ id: record.id }] : [] };
      }
      if (sql.includes("SET state='removed'")) {
        state.records.find(item => item.id === params[0]).state = 'removed';
        return { rows: [] };
      }
      throw new Error('Unexpected SQL');
    }
  };
  const calendar = {
    programmeRows: async () => state.rows,
    programmeTarget: async () => ({ id: 'international' }),
    programmeCreate: async record => {
      state.calls.push(['create', { ...record }]);
      if (state.failCreate) throw new Error('connection failed');
    },
    programmeRemove: async record => { state.calls.push(['remove', { ...record }]); }
  };
  const service = createInternationalProgrammeCalendar({
    env: { INTERNATIONAL_PROGRAMME_YEAR: '2026' }, pool, calendar
  });
  return { state, service };
}

test('only an explicitly approved clean title is published and changed sources require review', async () => {
  const { state, service } = fixture();
  const item = (await service.list()).items[0];
  const input = { row: item.row, fingerprint: item.fingerprint, title: 'Public title',
    start: item.date, end: item.date, confirmed: true };
  await assert.rejects(service.publish({ ...input, confirmed: false }, 'teacher'), /approved title/);
  assert.equal(state.calls.length, 0);
  await service.publish(input, 'teacher');
  assert.equal(state.calls[0][1].title, 'Public title');
  assert.equal(state.records[0].state, 'published');
  await assert.rejects(service.publish(input, 'teacher'), /already published/);
  state.rows[0][2] = 'Changed source and private note';
  await assert.rejects(service.publish(input, 'teacher'), /source entry changed/);
  assert.equal(state.calls.length, 1);
  await assert.rejects(service.remove(state.records[0].id, 'teacher', false), /Confirm/);
  await service.remove(state.records[0].id, 'teacher', true);
  assert.equal(state.calls[1][0], 'remove');
  assert.equal(state.records[0].state, 'removed');
});

test('ambiguous identical source rows are not silently published', async () => {
  const { state, service } = fixture();
  state.rows.push([...state.rows[0]]);
  const item = (await service.list()).items[0];
  await assert.rejects(service.publish({ ...item, title: 'Event', start: item.date, end: item.date,
    confirmed: true }, 'teacher'), /Identical programme entries/);
  assert.equal(state.calls.length, 0);
});

test('a failed creation retains its event id and reviewed details for a safe retry', async () => {
  const { state, service } = fixture();
  const item = (await service.list()).items[0];
  const input = { row: item.row, fingerprint: item.fingerprint, title: 'Reviewed',
    start: item.date, end: item.date, confirmed: true };
  state.failCreate = true;
  await assert.rejects(service.publish(input, 'teacher'), /connection failed/);
  assert.equal(state.records[0].state, 'pending');
  await assert.rejects(service.publish({ ...input, title: 'Different' }, 'teacher'), /original title/);
  state.failCreate = false;
  await service.publish(input, 'teacher');
  assert.equal(state.calls[0][1].google_event_id, state.calls[1][1].google_event_id);
  assert.equal(state.records[0].state, 'published');
});

test('review form prefills editable source titles, preserves retries, and requires long titles to be shortened', async () => {
  class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.value = ''; this.listeners = {}; }
    append(...items) { this.children.push(...items); }
    replaceChildren(...items) { this.children = items; }
    addEventListener(name, callback) { this.listeners[name] = callback; }
    setAttribute() {}
    focus() { this.focused = true; }
  }
  const host = new Element('section');
  const status = new Element('p');
  const list = new Element('div');
  const refresh = new Element('button');
  const nodes = { 'programme-review': host, 'programme-status': status,
    'programme-events': list, 'programme-refresh': refresh };
  const data = { items: [
    { row: 1, fingerprint: 'a', activity: 'Pounamu Pathway', session: 'AM', date: '2026-11-05' },
    { row: 2, fingerprint: 'b', activity: 'Original activity', date: '2026-11-06' },
    { row: 3, fingerprint: 'c', activity: 'x'.repeat(201), date: '2026-11-07' }
  ], events: [{ source_fingerprint: 'b', state: 'pending', title: 'Reviewed retry',
    start_date: '2026-11-06', end_date: '2026-11-06' }] };
  const posts = [];
  const window = { confirm: () => true, dispatchEvent() {} };
  const fetch = async (url, options) => {
    if (options.method === 'POST') posts.push(JSON.parse(options.body));
    return { ok: true, json: async () => data };
  };
  const document = { getElementById: id => nodes[id], createElement: tag => new Element(tag) };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'international-programme-calendar.js'), 'utf8'),
    { document, window, fetch, Event: class {} });
  await window.loadInternationalProgramme();
  const forms = list.children.map(article => article.children.find(child => child.tag === 'form'));
  const title = form => form.children[0].children[0];
  assert.equal(title(forms[0]).value, 'Pounamu Pathway');
  assert.equal(title(forms[1]).value, 'Reviewed retry');
  assert.equal(title(forms[2]).value.length, 201);
  assert.match(forms[2].children[1].textContent, /Shorten/);
  const submit = form => form.listeners.submit({ preventDefault() {} });
  await submit(forms[2]);
  assert.equal(posts.length, 0);
  title(forms[0]).value = 'Edited public title';
  await submit(forms[0]);
  assert.equal(posts[0].title, 'Edited public title');
});
