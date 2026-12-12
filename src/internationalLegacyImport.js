require('dotenv').config();
const { createInternationalPool, withTransaction } = require('./internationalDatabase');
const { internationalContentState, validReportingPeriod } = require('./internationalParent');

const pages = [
  ['information', 'information_page', 'paragraphs'],
  ['activities', 'activity_page', 'paragraphs'],
  ['calendar', 'calendar_page', 'events']
];

async function importSharedData(pool) {
  return withTransaction(pool, async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('international-legacy-import'))");
    const capture = await client.query('SELECT 1 FROM international_legacy_capture WHERE singleton=true');
    if (capture.rows.length !== 1) throw new Error('Capture the historical International data first.');
    const prior = await client.query('SELECT 1 FROM international_legacy_import WHERE singleton=true');
    if (prior.rowCount) throw new Error('Shared historical data has already been imported.');
    for (const [kind, id, field] of pages) {
      const source = await client.query(`SELECT payload FROM international_legacy_documents
        WHERE collection='app_content' AND document_id=$1`, [id]);
      const payload = source.rows[0]?.payload || { [field]: [] };
      internationalContentState({
        exists: true, data: () => payload, updateTime: { seconds: 0, nanoseconds: 0 }
      }, kind);
      const result = await client.query(`UPDATE international_content SET payload=$2,revision=revision+1
        WHERE kind=$1 AND revision=0 RETURNING kind`, [kind, JSON.stringify(payload)]);
      if (result.rowCount !== 1) throw new Error('International content has changed. Review it before importing.');
    }
    const config = await client.query(`SELECT payload FROM international_legacy_documents
      WHERE collection='system_settings' AND document_id='reports_config'`);
    const settings = config.rows[0]?.payload;
    let period = null;
    if (settings && settings.reports_active !== false) {
      period = { month: settings.active_month, year: String(settings.active_year ?? '') };
      if (settings.reports_active !== true || !validReportingPeriod(period)) {
        throw new Error('The historical reporting period is invalid and requires review.');
      }
    }
    const updated = await client.query(`UPDATE international_reporting_period
      SET month=$1,year=$2,revision=revision+1 WHERE singleton=true AND revision=0 RETURNING singleton`,
    [period?.month || null, period?.year || null]);
    if (updated.rowCount !== 1) throw new Error('The reporting period has changed. Review it before importing.');
    const reviews = await client.query(`SELECT document_id,payload->>'decision' AS decision
      FROM international_legacy_documents WHERE collection='international_account_reviews'`);
    for (const row of reviews.rows) {
      await client.query('INSERT INTO international_account_reviews(uid,decision) VALUES ($1,$2)', [row.document_id, row.decision]);
    }
    await client.query('INSERT INTO international_legacy_import(singleton) VALUES (true)');
    return { imported: true };
  });
}

if (require.main === module) {
  const pool = createInternationalPool();
  importSharedData(pool).then(() => console.log('International shared data imported for review.'))
    .catch(error => {
      console.error('[international] Shared data import failed:', error.code || error.message);
      process.exitCode = 1;
    }).finally(() => pool.end());
}

module.exports = { importSharedData };
