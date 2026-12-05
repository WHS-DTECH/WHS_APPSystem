const { loadLearningAreaTeam } = require('./learningAreaTeam');
const { buildStudentHeaderMap } = require('./legacy/kamar-uploader/studentTimetable');

const days = ['mon', 'tue', 'wed', 'thu', 'fri'];
const periods = [
  ['p1_1', 'Period 1'], ['p1_2', 'Period 1 (second slot)'], ['p2', 'Period 2'],
  ['i', 'Interval'], ['p3', 'Period 3'], ['p4', 'Period 4'], ['l', 'Lunch'], ['p5', 'Period 5']
];
const failure = (status, code, message) => Object.assign(new Error(message), { status, code });

function parseTimetable(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw failure(502, 'invalid_timetable', 'The KAMAR timetable data is invalid. Ask an administrator to review the upload.');
  }
  const headers = Object.keys(data);
  const mapping = buildStudentHeaderMap(headers);
  const slots = new Map();
  headers.forEach((header, index) => {
    const key = header.toLowerCase().replace(/[^a-z0-9]/g, '');
    const numbered = /^d([1-5])p([1-5])([12])?$/.exec(key);
    const numberedBreak = /^d([1-5])([il])$/.exec(key);
    if (/^d\d+(?:p\d|i$|l$)/.test(key) && !numbered && !numberedBreak) {
      throw failure(502, 'invalid_timetable', 'The KAMAR timetable has unsupported period columns. Ask an administrator to review the upload.');
    }
    if (numbered && numbered[2] !== '1' && numbered[3]) {
      throw failure(502, 'invalid_timetable', 'The KAMAR timetable has unsupported period columns. Ask an administrator to review the upload.');
    }
    const slot = numbered ? days[Number(numbered[1]) - 1] + '_p' + numbered[2] +
      (numbered[2] === '1' ? '_' + (numbered[3] || '1') : '') :
      numberedBreak ? days[Number(numberedBreak[1]) - 1] + '_' + numberedBreak[2] : mapping.get(index);
    if (!slot && /^(?:mon|tue|wed|thu|fri)(?:p\d|interval$|lunch$)/.test(key)) {
      throw failure(502, 'invalid_timetable', 'The KAMAR timetable has unsupported period columns. Ask an administrator to review the upload.');
    }
    if (!slot || !periods.some(([period]) => slot.endsWith('_' + period))) return;
    if (slots.has(slot) || typeof data[header] !== 'string') {
      throw failure(502, 'invalid_timetable', 'The KAMAR timetable has ambiguous period values. Ask an administrator to review the upload.');
    }
    slots.set(slot, data[header].trim());
  });
  if (!slots.size) throw failure(502, 'invalid_timetable', 'The KAMAR timetable has no recognised period columns. Ask an administrator to review the upload.');
  return periods.filter(([period]) => days.some(day => slots.has(day + '_' + period)))
    .map(([period, label]) => ({ label, cells: days.map(day => slots.get(day + '_' + period) || '') }));
}

async function loadLearningAreaTimetable(user, staffId, directoryQuery, dbQuery, year = Number(
  new Intl.DateTimeFormat('en-NZ', { timeZone: 'Pacific/Auckland', year: 'numeric' }).format(new Date())
)) {
  if (typeof staffId !== 'string' || !/^\d+$/.test(staffId)) {
    throw failure(400, 'invalid_staff', 'Choose a valid team member.');
  }
  const team = await loadLearningAreaTeam(user, directoryQuery, dbQuery);
  const person = team.people.find(item => item.id === staffId);
  if (!person) throw failure(404, 'profile_not_found', 'Profile not found or not authorised.');
  if (!person.code) throw failure(409, 'ambiguous_staff', 'A unique current KAMAR staff code is needed to show this timetable.');
  const matches = (await directoryQuery(`SELECT id::text AS id FROM staff_upload
    WHERE status='Current' AND upper(trim(code))=$1`, [person.code])).rows;
  if (matches.length !== 1 || matches[0].id !== person.id) {
    throw failure(409, 'ambiguous_staff', 'A unique current KAMAR staff code is needed to show this timetable.');
  }
  const rows = (await directoryQuery(`SELECT data,upload_term,upload_date::text AS upload_date
    FROM timetable_upload WHERE status='Current' AND upload_year=$1 AND upper(trim(teacher))=$2`,
  [year, person.code])).rows;
  if (!rows.length) throw failure(404, 'timetable_not_found', `No current ${year} KAMAR staff timetable was found.`);
  if (rows.length !== 1) throw failure(409, 'ambiguous_timetable', 'More than one current timetable matches this staff member. Ask an administrator to review the upload.');
  return { year, term: rows[0].upload_term || '', uploadedOn: rows[0].upload_date || '', periods: parseTimetable(rows[0].data) };
}

module.exports = { loadLearningAreaTimetable, parseTimetable };
