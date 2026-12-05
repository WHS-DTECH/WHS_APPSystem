const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const { createModuleRouter } = require('./app');
const { createMontyConnection } = require('./montyConnection');
const { encryptTokens, decryptTokens } = require('../../googleTokens');

const OWNER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const SCOPE = 'openid email https://www.googleapis.com/auth/drive.readonly';

async function fixture(t, { publications = false } = {}) {
  const key = crypto.randomBytes(32);
  const env = { GOOGLE_DRIVE_CLIENT_ID: 'synthetic-client', GOOGLE_DRIVE_CLIENT_SECRET: 'synthetic-secret',
    GOOGLE_DRIVE_TOKEN_KEY: key.toString('base64'), APP_BASE_URL: 'https://school.example' };
  const state = {
    user: { id: OWNER, roles: ['Teacher'], email: 'teacher@example.invalid' },
    session: { save: callback => callback() }, rows: new Map(), exchanges: [], reads: [],
    profile: { email_verified: true, email: 'teacher@example.invalid' },
    tokenResult: { access_token: 'synthetic-access-token-at-least-20', refresh_token: 'synthetic-refresh-token',
      expires_in: 3600, scope: publications ? 'openid email https://www.googleapis.com/auth/drive' : SCOPE }, tokenStatus: 200
  };
  const query = async (sql, values) => {
    if (state.databaseFailure) throw new Error('synthetic database unavailable');
    if (/CREATE TABLE/.test(sql)) return { rows: [] };
    if (/^SELECT/.test(sql)) return { rows: state.rows.has(values[0]) ? [state.rows.get(values[0])] : [] };
    if (/^INSERT/.test(sql)) {
      state.rows.set(values[0], { owner_id: values[0], connection_id: values[1], email: values[2], encrypted_tokens: values[3] });
      return { rows: [] };
    }
    if (/^UPDATE/.test(sql)) {
      const row = state.rows.get(values[0]);
      if (row?.connection_id !== values[1]) return { rows: [] };
      row.encrypted_tokens = values[2];
      return { rows: [{ connection_id: row.connection_id }] };
    }
    assert.fail('Unexpected connection query');
  };
  const fetchImpl = async (url, options) => {
    if (url === 'https://oauth2.googleapis.com/token') {
      assert.equal(options.redirect, 'error');
      const params = new URLSearchParams(options.body);
      assert.equal(params.get('client_secret'), env.GOOGLE_DRIVE_CLIENT_SECRET);
      state.exchanges.push(params);
      return { ok: state.tokenStatus === 200, json: async () => state.tokenResult };
    }
    assert.equal(url, 'https://www.googleapis.com/oauth2/v3/userinfo');
    assert.match(options.headers.Authorization, /^Bearer synthetic-/);
    return { ok: true, json: async () => state.profile };
  };
  let connection = createMontyConnection({ query, env, fetchImpl, publications });
  const app = express();
  app.use((req, _res, next) => { req.user = state.user; req.session = state.session; next(); });
  app.use('/module', (req, res, next) => createModuleRouter(publications ? {
    publicationConnection: connection,
    loadTeam: async () => ({ access: { all: false, departments: [] }, departments: ['Technology'], myId: null, people: [], unmatched: true }),
    publications: { snapshot: async req => {
      const { token } = await connection.access(req);
      state.reads.push({ token, owner: req.user.id });
      return { year: 2027, rows: [] };
    } }
  } : {
    montyConnection: connection, montyFinance: { read: async (token, user) => {
      state.reads.push({ token, owner: user.id });
      if (state.changeDuringRead) state.rows.get(user.id).connection_id = crypto.randomUUID();
      return { heading: 'Synthetic summary' };
    } }
  })(req, res, next));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const root = `http://127.0.0.1:${server.address().port}/module/`;
  const base = root + (publications ? 'api/publications/google/' : 'api/budget/monty/');
  const request = (path, options = {}) => fetch(base + path, { redirect: 'manual', ...options });
  async function connect(tab = 'sources', returnTo) {
    const config = await (await request('config')).json();
    const response = await request('connect', { method: 'POST',
      headers: { 'Content-Type': 'application/json', [publications ? 'x-publication-csrf' : 'x-monty-csrf']: config.csrf }, body: JSON.stringify({ tab, returnTo }) });
    assert.equal(response.status, 200);
    return new URL((await response.json()).url);
  }
  const callback = url => fetch((publications ? root + 'api/budget/monty/' : base) + 'callback?code=synthetic-code&state=' + url.searchParams.get('state'), { redirect: 'manual' });
  function expire() {
    const row = state.rows.get(OWNER);
    const context = publications ? 'publications:' + OWNER : OWNER;
    const tokens = decryptTokens(row.encrypted_tokens, key, context);
    row.encrypted_tokens = encryptTokens({ ...tokens, expiresAt: 0 }, key, context);
  }
  return { state, env, key, request, connect, callback, expire,
    restart() { connection = createMontyConnection({ query, env, fetchImpl, publications }); } };
}

