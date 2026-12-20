const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { encryptTokens } = require('../src/googleTokens');
const { createInternationalCalendarService, SCOPES } = require('../src/internationalCalendar');
const { createInternationalParentRouter } = require('../src/internationalParent');
const { createLiveAccountReviewRouter } = require('../src/internationalAccountReview');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const key = Buffer.alloc(32, 7);
const env = {
  GOOGLE_CALENDAR_CLIENT_ID: 'client', GOOGLE_CALENDAR_CLIENT_SECRET: 'secret',
  GOOGLE_CALENDAR_TOKEN_KEY: key.toString('base64'), APP_BASE_URL: 'https://app.example.org'
};

test('shared calendar combines and sorts Google, KAMAR and existing events without losing existing content', async () => {
  class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.dataset = {}; this.hidden = false; this.attributes = {}; }
    setAttribute(name, value) { this.attributes[name] = value; }
    addEventListener(name, callback) { this[name] = callback; }
    append(...items) {
      for (const item of items) {
        if (item.parent) item.remove();
        item.parent = this;
        this.children.push(item);
      }
    }
    remove() {
      if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1);
      this.parent = null;
    }
    replaceChildren(...items) {
      for (const child of [...this.children]) child.remove();
      this.append(...items);
    }
    querySelectorAll(selector) {
      return this.children.filter(child => child.tag === 'article' &&
        (selector === 'article' || child.dataset.internationalShared));
    }
    querySelector(selector) {
      return selector === 'h2, h3' ? this.children.find(child => ['h2', 'h3'].includes(child.tag)) : null;
    }
  }
  const host = new Element('div');
  const list = new Element('div');
  const filter = new Element('select');
  filter.value = 'all';
  const now = new Date();
  const prefix = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const legacy = new Element('article');
  legacy.dataset.start = `${prefix}-10`;
  legacy.dataset.end = `${prefix}-10`;
  legacy.textContent = 'Existing';
  const legacyTitle = new Element('h3');
  legacyTitle.textContent = 'Existing';
  legacy.append(legacyTitle);
  list.append(legacy);
  const document = {
    getElementById: () => host,
    createElement: tag => new Element(tag),
    addEventListener() {}
  };
  const window = {};
  const requests = [];
  const fetch = async url => { requests.push(url); return ({ ok: true, json: async () => ({
    calendars: [], events: [
      { title: 'Google', source: 'International', calendarType: 'international', start: `${prefix}-20`, end: `${prefix}-21`, allDay: true },
      { title: 'KAMAR', source: 'KAMAR', calendarType: 'kamar', start: `${prefix}-05`, end: `${prefix}-06`, allDay: true },
      { title: 'Sports', source: 'Sports', calendarType: 'shared', start: `${prefix}-05`, end: `${prefix}-06`, allDay: true }
    ]
  }) }); };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'international-shared-calendar.js'), 'utf8'),
    { document, window, fetch, URL, Intl, Date, MutationObserver: class { observe() {} } });
  const calendar = window.createInternationalSharedCalendar({ url: '/events', targetList: list, filter });
  await calendar.refresh();
  assert.deepEqual(list.children.map(item => item === legacy ? 'Existing' : item.children[1].textContent),
    ['KAMAR', 'Sports', 'Existing', 'Google']);
  assert.equal(list.children[0].children[0].textContent, `05/${prefix.slice(5, 7)}/${prefix.slice(0, 4)}`);
  assert.equal(list.children[0].children[1].textContent, 'KAMAR');
  assert.equal(window.formatInternationalCalendarRange('2026-12-01', '2026-12-02'),
    '01/12/2026 - 02/12/2026');
  assert.equal(window.formatInternationalCalendarRange('2026-12-01T04:30:00Z', '2026-12-01T05:30:00Z'),
    '01/12/2026, 5:30 pm - 01/12/2026, 6:30 pm');
  assert.equal(window.formatInternationalCalendarRange('2026-12-15T10:00', null), '15/12/2026, 10:00');
  const grid = host.children.find(item => item.className === 'international-combined-calendar')
    .children.find(item => item.className === 'international-combined-days');
  const day = grid.children.find(item => item.attributes['aria-label'] === `${prefix}-05, 2 events`);
  assert.equal(day.children[1].textContent, 'KAMAR');
  filter.value = 'international';
  filter.change();
  assert.deepEqual(list.children.map(item => item.hidden), [true, true, false, false]);
  assert.ok(grid.children.some(item => item.attributes['aria-label'] === `${prefix}-05, no events`));
  filter.value = 'kamar';
  filter.change();
  assert.deepEqual(list.children.map(item => item.hidden), [false, true, true, true]);
  assert.ok(grid.children.some(item => item.attributes['aria-label'] === `${prefix}-05, 1 event`));
  filter.value = 'all';
  filter.change();
  day.click();
  assert.deepEqual(list.children.map(item => item.hidden), [false, false, true, true]);
  filter.value = 'international';
  filter.change();
  assert.deepEqual(list.children.map(item => item.hidden), [true, true, true, true]);
  filter.value = 'all';
  filter.change();
  assert.deepEqual(list.children.map(item => item.hidden), [false, false, true, true]);
  const googleDay = grid.children.find(item => item.attributes['aria-label'] === `${prefix}-20, 1 event`);
  assert.equal(googleDay.children[1].textContent, 'Google');
  calendar.render();
  assert.equal(list.children.length, 4);
  const toolbar = host.children.find(item => item.className === 'international-combined-calendar').children[0];
  toolbar.children[2].click();
  const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  assert.match(requests.at(-1), new RegExp(`year=${next.getFullYear()}&month=${next.getMonth() + 1}$`));
  assert.equal(legacy.hidden, true);
  calendar.clear();
  assert.deepEqual(list.children, [legacy]);
});

