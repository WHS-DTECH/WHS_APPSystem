const { parseTimetable } = require('./learningAreaTimetable');
const { teacherClassCodes, subjectFamily } = require('./studentTracker');
const { mapTimetableRow } = require('./legacy/kamar-uploader/studentTimetable');
const { loadDepartments, normaliseDirectoryName } = require('./legacy/kamar-uploader/departments');

const normal = value => String(value || '').trim().toUpperCase();
const headerKey = value => String(value).toLowerCase().replace(/[^a-z0-9]/g, '');
const disciplines = { DTECH: 'dtech', COMP: 'dtech', DTONLINE: 'dtech', MPROG: 'dtech',
  TEXTILES: 'text', FOOD: 'food', WOOD: 'hard', DVC: 'hard' };
const teachingAreas = { DTECH: 'Digital Technology', COMP: 'Computer Science', DTONLINE: 'Digital Technology Online',
  MPROG: 'MPROG', TEXTILES: 'Textiles', FOOD: 'Food / Hospitality', WOOD: 'Wood / Furniture', DVC: 'Design & Visual Communication' };
const termNumber = value => Number(/^(?:Term\s*)?([1-4])$/i.exec(String(value || '').trim())?.[1]);

async function loadPublicationContributors(year, query) {
  const [staff, datasets, current, versions] = await Promise.all([
    query(`SELECT id::text AS id,code,trim(concat_ws(' ',first_name,last_name)) AS name FROM staff_upload`),
    query(`SELECT id,term,payload FROM kamar_datasets
      WHERE dataset_type='teacher_timetable' AND school_year=$1 ORDER BY term,source_date,source_time,created_at,id`, [year]),
    query('SELECT teacher,data,upload_term FROM timetable_upload WHERE upload_year=$1', [year]),
    query(`SELECT record FROM kamar_record_versions WHERE source_table='timetable_upload'
      AND record->>'upload_year'=$1 ORDER BY id`, [String(year)])
  ]);
  const byCode = new Map(), suggestions = { dtech: new Map(), text: new Map(), food: new Map(), hard: new Map() };
  const staffCodes = staff.rows.map(person => ({ code: normal(person.code) }));
  const warnings = new Set(), covered = new Set();
  for (const person of staff.rows) {
    const key = normal(person.code);
    if (key) byCode.set(key, [...(byCode.get(key) || []), person]);
  }
  function collect(rows, term, complete = false) {
    if (![1, 2, 3, 4].includes(term)) {
      warnings.add('Some timetable evidence has no verified term.');
      return;
    }
    let valid = true;
    const counts = new Map();
    for (const row of rows) counts.set(normal(row.teacher), (counts.get(normal(row.teacher)) || 0) + 1);
    for (const row of rows) {
      try {
        const periods = parseTimetable(row.data).filter(period => period.label.startsWith('Period '));
        if (!periods.length) throw new Error('No teaching periods.');
        const families = new Set(periods.flatMap(period => period.cells).flatMap(cell =>
          teacherClassCodes(cell, staffCodes, []).codes)
          .map(subjectFamily).filter(family => disciplines[family]));
        const found = new Set([...families].map(family => disciplines[family]));
        if (!found.size) continue;
        const people = byCode.get(normal(row.teacher)) || [];
        if (counts.get(normal(row.teacher)) !== 1 || people.length !== 1 || !people[0].name?.trim()) {
          valid = false;
          warnings.add('A Technology teaching assignment does not match one unambiguous Staff Profile.');
          continue;
        }
        const person = people[0];
        for (const discipline of found) {
          const entry = suggestions[discipline].get(person.id) || { id: person.id, name: person.name, terms: [], teachingAreas: [] };
          if (!entry.terms.includes(term)) entry.terms.push(term);
          for (const family of families) {
            if (disciplines[family] === discipline && !entry.teachingAreas.includes(teachingAreas[family])) {
              entry.teachingAreas.push(teachingAreas[family]);
            }
          }
          suggestions[discipline].set(person.id, entry);
        }
      } catch (error) {
        valid = false;
        console.warn('Publication contributor timetable could not be verified:', error.code || error.name);
        warnings.add('Some timetable teaching periods could not be verified.');
      }
    }
    if (complete && valid) covered.add(term);
  }
  for (const dataset of datasets.rows) {
    const { headers, rows } = dataset.payload || {};
    const teacherColumns = Array.isArray(headers) ? headers.map((header, index) =>
      ['teacher', 'teachercode', 'staffcode', 'code'].includes(headerKey(header)) ? index : -1).filter(index => index >= 0) : [];
    if (teacherColumns.length !== 1 || !Array.isArray(rows) || !rows.length ||
        rows.some(row => !Array.isArray(row) || row.length !== headers.length || row.some(cell => typeof cell !== 'string'))) {
      warnings.add('A preserved teacher timetable is incomplete or unreadable.');
      continue;
    }
    collect(rows.map(row => ({ teacher: row[teacherColumns[0]], data: mapTimetableRow(headers, row) })),
      Number(dataset.term), rows.length > 1);
  }
  for (const row of [...current.rows, ...versions.rows.map(item => item.record)]) {
    if (row) collect([row], termNumber(row.upload_term));
  }
  const coveredTerms = [...covered].sort();
  if (coveredTerms.length !== 4) warnings.add(`Verified full timetable coverage is missing for ${year} Term(s) ${[1, 2, 3, 4].filter(term => !covered.has(term)).join(', ')}.`);
  return { year, coveredTerms, status: warnings.size ? 'needs-confirmation' : 'verified', warnings: [...warnings],
    people: staff.rows.map(({ id, name }) => ({ id, name })),
    disciplines: Object.fromEntries(Object.entries(suggestions).map(([key, entries]) => [key,
      [...entries.values()].map(entry => ({ ...entry, terms: entry.terms.sort(), teachingAreas: entry.teachingAreas.sort() }))
        .sort((a, b) => a.name.localeCompare(b.name, 'en-NZ'))])) };
}

async function loadPublicationHola(directoryQuery, dbQuery) {
  const { rows: staff } = await directoryQuery(`SELECT id::text AS id,code,first_name,last_name
    FROM staff_upload WHERE status='Current'`);
  const departments = (await loadDepartments(dbQuery, staff))
    .filter(department => normaliseDirectoryName(department.name) === 'technology');
  if (departments.length !== 1) return null;
  const leaders = departments[0].leaders.filter(leader => leader.name === departments[0].teacher &&
    ['HOL', 'HOLA'].includes(leader.role) && !leader.onLeave && leader.source && leader.reviewedOn && leader.staffCode);
  if (leaders.length !== 1) return null;
  const matches = staff.filter(person => normal(person.code) === leaders[0].staffCode);
  if (matches.length !== 1 || !matches[0].id || staff.filter(person => person.id === matches[0].id).length !== 1) return null;
  return { id: matches[0].id, name: [matches[0].first_name, matches[0].last_name]
    .map(value => String(value || '').trim()).filter(Boolean).join(' ') };
}

module.exports = { loadPublicationContributors, loadPublicationHola };
