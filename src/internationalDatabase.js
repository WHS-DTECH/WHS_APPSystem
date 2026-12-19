const { Pool } = require('pg');

function databaseOptions(env = process.env) {
  const connectionString = env.INTERNATIONAL_DATABASE_URL;
  if (!connectionString) throw new Error('Set INTERNATIONAL_DATABASE_URL to the separate International database.');
  let target;
  try {
    target = new URL(connectionString);
  } catch {
    throw new Error('The International database connection must be a PostgreSQL URL.');
  }
  if (!['postgres:', 'postgresql:'].includes(target.protocol) || !target.hostname || target.pathname === '/') {
    throw new Error('The International database connection must identify a PostgreSQL database.');
  }
  const otherKeys = [
    'DATABASE_URL', 'INTEGRATION_KAMAR_DATABASE_URL', 'TEACHER_PLANNER_DATABASE_URL',
    'ASSESSMENT_MANAGER_DATABASE_URL', 'LEARNING_AREA_MANAGER_DATABASE_URL',
    'DTECH_DATABASE_URL', 'CLASS_TRAINING_DATABASE_URL'
  ];
  for (const key of otherKeys) {
    if (!env[key]) continue;
    let other;
    try {
      other = new URL(env[key]);
    } catch {
      throw new Error(`Cannot verify database separation: ${key} is invalid.`);
    }
    if (target.hostname.toLowerCase() === other.hostname.toLowerCase() &&
        (target.port || '5432') === (other.port || '5432') && target.pathname === other.pathname) {
      throw new Error('International must use its own database, separate from Core and other modules.');
    }
  }
  return {
    connectionString,
    ssl: env.INTERNATIONAL_DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
    max: 5,
    connectionTimeoutMillis: 10000
  };
}

function createInternationalPool(env = process.env) {
  const pool = new Pool(databaseOptions(env));
  pool.on('error', () => console.error('[international] Idle database connection failed.'));
  return pool;
}

function requireCutover(pool) {
  async function check() {
    const result = await pool.query('SELECT 1 FROM international_cutover_ready WHERE singleton=true');
    if (result.rows.length !== 1) throw new Error('International migration has not been verified for cutover.');
  }
  return {
    async query(...args) {
      await check();
      return pool.query(...args);
    },
    async connect() {
      await check();
      return pool.connect();
    }
  };
}

async function withTransaction(pool, callback) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function assertLegacyReportsWritable(client) {
  await client.query("SELECT pg_advisory_xact_lock(hashtext('international-google-forms'))");
  const result = await client.query('SELECT 1 FROM international_google_forms LIMIT 1');
  if (result.rows.length) {
    throw Object.assign(new Error('Google Forms has replaced legacy submissions.'), { code: 'google-forms-active' });
  }
}

module.exports = { databaseOptions, createInternationalPool, requireCutover, withTransaction, assertLegacyReportsWritable };