function fixture() {
  const row = {
    connection_id: 'connection-1', email: 'tech@westlandhigh.school.nz',
    encrypted_tokens: encryptTokens({ accessToken: 'token', refreshToken: 'refresh',
      expiresAt: Date.now() + 3600000 }, key, 'international-shared-calendar'),
    selected_calendars: ['shared'], writable_calendar: 'shared'
  };
  const calls = [];
  const pool = { query: async (sql, params) => {
    if (sql.startsWith('SELECT * FROM international_google_calendar')) return { rows: [{ ...row }] };
    if (sql.includes('SET selected_calendars')) {
      row.selected_calendars = JSON.parse(params[1]);
      row.writable_calendar = params[2];
      return { rows: [{ connection_id: row.connection_id }] };
    }
    throw new Error(`Unexpected query: ${sql}`);
  } };
  const fetchImpl = async (target, options) => {
    const url = new URL(target);
    calls.push({ url, options });
    if (url.pathname.endsWith('/calendarList')) {
      return Response.json({ items: [
        { id: 'shared', summary: 'International', accessRole: 'owner' },
        { id: 'personal', summary: 'Personal', accessRole: 'owner' }
      ] });
    }
    if (url.pathname.endsWith('/calendars/shared/events') && options.method === 'POST') {
      return Response.json({ id: 'created' });
    }
    if (url.pathname.endsWith('/calendars/shared/events')) return Response.json({ items: [
      { id: 'visible', summary: 'Welcome', start: { date: '2026-09-04' }, end: { date: '2026-09-05' } },
      { id: 'private', summary: 'Private', visibility: 'private',
        start: { date: '2026-09-06' }, end: { date: '2026-09-07' } }
    ] });
    if (url.pathname.endsWith('/calendars/personal/events')) return Response.json({ items: [
      { id: 'sports', summary: 'Sports', start: { date: '2026-09-04' }, end: { date: '2026-09-05' } }
    ] });
    throw new Error(`Unexpected Google URL: ${url.pathname}`);
  };
  const kamar = async () => ({ events: [{ id: 'school', title: 'School', start: '2026-09-02',
    end: '2026-09-03', allDay: true }] });
  return { row, calls, service: createInternationalCalendarService({ env, pool, fetchImpl, kamar }) };
}

async function serverFor(router, run) {
  const app = express();
  app.use(express.json());
  app.use(router);
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  try { await run(`http://127.0.0.1:${server.address().port}`); }
  finally { await new Promise(resolve => server.close(resolve)); }
}

test('calendar reads only explicitly selected Google calendars plus KAMAR and omits private events', async () => {
  const { service, calls } = fixture();
  const result = await service.events(2026, 9);
  assert.deepEqual(result.events.map(event => event.title), ['School', 'Welcome']);
  assert.deepEqual(result.events.map(event => event.calendarType), ['kamar', 'international']);
  assert.deepEqual(result.calendars, [{ id: 'shared', title: 'International' }]);
  assert.equal(calls.filter(call => call.url.pathname.includes('/calendars/')).length, 1);
  assert.ok(calls.every(call => !call.url.pathname.includes('personal')));
  await assert.rejects(service.events(2026, 13), /valid month/);
});

