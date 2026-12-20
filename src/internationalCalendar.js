const crypto = require('node:crypto');
const { encryptTokens, decryptTokens } = require('./googleTokens');
const { createInternationalPool, requireCutover } = require('./internationalDatabase');
const { nzMidnight } = require('./legacy/teacher-planner/googleCalendar');
const { loadCalendar } = require('./legacy/teacher-planner/kamarCalendar');

const SCOPES = [
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/spreadsheets.readonly'
];
const TOKEN_OWNER = 'international-shared-calendar';
const ACCOUNT = 'tech@westlandhigh.school.nz';
const KAMAR_SUBSCRIPTION = '1qispi3daad8tq9lps2t465o9h4reqt9@import.calendar.google.com';

class InternationalCalendarError extends Error {
  constructor(message, status = 503) {
    super(message);
    this.status = status;
  }
}

function configFor(env) {
  const credentials = [env.GOOGLE_CALENDAR_CLIENT_ID, env.GOOGLE_CALENDAR_CLIENT_SECRET, env.GOOGLE_CALENDAR_TOKEN_KEY];
  if (credentials.some(value => !value)) throw new InternationalCalendarError('Google Calendar is not configured.');
  const key = Buffer.from(credentials[2], 'base64');
  if (key.length !== 32 || key.toString('base64') !== credentials[2]) {
    throw new InternationalCalendarError('The Google Calendar token key is invalid.');
  }
  let base;
  try { base = new URL(env.APP_BASE_URL || env.RENDER_EXTERNAL_URL); }
  catch { throw new InternationalCalendarError('The application URL is not configured.'); }
  if (base.protocol !== 'https:' || base.username || base.password || base.pathname !== '/' || base.search || base.hash) {
    throw new InternationalCalendarError('Google Calendar requires an HTTPS application origin.');
  }
  return { clientId: credentials[0], clientSecret: credentials[1], key,
    redirectUri: new URL('/international-school/calendar/callback', base).href };
}

function validMonth(year, month) {
  return Number.isInteger(year) && year >= 2000 && year <= 2100 &&
    Number.isInteger(month) && month >= 1 && month <= 12;
}

