require('dotenv').config();
const crypto = require('crypto');
const { applicationDefault, getApps, initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { createInternationalPool, withTransaction } = require('./internationalDatabase');

const collections = {
  users: ['name', 'email', 'role', 'isActive'],
  reports: ['studentId', 'schuelerName', 'monat', 'jahr', 'report', 'timestamp', 'abgegeben'],
  international_parent_links: ['active', 'studentIds'],
  international_student_links_by_core: ['studentUid', 'active', 'revision'],
  international_student_links_by_student: ['coreUserId', 'active', 'revision'],
  international_account_reviews: ['decision', 'reviewedBy', 'reviewedAt'],
  international_account_review_audit: ['uid', 'previousDecision', 'decision', 'actorId', 'timestamp'],
  international_student_link_audit: ['actorId', 'coreUserId', 'studentUid', 'action', 'reviewConfirmed', 'identityVerified', 'createdAt'],
  international_parent_link_audit: ['actorId', 'parentUid', 'studentUid', 'action', 'previous', 'next', 'reviewConfirmed', 'relationshipVerified', 'createdAt'],
  international_reporting_period_audit: ['actorId', 'action', 'month', 'year', 'confirmed', 'createdAt'],
  international_content_audit: ['actorId', 'kind', 'action', 'entryId', 'language', 'confirmed', 'createdAt'],
  international_parent_view_audit: ['actorId', 'parentUid', 'studentUid', 'action', 'createdAt'],
  international_student_view_audit: ['actorId', 'studentUid', 'action', 'createdAt']
};
const documents = [
  ['app_content', 'information_page', ['paragraphs']],
  ['app_content', 'activity_page', ['paragraphs']],
  ['app_content', 'calendar_page', ['events']],
  ['system_settings', 'reports_config', ['reports_active', 'active_month', 'active_year']]
];

function sourceVersion(doc) {
  if (!doc.updateTime || !Number.isInteger(doc.updateTime.seconds) ||
      !Number.isInteger(doc.updateTime.nanoseconds)) throw new Error('A source document has no valid update version.');
  return `${doc.updateTime.seconds}:${doc.updateTime.nanoseconds}`;
}

function selectedFields(data, fields) {
  return Object.fromEntries(fields.filter(field => Object.hasOwn(data, field)).map(field => [field, data[field]]));
}

async function captureSource(db) {
  return db.runTransaction(async transaction => {
    const result = [];
    for (const [collection, fields] of Object.entries(collections)) {
      const snapshot = await transaction.get(db.collection(collection).select(...fields));
      for (const doc of snapshot.docs) {
        result.push({ collection, id: doc.id, version: sourceVersion(doc), payload: selectedFields(doc.data(), fields) });
      }
    }
    for (const [collection, id, fields] of documents) {
      const doc = await transaction.get(db.collection(collection).doc(id));
      result.push(doc.exists
        ? { collection, id, version: sourceVersion(doc), payload: selectedFields(doc.data(), fields) }
        : { collection, id, version: 'missing', payload: null });
    }
    return result.sort((a, b) => a.collection.localeCompare(b.collection) || a.id.localeCompare(b.id));
  }, { readOnly: true });
}

function captureDigest(items) {
  return crypto.createHash('sha256')
    .update(JSON.stringify(items.map(({ collection, id, version }) => ({ collection, id, version }))))
    .digest('hex');
}

function firebaseDatabase(env) {
  if (env.INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED !== 'true' ||
      !env.GOOGLE_APPLICATION_CREDENTIALS || env.GOOGLE_CLOUD_PROJECT !== 'whsinternational' ||
      !/^projects\/\d+\/locations\/global\/workloadIdentityPools\/[a-z0-9-]+\/providers\/[a-z0-9-]+$/.test(
        env.GCP_WORKLOAD_IDENTITY_PROVIDER || '') ||
      env.GCP_SERVICE_ACCOUNT_EMAIL !== 'international-account-review@whsinternational.iam.gserviceaccount.com') {
    throw new Error('The dedicated live International Firebase reader is not configured.');
  }
  const name = 'international-legacy-capture';
  const app = getApps().find(item => item.name === name)
    || initializeApp({ credential: applicationDefault(), projectId: 'whsinternational' }, name);
  return getFirestore(app);
}

async function run(mode, { env = process.env, db = firebaseDatabase(env), pool = createInternationalPool(env) } = {}) {
  if (!['capture', 'verify'].includes(mode)) throw new Error('Choose capture or verify.');
  const items = await captureSource(db);
  const digest = captureDigest(items);
  if (mode === 'verify') {
    const result = await pool.query('SELECT source_digest FROM international_legacy_capture WHERE singleton=true');
    if (result.rows.length !== 1 || result.rows[0].source_digest !== digest) {
      throw new Error('Firebase data changed since capture, or no capture exists. Do not switch access.');
    }
    return { documents: items.filter(item => item.payload !== null).length, unchanged: true };
  }
  await withTransaction(pool, async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('international-legacy-capture'))");
    const prior = await client.query('SELECT 1 FROM international_legacy_capture WHERE singleton=true');
    if (prior.rowCount) throw new Error('A legacy capture already exists. Review it before another capture.');
    for (const item of items) {
      if (item.payload === null) continue;
      await client.query(`INSERT INTO international_legacy_documents(collection,document_id,payload,source_version)
        VALUES ($1,$2,$3,$4)`, [item.collection, item.id, JSON.stringify(item.payload), item.version]);
    }
    await client.query('INSERT INTO international_legacy_capture(singleton,source_digest) VALUES (true,$1)', [digest]);
  });
  return { documents: items.filter(item => item.payload !== null).length, captured: true };
}

if (require.main === module) {
  const mode = process.argv[2];
  if (!['capture', 'verify'].includes(mode)) {
    console.error('Use: node src/internationalLegacyCapture.js capture|verify');
    process.exitCode = 1;
  } else {
    const pool = createInternationalPool();
    run(mode, { db: firebaseDatabase(process.env), pool })
      .then(result => console.log(`International legacy ${mode} complete: ${result.documents} documents.`))
      .catch(error => {
        console.error('[international] Legacy capture failed:', error.code || error.message);
        process.exitCode = 1;
      }).finally(() => pool.end());
  }
}

module.exports = { captureSource, captureDigest, firebaseDatabase, run };
