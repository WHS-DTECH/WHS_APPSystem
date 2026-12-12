function createInternationalStudentsStore(pool, reporting) {
  const project = row => ({
    uid: row.id,
    name: [row.first_name, row.last_name].filter(Boolean).join(' ') || null,
    email: row.school_email,
    isActive: row.kamar_status === 'Current'
  });
  async function students() {
    const result = await pool.query(`SELECT id,first_name,last_name,school_email,kamar_status
      FROM international_students ORDER BY lower(last_name),lower(first_name),id`);
    return result.rows.map(project);
  }
  async function studentRecord(id) {
    if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
    const result = await pool.query(`SELECT id,first_name,last_name,school_email,kamar_status
      FROM international_students WHERE id=$1`, [id]);
    return result.rows.length ? { ...project(result.rows[0]), role: 'student' } : null;
  }
  async function studentPreview(id) {
    const student = await studentRecord(id);
    if (!student) return null;
    const { role, ...visible } = student;
    return { student: visible, reports: await reporting.staffReports(id) };
  }
  return { students, studentRecord, studentPreview };
}

module.exports = { createInternationalStudentsStore };