test('publication consent has isolated state, CSRF, credentials and explicit write scope while reusing the registered MONTY callback', async t => {
  const f = await fixture(t, { publications: true });
  f.state.session.montyGoogle = { state: 'unrelated-budget-request' };
  const url = await f.connect('2027', 'portal');
  assert.equal(url.searchParams.get('scope'), 'openid email https://www.googleapis.com/auth/drive');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://school.example/module/api/budget/monty/callback');
  assert.equal(url.searchParams.get('state'), f.state.session.publicationGoogle.state);
  assert.notEqual(f.state.session.publicationCsrf, f.state.session.montyCsrf);
  const response = await f.callback(url);
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), '/module/publication-submissions?year=2027');
  assert.equal(f.state.session.montyGoogle.state, 'unrelated-budget-request', 'publication callback never consumes a budget OAuth request');
  assert.equal((await f.callback(url)).status, 403, 'replayed publication callbacks stay in their own namespace');
  assert.equal(f.state.session.montyGoogle.state, 'unrelated-budget-request');
  const encrypted = f.state.rows.get(OWNER).encrypted_tokens;
  assert.equal(decryptTokens(encrypted, f.key, 'publications:' + OWNER).refreshToken, 'synthetic-refresh-token');
  assert.throws(() => decryptTokens(encrypted, f.key, OWNER), 'publication credentials cannot be substituted into budget storage');
  f.state.session = { save: callback => callback() };
  f.restart();
  f.expire();
  assert.equal((await f.request('../2027')).status, 200);
  assert.equal(f.state.reads.length, 1, 'a page/session restart renews the owner-specific publication connection');
  f.state.tokenResult = { ...f.state.tokenResult, scope: SCOPE };
  assert.equal((await f.callback(await f.connect('2027', 'portal'))).status, 403, 'read-only consent cannot authorize uploads');
});

test('publication Google consent can return to the same annual HOLA article builder', async t => {
  const f = await fixture(t, { publications: true });
  const url = await f.connect('2026', 'builder');
  const response = await f.callback(url);
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), '/module/technology-publications/my-dept-work?year=2026');
});

test('offline Drive consent saves owner-bound encrypted tokens and restores after page/session/server reloads', async t => {
  const f = await fixture(t);
  assert.equal((await (await f.request('config')).json()).connected, false);
  const url = await f.connect();
  assert.equal(url.origin, 'https://accounts.google.com');
  assert.equal(url.searchParams.get('access_type'), 'offline');
  assert.equal(url.searchParams.get('scope'), SCOPE);
  assert.equal(url.searchParams.get('redirect_uri'), 'https://school.example/module/api/budget/monty/callback');
  assert.equal(url.searchParams.get('code_challenge'), crypto.createHash('sha256')
    .update(f.state.session.montyGoogle.verifier).digest('base64url'));
  assert.ok(!url.href.includes('synthetic-secret'));
  const response = await f.callback(url);
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), '/module/budget-resources?tab=sources');
  assert.equal(f.state.exchanges[0].get('code_verifier').length, 43);
  const row = f.state.rows.get(OWNER);
  assert.ok(!row.encrypted_tokens.includes('synthetic'));
  assert.equal(decryptTokens(row.encrypted_tokens, f.key, OWNER).refreshToken, 'synthetic-refresh-token');
  assert.throws(() => decryptTokens(row.encrypted_tokens, f.key, OTHER));
  f.state.session = { save: callback => callback() };
  f.restart();
  for (let reload = 0; reload < 2; reload++) {
    const config = await (await f.request('config')).json();
    assert.deepEqual(Object.keys(config).sort(), ['connected', 'csrf', 'mode']);
    assert.equal(config.connected, true);
    const read = await f.request('dtech', { headers: { 'x-monty-drive-token': 'untrusted-browser-token' } });
    assert.equal(read.status, 200);
    assert.equal(f.state.reads.at(-1).token, 'synthetic-access-token-at-least-20');
  }
  assert.equal(f.state.exchanges.length, 1, 'reloads reuse the saved connection, not a new consent grant');
  const strandCallback = await f.callback(await f.connect('text', 'strands'));
  assert.equal(strandCallback.status, 302);
  assert.equal(strandCallback.headers.get('location'), '/module/?strand=text');
  f.state.user = { id: OTHER, email: 'other@example.invalid', roles: ['Teacher'] };
  assert.equal((await (await f.request('config')).json()).connected, false);
  assert.equal((await f.request('dtech')).status, 409);
  assert.equal(f.state.reads.length, 2, 'another owner cannot read using the saved credentials');
});

