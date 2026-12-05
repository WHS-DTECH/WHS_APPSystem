const { parseTimetable } = require('../../learningAreaTimetable');
const { subjectFamily, teacherClassCodes } = require('../../studentTracker');
const { loadPublicationContributors } = require('../../learningAreaPublicationContributors');
const { isDeepStrictEqual } = require('node:util');
const { randomUUID } = require('node:crypto');

const TYPES = ['school-start', 'school-end', 'technology-start', 'technology-end', 'leave', 'cover', 'reduced-allocation', 'continuation'];
const ACTING_ROLES = ['Principal', 'Deputy Principal', 'Assistant Principal', 'APL'];
const failure = (message, status = 400) => Object.assign(new Error(message), { status });
const empty = () => ({ events: [], alerts: {}, technologyEver: false });
const ordinal = ({ year, term }) => year * 4 + term;
const period = value => Number.isInteger(value.year) && value.year >= 2000 && value.year <= 2100 &&
  Number.isInteger(value.term) && value.term >= 1 && value.term <= 4;
const key = value => String(value || '').trim().toUpperCase();
const technology = new Set(['DTECH', 'COMP', 'DVC', 'FOOD', 'TEXTILES', 'WOOD', 'DTONLINE', 'MPROG']);

async function initialize(query) {
  await query(`CREATE TABLE IF NOT EXISTS kamar_staff_profiles (
    staff_id bigint PRIMARY KEY, data jsonb NOT NULL, version integer NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS kamar_staff_history_state (
    id boolean PRIMARY KEY DEFAULT true CHECK (id), data jsonb NOT NULL);
    INSERT INTO kamar_staff_history_state(id,data) VALUES(true,'{}') ON CONFLICT DO NOTHING`);
}

function timetableEvidence(person, staff, timetables) {
  const code = key(person.code);
  if (!code || staff.filter(item => key(item.code) === code).length !== 1) {
    return { value: null, error: 'A unique KAMAR staff code is needed to check the timetable.' };
  }
  const matches = timetables.filter(row => key(row.teacher) === code);
  if (!matches.length) return { value: false };
  if (matches.length !== 1) return { value: null, error: 'More than one timetable matches this staff code.' };
  try {
    const periods = parseTimetable(matches[0].data).filter(row => row.label.startsWith('Period '));
    if (!periods.length) return { value: null, error: 'No recognised teaching periods were supplied. Review the timetable upload.' };
    const cells = periods.flatMap(row => row.cells);
    const codes = staff.map(item => ({ code: key(item.code) }));
    return { value: cells.some(cell => teacherClassCodes(cell, codes, [])
      .codes.some(code => technology.has(subjectFamily(code)))) };
  } catch (error) {
    console.warn('Staffing history could not interpret a KAMAR timetable:', error.code || error.name);
    return { value: null, error: 'The timetable could not be checked. Review the KAMAR period columns.' };
  }
}

function reconcile(previous, staff, timetables, state, coordinates, { staffImport, fullTimetable }) {
  if (!period(coordinates)) throw failure('Staffing history needs the upload effective year and term.');
  const profiles = new Map(previous.map(row => [String(row.staff_id), structuredClone(row.data)]));
  const currentPeriod = ordinal(coordinates);
  const freshStaff = staffImport && currentPeriod >= (state.staffPeriod || 0);
  const freshTimetable = timetables.length > 0 && currentPeriod >= (state.technologyPeriod || 0);
  for (const person of staff) {
    const id = String(person.id), known = profiles.has(id), data = profiles.get(id) || empty();
    const present = person.status === 'Current';
    const alert = (name, message) => { data.alerts[name] = { ...coordinates, message }; };
    const first = (type, suffix) => {
      const eventId = id + ':' + suffix;
      if (!data.events.some(event => event.id === eventId)) data.events.push({
        id: eventId, type, ...coordinates, role: '', publicationText: '', context: '',
        source: 'KAMAR first observed', confirmed: true
      });
    };
    if (freshStaff) {
      if (!known && present && state.staffInitialized) first('school-start', 'school-first');
      if (known && data.present === true && !present) alert('missing-school',
        'Missing from Staff.csv. Confirm school departure, Technology departure or temporary leave; no end term has been recorded.');
      if (present) delete data.alerts['missing-school'];
      data.present = present;
    }
    if (present && freshTimetable) {
      const evidence = timetableEvidence(person, staff, timetables);
      if (evidence.error) {
        alert('timetable-unreadable', evidence.error);
      } else {
        delete data.alerts['timetable-unreadable'];
        const hasRow = timetables.some(row => key(row.teacher) === key(person.code));
        if (evidence.value === true) {
          if (!data.technologyEver && (data.technologyPresent === false ||
              data.events.some(event => event.id === id + ':school-first'))) first('technology-start', 'technology-first');
          data.technologyEver = true;
          data.technologyPresent = true;
          delete data.alerts['missing-technology'];
        } else if (hasRow || fullTimetable) {
          if (data.technologyPresent === true) alert('missing-technology',
            'No Technology teaching assignment in this upload. Confirm the change; no departure or leave has been recorded.');
          data.technologyPresent = false;
        }
      }
    }
    profiles.set(id, data);
  }
  return { profiles, state: { ...state,
    ...(freshStaff ? { staffInitialized: true, staffPeriod: currentPeriod } : {}),
    ...(freshTimetable ? { technologyPeriod: currentPeriod } : {})
  } };
}

