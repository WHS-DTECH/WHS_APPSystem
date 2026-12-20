const fs = require('node:fs/promises');
const path = require('node:path');
const { Pool } = require('pg');
const { DATA_TABLES, requireSeparateProtected } = require('./guidanceRecoveryDatabase');
const { createProtectedPools, poolOptions } = require('./guidanceRecovery');

async function installGuidanceRecoveryGuard({ pool, protectedPools }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await requireSeparateProtected(client, protectedPools);
    const schemas = await client.query(`SELECT nspname FROM pg_namespace
      WHERE nspname <> 'public' AND nspname <> 'information_schema' AND nspname NOT LIKE 'pg\\_%' ESCAPE '\\'`);
    if (schemas.rows.length) throw new Error('The Guidance database has additional schemas that need review.');
    const objects = await client.query(`SELECT c.relname,c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S','f') ORDER BY c.relname`);
    if (objects.rows.some(row => row.relkind !== 'r') ||
        JSON.stringify(objects.rows.map(row => row.relname)) !== JSON.stringify([...DATA_TABLES].sort())) {
      throw new Error('The Guidance database has unsupported objects or recovery is already installed.');
    }
    await client.query(`LOCK TABLE ${DATA_TABLES.map(table => `public."${table}"`).join(', ')} IN ACCESS EXCLUSIVE MODE`);
    const migration = await fs.readFile(path.join(__dirname, '..', 'hosted-apps', 'guidance-counsellor-app',
      'migrations', '001_recovery_pause.sql'), 'utf8');
    await client.query(migration);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}

async function main(env = process.env) {
  if (env.GUIDANCE_RECOVERY_SETUP_CONFIRM !== 'PAUSE GUIDANCE FOR RECOVERY') {
    throw new Error('Explicit confirmation is required to pause Guidance and install its recovery safeguards.');
  }
  if (env.GUIDANCE_COUNSELLOR_RECOVERY_ENABLED === 'true' || env.GUIDANCE_COUNSELLOR_ENCRYPTION_KEY) {
    throw new Error('Install the pause before enabling recovery or configuring the new Guidance key.');
  }
  if (!env.GUIDANCE_COUNSELLOR_APP_DATABASE_URL) throw new Error('The separate Guidance database is not configured.');
  const pool = new Pool(poolOptions(env.GUIDANCE_COUNSELLOR_APP_DATABASE_URL));
  const protectedPools = createProtectedPools(env);
  try {
    await installGuidanceRecoveryGuard({ pool, protectedPools });
    console.log('Guidance write safeguards installed. Guidance changes are paused.');
  } finally {
    await pool.end();
    await Promise.all(protectedPools.map(item => item.end()));
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error('Guidance recovery setup failed:', error.message);
    process.exitCode = 1;
  });
}

module.exports = { installGuidanceRecoveryGuard };