test('Drive access renews automatically, persists rotated tokens and fails explicitly on revocation or connection changes', async t => {
  const f = await fixture(t);
  assert.equal((await f.callback(await f.connect())).status, 302);
  f.expire();
  f.state.tokenResult = { ...f.state.tokenResult, access_token: 'synthetic-renewed-access-token', refresh_token: 'synthetic-rotated-refresh' };
  assert.equal((await f.request('wood')).status, 200);
  assert.equal(f.state.exchanges.at(-1).get('grant_type'), 'refresh_token');
  assert.equal(f.state.exchanges.at(-1).get('refresh_token'), 'synthetic-refresh-token');
  assert.equal(f.state.reads.at(-1).token, 'synthetic-renewed-access-token');
  assert.equal(decryptTokens(f.state.rows.get(OWNER).encrypted_tokens, f.key, OWNER).refreshToken, 'synthetic-rotated-refresh');
  f.expire();
  f.state.tokenStatus = 400;
  f.state.tokenResult = { error: 'invalid_grant' };
  const denied = await f.request('wood');
  assert.equal(denied.status, 409);
  assert.match((await denied.json()).error, /revoked/);
  assert.equal(f.state.reads.length, 1, 'revoked tokens never read figures or return cached results');
  f.state.tokenStatus = 200;
  f.state.tokenResult = { access_token: 'synthetic-reconnected-access-token', refresh_token: 'synthetic-new-refresh',
    expires_in: 3600, scope: SCOPE };
  assert.equal((await f.callback(await f.connect())).status, 302);
  f.state.changeDuringRead = true;
  assert.equal((await f.request('dtech')).status, 409);
});

test('Drive consent rejects missing CSRF, invalid tabs, wrong state, replay, expired requests and changed school identities', async t => {
  const f = await fixture(t);
  assert.equal((await f.request('connect', { method: 'POST' })).status, 403);
  const config = await (await f.request('config')).json();
  assert.equal((await f.request('connect', { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-monty-csrf': config.csrf },
    body: JSON.stringify({ tab: 'https://untrusted.invalid' }) })).status, 400);
  for (const body of [{ tab: 'text', returnTo: 'https://untrusted.invalid' }, { tab: 'sources', returnTo: 'strands' }]) {
    assert.equal((await f.request('connect', { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-monty-csrf': config.csrf },
      body: JSON.stringify(body) })).status, 400);
  }
  let url = await f.connect();
  assert.equal((await f.request('callback?code=synthetic&state=wrong')).status, 403);
  assert.equal((await f.callback(url)).status, 403);
  url = await f.connect();
  f.state.session.montyGoogle.started -= 11 * 60000;
  assert.equal((await f.callback(url)).status, 403);
  url = await f.connect();
  f.state.user = { ...f.state.user, id: OTHER };
  assert.equal((await f.callback(url)).status, 403);
  assert.equal(f.state.exchanges.length, 0);
  f.state.user = { ...f.state.user, id: OWNER };
  url = await f.connect();
  f.state.profile = { email_verified: true, email: 'wrong@example.invalid' };
  assert.equal((await f.callback(url)).status, 403);
  assert.equal(f.state.rows.size, 0);
  assert.equal((await f.callback(url)).status, 403);
});

test('Drive consent never replaces a valid connection on denied, incomplete or unverified grants; setup failures are visible', async t => {
  const f = await fixture(t);
  assert.equal((await f.callback(await f.connect())).status, 302);
  const original = f.state.rows.get(OWNER).encrypted_tokens;
  for (const result of [
    { ...f.state.tokenResult, refresh_token: undefined },
    { ...f.state.tokenResult, scope: 'openid email' },
    { ...f.state.tokenResult, expires_in: 0 }
  ]) {
    f.state.tokenResult = result;
    assert.ok((await f.callback(await f.connect())).status >= 400);
    assert.equal(f.state.rows.get(OWNER).encrypted_tokens, original);
  }
  const url = await f.connect();
  assert.equal((await f.request('callback?error=access_denied&state=' + url.searchParams.get('state'))).status, 400);
  assert.equal(f.state.rows.get(OWNER).encrypted_tokens, original);
  f.state.databaseFailure = true;
  assert.equal((await f.request('config')).status, 503);
  f.state.databaseFailure = false;
  delete f.env.GOOGLE_DRIVE_CLIENT_SECRET;
  const setup = await f.request('config');
  assert.equal(setup.status, 503);
  assert.match((await setup.json()).error, /GOOGLE_DRIVE_CLIENT_SECRET/);
});

test('existing temporary sign-in stays usable with an explicit setup notice until persistent access is configured', async t => {
  const f = await fixture(t);
  delete f.env.GOOGLE_DRIVE_CLIENT_SECRET;
  delete f.env.GOOGLE_DRIVE_TOKEN_KEY;
  const config = await (await f.request('config')).json();
  assert.equal(config.mode, 'temporary');
  assert.match(config.notice, /reload needs reconnecting/);
  assert.equal((await f.request('dtech', { headers: { 'x-monty-drive-token': 'synthetic-temporary-token' } })).status, 200);
  assert.equal(f.state.reads.at(-1).token, 'synthetic-temporary-token');
  assert.equal(f.state.rows.size, 0);
  assert.equal((await f.request('connect', { method: 'POST' })).status, 503);
});
