const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Pool } = require('pg');

const connectionString = process.env.GUIDANCE_RECOVERY_TEST_DATABASE_URL;

test('Guidance recovery pause blocks writes and rejects forms from before a pause', {
  skip: !connectionString && 'Set GUIDANCE_RECOVERY_TEST_DATABASE_URL to an isolated test database.'
}, async () => {
  const admin = new Pool({ connectionString });
  const schema = `guidance_recovery_test_${process.pid}_${Date.now()}`;
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new Pool({ connectionString, options: `-c search_path=${schema}` });
  const tables = ['students', 'custom_options', 'users', 'user_roles',
    'spreadsheet_sync_config', 'spreadsheet_uploads'];
  try {
    for (const table of tables) await pool.query(`CREATE TABLE ${table} (value text)`);
    const sql = await fs.readFile(path.join(__dirname, '..', 'hosted-apps',
      'guidance-counsellor-app', 'migrations', '001_recovery_pause.sql'), 'utf8');
    await pool.query(sql);
    for (const table of tables) {
      await assert.rejects(pool.query(`INSERT INTO ${table} VALUES ('dummy')`), error => error.code === '55000');
    }
    await pool.query('UPDATE guidance_recovery_control SET paused=false');
    await assert.rejects(pool.query("INSERT INTO students VALUES ('dummy')"), error => error.code === '55000');
    const oldRequest = await pool.connect();
    try {
      await oldRequest.query('BEGIN');
      await oldRequest.query("SELECT set_config('whs.guidance_generation','0',true)");
      await oldRequest.query("INSERT INTO students VALUES ('dummy')");
      const pausing = pool.query('UPDATE guidance_recovery_control SET paused=true, generation=generation+1');
      const blocked = await Promise.race([pausing.then(() => false), new Promise(resolve => setTimeout(() => resolve(true), 100))]);
      assert.equal(blocked, true);
      await oldRequest.query('COMMIT');
      await pausing;
    } finally { oldRequest.release(); }
    await assert.rejects(pool.query('TRUNCATE students'), error => error.code === '55000');
    await pool.query('UPDATE guidance_recovery_control SET paused=false');
    const stale = await pool.connect();
    try {
      await stale.query('BEGIN');
      await stale.query("SELECT set_config('whs.guidance_generation','0',true)");
      await assert.rejects(stale.query("INSERT INTO students VALUES ('stale')"), error => error.code === '55000');
      await stale.query('ROLLBACK');
      await stale.query('BEGIN');
      await stale.query("SELECT set_config('whs.guidance_generation','1',true)");
      await stale.query("INSERT INTO students VALUES ('current')");
      await stale.query('COMMIT');
      await pool.query('UPDATE guidance_recovery_control SET paused=true');
      await stale.query('BEGIN');
      await stale.query("SELECT set_config('whs.guidance_recovery','enabled',true)");
      await stale.query("DELETE FROM students WHERE value='dummy'");
      await stale.query('COMMIT');
    } finally { stale.release(); }
    assert.deepEqual((await pool.query('SELECT value FROM students')).rows, [{ value: 'current' }]);
  } finally {
    await pool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  }
});
