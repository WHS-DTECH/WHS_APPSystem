const crypto = require('crypto');
const { withTransaction } = require('./internationalDatabase');
const { legacyReportFields } = require('./internationalLegacyReport');

async function stageUnassignedDraft(pool, reportId, actorId, env = process.env) {
  if (env.INTERNATIONAL_POSTGRES_REPORTS_ENABLED === 'true' || env.INTERNATIONAL_POSTGRES_CONTENT_ENABLED === 'true') {
    throw new Error('Unassigned draft staging is unavailable after cutover.');
  }
  if (typeof reportId !== 'string' || !reportId || reportId.length > 128 ||
      typeof actorId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(actorId)) {
    throw new Error('A historical report ID and administrator ID are required.');
  }
  return withTransaction(pool, async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('international-cutover'))");
    const source = await client.query(`SELECT payload FROM international_legacy_documents
      WHERE collection='reports' AND document_id=$1 FOR SHARE`, [reportId]);
    const report = source.rows[0]?.payload;
    if (source.rows.length !== 1 || report.abgegeben !== false || typeof report.studentId !== 'string' ||
        !report.studentId.trim()) throw new Error('This is not a safely identifiable unassigned draft.');
    const owner = await client.query(`SELECT 1 FROM international_legacy_documents
      WHERE collection='users' AND document_id=$1
      UNION ALL SELECT 1 FROM international_student_legacy_ids WHERE legacy_uid=$1`, [report.studentId]);
    if (owner.rows.length) throw new Error('This draft has a historical owner and requires identity review.');
    const exists = await client.query('SELECT 1 FROM international_reports WHERE legacy_report_id=$1', [reportId]);
    if (exists.rows.length) throw new Error('This historical report is already staged.');
    const fields = legacyReportFields(report);
    await client.query(`INSERT INTO international_reports
      (id,student_id,legacy_student_uid,legacy_report_id,legacy_payload,student_name,month,year,report,submitted,reported_at)
      VALUES ($1,NULL,$2,$3,$4,$5,$6,$7,$8,false,$9)`, [
      crypto.randomUUID(), report.studentId, reportId, JSON.stringify(report),
      fields.name, fields.month, fields.year, fields.report, fields.reportedAt
    ]);
    await client.query(`INSERT INTO international_reporting_audit(actor_id,action,details)
      VALUES ($1,'stage-unassigned-draft',$2)`, [actorId, JSON.stringify({ legacyReportId: reportId })]);
    await client.query('DELETE FROM international_cutover_ready WHERE singleton=true');
    return { staged: true };
  });
}

if (require.main === module) {
  require('dotenv').config();
  const { createInternationalPool } = require('./internationalDatabase');
  const { pool: core, query } = require('./db');
  const pool = createInternationalPool();
  const [reportId, actorId] = process.argv.slice(2);
  (async () => {
    const admin = await query(`SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id=u.id
      JOIN roles r ON r.id=ur.role_id WHERE u.id=$1 AND u.is_active=true AND r.name='ADMIN'`, [actorId]);
    if (admin.rows.length !== 1) throw new Error('An active Global ADMIN is required.');
    await stageUnassignedDraft(pool, reportId, actorId);
    console.log('Unassigned draft preserved without linking a student.');
  })().catch(error => {
    console.error('[international] Unassigned draft staging failed:', error.message);
    process.exitCode = 1;
  }).finally(async () => { await pool.end(); await core.end(); });
}

module.exports = { stageUnassignedDraft };
