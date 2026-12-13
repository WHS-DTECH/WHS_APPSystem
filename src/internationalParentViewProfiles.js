const { parentFields } = require('./internationalParentLinks');

const uuid = value => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

function createInternationalParentViewProfiles({ pool, auth, legacyCandidates, legacyReports,
  postgresCandidates, postgresReports, testReports, cutover, testEnabled, testCoreId, testParentUid }) {
  async function students() {
    const result = await pool.query(`SELECT id,first_name,last_name,school_email,kamar_status
      FROM international_students ORDER BY lower(last_name),lower(first_name),id`);
    return result.rows.map(row => ({
      uid: row.id,
      name: ([row.first_name, row.last_name].filter(Boolean).join(' ') || 'Name not recorded') +
        (row.kamar_status === 'Test' ? ' (test student)' : ''),
      email: row.school_email,
      isActive: row.kamar_status === 'Current' || row.kamar_status === 'Test'
    }));
  }

  async function profile(id) {
    if (!uuid(id)) return null;
    const result = await pool.query('SELECT id,kamar_status,core_user_id FROM international_students WHERE id=$1', [id]);
    return result.rows[0] || null;
  }

  async function legacyIds(id) {
    const result = await pool.query('SELECT legacy_uid FROM international_student_legacy_ids WHERE student_id=$1 ORDER BY legacy_uid', [id]);
    return result.rows.map(row => row.legacy_uid);
  }

  async function testCandidate(student) {
    if (!testEnabled || !testParentUid || student.core_user_id !== testCoreId) return [];
    const result = await pool.query(`SELECT p.authorised_email FROM international_parent_students p
      JOIN international_test_students t ON t.student_id=p.student_id
      WHERE p.student_id=$1 AND p.parent_uid=$2 AND p.active=true AND t.enabled=true`, [student.id, testParentUid]);
    if (result.rows.length !== 1 || !result.rows[0].authorised_email) return [];
    const parent = await parentFields(auth, testParentUid);
    const email = parent?.email?.trim().toLowerCase();
    if (!parent || parent.uid !== testParentUid || parent.disabled || !parent.emailVerified ||
        !email || email.endsWith('@westlandhigh.school.nz') || email !== result.rows[0].authorised_email) return [];
    return [{ uid: parent.uid, email: parent.email }];
  }

  async function candidates(id) {
    const student = await profile(id);
    if (!student) return null;
    if (student.kamar_status === 'Test') return testCandidate(student);
    if (cutover) return postgresCandidates(id);
    const parents = new Map();
    for (const legacyId of await legacyIds(id)) {
      for (const parent of await legacyCandidates(legacyId) || []) parents.set(parent.uid, parent);
    }
    return [...parents.values()].sort((a, b) => a.email.localeCompare(b.email) || a.uid.localeCompare(b.uid));
  }

  async function linked(uid, id, email) {
    const parents = await candidates(id);
    return Boolean(parents?.some(parent => parent.uid === uid &&
      parent.email.trim().toLowerCase() === email?.trim().toLowerCase()));
  }

  async function reports(uid, id, email) {
    const student = await profile(id);
    if (!student) return null;
    if (student.kamar_status === 'Test') {
      if (!await linked(uid, id, email)) return null;
      return testReports(uid, email, id);
    }
    if (cutover) return postgresReports(uid, id, email);
    const reports = [];
    let hasLink = false;
    for (const legacyId of await legacyIds(id)) {
      const current = await legacyReports(uid, legacyId);
      if (current !== null) {
        hasLink = true;
        reports.push(...current);
      }
    }
    return hasLink ? reports : null;
  }

  return { students, candidates, linked, reports };
}

module.exports = { createInternationalParentViewProfiles };
