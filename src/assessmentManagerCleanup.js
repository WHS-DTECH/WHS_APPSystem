const crypto = require('node:crypto');
const { Pool } = require('pg');
const { databaseOptions } = require('./modules/assessmentManager');
const { LOCK_ID } = require('./legacy/assessment-manager/auditSyncLock');
const { cleanupReport } = require('./legacy/assessment-manager/cleanupReport');

const tables = [
  { table: 'assessment_records', year: 'year', order: 'owner_id, year, entry_key' },
  { table: 'senior_audit_reports', year: 'assessment_year', order: 'assessment_year, report_key' },
  { table: 'senior_audit_enrolment', year: 'assessment_year', order: 'assessment_year, student_id, standard_number, standard_version' },
  { table: 'senior_audit_sync', year: 'assessment_year', order: 'assessment_year, owner_id' },
  { table: 'senior_audit_sync_jobs', year: 'assessment_year', order: 'assessment_year, owner_id' },
  { table: 'students_audit_sync', year: 'assessment_year', order: 'assessment_year, department_id' }
];
const labels = {
  senior_audit_reports: 'Senior Audit PDF snapshots',
  senior_audit_enrolment: 'Senior Audit enrolment decisions',
  senior_audit_sync: 'Senior Audit saved syncs',
  senior_audit_sync_jobs: 'Senior Audit sync jobs',
  students_audit_sync: 'Students Audit saved syncs'
};
const keep = ['title', 'department', 'subject', 'course', 'teacher', 'assessors', 'standardNumber',
  'standardTitle', 'version', 'level', 'credits', 'standardType', 'topic', 'folderId', 'folderName',
  'folderTopics', 'folderLinks', 'standardFolder', 'resourceLibraryId', 'courseLibraryInitialized'];
const internalKeep = ['consent', 'sourceTypes', 'consentBsasStandard', 'moderatorReport', 'conditions',
  'externalFeedback', 'previousCritique', 'context', 'allGrades', 'scheduleConsistent',
  'instructionsConsistent', 'judgements', 'evidenceStatements', 'clearInstructions', 'standardDetails',
  'critiqueName', 'critiqueSchool', 'critiqueDate', 'verifierId', 'verifierName', 'verifierSchool',
  'verifierPosition', 'verificationDate', 'signatory', 'signatoryPosition', 'signatoryDate', 'reviewed', 'benchmarks'];
const failure = (message, status = 409) => Object.assign(new Error(message), { status });

function cleanedParent(content) {
  if (!content || typeof content !== 'object' || Array.isArray(content)) throw failure('A moderation record is invalid. No data was changed.');
  const result = Object.fromEntries(keep.filter(key => Object.hasOwn(content, key) &&
    (key !== 'title' || !content.studentName && !content.studentId)).map(key => [key, content[key]]));
  if (content.internal !== undefined) {
    let internal;
    try { internal = JSON.parse(content.internal); }
    catch { throw failure('An internal moderation record could not be read. No data was changed.'); }
    if (!internal || typeof internal !== 'object' || Array.isArray(internal)) {
      throw failure('An internal moderation record could not be read. No data was changed.');
    }
    result.internal = JSON.stringify(Object.fromEntries(internalKeep.filter(key => Object.hasOwn(internal, key))
      .map(key => [key, internal[key]])));
  }
  return result;
}

async function snapshot(client, year, generation) {
  const hash = crypto.createHash('sha256');
  hash.update(JSON.stringify([year, generation]));
  const buckets = new Map([
    ['Parent moderation records to clear', new Map()],
    ['Individual student marking records', new Map()],
    ...Object.values(labels).map(label => [label, new Map()])
  ]);
  for (const entry of tables) {
    const result = await client.query(`SELECT row_to_json(item)::text AS row FROM
      (SELECT * FROM ${entry.table} WHERE ($1::integer IS NULL OR ${entry.year}=$1)
       ORDER BY ${entry.order}) item`, [year]);
    hash.update(entry.table + '\n');
    for (const item of result.rows) {
      hash.update(item.row + '\n');
      const row = JSON.parse(item.row);
      let label = labels[entry.table];
      if (entry.table === 'assessment_records') {
        if (row.parent_record === null) {
          cleanedParent(row.content);
          label = 'Parent moderation records to clear';
        } else {
          label = 'Individual student marking records';
        }
      }
      const bucket = buckets.get(label), value = row[entry.year];
      bucket.set(value, (bucket.get(value) || 0) + 1);
    }
  }
  return { token: hash.digest('base64url'), counts: [...buckets].map(([label, years]) => ({
    label, years: [...years].sort((a, b) => a[0] - b[0]).map(([year, count]) => ({ year, count }))
  })) };
}