test('calendar classifies other selected Google calendars separately from the International calendar', async () => {
  const { service } = fixture();
  await service.select(['shared', 'personal'], 'shared');
  const result = await service.events(2026, 9);
  assert.deepEqual(result.events.map(event => [event.title, event.calendarType]),
    [['School', 'kamar'], ['Welcome', 'international'], ['Sports', 'shared']]);
  await service.select(['shared'], null);
  const noTarget = await service.events(2026, 9);
  assert.equal(noTarget.events[1].calendarType, 'shared');
});

test('selection must be explicit and events can only be written to the selected editable calendar', async () => {
  const { service, calls } = fixture();
  await assert.rejects(service.select(['shared'], 'personal'), /valid shared calendars/);
  await assert.rejects(service.select(['1qispi3daad8tq9lps2t465o9h4reqt9@import.calendar.google.com'], null), /already included/);
  await service.select(['shared'], 'shared');
  await service.createEvent({ title: 'Orientation', description: '', location: '',
    start: '2026-09-01T00:00:00.000Z', end: '2026-09-01T01:00:00.000Z' });
  const write = calls.find(call => call.options.method === 'POST');
  assert.equal(write.url.pathname, '/calendar/v3/calendars/shared/events');
  assert.equal(JSON.parse(write.options.body).summary, 'Orientation');
  await service.createEvent({ title: 'Holiday', allDay: true, description: '', location: '',
    start: '2026-09-01', end: '2026-09-02' });
  const allDay = calls.filter(call => call.options.method === 'POST').at(-1);
  assert.deepEqual(JSON.parse(allDay.options.body).end, { date: '2026-09-03' });
  await assert.rejects(service.createEvent({ title: 'Invalid', allDay: true, description: '', location: '',
    start: '2026-02-31', end: '2026-03-01' }), /valid start and end/);
  await service.select([], null);
  await assert.rejects(service.createEvent({ title: 'No target', description: '', location: '',
    start: '2026-09-01T00:00:00.000Z', end: '2026-09-01T01:00:00.000Z' }), /not been selected/);
});

test('programme publishing sends only reviewed fields and retries use the same linked Google event', async () => {
  const row = {
    connection_id: 'connection-1', email: 'tech@westlandhigh.school.nz',
    encrypted_tokens: encryptTokens({ accessToken: 'token', refreshToken: 'refresh',
      expiresAt: Date.now() + 3600000 }, key, 'international-shared-calendar'),
    selected_calendars: ['shared'], writable_calendar: 'shared'
  };
  let event = null;
  const calls = [];
  const service = createInternationalCalendarService({
    env: { ...env, INTERNATIONAL_PROGRAMME_STAGING_SHEET_ID: 'abcdefghijklmnopqrstuvwxyz123456' },
    pool: { query: async () => ({ rows: [{ ...row }] }) },
    fetchImpl: async (target, options) => {
      const url = new URL(target);
      calls.push({ url, options });
      if (url.hostname === 'sheets.googleapis.com') return Response.json({ values: [['date', 'AM', 'private']] });
      if (url.pathname.endsWith('/calendarList')) return Response.json({ items: [
        { id: 'shared', summary: 'International', accessRole: 'owner' }
      ] });
      if (url.pathname.endsWith('/events/eventid')) {
        if (options.method === 'DELETE') { event = null; return new Response(null, { status: 204 }); }
        return event ? Response.json(event) : new Response(null, { status: 404 });
      }
      if (url.pathname.endsWith('/events') && options.method === 'POST') {
        event = { ...JSON.parse(options.body), etag: '"version"' };
        return Response.json(event);
      }
      throw new Error('Unexpected request');
    }
  });
  assert.deepEqual(await service.programmeRows(), [['date', 'AM', 'private']]);
  const record = { id: 'record', calendar_id: 'shared', google_event_id: 'eventid',
    title: 'Reviewed title', start_date: '2026-11-04', end_date: '2026-11-04',
    source_activity: 'confidential source note' };
  await service.programmeCreate(record);
  await service.programmeCreate(record);
  const posts = calls.filter(call => call.options.method === 'POST');
  assert.equal(posts.length, 1);
  assert.doesNotMatch(posts[0].options.body, /confidential source note/);
  assert.equal(JSON.parse(posts[0].options.body).summary, 'Reviewed title');
  await service.programmeRemove(record);
  assert.equal(event, null);
});

