require('dotenv').config();
const { captureSource, captureDigest, firebaseDatabase } = require('./internationalLegacyCapture');
const { createInternationalPool, withTransaction } = require('./internationalDatabase');

const auditCollections = new Set([
  'international_account_review_audit', 'international_student_link_audit',
  'international_parent_link_audit', 'international_reporting_period_audit',
  'international_content_audit', 'international_parent_view_audit', 'international_student_view_audit'
]);
const key = (collection, id) => JSON.stringify([collection, id]);

async function reconcileSource(db, pool, actorId, env = process.env) {
  if (env.INTERNATIONAL_POSTGRES_REPORTS_ENABLED === 'true' || env.INTERNATIONAL_POSTGRES_CONTENT_ENABLED === 'true') {
    throw new Error('Source reconciliation is unavailable after cutover.');
  }
  if (typeof actorId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(actorId)) {
    throw new Error('An administrator ID is required.');
  }
  const source = await captureSource(db);
  const digest = captureDigest(source);
  return withTransaction(pool, async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('international-cutover'))");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('international-legacy-capture'))");
    const capture = await client.query('SELECT source_digest FROM international_legacy_capture WHERE singleton=true FOR UPDATE');
    const imported = await client.query('SELECT 1 FROM international_legacy_import WHERE singleton=true');
    if (capture.rows.length !== 1 || imported.rows.length !== 1) {
      throw new Error('The previous capture or shared import is missing.');
    }
    const old = await client.query('SELECT collection,document_id,payload,source_version FROM international_legacy_documents FOR UPDATE');
    const existing = new Map(old.rows.map(row => [key(row.collection, row.document_id), row]));
    let audits = 0, reviews = 0;
    const unchangedSettings = [];
    for (const item of source) {
      const id = key(item.collection, item.id);
      const previous = existing.get(id);
      existing.delete(id);
      if (item.payload === null) {
        if (previous) throw new Error('A captured source document was removed. Manual review is required.');
        continue;
      }
      if (previous?.source_version === item.version) continue;
      if (previous && item.collection === 'system_settings' && item.id === 'reports_config') {
        const same = await client.query(`UPDATE international_legacy_documents SET source_version=$3
          WHERE collection=$1 AND document_id=$2 AND payload=$4::jsonb RETURNING document_id`,
        [item.collection, item.id, item.version, JSON.stringify(item.payload)]);
        if (same.rowCount === 1) {
          unchangedSettings.push({ previousVersion: previous.source_version, sourceVersion: item.version });
          continue;
        }
      }
      if (!previous && auditCollections.has(item.collection)) {
        await client.query(`INSERT INTO international_legacy_documents(collection,document_id,payload,source_version)
          VALUES ($1,$2,$3,$4)`, [item.collection, item.id, JSON.stringify(item.payload), item.version]);
        audits++;
        continue;
      }
      if (previous && item.collection === 'international_account_reviews' &&
          typeof previous.payload?.decision === 'string' && typeof item.payload.decision === 'string') {
        const updated = await client.query(`UPDATE international_account_reviews SET decision=$2,updated_at=now()
          WHERE uid=$1 AND decision=$3 AND revision=0 AND updated_by IS NULL RETURNING uid`,
        [item.id, item.payload.decision, previous.payload.decision]);
        if (updated.rowCount !== 1) throw new Error('A staged account review changed and requires manual review.');
        await client.query(`UPDATE international_legacy_documents SET payload=$3,source_version=$4
          WHERE collection=$1 AND document_id=$2`,
        [item.collection, item.id, JSON.stringify(item.payload), item.version]);
        reviews++;
        continue;
      }
      throw new Error(`The historical ${item.collection} source changed and requires manual review.`);
    }
    if (existing.size) throw new Error('A captured source document was removed. Manual review is required.');
    if (captureDigest(await captureSource(db)) !== digest) {
      throw new Error('Firebase changed during reconciliation. Keep the source frozen and retry.');
    }
    await client.query('UPDATE international_legacy_capture SET source_digest=$1,captured_at=now() WHERE singleton=true', [digest]);
    await client.query('DELETE FROM international_cutover_ready WHERE singleton=true');
    await client.query(`INSERT INTO international_reporting_audit(actor_id,action,details)
      VALUES ($1,'reconcile-source',$2)`, [actorId, JSON.stringify({ audits, reviews, unchangedSettings })]);
    return { audits, reviews, unchanged: unchangedSettings.length };
  });
}

if (require.main === module) {
  const { pool: core, query } = require('./db');
  const pool = createInternationalPool();
  const actorId = process.argv[2];
  (async () => {
    const admin = await query(`SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id=u.id
      JOIN roles r ON r.id=ur.role_id WHERE u.id=$1 AND u.is_active=true AND r.name='ADMIN'`, [actorId]);
    if (admin.rows.length !== 1) throw new Error('An active Global ADMIN is required.');
    const result = await reconcileSource(firebaseDatabase(process.env), pool, actorId);
    console.log(`Source reconciled: ${result.audits} audit records, ${result.reviews} account reviews and ${result.unchanged} unchanged records.`);
  })().catch(error => {
    console.error('[international] Source reconciliation failed:', error.message);
    process.exitCode = 1;
  }).finally(async () => { await pool.end(); await core.end(); });
}

module.exports = { reconcileSource };
