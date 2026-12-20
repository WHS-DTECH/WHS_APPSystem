const crypto = require('crypto');
const { withTransaction, assertLegacyReportsWritable } = require('./internationalDatabase');
const { validReportingPeriod } = require('./internationalParent');

const reportMonths = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];

function conflict() {
  return Object.assign(new Error('International reporting state changed.'), { code: 'link-review-conflict' });
}

function periodState(row) {
  if (!row) throw new Error('International reporting configuration is missing.');
  const period = row.month === null && row.year === null ? null : { month: row.month, year: row.year };
  if (period && !validReportingPeriod(period)) throw new Error('Invalid International reporting configuration.');
  return {
    period,
    revision: crypto.createHash('sha256').update(JSON.stringify({ period, revision: String(row.revision) })).digest('hex')
  };
}

function reportFields(row) {
  return {
    studentId: row.student_id,
    studentName: row.student_name,
    month: row.month,
    year: row.year,
    report: row.report,
    timestamp: row.reported_at === null ? null : Number(row.reported_at)
  };
}

function createInternationalReportingService(pool, { blockGoogleForms = false } = {}) {
  async function reportingPeriod() {
    const result = await pool.query('SELECT month,year,revision FROM international_reporting_period WHERE singleton=true');
    return periodState(result.rows[0]);
  }

  async function changeReportingPeriod(action, period, revision, actorId) {
    if (!['open', 'close'].includes(action) || !/^[0-9a-f]{64}$/.test(revision) ||
        (action === 'open' && !validReportingPeriod(period))) throw new Error('Invalid reporting period change.');
    await withTransaction(pool, async client => {
      const current = periodState((await client.query(
        'SELECT month,year,revision FROM international_reporting_period WHERE singleton=true FOR UPDATE')).rows[0]);
      if (current.revision !== revision || (action === 'open' ? !!current.period : !current.period)) throw conflict();
      const next = action === 'open' ? period : null;
      await client.query(`UPDATE international_reporting_period SET month=$1,year=$2,revision=revision+1
        WHERE singleton=true`, [next?.month || null, next?.year || null]);
      await client.query(`INSERT INTO international_reporting_audit(actor_id,action,details)
        VALUES ($1,$2,$3)`, [actorId, 'period-' + action, JSON.stringify(next || current.period)]);
    });
  }

  async function staffReports(studentId, { includeDraftVersions = true } = {}) {
    const result = await pool.query(`SELECT r.student_id,r.student_name,r.month,r.year,r.report,r.reported_at,r.submitted,
      ${includeDraftVersions
    ? `COALESCE((SELECT jsonb_agg(jsonb_build_object('revision',v.revision,'report',v.report,'savedAt',v.saved_at)
        ORDER BY v.revision DESC) FROM international_draft_versions v WHERE v.report_id=r.id), '[]'::jsonb)`
    : "'[]'::jsonb"} AS versions
      FROM international_reports r WHERE ($1::uuid IS NULL OR r.student_id=$1)
      ORDER BY r.reported_at DESC NULLS LAST,r.id`, [studentId || null]);
    return result.rows.map(row => ({ ...reportFields(row), submitted: row.submitted, versions: row.versions }));
  }

  async function reportingTracker(periodOverride = null, testCoreUserId = null) {
    if (periodOverride && !validReportingPeriod(periodOverride)) throw new Error('Invalid International reporting period.');
    return withTransaction(pool, async client => {
      const period = periodOverride || periodState((await client.query(
        'SELECT month,year,revision FROM international_reporting_period WHERE singleton=true FOR SHARE')).rows[0]).period;
      if (!period) return { period: null, students: [] };
      const { rows } = await client.query(`SELECT s.id,s.first_name,s.last_name,s.kamar_status,
          to_char(s.arrival_date,'YYYY-MM-DD') AS arrival_date,
          to_char(s.leaving_date,'YYYY-MM-DD') AS leaving_date,
          count(r.id) FILTER (WHERE r.submitted=true)::int AS submitted_count
        FROM international_students s LEFT JOIN international_reports r ON r.student_id=s.id
          AND r.month=$1 AND r.year=$2
        WHERE s.kamar_status='Current' ${testCoreUserId ? `OR (s.kamar_status='Test' AND s.core_user_id::text=$3
          AND EXISTS (SELECT 1 FROM international_test_students t WHERE t.student_id=s.id AND t.enabled=true))` : ''}
        GROUP BY s.id ORDER BY lower(s.last_name),lower(s.first_name),s.id`,
      testCoreUserId ? [period.month, period.year, testCoreUserId] : [period.month, period.year]);
      const month = `${period.year}-${String(reportMonths.indexOf(period.month) + 1).padStart(2, '0')}`;
      return {
        period,
        students: rows.filter(row => !row.arrival_date || !row.leaving_date ||
          (row.arrival_date.slice(0, 7) <= month && month <= row.leaving_date.slice(0, 7))).map(row => ({
          uid: row.id,
          name: [row.first_name, row.last_name].filter(Boolean).join(' '),
          ...(row.kamar_status === 'Test' ? { test: true } : {}),
          status: row.submitted_count > 1 ? 'needs-review' : row.submitted_count === 1 ? 'submitted' : 'not-submitted'
        }))
      };
    });
  }

  async function studentReports(coreUserId) {
    return withTransaction(pool, async client => {
      const result = await client.query(`SELECT id FROM international_students
        WHERE core_user_id=$1 AND kamar_status='Current' FOR SHARE`, [coreUserId]);
      if (result.rows.length !== 1) return null;
      const studentId = result.rows[0].id;
      const state = periodState((await client.query(
        'SELECT month,year,revision FROM international_reporting_period WHERE singleton=true FOR SHARE')).rows[0]);
      const reports = await client.query(`SELECT student_id,student_name,month,year,report,reported_at,submitted
        FROM international_reports WHERE student_id=$1 ORDER BY reported_at DESC NULLS LAST,id`, [studentId]);
      return {
        period: state.period,
        submitted: Boolean(state.period && reports.rows.some(row => row.month === state.period.month &&
          row.year === state.period.year && row.submitted === true)),
        reports: reports.rows.filter(row => row.submitted === true).map(reportFields)
      };
    });
  }

  async function submitStudentReport(coreUserId, requestedPeriod, report) {
    return withTransaction(pool, async client => {
      if (blockGoogleForms) await assertLegacyReportsWritable(client);
      const result = await client.query(`SELECT id,first_name,last_name FROM international_students
        WHERE core_user_id=$1 AND kamar_status='Current' FOR UPDATE`, [coreUserId]);
      if (result.rows.length !== 1) return null;
      const student = result.rows[0];
      const state = periodState((await client.query(
        'SELECT month,year,revision FROM international_reporting_period WHERE singleton=true FOR SHARE')).rows[0]);
      if (!state.period || state.period.month !== requestedPeriod.month || state.period.year !== requestedPeriod.year) {
        throw conflict();
      }
      const previous = await client.query(`SELECT id,submitted FROM international_reports
        WHERE student_id=$1 AND month=$2 AND year=$3 FOR UPDATE`,
      [student.id, state.period.month, state.period.year]);
      if (previous.rows.some(row => row.submitted === true)) throw conflict();
      const name = [student.first_name, student.last_name].filter(Boolean).join(' ') || 'Student';
      await client.query(`INSERT INTO international_reports
        (id,student_id,student_name,month,year,report,submitted,reported_at)
        VALUES ($1,$2,$3,$4,$5,$6,true,$7)`,
      [crypto.randomUUID(), student.id, name, state.period.month, state.period.year, report, Date.now()]);
      await client.query(`INSERT INTO international_reporting_audit(actor_id,action,student_id,details)
        VALUES ($1,'submit-report',$2,$3)`, [coreUserId, student.id, JSON.stringify(state.period)]);
      return { submitted: true };
    });
  }

  async function parentReports(parentUid, requiredStudentId = null, email = null) {
    return withTransaction(pool, async client => {
      const links = await client.query(`SELECT p.student_id FROM international_parent_students p
        JOIN international_students s ON s.id=p.student_id
        WHERE p.parent_uid=$1 AND p.active=true AND s.kamar_status IS DISTINCT FROM 'Test'
          AND (p.authorised_email IS NULL OR p.authorised_email=lower(trim($2))) FOR SHARE OF p`,
      [parentUid, email]);
      const ids = links.rows.map(row => row.student_id);
      if (!ids.length || (requiredStudentId && !ids.includes(requiredStudentId))) return null;
      const selected = requiredStudentId ? [requiredStudentId] : ids;
      const result = await client.query(`SELECT student_id,student_name,month,year,report,reported_at
        FROM international_reports WHERE submitted=true AND student_id=ANY($1::uuid[])
        ORDER BY reported_at DESC NULLS LAST,id`, [selected]);
      return result.rows.map(reportFields);
    });
  }

  async function parentStudents(parentUid, requiredStudentId = null, email = null) {
    const result = await pool.query(`SELECT s.id,s.first_name,s.last_name,s.school_email,s.timetable
      FROM international_parent_students p JOIN international_students s ON s.id=p.student_id
      WHERE p.parent_uid=$1 AND p.active=true AND s.kamar_status='Current'
        AND ($2::uuid IS NULL OR s.id=$2) AND (p.authorised_email IS NULL OR p.authorised_email=lower(trim($3)))
      ORDER BY lower(s.last_name),lower(s.first_name),s.id`, [parentUid, requiredStudentId, email]);
    return result.rows.length ? result.rows : null;
  }

  return { reportingPeriod, changeReportingPeriod, staffReports, reportingTracker,
    studentReports, submitStudentReport, parentReports, parentStudents };
}

module.exports = { createInternationalReportingService, periodState };