test('OAuth rejects a personal account and an invalid state before storing any connection', async () => {
  let writes = 0;
  const service = createInternationalCalendarService({ env,
    pool: { query: async () => { writes++; return { rows: [] }; } },
    fetchImpl: async url => new URL(url).hostname === 'oauth2.googleapis.com'
      ? Response.json({ access_token: 'access', refresh_token: 'refresh', expires_in: 3600, scope: SCOPES.join(' ') })
      : Response.json({ id: 'personal', email: 'person@example.org', verified_email: true })
  });
  const session = {};
  const url = new URL(service.connect(session, 'actor'));
  assert.equal(url.searchParams.get('redirect_uri'), 'https://app.example.org/international-school/calendar/callback');
  await assert.rejects(service.callback(session.internationalCalendar, 'actor', 'wrong', 'code'), /expired or was cancelled/);
  await assert.rejects(service.callback(session.internationalCalendar, 'actor', session.internationalCalendar.state, 'code'), /not a personal account/);
  assert.equal(writes, 0);
});

test('parent calendar requires a verified linked parent, not just a signed-in account', async () => {
  let allowed = false;
  let reads = 0;
  const router = createInternationalParentRouter({
    env: { INTERNATIONAL_PARENT_API_LIVE_ENABLED: 'true', INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED: 'true',
      INTERNATIONAL_GOOGLE_CALENDAR_ENABLED: 'true' },
    live: true,
    service: {
      verifyToken: async () => ({ uid: 'parent', email: 'parent@example.org', email_verified: true }),
      audienceAccess: async () => allowed
    },
    calendarService: { events: async () => { reads++; return { events: [], calendars: [] }; } }
  });
  await serverFor(router, async base => {
    const options = { headers: { Authorization: 'Bearer valid' } };
    assert.equal((await fetch(`${base}/shared/calendar?year=2026&month=9`, options)).status, 403);
    assert.equal(reads, 0);
    allowed = true;
    assert.equal((await fetch(`${base}/shared/calendar?year=2026&month=9`, options)).status, 200);
    assert.equal(reads, 1);
  });
});

test('only lead teachers and administrators can select calendars, while teachers may add events', async () => {
  let roles = ['teacher'];
  let writes = 0;
  const router = express.Router();
  router.use((req, res, next) => { req.user = { id: 'staff', is_active: true }; next(); });
  router.use(createLiveAccountReviewRouter({
    env: { INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED: 'true', INTERNATIONAL_CONTENT_REVIEW_LIVE_ENABLED: 'true',
      INTERNATIONAL_GOOGLE_CALENDAR_ENABLED: 'true' },
    authorise: async () => ({ roles: [], module_roles: roles }),
    calendarService: { status: async () => ({ connected: false }), createEvent: async () => { writes++; } }
  }));
  await serverFor(router, async base => {
    assert.equal((await fetch(`${base}/calendar/settings`)).status, 403);
    const result = await fetch(`${base}/calendar/events`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
    });
    assert.equal(result.status, 200);
    assert.equal(writes, 1);
    roles = ['lead-teacher'];
    assert.equal((await fetch(`${base}/calendar/settings`)).status, 200);
  });
});

test('programme review routes reject unauthorised school users before accessing spreadsheet data', async () => {
  let roles = ['student'];
  const router = express.Router();
  router.use((req, res, next) => { req.user = { id: 'user', is_active: true }; next(); });
  router.use(createLiveAccountReviewRouter({
    env: { INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED: 'true', INTERNATIONAL_CONTENT_REVIEW_LIVE_ENABLED: 'true',
      INTERNATIONAL_GOOGLE_CALENDAR_ENABLED: 'true', INTERNATIONAL_PROGRAMME_CALENDAR_ENABLED: 'true' },
    authorise: async () => ({ roles: [], module_roles: roles }),
    calendarService: { programmeRows: async () => { throw new Error('must not read source'); } }
  }));
  await serverFor(router, async base => {
    for (const role of ['student', 'technician']) {
      roles = [role];
      assert.equal((await fetch(`${base}/calendar/programme`)).status, 403);
      assert.equal((await fetch(`${base}/calendar/programme`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
      })).status, 403);
    }
  });
});