function bounds(year, month) {
  if (!validMonth(year, month)) throw new InternationalCalendarError('Choose a valid month and year.', 400);
  const start = `${year}-${String(month).padStart(2, '0')}-01`;
  const end = month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, '0')}-01`;
  return { start, end };
}

function googleEvent(event, calendar) {
  if (event.status === 'cancelled' || event.visibility === 'private') return null;
  const allDay = Boolean(event.start?.date);
  const start = allDay ? event.start.date : event.start?.dateTime;
  const end = allDay ? event.end?.date : event.end?.dateTime;
  if (typeof event.id !== 'string' || typeof start !== 'string' || typeof end !== 'string' ||
      !Number.isFinite(Date.parse(start)) || !Number.isFinite(Date.parse(end)) || Date.parse(end) <= Date.parse(start)) {
    throw new InternationalCalendarError('Google returned an event with invalid dates.');
  }
  return { id: `${calendar.id}:${event.id}`, title: event.summary || 'Untitled event', start, end, allDay,
    description: typeof event.description === 'string' ? event.description : '',
    location: typeof event.location === 'string' ? event.location : '', source: calendar.summary };
}

function createInternationalCalendarService({ env = process.env, pool, fetchImpl = fetch, kamar = loadCalendar } = {}) {
  let database = pool;
  const db = () => {
    if (!database) {
      if (env.INTERNATIONAL_POSTGRES_CONTENT_ENABLED !== 'true') {
        throw new InternationalCalendarError('International calendar storage is not available.');
      }
      database = requireCutover(createInternationalPool(env));
    }
    return database;
  };
  const read = async () => (await db().query('SELECT * FROM international_google_calendar WHERE singleton=true')).rows[0];
  async function google(url, options = {}, allowNotFound = false) {
    let response;
    try { response = await fetchImpl(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(15000) }); }
    catch { throw new InternationalCalendarError('Google Calendar could not be reached.'); }
    if (allowNotFound && response.status === 404) return null;
    if (!response.ok) {
      if ([400, 401].includes(response.status)) throw new InternationalCalendarError('Google access expired or was revoked. Reconnect the system account.', 409);
      if (response.status === 403) throw new InternationalCalendarError('Google denied calendar access. Check the Calendar API, consent and school policy.', 403);
      throw new InternationalCalendarError('Google Calendar is temporarily unavailable.');
    }
    if (response.status === 204) return null;
    try { return await response.json(); }
    catch { throw new InternationalCalendarError('Google returned an unreadable response.'); }
  }
  const tokenRequest = (config, values) => google('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret, ...values }).toString()
  });
  async function access(row, config) {
    const stored = decryptTokens(row.encrypted_tokens, config.key, TOKEN_OWNER);
    if (stored.expiresAt > Date.now() + 60000) return stored.accessToken;
    const result = await tokenRequest(config, { grant_type: 'refresh_token', refresh_token: stored.refreshToken });
    if (typeof result.access_token !== 'string' || !Number.isFinite(result.expires_in) || result.expires_in <= 0) {
      throw new InternationalCalendarError('Google did not renew calendar access. Reconnect the system account.', 409);
    }
    const tokens = { ...stored, accessToken: result.access_token, refreshToken: result.refresh_token || stored.refreshToken,
      expiresAt: Date.now() + result.expires_in * 1000 };
    const saved = await db().query(`UPDATE international_google_calendar SET encrypted_tokens=$2,updated_at=now()
      WHERE singleton=true AND connection_id=$1 RETURNING connection_id`,
    [row.connection_id, encryptTokens(tokens, config.key, TOKEN_OWNER)]);
    if (!saved.rows.length) throw new InternationalCalendarError('The Google connection changed. Reload the calendar.', 409);
    return tokens.accessToken;
  }
  async function pages(path, token, params, limit = 20) {
    const items = [];
    const seen = new Set();
    let pageToken;
    for (let page = 0; page < limit; page++) {
      const url = new URL(`https://www.googleapis.com/calendar/v3/${path}`);
      for (const [key, value] of Object.entries({ ...params, ...(pageToken ? { pageToken } : {}) })) url.searchParams.set(key, value);
      const result = await google(url.href, { headers: { Authorization: `Bearer ${token}` } });
      if ((!Array.isArray(result.items) && result.items !== undefined) ||
          (result.items === undefined && !['calendar#events', 'calendar#calendarList'].includes(result.kind))) {
        throw new InternationalCalendarError('Google returned an invalid calendar response.');
      }
      if (result.items) items.push(...result.items);
      if (!result.nextPageToken) return items;
      if (seen.has(result.nextPageToken)) throw new InternationalCalendarError('Google returned a repeated page token.');
      seen.add(result.nextPageToken);
      pageToken = result.nextPageToken;
    }
    throw new InternationalCalendarError('The calendar contains too many results to display completely.');
  }
  async function calendars(token) {
    const list = await pages('users/me/calendarList', token, { maxResults: '250', minAccessRole: 'reader' });
    return list.filter(item => !item.deleted && typeof item.id === 'string')
      .map(item => ({ id: item.id, summary: item.summaryOverride || item.summary || item.id, accessRole: item.accessRole }));
  }
  async function unchanged(row) {
    const current = await read();
    if (!current || current.connection_id !== row.connection_id ||
        JSON.stringify(current.selected_calendars) !== JSON.stringify(row.selected_calendars) ||
        current.writable_calendar !== row.writable_calendar) {
      throw new InternationalCalendarError('The calendar selection changed. Reload the page.', 409);
    }
  }
  async function status() {
    const config = configFor(env);
    const row = await read();
    if (!row) return { connected: false };
    const list = await calendars(await access(row, config));
    await unchanged(row);
    return { connected: true, email: row.email, calendars: list,
      selected: row.selected_calendars, writable: row.writable_calendar };
  }
  function connect(session, actorId) {
    const config = configFor(env);
    const state = crypto.randomBytes(32).toString('base64url');
    const verifier = crypto.randomBytes(32).toString('base64url');
    session.internationalCalendar = { state, verifier, actorId, started: Date.now() };
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    for (const [key, value] of Object.entries({
      client_id: config.clientId, redirect_uri: config.redirectUri, response_type: 'code', scope: SCOPES.join(' '),
      state, access_type: 'offline', prompt: 'consent select_account', login_hint: ACCOUNT,
      code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256'
    })) url.searchParams.set(key, value);
    return url.href;
  }
  async function callback(pending, actorId, state, code) {
    const config = configFor(env);
    if (!pending || pending.actorId !== actorId || Date.now() - pending.started > 600000 ||
        typeof state !== 'string' || state !== pending.state || typeof code !== 'string' || !code || code.length > 4096) {
      throw new InternationalCalendarError('The Google connection expired or was cancelled. Start again.', 403);
    }
    const result = await tokenRequest(config, { code, code_verifier: pending.verifier,
      redirect_uri: config.redirectUri, grant_type: 'authorization_code' });
    const granted = new Set((result.scope || '').split(' '));
    if (!SCOPES.every(scope => granted.has(scope)) || typeof result.access_token !== 'string' ||
        typeof result.refresh_token !== 'string' || !Number.isFinite(result.expires_in) || result.expires_in <= 0) {
      throw new InternationalCalendarError('Google did not grant all permissions and offline access.', 403);
    }
    const profile = await google('https://www.googleapis.com/oauth2/v2/userinfo', {
      headers: { Authorization: `Bearer ${result.access_token}` }
    });
    if (profile.verified_email !== true || profile.email?.toLowerCase() !== ACCOUNT || typeof profile.id !== 'string') {
      throw new InternationalCalendarError('Connect the WHS Technology system account, not a personal account.', 403);
    }
    const tokens = encryptTokens({ accessToken: result.access_token, refreshToken: result.refresh_token,
      expiresAt: Date.now() + result.expires_in * 1000 }, config.key, TOKEN_OWNER);
    await db().query(`INSERT INTO international_google_calendar
      (singleton,connection_id,google_subject,email,encrypted_tokens,selected_calendars,writable_calendar)
      VALUES (true,$1,$2,$3,$4,'[]'::jsonb,NULL)
      ON CONFLICT(singleton) DO UPDATE SET connection_id=EXCLUDED.connection_id,
      selected_calendars=CASE WHEN international_google_calendar.google_subject=EXCLUDED.google_subject
        THEN international_google_calendar.selected_calendars ELSE '[]'::jsonb END,
      writable_calendar=CASE WHEN international_google_calendar.google_subject=EXCLUDED.google_subject
        THEN international_google_calendar.writable_calendar ELSE NULL END,
      google_subject=EXCLUDED.google_subject,email=EXCLUDED.email,encrypted_tokens=EXCLUDED.encrypted_tokens,
      updated_at=now()`,
    [crypto.randomUUID(), profile.id, profile.email.toLowerCase(), tokens]);
  }
  async function select(selected, writable) {
    if (!Array.isArray(selected) || selected.length > 10 || selected.some(id => typeof id !== 'string' || !id || id.length > 512) ||
        new Set(selected).size !== selected.length || (writable !== null && !selected.includes(writable))) {
      throw new InternationalCalendarError('Choose valid shared calendars and a writable calendar.', 400);
    }
    if (selected.includes(KAMAR_SUBSCRIPTION)) {
      throw new InternationalCalendarError('KAMAR is already included separately. Do not select its Google subscription.', 400);
    }
    const config = configFor(env);
    const row = await read();
    if (!row) throw new InternationalCalendarError('Connect the system account first.', 409);
    const list = await calendars(await access(row, config));
    if (selected.some(id => !list.some(item => item.id === id)) ||
        (writable && !list.some(item => item.id === writable && ['owner', 'writer'].includes(item.accessRole)))) {
      throw new InternationalCalendarError('A chosen calendar is unavailable or cannot be edited.', 409);
    }
    const saved = await db().query(`UPDATE international_google_calendar
      SET selected_calendars=$2,writable_calendar=$3,updated_at=now()
      WHERE singleton=true AND connection_id=$1 AND selected_calendars=$4::jsonb
        AND writable_calendar IS NOT DISTINCT FROM $5 RETURNING connection_id`,
    [row.connection_id, JSON.stringify(selected), writable, JSON.stringify(row.selected_calendars), row.writable_calendar]);
    if (!saved.rows.length) throw new InternationalCalendarError('The Google connection or calendar selection changed. Reload the page.', 409);
  }
  async function events(year, month) {
    const { start, end } = bounds(year, month);
    const school = await kamar(year, month);
    const config = configFor(env);
    const row = await read();
    if (!row || !row.selected_calendars.length) throw new InternationalCalendarError('The shared International Google calendar has not been selected.');
    const token = await access(row, config);
    const list = await calendars(token);
    const selected = row.selected_calendars.map(id => list.find(item => item.id === id));
    if (selected.some(item => !item)) throw new InternationalCalendarError('A selected calendar is no longer available. Ask staff to review the selection.', 409);
    const result = (await Promise.all(selected.map(async calendar => {
      const items = await pages(`calendars/${encodeURIComponent(calendar.id)}/events`, token, {
        timeMin: nzMidnight(start), timeMax: nzMidnight(end), timeZone: 'Pacific/Auckland',
        singleEvents: 'true', orderBy: 'startTime', showDeleted: 'false', maxResults: '2500'
      }, 4);
      return items.map(item => googleEvent(item, calendar)).filter(Boolean)
        .map(event => ({ ...event, calendarType: calendar.id === row.writable_calendar ? 'international' : 'shared' }));
    }))).flat();
    await unchanged(row);
    return { events: [...school.events.map(event => ({ ...event, source: 'KAMAR', calendarType: 'kamar' })), ...result],
      calendars: selected.map(item => ({ id: item.id, title: item.summary })) };
  }
  async function createEvent(input) {
    const allDay = input?.allDay === true;
    const day = value => typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) &&
      value >= '2000-01-01' && value <= '2100-12-31' &&
      Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
    const instant = value => typeof value === 'string' &&
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
      Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
    if (!input || typeof input.title !== 'string' || !input.title.trim() || input.title.length > 200 ||
        typeof input.description !== 'string' || input.description.length > 10000 ||
        typeof input.location !== 'string' || input.location.length > 500 ||
        (input.allDay !== undefined && typeof input.allDay !== 'boolean') ||
        (allDay ? (!day(input.start) || !day(input.end) || input.end < input.start) :
          (!instant(input.start) || !instant(input.end) || Date.parse(input.end) <= Date.parse(input.start)))) {
      throw new InternationalCalendarError('Enter an event title and valid start and end times.', 400);
    }
    const config = configFor(env);
    const row = await read();
    if (!row?.writable_calendar || !row.selected_calendars.includes(row.writable_calendar)) {
      throw new InternationalCalendarError('An editable International calendar has not been selected.', 409);
    }
    const token = await access(row, config);
    const list = await calendars(token);
    if (!list.some(item => item.id === row.writable_calendar && ['owner', 'writer'].includes(item.accessRole))) {
      throw new InternationalCalendarError('The selected International calendar is no longer editable.', 409);
    }
    await unchanged(row);
    const last = allDay ? new Date(`${input.end}T00:00:00Z`) : null;
    if (last) last.setUTCDate(last.getUTCDate() + 1);
    await google(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(row.writable_calendar)}/events`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ summary: input.title.trim(), description: input.description, location: input.location,
        start: allDay ? { date: input.start } : { dateTime: input.start },
        end: allDay ? { date: last.toISOString().slice(0, 10) } : { dateTime: input.end } })
    });
  }

  async function programmeRows() {
    const sheet = env.INTERNATIONAL_PROGRAMME_STAGING_SHEET_ID;
    if (typeof sheet !== 'string' || !/^[a-zA-Z0-9_-]{20,200}$/.test(sheet)) {
      throw new InternationalCalendarError('The private programme review spreadsheet is not configured.', 409);
    }
    const config = configFor(env);
    const row = await read();
    if (!row) throw new InternationalCalendarError('Connect the WHS Technology account first.', 409);
    const token = await access(row, config);
    const range = encodeURIComponent("'Sheet1'!A:C");
    let result;
    try {
      result = await google(`https://sheets.googleapis.com/v4/spreadsheets/${sheet}/values/${range}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
    } catch (error) {
      if (error instanceof InternationalCalendarError && error.status === 403) {
        throw new InternationalCalendarError('Google denied spreadsheet access. Enable the Sheets API and reconnect the WHS Technology account.', 403);
      }
      throw error;
    }
    if (!result || (result.values !== undefined && (!Array.isArray(result.values) || result.values.length > 10000))) {
      throw new InternationalCalendarError('Google returned an invalid programme spreadsheet.');
    }
    await unchanged(row);
    return result.values || [];
  }

  async function programmeTarget(expected) {
    const config = configFor(env);
    const row = await read();
    if (!row?.writable_calendar || !row.selected_calendars.includes(row.writable_calendar) ||
        (expected && expected !== row.writable_calendar)) {
      throw new InternationalCalendarError('The selected International calendar changed. Review the calendar settings.', 409);
    }
    const token = await access(row, config);
    const list = await calendars(token);
    if (!list.some(item => item.id === row.writable_calendar && ['owner', 'writer'].includes(item.accessRole))) {
      throw new InternationalCalendarError('The selected International calendar is no longer editable.', 409);
    }
    await unchanged(row);
    return { row, token, id: row.writable_calendar };
  }

  async function programmeCreate(record) {
    const target = await programmeTarget(record.calendar_id);
    const url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(target.id)}/events/${encodeURIComponent(record.google_event_id)}`;
    const headers = { Authorization: `Bearer ${target.token}` };
    const existing = await google(url, { headers }, true);
    const last = new Date(`${record.end_date}T00:00:00Z`);
    last.setUTCDate(last.getUTCDate() + 1);
    const end = last.toISOString().slice(0, 10);
    if (existing) {
      if (existing.extendedProperties?.private?.internationalProgrammeId !== record.id ||
          existing.summary !== record.title || existing.start?.date !== record.start_date || existing.end?.date !== end) {
        throw new InternationalCalendarError('The linked Google event changed. Check Google Calendar before retrying.', 409);
      }
      return;
    }
    await unchanged(target.row);
    await google(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(target.id)}/events`, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: record.google_event_id, summary: record.title,
        start: { date: record.start_date }, end: { date: end },
        extendedProperties: { private: { internationalProgrammeId: record.id } } })
    });
  }

  async function programmeRemove(record) {
    const target = await programmeTarget(record.calendar_id);
    const url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(target.id)}/events/${encodeURIComponent(record.google_event_id)}`;
    const headers = { Authorization: `Bearer ${target.token}` };
    const existing = await google(url, { headers }, true);
    if (!existing) return;
    if (existing.extendedProperties?.private?.internationalProgrammeId !== record.id ||
        typeof existing.etag !== 'string' || !existing.etag) {
      throw new InternationalCalendarError('The linked Google event could not be verified. Check Google Calendar.', 409);
    }
    await unchanged(target.row);
    await google(url, { method: 'DELETE', headers: { ...headers, 'If-Match': existing.etag } }, true);
  }

  return { status, connect, callback, select, events, createEvent, programmeRows,
    programmeTarget, programmeCreate, programmeRemove };
}

module.exports = { createInternationalCalendarService, InternationalCalendarError, bounds, googleEvent, SCOPES };
