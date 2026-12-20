const crypto = require('node:crypto');
const { createInternationalPool, requireCutover } = require('./internationalDatabase');
const { InternationalCalendarError } = require('./internationalCalendar');

function validDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    value >= '2000-01-01' && value <= '2100-12-31' &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

function sourceDate(value, year) {
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const match = String(value).match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3,})(?:\s+(\d{4}))?\b/i);
  if (!match) return null;
  if (match[3] && Number(match[3]) !== year) return null;
  const month = months.indexOf(match[2].slice(0, 3).toLowerCase()) + 1;
  const result = `${year}-${String(month).padStart(2, '0')}-${match[1].padStart(2, '0')}`;
  return validDate(result) ? result : null;
}

function candidates(rows, year) {
  if (!Array.isArray(rows) || !Number.isInteger(year) || year < 2000 || year > 2100) {
    throw new InternationalCalendarError('The programme spreadsheet or year is invalid.', 409);
  }
  const result = [];
  let date = null;
  let dateText = '';
  if (rows.some(row => Array.isArray(row) && row.some(value =>
    typeof value === 'string' && /^#(?:REF!|N\/A|ERROR!|VALUE!)$/.test(value)))) {
    throw new InternationalCalendarError('The programme import is not available in the private review spreadsheet.', 409);
  }
  rows.forEach((row, index) => {
    if (!Array.isArray(row)) throw new InternationalCalendarError('The programme spreadsheet contains an invalid row.');
    const [rawDate, rawSession, rawActivity] = [row[0], row[1], row[2]].map(value => String(value ?? '').trim());
    if (rawDate) {
      date = sourceDate(rawDate, year);
      dateText = rawDate;
    }
    if (!rawDate && rawSession && !/^(?:am|pm)$/i.test(rawSession)) { date = null; dateText = ''; }
    if (!rawDate && !rawSession) { date = null; dateText = ''; }
    if (!rawActivity || /^(?:activity|weekend|term\s+\d+\b.*)$/i.test(rawActivity)) return;
    const fingerprint = crypto.createHash('sha256').update(JSON.stringify([date, dateText, rawSession, rawActivity])).digest('hex');
    result.push({ row: index + 1, date, dateText, session: rawSession, activity: rawActivity, fingerprint });
  });
  return result;
}

function createInternationalProgrammeCalendar({ env = process.env, pool, calendar }) {
  let database = pool;
  const db = () => {
    if (!database) {
      if (env.INTERNATIONAL_POSTGRES_CONTENT_ENABLED !== 'true') {
        throw new InternationalCalendarError('International programme storage is unavailable.');
      }
      database = requireCutover(createInternationalPool(env));
    }
    return database;
  };
  const year = () => {
    if (!/^\d{4}$/.test(env.INTERNATIONAL_PROGRAMME_YEAR || '')) {
      throw new InternationalCalendarError('The programme year is not configured.', 409);
    }
    return Number(env.INTERNATIONAL_PROGRAMME_YEAR);
  };
  const getCandidates = async () => candidates(await calendar.programmeRows(), year());
  const columns = `id,source_row,source_fingerprint,source_date,source_session,source_activity,
    calendar_id,google_event_id,title,start_date::text,end_date::text,state,approved_by`;

  async function list() {
    const [items, saved] = await Promise.all([
      getCandidates(),
      db().query(`SELECT ${columns} FROM international_programme_calendar_events
        WHERE state <> 'removed' ORDER BY updated_at DESC`)
    ]);
    return { items, events: saved.rows };
  }

  async function publish(input, actorId) {
    if (!input || !Number.isInteger(input.row) || !/^[0-9a-f]{64}$/.test(input.fingerprint || '') ||
        typeof input.title !== 'string' || !input.title.trim() || input.title.length > 200 ||
        !validDate(input.start) || !validDate(input.end) || input.end < input.start || input.confirmed !== true) {
      throw new InternationalCalendarError('Enter an approved title and valid dates.', 400);
    }
    const items = await getCandidates();
    const item = items.find(entry => entry.row === input.row && entry.fingerprint === input.fingerprint);
    if (!item) throw new InternationalCalendarError('The source entry changed. Reload the programme before approving it.', 409);
    if (items.filter(entry => entry.fingerprint === item.fingerprint).length !== 1) {
      throw new InternationalCalendarError('Identical programme entries need manual review in Google Calendar.', 409);
    }
    const target = await calendar.programmeTarget();
    let saved = await db().query(`SELECT ${columns} FROM international_programme_calendar_events
      WHERE source_fingerprint=$1 AND state <> 'removed'`, [item.fingerprint]);
    if (saved.rows.length > 1) throw new InternationalCalendarError('This source entry has multiple linked events. Review Google Calendar.', 409);
    let record = saved.rows[0];
    if (!record) {
      const id = crypto.randomUUID();
      const inserted = await db().query(`INSERT INTO international_programme_calendar_events
        (id,source_row,source_fingerprint,source_date,source_session,source_activity,calendar_id,
         google_event_id,title,start_date,end_date,state,approved_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'pending',$12)
        ON CONFLICT DO NOTHING RETURNING ${columns}`,
      [id, item.row, item.fingerprint, item.date || '', item.session, item.activity, target.id,
        id.replace(/-/g, ''), input.title.trim(), input.start, input.end, actorId]);
      if (!inserted.rows.length) throw new InternationalCalendarError('This entry is already being approved. Reload the programme.', 409);
      record = inserted.rows[0];
    }
    if (record.state === 'published') throw new InternationalCalendarError('This programme entry is already published.', 409);
    if (record.title !== input.title.trim() || record.start_date !== input.start || record.end_date !== input.end) {
      throw new InternationalCalendarError('An earlier approval is pending. Retry using the original title and dates.', 409);
    }
    await calendar.programmeCreate(record);
    saved = await db().query(`UPDATE international_programme_calendar_events SET state='published',updated_at=now()
      WHERE id=$1 AND state='pending' RETURNING id`, [record.id]);
    if (!saved.rows.length) throw new InternationalCalendarError('The event status changed. Reload and check Google Calendar.', 409);
  }

  async function remove(id, actorId, confirmed) {
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id) || confirmed !== true) {
      throw new InternationalCalendarError('Confirm which programme event to remove.', 400);
    }
    const selected = await db().query(`SELECT ${columns} FROM international_programme_calendar_events
      WHERE id=$1 AND state='published'`, [id]);
    if (selected.rows.length !== 1) throw new InternationalCalendarError('The published event was not found.', 404);
    await calendar.programmeRemove(selected.rows[0]);
    await db().query(`UPDATE international_programme_calendar_events
      SET state='removed',removed_by=$2,removed_at=now(),updated_at=now()
      WHERE id=$1 AND state='published'`, [id, actorId]);
  }
  return { list, publish, remove };
}

module.exports = { createInternationalProgrammeCalendar, candidates, sourceDate, validDate };