async function syncStaffingHistory(client, coordinates, options) {
  await initialize((...args) => client.query(...args));
  const state = (await client.query('SELECT data FROM kamar_staff_history_state WHERE id=true')).rows[0].data;
  const previous = (await client.query('SELECT staff_id::text AS staff_id,data,version FROM kamar_staff_profiles')).rows;
  const staff = (await client.query('SELECT id::text AS id,code,status FROM staff_upload')).rows;
  const timetables = (await client.query(`SELECT teacher,data FROM timetable_upload
    WHERE status='Current' AND upload_year=$1 AND regexp_replace(upload_term,'^Term\\s*','','i')=$2`,
  [coordinates.year, String(coordinates.term)])).rows;
  const result = reconcile(previous, staff, timetables, state, coordinates, options);
  for (const [id, data] of result.profiles) {
    await client.query(`INSERT INTO kamar_staff_profiles(staff_id,data,version) VALUES($1,$2,1)
      ON CONFLICT(staff_id) DO UPDATE SET data=EXCLUDED.data,version=kamar_staff_profiles.version+1
      WHERE kamar_staff_profiles.data IS DISTINCT FROM EXCLUDED.data`, [id, data]);
  }
  await client.query('UPDATE kamar_staff_history_state SET data=$1 WHERE id=true', [result.state]);
}

function validateEvents(input, existing) {
  if (!Array.isArray(input) || input.length > 100) throw failure('Record up to 100 staffing history entries.');
  const seen = new Set();
  return input.map(value => {
    if (!value || typeof value !== 'object' || !TYPES.includes(value.type) || !period(value) ||
        typeof value.id !== 'string' || seen.has(value.id) ||
        (!existing.some(event => event.id === value.id) && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value.id))) {
      throw failure('Each history entry needs a unique identifier, event type, year and term.');
    }
    seen.add(value.id);
    const old = existing.find(event => event.id === value.id);
    const event = { id: value.id, type: value.type, year: value.year, term: value.term, confirmed: true,
      source: old?.source || 'HOLA confirmed' };
    if (old && (old.year !== value.year || old.term !== value.term || old.type !== value.type ||
        old.endYear !== value.endYear || old.endTerm !== value.endTerm)) event.source = 'HOLA corrected';
    for (const field of ['role', 'context', 'publicationText']) {
      if (typeof value[field] !== 'string' || value[field].length > 2000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value[field])) {
        throw failure('Use plain text of up to 2,000 characters for staffing details.');
      }
      event[field] = value[field].trim();
    }
    if (value.type === 'reduced-allocation') {
      if (!ACTING_ROLES.includes(value.actingRole)) throw failure('Choose the confirmed acting role for a reduced time allocation.');
      event.actingRole = value.actingRole;
      if (old && old.actingRole !== event.actingRole) event.source = 'HOLA corrected';
    }
    if (value.endYear != null || value.endTerm != null) {
      if (!['leave', 'cover', 'technology-start', 'reduced-allocation'].includes(value.type) ||
          !period({ year: value.endYear, term: value.endTerm }) ||
          ordinal({ year: value.endYear, term: value.endTerm }) < ordinal(value)) {
        throw failure('A temporary staffing end period must be on or after its start.');
      }
      event.endYear = value.endYear; event.endTerm = value.endTerm;
    }
    if (value.type === 'continuation') {
      if (!['continuing', 'returning'].includes(value.plan)) throw failure('Choose continuing or returning.');
      event.plan = value.plan;
    }
    return event;
  });
}

