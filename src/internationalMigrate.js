require('dotenv').config();
const fs = require('fs/promises');
const path = require('path');
const { Client } = require('pg');
const { databaseOptions } = require('./internationalDatabase');

async function migrate(env = process.env) {
  const options = databaseOptions(env);
  const client = new Client(options);
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('international-migrations'))");
    await client.query(`CREATE TABLE IF NOT EXISTS international_schema_migrations
      (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    const directory = path.join(__dirname, 'international-migrations');
    const files = (await fs.readdir(directory)).filter(name => name.endsWith('.sql')).sort();
    for (const name of files) {
      const applied = await client.query('SELECT 1 FROM international_schema_migrations WHERE name=$1', [name]);
      if (applied.rowCount) continue;
      await client.query(await fs.readFile(path.join(directory, name), 'utf8'));
      await client.query('INSERT INTO international_schema_migrations(name) VALUES ($1)', [name]);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  migrate().then(() => console.log('International database migrations complete.')).catch(error => {
    console.error('[international] Database migration failed:', error.code || error.message);
    process.exitCode = 1;
  });
}

module.exports = { migrate };
