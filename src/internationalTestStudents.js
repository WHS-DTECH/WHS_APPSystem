const crypto = require('crypto');
const { withTransaction } = require('./internationalDatabase');
const { periodState } = require('./internationalReporting');

function createInternationalTestStudentService(pool) {
  async function provision({ coreUserId, schoolEmail, firstName, lastName, parentUid, parentEmail }, env = process.env) {
    if (env.INTERNATIONAL_POSTGRES_REPORTS_ENABLED === 'true' ||
        env.INTERNATIONAL_POSTGRES_CONTENT_ENABLED === 'true' ||
        env.INTERNATIONAL_TEST_STUDENT_ENABLED === 'true') {
      throw new Error('Test provisioning requires the cutover and test feature to be disabled.');
    }
    return withTransaction(pool, async client => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('international-pending-students'))");
      await client.query("SELECT pg_advisory_xact_lock(hashtext('international-cutover'))");
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['international-parent:' + parentUid]);
      const waiting = await client.query(`SELECT id,first_name,last_name FROM international_pending_students
        WHERE lower(trim(first_name))=lower(trim($1)) AND lower(trim(last_name))=lower(trim($2))
          AND matched_student_id IS NULL AND removed_at IS NULL FOR UPDATE`, [firstName, lastName]);
      if (waiting.rows.length !== 1) throw new Error('Expected exactly one unmatched waiting student.');
      const pending = waiting.rows[0];
      const registrations = await client.query(`SELECT parent_uid,authorised_email
        FROM international_pending_parent_registrations WHERE pending_student_id=$1 AND active=true FOR UPDATE`, [pending.id]);
      if (registrations.rows.length !== 1 || registrations.rows[0].parent_uid !== parentUid ||
          registrations.rows[0].authorised_email !== parentEmail) {
        throw new Error('The waiting parent registration changed or is ambiguous.');
      }
      const existing = await client.query(`SELECT id FROM international_students
        WHERE core_user_id=$1 OR lower(trim(school_email))=lower(trim($2))`, [coreUserId, schoolEmail]);
      if (existing.rows.length) throw new Error('A student profile already uses this school account.');
      const id = crypto.randomUUID();
      await client.query('DELETE FROM international_cutover_ready WHERE singleton=true');
      await client.query(`INSERT INTO international_students
        (id,kamar_id,core_user_id,first_name,last_name,school_email,kamar_status,kamar_refreshed_at)
        VALUES ($1,$2,$3,$4,$5,$6,'Test',now())`,
      [id, 'test-' + id, coreUserId, pending.first_name, pending.last_name, schoolEmail]);
      await client.query('INSERT INTO international_test_students(student_id,created_by) VALUES ($1,$2)', [id, coreUserId]);
      await client.query(`INSERT INTO international_parent_students(parent_uid,student_id,authorised_email)
        VALUES ($1,$2,$3)`, [parentUid, id, parentEmail]);
      await client.query(`UPDATE international_pending_parent_registrations SET active=false,updated_at=now()
        WHERE pending_student_id=$1 AND parent_uid=$2`, [pending.id, parentUid]);
      await client.query(`UPDATE international_pending_students SET removed_at=now(),removed_by=$2 WHERE id=$1`,
        [pending.id, coreUserId]);
      await client.query(`INSERT INTO international_pending_parent_audit(pending_student_id,parent_uid,actor_id,action)
        VALUES ($1,$2,$3,'link-test-student')`, [pending.id, parentUid, coreUserId]);
      await client.query(`INSERT INTO international_profile_audit(student_id,actor_id,action)
        VALUES ($1,$2,'create-test-student')`, [id, coreUserId]);
      await client.query(`INSERT INTO international_reporting_audit(actor_id,action,student_id,details)
        VALUES ($1,'parent-link-test-student',$2,$3)`,
      [coreUserId, id, JSON.stringify({ parentUid, pendingStudentId: pending.id })]);
      return { studentId: id };
    });
  }

  async function student(client, coreUserId, lock = false) {
    const result = await client.query(`SELECT s.id,s.first_name,s.last_name
      FROM international_students s JOIN international_test_students t ON t.student_id=s.id
      WHERE s.core_user_id=$1 AND s.kamar_status='Test' AND t.enabled=true
      ${lock ? 'FOR UPDATE OF s,t' : ''}`, [coreUserId]);
    return result.rows[0] || null;
  }

  async function isStudent(coreUserId) {
    return Boolean(await student(pool, coreUserId));
  }

  async function studentReports(coreUserId, period) {
    return withTransaction(pool, async client => {
      const current = await student(client, coreUserId, true);
      if (!current) return null;
      const result = await client.query(`SELECT student_id,student_name,month,year,report,reported_at
        FROM international_reports WHERE student_id=$1 AND submitted=true
        ORDER BY reported_at DESC NULLS LAST,id`, [current.id]);
      return {
        period,
        submitted: Boolean(period && result.rows.some(row => row.month === period.month && row.year === period.year)),
        reports: result.rows.map(reportFields)
      };
    });
  }

  async function submitStudentReport(coreUserId, period, report, postgresPeriod = false) {
    return withTransaction(pool, async client => {
      const current = await student(client, coreUserId, true);
      if (!current) return null;
      if (postgresPeriod) {
        const state = periodState((await client.query(
          'SELECT month,year,revision FROM international_reporting_period WHERE singleton=true FOR SHARE')).rows[0]);
        if (!state.period || state.period.month !== period.month || state.period.year !== period.year) {
          throw Object.assign(new Error('The reporting period changed.'), { code: 'link-review-conflict' });
        }
      }
      const previous = await client.query(`SELECT id,submitted FROM international_reports
        WHERE student_id=$1 AND month=$2 AND year=$3 FOR UPDATE`, [current.id, period.month, period.year]);
      if (previous.rows.length > 1 || previous.rows[0]?.submitted === true) {
        throw Object.assign(new Error('The test report has changed.'), { code: 'link-review-conflict' });
      }
      const name = [current.first_name, current.last_name].filter(Boolean).join(' ');
      if (previous.rows.length) {
        await client.query(`UPDATE international_reports SET student_name=$2,report=$3,submitted=true,reported_at=$4
          WHERE id=$1`, [previous.rows[0].id, name, report, Date.now()]);
      } else {
        await client.query(`INSERT INTO international_reports
          (id,student_id,student_name,month,year,report,submitted,reported_at)
          VALUES ($1,$2,$3,$4,$5,$6,true,$7)`,
        [crypto.randomUUID(), current.id, name, period.month, period.year, report, Date.now()]);
      }
      await client.query(`INSERT INTO international_reporting_audit(actor_id,action,student_id,details)
        VALUES ($1,'submit-test-report',$2,$3)`, [coreUserId, current.id, JSON.stringify(period)]);
      return { submitted: true };
    });
  }

  async function parentReports(parentUid, email, requiredStudentId = null) {
    return withTransaction(pool, async client => {
      const links = await client.query(`SELECT p.student_id FROM international_parent_students p
        JOIN international_test_students t ON t.student_id=p.student_id
        JOIN international_students s ON s.id=p.student_id
        WHERE p.parent_uid=$1 AND p.active=true AND p.authorised_email=lower(trim($2))
          AND t.enabled=true AND s.kamar_status='Test'
          AND ($3::uuid IS NULL OR s.id=$3) FOR SHARE OF p,t,s`, [parentUid, email, requiredStudentId]);
      if (!links.rows.length) return null;
      const result = await client.query(`SELECT student_id,student_name,month,year,report,reported_at
        FROM international_reports WHERE submitted=true AND student_id=ANY($1::uuid[])
        ORDER BY reported_at DESC NULLS LAST,id`, [links.rows.map(row => row.student_id)]);
      return result.rows.map(reportFields);
    });
  }

  async function parentStudents(parentUid, email, requiredStudentId = null) {
    const result = await pool.query(`SELECT s.id,s.first_name,s.last_name,s.school_email,s.timetable
      FROM international_parent_students p JOIN international_test_students t ON t.student_id=p.student_id
      JOIN international_students s ON s.id=p.student_id
      WHERE p.parent_uid=$1 AND p.active=true AND p.authorised_email=lower(trim($2))
        AND t.enabled=true AND s.kamar_status='Test' AND ($3::uuid IS NULL OR s.id=$3)
      ORDER BY lower(s.last_name),lower(s.first_name),s.id`, [parentUid, email, requiredStudentId]);
    return result.rows.length ? result.rows : null;
  }

  return { provision, isStudent, studentReports, submitStudentReport, parentReports, parentStudents };
}

function reportFields(row) {
  return {
    studentId: row.student_id, studentName: row.student_name, month: row.month,
    year: row.year, report: row.report,
    timestamp: row.reported_at === null ? null : Number(row.reported_at)
  };
}

module.exports = { createInternationalTestStudentService };
