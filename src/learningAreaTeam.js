const { assessmentModerationAccess } = require('./assessmentModerationAccess');
const { normaliseDirectoryName } = require('./legacy/kamar-uploader/departments');

async function loadLearningAreaTeam(user, directoryQuery, dbQuery) {
  const access = await assessmentModerationAccess(user, directoryQuery, dbQuery);
  const [staffResult, departmentResult] = await Promise.all([
    directoryQuery(`SELECT id::text AS id,code,first_name,last_name,email_school
      FROM staff_upload WHERE status='Current'`),
    dbQuery(`SELECT code,first_name,last_name,department,departments_comma
      FROM public.department ORDER BY id`)
  ]);
  const staff = staffResult.rows;
  const norm = normaliseDirectoryName;
  const code = value => String(value || '').trim().toUpperCase();
  const email = value => String(value || '').trim().toLowerCase();
  const sameName = (a, b) => norm(a.first_name) && norm(a.last_name) &&
    norm(a.first_name) === norm(b.first_name) && norm(a.last_name) === norm(b.last_name);
  const departmentNames = row => [...new Map([row.department, ...String(row.departments_comma || '').split(',')]
    .filter(name => typeof name === 'string' && name.trim())
    .map(name => [norm(name), name.trim()])).values()];
  const allowed = name => access.all || access.departments.some(item => norm(item) === norm(name));
  const departments = new Map();
  const assignments = new Map();
  const blocked = new Set();
  let unmatched = false;
  for (const row of departmentResult.rows) {
    const names = departmentNames(row);
    for (const name of names.filter(allowed)) if (!departments.has(norm(name))) departments.set(norm(name), name);
    if (!names.length) continue;
    const listed = String(row.departments_comma || '').split(',').map(name => norm(name)).filter(Boolean);
    if (row.department?.trim() && listed.length && !listed.includes(norm(row.department))) {
      const candidates = staff.filter(person => code(row.code) ? code(row.code) === code(person.code) : sameName(row, person));
      if (candidates.length === 1) blocked.add(candidates[0].id);
      if (names.some(allowed)) unmatched = true;
      continue;
    }
    const matches = staff.filter(person => sameName(row, person) && (!code(row.code) || code(row.code) === code(person.code)));
    if (matches.length !== 1 || (code(row.code) && staff.filter(person => code(person.code) === code(row.code)).length !== 1)) {
      if (code(row.code)) {
        const candidates = staff.filter(person => code(person.code) === code(row.code));
        if (candidates.length === 1) blocked.add(candidates[0].id);
      }
      if (names.some(allowed)) unmatched = true;
      continue;
    }
    const person = matches[0];
    if (!person.id || staff.filter(other => other.id === person.id).length !== 1) {
      if (names.some(allowed)) unmatched = true;
      continue;
    }
    const rows = assignments.get(person.id) || [];
    rows.push(names);
    assignments.set(person.id, rows);
  }
  const emailMatches = email(user.email) ? staff.filter(person => email(person.email_school) === email(user.email)) : [];
  const self = emailMatches.length === 1 && emailMatches[0].id && norm(user.display_name) &&
    norm(user.display_name) === norm([emailMatches[0].first_name, emailMatches[0].last_name].filter(Boolean).join(' ')) &&
    staff.filter(person => person.id === emailMatches[0].id).length === 1 ? emailMatches[0] : null;
  const people = [];
  for (const person of staff) {
    const rows = assignments.get(person.id) || [];
    const own = self && person.id === self.id;
    if (rows.length > 1 || blocked.has(person.id)) {
      if (rows.some(names => names.some(allowed))) unmatched = true;
      if (!own) continue;
    }
    const names = rows.length === 1 && !blocked.has(person.id) ? rows[0] : [];
    const visible = (own ? names : names.filter(allowed)).map(name => departments.get(norm(name)) || name);
    if (!own && !visible.length) continue;
    const name = [person.first_name, person.last_name].map(value => String(value || '').trim()).filter(Boolean).join(' ');
    if (!name) continue;
    people.push({ id: person.id, name, code: code(person.code), departments: visible, own: Boolean(own) });
  }
  people.sort((a, b) => a.name.localeCompare(b.name, 'en-NZ'));
  return {
    access,
    departments: [...departments.values()].sort((a, b) => a.localeCompare(b, 'en-NZ')),
    people,
    myId: self && people.some(person => person.id === self.id) ? self.id : null,
    unmatched
  };
}

module.exports = { loadLearningAreaTeam };