async function transaction(pool, action) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(1377474883)');
    const result = await action(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}

function createStaffingHistory({ pool, teachingAssignments = loadPublicationContributors }) {
  let ready;
  const init = () => ready ||= transaction(pool, client => initialize((...args) => client.query(...args)))
    .catch(error => { ready = null; throw error; });
  const allowed = (req, row) => req.canViewStaffOverview
    ? row.data.technologyEver || row.data.technologyProfile || req.team.people.some(person => person.id === row.id &&
      person.departments.some(name => key(name) === 'TECHNOLOGY'))
    : row.id === req.team.myId;
  async function list(req) {
    await init();
    const rows = (await pool.query(`SELECT s.id::text AS id,s.code,s.status,
      trim(concat_ws(' ',s.first_name,s.last_name)) AS name,
      coalesce(p.data,'{"events":[],"alerts":{},"technologyEver":false}'::jsonb) AS data,
      coalesce(p.version,0) AS version
      FROM staff_upload s LEFT JOIN kamar_staff_profiles p ON p.staff_id=s.id ORDER BY s.last_name,s.first_name`)).rows;
    return rows.filter(row => allowed(req, row)).map(row => ({ ...row, editable: Boolean(req.canViewStaffOverview) }));
  }
  async function save(req, id, input) {
    if (!req.canViewStaffOverview) throw failure('Verified Technology HOLA access required.', 403);
    const person = (await list(req)).find(row => row.id === id);
    if (!person) throw failure('Staff Profile not found or not authorised.', 404);
    if (!Number.isInteger(input.version) || input.version !== person.version) throw failure('Staff Profile changed. Reload before saving.', 409);
    const events = validateEvents(input.events, person.data.events);
    if (!Array.isArray(input.dismissAlerts) || input.dismissAlerts.some(key => !Object.hasOwn(person.data.alerts, key))) {
      throw failure('Choose current review flags to acknowledge.');
    }
    return transaction(pool, async client => {
      const data = { ...person.data, events,
        technologyProfile: true,
        technologyEver: person.data.technologyEver || events.some(event => ['technology-start', 'technology-end', 'leave', 'cover', 'reduced-allocation'].includes(event.type)),
        confirmedBy: req.user.id, confirmedAt: new Date().toISOString() };
      for (const name of input.dismissAlerts) delete data.alerts[name];
      const result = await client.query(`INSERT INTO kamar_staff_profiles(staff_id,data,version) VALUES($1,$2,1)
        ON CONFLICT(staff_id) DO UPDATE SET data=EXCLUDED.data,version=kamar_staff_profiles.version+1
        WHERE kamar_staff_profiles.version=$3 RETURNING version`, [id, data, input.version]);
      if (!result.rows.length) throw failure('Staff Profile changed. Reload before saving.', 409);
      return { ...person, data, version: result.rows[0].version };
    });
  }
  async function compare(req, year) {
    if (!req.canViewStaffOverview) throw failure('Verified Technology HOLA access required.', 403);
    if (!period({ year, term: 1 })) throw failure('Choose a valid comparison year.');
    await init();
    return transaction(pool, async client => {
      const source = await teachingAssignments(year, (...args) => client.query(...args));
      const previous = (await client.query('SELECT staff_id::text AS staff_id,data,version FROM kamar_staff_profiles')).rows;
      const profiles = new Map(previous.map(row => [row.staff_id, row.data]));
      const teaching = new Map();
      for (const people of Object.values(source.disciplines)) {
        for (const person of people) {
          const terms = teaching.get(person.id) || new Set();
          person.terms.forEach(term => terms.add(term));
          teaching.set(person.id, terms);
        }
      }
      for (const [id, data] of profiles) {
        if (data.timetableEvidence?.[year] && !teaching.has(id)) teaching.set(id, new Set());
      }
      let changedProfiles = 0;
      for (const [id, terms] of teaching) {
        const observed = [...terms].sort(), firstTerm = observed[0] || null;
        const evidence = { terms: observed, coveredTerms: source.coveredTerms,
          firstTerm, complete: source.status === 'verified', warnings: source.warnings };
        const old = profiles.get(id) || empty();
        if (isDeepStrictEqual(old.timetableEvidence?.[year], evidence)) continue;
        const data = structuredClone(old);
        data.technologyEver = true;
        data.timetableEvidence = { ...data.timetableEvidence, [year]: evidence };
        const arrivalKey = 'timetable-first-' + year, gapKey = 'timetable-gap-' + year;
        delete data.alerts[arrivalKey]; delete data.alerts[gapKey];
        if (firstTerm > 1 && !data.events.some(event => event.confirmed &&
            ['technology-start', 'cover'].includes(event.type) && ordinal(event) <= ordinal({ year, term: firstTerm }))) {
          data.alerts[arrivalKey] = { year, term: firstTerm,
            message: `First recorded Technology teaching in the saved ${year} timetables: Term ${firstTerm}. Confirm a Technology start, temporary cover or earlier history; this does not establish a WHS joining date.` };
        }
        const gaps = source.coveredTerms.filter(term => (firstTerm === null || term > firstTerm) && !terms.has(term));
        if (gaps.length && evidence.complete) data.alerts[gapKey] = { year, term: gaps[0],
          message: `No Technology teaching recorded in Term(s) ${gaps.join(', ')} in the saved ${year} timetables. Confirm the reason; no departure or leave has been recorded.` };
        await client.query(`INSERT INTO kamar_staff_profiles(staff_id,data,version) VALUES($1,$2,1)
          ON CONFLICT(staff_id) DO UPDATE SET data=EXCLUDED.data,version=kamar_staff_profiles.version+1
          WHERE kamar_staff_profiles.data IS DISTINCT FROM EXCLUDED.data`, [id, data]);
        changedProfiles++;
      }
      return { year, coveredTerms: source.coveredTerms, warnings: source.warnings, changedProfiles };
    });
  }
  async function confirmChange(req, id, input) {
    if (!req.canViewStaffOverview) throw failure('Verified Technology HOLA access required.', 403);
    if (!period(input) || !['technology-start', 'cover', 'leave', 'technology-end', 'school-end', 'reduced-allocation'].includes(input.type) ||
        typeof input.role !== 'string' || !input.role.trim() || input.role.length > 200) {
      throw failure('Choose a staffing change, year and effective term, and enter a teaching area or role (up to 200 characters).');
    }
    if (input.type === 'reduced-allocation' && !ACTING_ROLES.includes(input.actingRole)) {
      throw failure('Choose the confirmed acting role for a reduced time allocation.');
    }
    const arrival = ['technology-start', 'cover'].includes(input.type);
    const person = (await list(req)).find(row => row.id === id);
    if (!person) throw failure('Staff Profile not found or not authorised.', 404);
    if (!Number.isInteger(input.version) || input.version !== person.version) throw failure('Staff Profile changed. Refresh profile suggestions before confirming.', 409);
    const group = arrival ? ['technology-start', 'cover'] : [input.type];
    const changes = person.data.events.filter(event => event.year === input.year && group.includes(event.type));
    if (changes.length > 1) throw failure('This person has multiple staffing changes of this kind this year. Update the correct entry in Staff Profiles.', 409);
    const previous = changes[0];
    const event = { ...(previous || { id: randomUUID(), context: '', publicationText: '' }),
      year: input.year, term: input.term, type: input.type, role: input.role.trim(),
      ...(input.type === 'reduced-allocation' ? { actingRole: input.actingRole } : {}) };
    const flag = input.type === 'reduced-allocation' ? null : (arrival ? 'timetable-first-' : 'timetable-gap-') + input.year;
    const dismissAlerts = flag && person.data.alerts[flag] && input.term <= person.data.alerts[flag].term ? [flag] : [];
    if (previous?.confirmed && !dismissAlerts.length && ['year', 'term', 'type', 'role', 'actingRole'].every(field => previous[field] === event[field])) return person;
    const events = previous ? person.data.events.map(item => item.id === previous.id ? event : item) : [...person.data.events, event];
    return save(req, id, { version: input.version, events,
      dismissAlerts });
  }
  return { list, save, compare, confirmChange };
}

module.exports = { createStaffingHistory, syncStaffingHistory, reconcile, timetableEvidence, validateEvents };