function createAssessmentCleanupClient({ env = process.env, pool: injectedPool } = {}) {
  let pool = injectedPool;
  const getPool = () => {
    if (!pool) {
      pool = new Pool(databaseOptions(env));
      pool.on('error', () => console.error('Assessment Manager cleanup database connection failed.'));
    }
    return pool;
  };
  return async ({ operation, actor, year, token }) => {
    const client = await getPool().connect();
    let transaction = false, locked = false, discard = false;
    try {
      if (operation === 'sync-status') {
        const status = await client.query('SELECT paused FROM assessment_cleanup_sync_lock WHERE singleton');
        if (status.rows.length !== 1) throw failure('Assessment audit sync status is unavailable.', 503);
        return { paused: status.rows[0].paused };
      }
      if (operation === 'pause-sync' || operation === 'resume-sync' || operation === 'delete') {
        await client.query('SELECT pg_advisory_lock($1)', [LOCK_ID]);
        locked = true;
      }
      await client.query(operation === 'prepare' ? 'BEGIN ISOLATION LEVEL REPEATABLE READ' : 'BEGIN');
      transaction = true;
      const status = await client.query('SELECT paused, generation::text AS generation FROM assessment_cleanup_sync_lock WHERE singleton FOR UPDATE');
      if (status.rows.length !== 1) throw failure('Assessment audit sync status is unavailable.', 503);
      if (operation === 'pause-sync' || operation === 'resume-sync') {
        const paused = operation === 'pause-sync';
        await client.query('UPDATE assessment_cleanup_sync_lock SET paused=$1, generation=generation+1 WHERE singleton AND paused<>$1', [paused]);
        await client.query('COMMIT');
        transaction = false;
        return { paused };
      }
      if (!status.rows[0].paused) throw failure('Pause both Assessment Manager audit syncs before reviewing or cleaning data.');
      if (operation === 'delete') {
        await client.query('LOCK TABLE ' + tables.map(item => item.table).join(', ') + ' IN SHARE ROW EXCLUSIVE MODE');
      } else if (operation !== 'prepare') throw failure('Unknown Assessment Manager cleanup operation.', 400);
      const reviewed = await snapshot(client, year, status.rows[0].generation);
      if (operation === 'prepare') {
        await client.query('COMMIT');
        transaction = false;
        const report = await cleanupReport(year, reviewed.counts);
        return { ...reviewed, report: report.toString('base64') };
      }
      if (typeof token !== 'string' || token !== reviewed.token) throw failure('Assessment Manager data or sync settings changed. Download a new review PDF.');
      await client.query("SELECT set_config('whs.assessment_cleanup', 'enabled', true)");
      const removed = await client.query(`WITH deleted AS (
        DELETE FROM assessment_records WHERE ($1::integer IS NULL OR year=$1) AND parent_record IS NOT NULL
        RETURNING owner_id, year, entry_key, revision
      ), audited AS (
        INSERT INTO assessment_audit (owner_id,year,entry_key,action,revision)
        SELECT owner_id,year,entry_key,'deleted',revision FROM deleted RETURNING id
      ) SELECT count(*)::integer AS count FROM audited`, [year]);
      const parents = await client.query(`SELECT owner_id,year,entry_key,content FROM assessment_records
        WHERE ($1::integer IS NULL OR year=$1) AND parent_record IS NULL ORDER BY owner_id,year,entry_key`, [year]);
      for (const row of parents.rows) {
        const content = cleanedParent(row.content);
        await client.query(`WITH changed AS (
          UPDATE assessment_records SET content=$4::jsonb,revision=revision+1,updated_at=now()
          WHERE owner_id=$1 AND year=$2 AND entry_key=$3 RETURNING owner_id,year,entry_key,revision
        ) INSERT INTO assessment_audit(owner_id,year,entry_key,action,revision)
          SELECT owner_id,year,entry_key,'updated',revision FROM changed`,
        [row.owner_id, row.year, row.entry_key, JSON.stringify(content)]);
      }
      const deleted = [
        { label: 'Individual student marking records', count: removed.rows[0].count },
        { label: 'Parent moderation records cleared', count: parents.rows.length }
      ];
      for (const entry of tables.slice(1)) {
        const result = await client.query(`DELETE FROM ${entry.table} WHERE ($1::integer IS NULL OR ${entry.year}=$1)`, [year]);
        deleted.push({ label: labels[entry.table], count: result.rowCount });
      }
      await client.query('INSERT INTO assessment_cleanup_receipts(actor_id,assessment_year,counts) VALUES ($1,$2,$3::jsonb)',
        [actor, year, JSON.stringify(deleted)]);
      await client.query('COMMIT');
      transaction = false;
      return { deleted };
    } finally {
      if (transaction) {
        try { await client.query('ROLLBACK'); }
        catch (error) { discard = true; console.error('Assessment Manager cleanup rollback failed:', error.message); }
      }
      if (locked) {
        try { await client.query('SELECT pg_advisory_unlock($1)', [LOCK_ID]); }
        catch (error) { discard = true; console.error('Assessment Manager cleanup lock release failed:', error.message); }
      }
      client.release(discard);
    }
  };
}

module.exports = { createAssessmentCleanupClient, cleanedParent, snapshot };
