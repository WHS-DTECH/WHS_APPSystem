const { normaliseDirectoryName } = require('./departments');

const codeKey = value => String(value || '').trim().toUpperCase();
const nameKey = person => [normaliseDirectoryName(person.first_name), normaliseDirectoryName(person.last_name)].join('|');
const validName = person => normaliseDirectoryName(person.first_name) && normaliseDirectoryName(person.last_name);

function findAssignment(person, assignments) {
  const code = codeKey(person.code);
  const candidates = assignments.filter(row =>
    (code && codeKey(row.code) === code) ||
    (validName(person) && validName(row) && nameKey(row) === nameKey(person)));
  if (!candidates.length) return { status: 'unassigned' };
  if (candidates.length !== 1 || !validName(person) || !validName(candidates[0]) ||
      nameKey(person) !== nameKey(candidates[0]) ||
      (codeKey(candidates[0].code) && codeKey(candidates[0].code) !== code)) {
    return { status: 'review' };
  }
  return { status: 'matched', row: candidates[0] };
}

function staffAssignments(staff, assignments) {
  return staff.map(person => {
    const sameCode = staff.filter(other => codeKey(person.code) && codeKey(other.code) === codeKey(person.code));
    const match = sameCode.length === 1 ? findAssignment(person, assignments) : { status: 'review' };
    return {
      id: person.id,
      status: match.status,
      department: match.row?.department || '',
      departments_comma: match.row?.departments_comma || ''
    };
  });
}

async function importStaffDepartments(corePool, staff, records) {
  const codes = new Map();
  for (const record of records) {
    const code = codeKey(record.code);
    if (code) codes.set(code, (codes.get(code) || 0) + 1);
  }
  const client = await corePool.connect();
  try {
    await client.query('BEGIN');
    await client.query('LOCK TABLE public.department IN SHARE ROW EXCLUSIVE MODE');
    const result = await client.query(`SELECT id,code,first_name,last_name,department,departments_comma
      FROM public.department ORDER BY id FOR UPDATE`);
    const assignments = result.rows;
    const skipped = [];
    let updated = 0;
    let inserted = 0;
    for (const record of records) {
      const code = codeKey(record.code);
      const departments = String(record.departments || '').trim();
      const label = [record.first_name, record.last_name].filter(Boolean).join(' ').trim() || code || 'Unknown staff member';
      if (!departments) {
        skipped.push({ name: label, reason: 'Department is blank; existing assignment was retained.' });
        continue;
      }
      const matches = staff.filter(person => code && codeKey(person.code) === code);
      if (!code || !validName(record) || codes.get(code) !== 1 || matches.length !== 1 ||
          !validName(matches[0]) || nameKey(matches[0]) !== nameKey(record)) {
        skipped.push({ name: label, reason: 'Staff code and name did not uniquely match current KAMAR staff.' });
        continue;
      }
      const match = findAssignment(record, assignments);
      if (match.status === 'review') {
        skipped.push({ name: label, reason: 'Existing department records are conflicting or ambiguous.' });
        continue;
      }
      const primary = departments.split(',').map(value => value.trim()).find(Boolean);
      if (!primary) {
        skipped.push({ name: label, reason: 'Department is blank; existing assignment was retained.' });
        continue;
      }
      if (match.row) {
        await client.query(`UPDATE public.department SET code=COALESCE(NULLIF(trim(code),''),$2),
          department=$3,departments_comma=$4 WHERE id=$1`, [match.row.id, code, primary, departments]);
        updated++;
      } else {
        const insertedRow = await client.query(`INSERT INTO public.department
          (code,first_name,last_name,title,staff_name,department,departments_comma)
          VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [code, record.first_name.trim(), record.last_name.trim(), String(record.title || '').trim() || null,
          `${record.last_name.trim()}, ${record.first_name.trim()}`, primary, departments]);
        assignments.push({ id: insertedRow.rows[0].id, code, first_name: record.first_name, last_name: record.last_name });
        inserted++;
      }
    }
    await client.query('COMMIT');
    return { updated, inserted, skipped };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

module.exports = { findAssignment, staffAssignments, importStaffDepartments };
