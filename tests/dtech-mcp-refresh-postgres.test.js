const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Client } = require('pg');
const { createReadOnlyMcpProvider } = require('../src/teacherPlannerMcp');

test('DTECH refresh issuance, rotation and family revocation use atomic PostgreSQL statements', {
  skip: !process.env.DTECH_MCP_TEST_DATABASE_URL
}, async t => {
  const client = new Client({ connectionString: process.env.DTECH_MCP_TEST_DATABASE_URL });
  await client.connect();
  const schema = 'mcp_test_' + crypto.randomBytes(8).toString('hex');
  await client.query(`CREATE SCHEMA "${schema}"`);
  t.after(async () => {
    try { await client.query(`DROP SCHEMA "${schema}" CASCADE`); }
    finally { await client.end(); }
  });
  await client.query(`SET search_path TO "${schema}"`);
  await client.query('CREATE TABLE users (id uuid PRIMARY KEY)');
  for (const migration of ['061_dtech_catalogue_mcp.sql', '066_dtech_catalogue_mcp_refresh.sql']) {
    await client.query(await fs.readFile(path.join(__dirname, '..', 'migrations', migration), 'utf8'));
  }
  const id = crypto.randomUUID(), code = crypto.randomBytes(32).toString('base64url');
  const hash = value => crypto.createHash('sha256').update(value).digest('base64url');
  const resource = new URL('https://school.example.test/integrations/dtech-catalogue/mcp');
  const callback = 'https://chatgpt.com/connector/oauth/test';
  const registered = { client_id: 'dtech-catalogue-chatgpt' };
  await client.query('INSERT INTO users(id) VALUES($1)', [id]);
  await client.query(`INSERT INTO dtech_catalogue_mcp_codes
    (code_hash,user_id,client_id,redirect_uri,challenge,resource,offline_access)
    VALUES($1,$2,$3,$4,$5,$6,true)`, [hash(code), id, registered.client_id, callback, hash('verifier'), resource.href]);
  const provider = createReadOnlyMcpProvider({ query: (sql, values) => client.query(sql, values),
    authorizeUser: async userId => userId === id ? { id } : undefined,
    origin: resource.origin, resource, callback, integration: 'dtech-catalogue' });
  const first = await provider.exchangeAuthorizationCode(registered, code, undefined, callback, resource);
  const second = await provider.exchangeRefreshToken(registered, first.refresh_token, undefined, resource);
  assert.notEqual(first.refresh_token, second.refresh_token);
  await assert.rejects(provider.exchangeRefreshToken(registered, first.refresh_token, undefined, resource), /expired or was withdrawn/);
  assert.equal((await provider.verifyAccessToken(second.access_token)).extra.userId, id);
  const stored = await client.query('SELECT token_hash, expires_at FROM dtech_catalogue_mcp_refresh_tokens');
  assert.equal(stored.rowCount, 1);
  assert.equal(stored.rows[0].token_hash, hash(second.refresh_token));
  assert.ok(new Date(stored.rows[0].expires_at).getTime() <= Date.now() + 90 * 86400000);
  await provider.revokeToken(registered, { token: second.refresh_token });
  await assert.rejects(provider.verifyAccessToken(first.access_token), /expired or was withdrawn/);
  await assert.rejects(provider.verifyAccessToken(second.access_token), /expired or was withdrawn/);
  await assert.rejects(provider.exchangeRefreshToken(registered, second.refresh_token), /expired or was withdrawn/);
  const secondCode = crypto.randomBytes(32).toString('base64url');
  await client.query(`INSERT INTO dtech_catalogue_mcp_codes
    (code_hash,user_id,client_id,redirect_uri,challenge,resource)
    VALUES($1,$2,$3,$4,$5,$6)`, [hash(secondCode), id, registered.client_id, callback, hash('verifier'), resource.href]);
  const other = await provider.exchangeAuthorizationCode(registered, secondCode, undefined, callback, resource);
  const renewed = await provider.exchangeRefreshToken(registered, other.refresh_token);
  await provider.revokeToken(registered, { token: other.access_token });
  await assert.rejects(provider.verifyAccessToken(renewed.access_token), /expired or was withdrawn/);
  await assert.rejects(provider.exchangeRefreshToken(registered, renewed.refresh_token), /expired or was withdrawn/);
});
