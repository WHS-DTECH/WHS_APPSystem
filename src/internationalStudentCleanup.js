const crypto = require('node:crypto');
const PDFDocument = require('pdfkit');
const { createInternationalPool, requireCutover } = require('./internationalDatabase');

const tables = [
  ['international_students', 'id', 'Student profiles'],
  ['international_student_legacy_ids', 'legacy_uid', 'Historical student links'],
  ['international_profile_audit', 'id', 'Student profile audit entries'],
  ['international_reports', 'id', 'Reports and drafts'],
  ['international_parent_students', 'parent_uid,student_id', 'Parent access links'],
  ['international_pending_students', 'id', 'Waiting student records'],
  ['international_pending_parent_registrations', 'pending_student_id,parent_uid', 'Waiting student parent registrations'],
  ['international_pending_parent_audit', 'id', 'Waiting student parent audit entries'],
  ['international_test_students', 'student_id', 'Test student markers'],
  ['international_draft_heads', 'report_id', 'Draft histories'],
  ['international_draft_versions', 'report_id,revision', 'Draft versions'],
  ['international_reporting_audit', 'id', null],
  ['international_account_reviews', 'uid', null],
  ['international_legacy_documents', 'collection,document_id', null]
];
const studentUids = `SELECT legacy_uid FROM international_student_legacy_ids
  UNION SELECT document_id FROM international_legacy_documents WHERE collection='users' AND payload->>'role'='student'`;
const legacyStudentCollections = [
  'reports', 'international_student_links_by_core', 'international_student_links_by_student',
  'international_student_link_audit', 'international_parent_links', 'international_parent_link_audit',
  'international_parent_view_audit', 'international_student_view_audit'
];
const legacyCondition = `(collection = ANY($1::text[])
  OR (collection='users' AND payload->>'role'='student')
  OR (collection='international_account_reviews' AND document_id IN (${studentUids}))
  OR (collection='international_account_review_audit' AND payload->>'uid' IN (${studentUids})))`;
const reviewCondition = `uid IN (${studentUids})`;
const auditCondition = `(student_id IS NOT NULL OR details->>'uid' IN (${studentUids})
  OR details->>'studentUid' IN (${studentUids}))`;
const fail = (message, status = 409) => Object.assign(new Error(message), { status });
const countEntry = (label, count) => ({ label, years: count ? [{ year: 'All years', count }] : [] });

async function snapshot(client, generation) {
  const hash = crypto.createHash('sha256').update(JSON.stringify(['all', generation]));
  const counts = [];
  let students = [], waiting = [];
  for (const [table, order, label] of tables) {
    const result = await client.query(`SELECT row_to_json(item)::text AS row FROM
      (SELECT * FROM ${table} ORDER BY ${order}) item`);
    hash.update(table + '\n');
    for (const item of result.rows) hash.update(item.row + '\n');
    if (label) counts.push(countEntry(label, result.rows.length));
    if (table === 'international_students') students = result.rows.map(item => JSON.parse(item.row));
    if (table === 'international_pending_students') waiting = result.rows.map(item => JSON.parse(item.row));
  }
  const legacy = await client.query(`SELECT collection,document_id,${legacyCondition} AS selected
    FROM international_legacy_documents ORDER BY collection,document_id`, [legacyStudentCollections]);
  const selectedLegacy = legacy.rows.filter(row => row.selected === true);
  const retainedLegacy = legacy.rows.filter(row => row.selected !== true);
  const accountReviews = await client.query(`SELECT count(*)::integer AS count FROM international_account_reviews WHERE ${reviewCondition}`);
  const audit = await client.query(`SELECT count(*)::integer AS count FROM international_reporting_audit WHERE ${auditCondition}`);
  const retainedReviews = await client.query(`SELECT uid FROM international_account_reviews
    WHERE NOT COALESCE(${reviewCondition},false) ORDER BY uid`);
  const retainedAudit = await client.query(`SELECT id::text AS id FROM international_reporting_audit
    WHERE NOT COALESCE(${auditCondition},false) ORDER BY id`);
  counts.push(countEntry('Identifiable historical documents', selectedLegacy.length),
    countEntry('Identifiable student account reviews', accountReviews.rows[0].count),
    countEntry('Identifiable student reporting audit entries', audit.rows[0].count));
  return { token: hash.digest('base64url'), counts, students, waiting, selectedLegacy, retainedLegacy,
    retainedReviews: retainedReviews.rows, retainedAudit: retainedAudit.rows };
}

