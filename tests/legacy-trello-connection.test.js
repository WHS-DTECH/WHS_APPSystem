const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');
const { transferLegacyConnection } = require('../src/legacyTrelloConnection');

const owner = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const env = {
  TEACHER_PLANNER_TRELLO_OWNER_ID: owner,
  TEACHER_PLANNER_TRELLO_API_KEY: 'a'.repeat(32),
  TEACHER_PLANNER_TRELLO_TOKEN: 'b'.repeat(64),
  TEACHER_PLANNER_TRELLO_WRITE_TOKEN: 'c'.repeat(64),
  TEACHER_PLANNER_TEACHING_TRELLO_BOARD_ID: 'd'.repeat(24),
  TEACHER_PLANNER_TEACHING_TRELLO_LIST_ID: 'e'.repeat(24),
  GOOGLE_CALENDAR_TOKEN_KEY: crypto.randomBytes(32).toString('base64')
};

function database() {
  const rows = new Map();
  return {
    rows,
    async query(sql, params) {
      if (sql.startsWith('SELECT id FROM users')) return { rows: params[0] === owner ? [{ id: owner }] : [] };
      if (sql.startsWith('INSERT INTO trello_user_connections')) {
        rows.set(params[0], params[1]);
        return { rows: [{ owner_id: params[0] }] };
      }
      if (sql.startsWith('SELECT encrypted_configuration')) return { rows: rows.has(params[0]) ? [{ encrypted_configuration: rows.get(params[0]) }] : [] };
      throw new Error('Unexpected query');
    }
  };
}

test('legacy Trello credentials transfer encrypted and bound to the existing owner', async () => {
  const db = database();
  const result = await transferLegacyConnection({ query: db.query, env });
  assert.equal(result.status, 'transferred');
  assert.equal(result.owner, owner);
  assert.deepEqual(result.values, Object.fromEntries(Object.entries(env).filter(([name]) => name.startsWith('TEACHER_PLANNER_'))));
  const stored = db.rows.get(owner);
  for (const secret of [env.TEACHER_PLANNER_TRELLO_API_KEY, env.TEACHER_PLANNER_TRELLO_TOKEN, env.TEACHER_PLANNER_TRELLO_WRITE_TOKEN]) {
    assert.ok(!stored.includes(secret));
  }
  await transferLegacyConnection({ query: db.query, env });
  assert.notEqual(db.rows.get(owner), stored);
});

test('invalid owner or encryption settings do not write a connection', async () => {
  const db = database();
  for (const change of [
    { GOOGLE_CALENDAR_TOKEN_KEY: 'invalid' },
    { TEACHER_PLANNER_TRELLO_OWNER_ID: 'invalid' },
    { TEACHER_PLANNER_TRELLO_OWNER_ID: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' },
    { TEACHER_PLANNER_TEACHING_TRELLO_LIST_ID: '' },
    { TEACHER_PLANNER_TRELLO_WRITE_TOKEN: 'invalid' }
  ]) await assert.rejects(transferLegacyConnection({ query: db.query, env: { ...env, ...change } }));
  assert.equal(db.rows.size, 0);
  assert.deepEqual(await transferLegacyConnection({ query: db.query, env: {} }), { status: 'not-configured' });
});

test('conflicting or corrupt persisted configurations are not activated', async () => {
  const db = database();
  await assert.rejects(transferLegacyConnection({
    env, query: async (sql, params) => sql.startsWith('SELECT id')
      ? db.query(sql, params) : { rows: [] }
  }));
  await assert.rejects(transferLegacyConnection({
    env, query: async (sql, params) => sql.startsWith('SELECT id')
      ? db.query(sql, params) : sql.startsWith('SELECT encrypted_configuration')
        ? { rows: [{ encrypted_configuration: 'bad' }] } : { rows: [{ owner_id: owner }] }
  }));
});

test('legacy connection migration persists and reloads in PostgreSQL', {
  skip: !process.env.TRELLO_CONNECTION_TEST_DATABASE_URL
}, async () => {
  const pool = new Pool({ connectionString: process.env.TRELLO_CONNECTION_TEST_DATABASE_URL, ssl: false });
  const client = await pool.connect();
  const schema = 'trello_transfer_' + crypto.randomBytes(8).toString('hex');
  try {
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}",public`);
    await client.query('CREATE TABLE users (id uuid PRIMARY KEY, is_active boolean NOT NULL)');
    await client.query(fs.readFileSync(path.join(__dirname, '..', 'migrations', '069_legacy_trello_connection.sql'), 'utf8'));
    await client.query('INSERT INTO users VALUES ($1,true)', [owner]);
    const query = (sql, params) => client.query(sql, params);
    const result = await transferLegacyConnection({ query, env });
    assert.equal(result.status, 'transferred');
    const rows = (await query('SELECT owner_id,source,encrypted_configuration FROM trello_user_connections', [])).rows;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].owner_id, owner);
    assert.equal(rows[0].source, 'legacy_environment');
    assert.ok(!rows[0].encrypted_configuration.includes(env.TEACHER_PLANNER_TRELLO_TOKEN));
    const renewed = { ...env, TEACHER_PLANNER_TRELLO_TOKEN: 'z'.repeat(64) };
    assert.equal((await transferLegacyConnection({ query, env: renewed })).values.TEACHER_PLANNER_TRELLO_TOKEN, renewed.TEACHER_PLANNER_TRELLO_TOKEN);
    assert.equal((await query('SELECT COUNT(*)::int AS count FROM trello_user_connections', [])).rows[0].count, 1);
  } finally {
    await client.query('SET search_path TO public');
    await client.query(`DROP SCHEMA "${schema}" CASCADE`);
    client.release();
    await pool.end();
  }
});