async function reviewPdf(reviewed) {
  const doc = new PDFDocument({ margin: 45, info: { Title: 'International student cleanup review' } });
  const chunks = [];
  const finished = new Promise((resolve, reject) => {
    doc.on('data', chunk => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  doc.fontSize(18).text('International student cleanup review');
  doc.fontSize(11).text('Scope: all students and waiting students, regardless of dates or year.');
  doc.moveDown().text('This summary is not a restorable backup. Deletion is irreversible.');
  doc.text('Profiles, linked reports, drafts, parent links and identifiable historical student records in the International database will be removed.');
  doc.text('KAMAR, Core accounts, Firebase, Google Forms, response spreadsheets, calendar events and provider-managed backups are not changed. Data may be recreated by later imports or linking.');
  doc.text('Historical records and audit entries listed below are retained for separate review and may still contain student information.');
  doc.moveDown().fontSize(14).text('Records to remove');
  doc.fontSize(10);
  for (const item of reviewed.counts) {
    doc.text(`${item.label}: ${item.years.length ? item.years[0].count : 0}`);
  }
  doc.moveDown().fontSize(14).text('Student profiles');
  doc.fontSize(10);
  for (const student of reviewed.students) {
    doc.text(`${student.first_name} ${student.last_name} | ${student.school_email || 'No school email'} | ${student.arrival_date || 'Arrival not set'} to ${student.leaving_date || 'Leaving not set'}`);
  }
  if (!reviewed.students.length) doc.text('None.');
  doc.moveDown().fontSize(14).text('Waiting student records');
  doc.fontSize(10);
  for (const student of reviewed.waiting) doc.text(`${student.first_name} ${student.last_name}`);
  if (!reviewed.waiting.length) doc.text('None.');
  doc.moveDown().fontSize(14).text('Identifiable historical records to remove');
  doc.fontSize(10);
  for (const item of reviewed.selectedLegacy) doc.text(`${item.collection}: ${item.document_id}`);
  if (!reviewed.selectedLegacy.length) doc.text('None.');
  doc.moveDown().fontSize(14).text('Retained historical records requiring review');
  doc.fontSize(10);
  for (const item of reviewed.retainedLegacy) doc.text(`${item.collection}: ${item.document_id}`);
  if (!reviewed.retainedLegacy.length) doc.text('None.');
  doc.moveDown().fontSize(14).text('Retained account reviews requiring review');
  doc.fontSize(10);
  for (const item of reviewed.retainedReviews) doc.text(item.uid);
  if (!reviewed.retainedReviews.length) doc.text('None.');
  doc.moveDown().fontSize(14).text('Retained reporting audit entries requiring review');
  doc.fontSize(10);
  for (const item of reviewed.retainedAudit) doc.text(`Audit entry: ${item.id}`);
  if (!reviewed.retainedAudit.length) doc.text('None.');
  doc.end();
  return finished;
}

function createInternationalStudentCleanupClient({ env = process.env, pool: injectedPool } = {}) {
  let pool = injectedPool;
  const getPool = () => {
    if (!pool) pool = requireCutover(createInternationalPool(env));
    return pool;
  };
  return async ({ operation, actor, year, token }) => {
    if (year !== undefined && year !== null) throw fail('International cleanup is available for all years only.', 400);
    const client = await getPool().connect();
    let transaction = false, discard = false;
    try {
      if (operation === 'sync-status') {
        const state = await client.query('SELECT paused FROM international_student_cleanup_lock WHERE singleton');
        if (state.rows.length !== 1) throw fail('International cleanup pause status is unavailable.', 503);
        return { paused: state.rows[0].paused };
      }
      await client.query(operation === 'prepare' ? 'BEGIN ISOLATION LEVEL REPEATABLE READ' : 'BEGIN');
      transaction = true;
      if (operation === 'delete') {
        await client.query('LOCK TABLE ' + tables.map(([name]) => name).join(', ') + ' IN SHARE ROW EXCLUSIVE MODE');
      }
      const state = await client.query(`SELECT paused,generation::text AS generation
        FROM international_student_cleanup_lock WHERE singleton FOR UPDATE`);
      if (state.rows.length !== 1) throw fail('International cleanup pause status is unavailable.', 503);
      if (operation === 'pause-sync' || operation === 'resume-sync') {
        const paused = operation === 'pause-sync';
        await client.query(`UPDATE international_student_cleanup_lock SET paused=$1,generation=generation+1
          WHERE singleton AND paused<>$1`, [paused]);
        await client.query('COMMIT'); transaction = false;
        return { paused };
      }
      if (!state.rows[0].paused) throw fail('Pause International student changes before reviewing or cleaning data.');
      if (operation !== 'delete' && operation !== 'prepare') throw fail('Unknown International cleanup operation.', 400);
      const reviewed = await snapshot(client, state.rows[0].generation);
      if (operation === 'prepare') {
        const report = await reviewPdf(reviewed);
        await client.query('COMMIT'); transaction = false;
        return { token: reviewed.token, counts: reviewed.counts, report: report.toString('base64') };
      }
      if (typeof token !== 'string' || token !== reviewed.token) {
        throw fail('International student data or pause settings changed. Download a new review PDF.');
      }
      await client.query("SELECT set_config('whs.international_student_cleanup', 'enabled', true)");
      await client.query(`DELETE FROM international_account_reviews WHERE ${reviewCondition}`);
      await client.query(`DELETE FROM international_reporting_audit WHERE ${auditCondition}`);
      await client.query(`DELETE FROM international_legacy_documents WHERE ${legacyCondition}`, [legacyStudentCollections]);
      for (const table of [
        'international_draft_versions', 'international_draft_heads', 'international_reports',
        'international_parent_students', 'international_profile_audit',
        'international_pending_parent_registrations', 'international_pending_parent_audit',
        'international_pending_students', 'international_test_students',
        'international_student_legacy_ids', 'international_students'
      ]) await client.query(`DELETE FROM ${table}`);
      const deleted = reviewed.counts.map(item => ({ label: item.label,
        count: item.years.reduce((total, entry) => total + entry.count, 0) }));
      await client.query('INSERT INTO international_student_cleanup_receipts(actor_id,counts) VALUES ($1,$2::jsonb)',
        [actor, JSON.stringify(deleted)]);
      await client.query('COMMIT'); transaction = false;
      return { deleted };
    } finally {
      if (transaction) {
        try { await client.query('ROLLBACK'); }
        catch (error) { discard = true; console.error('International cleanup rollback failed:', error.message); }
      }
      client.release(discard);
    }
  };
}

module.exports = { createInternationalStudentCleanupClient, snapshot };
