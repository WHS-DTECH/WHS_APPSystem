const crypto = require('node:crypto');
const express = require('express');
const { encryptTokens, decryptTokens } = require('../../googleTokens');
const { configuration: driveConfiguration, createDocumentDrive } = require('./documentDrive');

class MontyConnectionError extends Error {
  constructor(message, status = 502) { super(message); this.status = status; }
}

function configuration(env, baseUrl) {
  let clientId, scope;
  try { ({ clientId, scope } = driveConfiguration(env)); }
  catch (error) { throw new MontyConnectionError(error.message, 503); }
  if (!env.GOOGLE_DRIVE_CLIENT_SECRET || !env.GOOGLE_DRIVE_TOKEN_KEY) {
    throw new MontyConnectionError('Persistent Google Drive access needs GOOGLE_DRIVE_CLIENT_SECRET and GOOGLE_DRIVE_TOKEN_KEY. Ask the administrator to complete Google Drive setup.', 503);
  }
  const key = Buffer.from(env.GOOGLE_DRIVE_TOKEN_KEY, 'base64');
  if (key.length !== 32 || key.toString('base64') !== env.GOOGLE_DRIVE_TOKEN_KEY) {
    throw new MontyConnectionError('GOOGLE_DRIVE_TOKEN_KEY must be a base64-encoded 32-byte key.', 503);
  }
  let base;
  try { base = new URL(env.APP_BASE_URL || env.RENDER_EXTERNAL_URL); }
  catch { throw new MontyConnectionError('Persistent Google Drive access needs an HTTPS APP_BASE_URL origin.', 503); }
  if (base.protocol !== 'https:' || base.username || base.password || base.pathname !== '/' || base.search || base.hash) {
    throw new MontyConnectionError('Persistent Google Drive access needs an HTTPS APP_BASE_URL origin.', 503);
  }
  return { clientId, scope, key, clientSecret: env.GOOGLE_DRIVE_CLIENT_SECRET,
    redirectUri: new URL(baseUrl + '/callback', base).href };
}

function createMontyConnection({ query, env = process.env, fetchImpl = fetch, drive = createDocumentDrive(fetchImpl), publications = false } = {}) {
  const router = express.Router();
  const table = publications ? 'la_publication_google_connections' : 'la_monty_google_connections';
  const stateKey = publications ? 'publicationGoogle' : 'montyGoogle';
  const csrfKey = publications ? 'publicationCsrf' : 'montyCsrf';
  const driveScope = 'https://www.googleapis.com/auth/' + (publications ? 'drive' : 'drive.readonly');
  const ownerContext = id => publications ? 'publications:' + id : id;
  const connectionConfiguration = baseUrl => {
    const config = configuration(env, publications ? baseUrl.replace(/\/api\/publications\/google$/, '/api/budget/monty') : baseUrl);
    return publications ? { ...config, scope: 'openid email ' + driveScope } : config;
  };
  const persistent = () => publications || Boolean(env.GOOGLE_DRIVE_CLIENT_SECRET || env.GOOGLE_DRIVE_TOKEN_KEY);
  let ready;
  async function initialize() {
    if (!query) throw new MontyConnectionError('LA Manager Google connection storage is unavailable.', 503);
    if (!ready) ready = query(`CREATE TABLE IF NOT EXISTS ${table} (
      owner_id uuid PRIMARY KEY, connection_id uuid NOT NULL, email text NOT NULL,
      encrypted_tokens text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())`)
      .catch(error => { ready = null; throw error; });
    await ready;
  }
  async function read(req) {
    await initialize();
    return (await query(`SELECT * FROM ${table} WHERE owner_id=$1`, [req.user.id])).rows[0];
  }
  const saveSession = req => new Promise((resolve, reject) => req.session.save(error => error ? reject(error) : resolve()));
  const wrap = action => async (req, res) => {
    try { await action(req, res); }
    catch (error) {
      console.error(publications ? 'Publication Google connection failed:' : 'MONTY Google connection failed:', error.name);
      const message = error instanceof MontyConnectionError ? error.message :
        'The Google Drive connection could not be verified or saved. Retry or contact the administrator.';
      const status = error instanceof MontyConnectionError ? error.status : 503;
      if (req.path === '/callback') return res.status(status).type('text').send(message + (publications ? ' Return to Technology Publications and try connecting again.' : ' Return to Budget & Resources and try connecting again.'));
      res.status(status).json({ error: message });
    }
  };
  router.use((req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    if (!persistent()) return next();
    if (typeof req.user?.id !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(req.user.id)) {
      return res.status(403).json({ error: 'A verified school account is required.' });
    }
    if (!req.session) return res.status(503).json({ error: 'Your school session is unavailable. Sign in again.' });
    next();
  });
  router.get('/config', wrap(async (req, res) => {
    if (!persistent()) {
      let config;
      try { config = driveConfiguration(env); }
      catch (error) { throw new MontyConnectionError(error.message, 503); }
      return res.json({ mode: 'temporary', clientId: config.clientId, scope: config.scope,
        notice: 'Persistent Google Drive access is not configured yet. Ask the administrator to complete the client secret, encryption key and OAuth callback setup. Until then, a page reload needs reconnecting.' });
    }
    connectionConfiguration(req.baseUrl);
    const row = await read(req);
    if (!req.session[csrfKey]) req.session[csrfKey] = crypto.randomBytes(32).toString('hex');
    res.json({ mode: 'persistent', connected: Boolean(row), csrf: req.session[csrfKey] });
  }));
  async function tokenRequest(config, values) {
    let response;
    try {
      response = await fetchImpl('https://oauth2.googleapis.com/token', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret, ...values }).toString()
      });
    } catch { throw new MontyConnectionError('Google Drive could not be reached. Please retry.'); }
    let result;
    try { result = await response.json(); }
    catch { throw new MontyConnectionError('Google returned an unreadable connection response. Please retry.'); }
    if (!response.ok) {
      if (result.error === 'invalid_grant') throw new MontyConnectionError('Google access expired or was revoked. Connect your school account again.', 409);
      throw new MontyConnectionError('Google could not authorise Drive access. Check Google OAuth setup or retry.');
    }
    if (typeof result.access_token !== 'string' || !result.access_token ||
        !Number.isFinite(result.expires_in) || result.expires_in <= 0 ||
        (result.refresh_token !== undefined && (typeof result.refresh_token !== 'string' || !result.refresh_token))) {
      throw new MontyConnectionError('Google did not supply valid Drive access. Connect your school account again.', 409);
    }
    return result;
  }
  router.post('/connect', express.json({ limit: '2kb' }), wrap(async (req, res) => {
    if (!persistent()) throw new MontyConnectionError('Persistent Google Drive access is not configured yet.', 503);
    const actual = Buffer.from(req.get(publications ? 'x-publication-csrf' : 'x-monty-csrf') || '');
    const expected = Buffer.from(req.session[csrfKey] || '');
    if (!expected.length || actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
      throw new MontyConnectionError('Your school session changed. Reload the page before connecting Google.', 403);
    }
    const tab = req.body?.tab;
    if (!(publications ? ['2026', '2027'] : ['dtech', 'text', 'food', 'wood', 'sources']).includes(tab)) {
      throw new MontyConnectionError(publications ? 'Choose a publication year before connecting Google.' : 'Choose a valid budget tab before connecting Google.', 400);
    }
    const returnTo = req.body.returnTo === undefined ? (publications ? 'audit' : 'budget') : req.body.returnTo;
    if (!(publications ? ['audit', 'portal', 'builder'] : ['budget', 'strands']).includes(returnTo) || (returnTo === 'strands' && tab === 'sources')) {
      throw new MontyConnectionError('Choose a valid Google connection return page.', 400);
    }
    const config = connectionConfiguration(req.baseUrl);
    const pending = { state: (publications ? 'publication_' : '') + crypto.randomBytes(32).toString('base64url'),
      verifier: crypto.randomBytes(32).toString('base64url'), owner: req.user.id, started: Date.now(), tab, returnTo };
    req.session[stateKey] = pending;
    await saveSession(req);
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    for (const [name, value] of Object.entries({
      client_id: config.clientId, redirect_uri: config.redirectUri, response_type: 'code',
      scope: config.scope, state: pending.state, access_type: 'offline', prompt: 'consent select_account',
      code_challenge: crypto.createHash('sha256').update(pending.verifier).digest('base64url'), code_challenge_method: 'S256'
    })) url.searchParams.set(name, value);
    res.json({ url: url.href });
  }));
  const callback = wrap(async (req, res) => {
    if (!persistent()) throw new MontyConnectionError('Persistent Google Drive access is not configured yet.', 503);
    const pending = req.session[stateKey];
    delete req.session[stateKey];
    await saveSession(req);
    if (!pending || pending.owner !== req.user.id || !Number.isFinite(pending.started) ||
        Date.now() - pending.started > 10 * 60000 || Date.now() < pending.started ||
        typeof req.query.state !== 'string' || req.query.state !== pending.state) {
      throw new MontyConnectionError('Google connection expired or the school account changed. Start Connect Google Drive again.', 403);
    }
    if (req.query.error) throw new MontyConnectionError('Google connection was cancelled or denied. Your previous connection was not changed.', 400);
    if (typeof req.query.code !== 'string' || !req.query.code || req.query.code.length > 4096) {
      throw new MontyConnectionError('Google returned no valid authorisation code.', 400);
    }
    const config = connectionConfiguration(req.baseUrl);
    const result = await tokenRequest(config, { code: req.query.code, code_verifier: pending.verifier,
      redirect_uri: config.redirectUri, grant_type: 'authorization_code' });
    const granted = new Set(typeof result.scope === 'string' ? result.scope.split(' ') : []);
    if (!granted.has(driveScope) ||
        !granted.has('openid') || (!granted.has('https://www.googleapis.com/auth/userinfo.email') && !granted.has('email')) ||
        typeof result.refresh_token !== 'string' || !result.refresh_token) {
      throw new MontyConnectionError('Google did not grant offline access and the required ' + (publications ? '' : 'read-only ') + 'Drive permissions. Connect again and allow the requested permissions.', 403);
    }
    try { await drive.identity(result.access_token, req.user); }
    catch (error) { throw new MontyConnectionError(error.message, 403); }
    await initialize();
    await query(`INSERT INTO ${table}(owner_id,connection_id,email,encrypted_tokens)
      VALUES ($1,$2,$3,$4) ON CONFLICT(owner_id) DO UPDATE SET connection_id=EXCLUDED.connection_id,
      email=EXCLUDED.email,encrypted_tokens=EXCLUDED.encrypted_tokens,updated_at=now()`,
    [req.user.id, crypto.randomUUID(), req.user.email, encryptTokens({
      accessToken: result.access_token, refreshToken: result.refresh_token,
      expiresAt: Date.now() + result.expires_in * 1000
    }, config.key, ownerContext(req.user.id))]);
    if (publications) {
      const base = req.baseUrl.replace(/\/api\/(?:publications\/google|budget\/monty)$/, '');
      return res.redirect(base + (pending.returnTo === 'portal' ? '/publication-submissions' :
        pending.returnTo === 'builder' ? '/technology-publications/my-dept-work' : '/technology-publications') + '?year=' + pending.tab);
    }
    const baseUrl = req.baseUrl.replace(/\/api\/budget\/monty$/, '');
    res.redirect(baseUrl + (pending.returnTo === 'strands' ? '/?strand=' : '/budget-resources?tab=') + pending.tab);
  });
  router.get('/callback', callback);
  async function unchanged(req, connectionId) {
    if (!persistent() && connectionId === null) return;
    if ((await read(req))?.connection_id !== connectionId) {
      throw new MontyConnectionError(publications ? 'Your Google connection changed. Refresh before continuing.' : 'Your Google connection changed. Refresh the page before reading figures.', 409);
    }
  }
  async function access(req) {
    if (!persistent()) return { token: req.get('x-monty-drive-token') || '', connectionId: null };
    const config = connectionConfiguration(req.baseUrl);
    const row = await read(req);
    if (!row) throw new MontyConnectionError(publications ? 'Connect your school Google account for publication files.' : 'Connect your school Google account to read the latest MONTY summary.', 409);
    if (row.email.toLowerCase() !== req.user.email?.toLowerCase()) {
      throw new MontyConnectionError('Your school email changed. Connect your school Google account again.', 409);
    }
    const tokens = decryptTokens(row.encrypted_tokens, config.key, ownerContext(req.user.id));
    if (tokens.expiresAt <= Date.now() + 60000) {
      const result = await tokenRequest(config, { grant_type: 'refresh_token', refresh_token: tokens.refreshToken });
      if (result.scope !== undefined && (typeof result.scope !== 'string' ||
          !result.scope.split(' ').includes(driveScope))) {
        throw new MontyConnectionError('Google ' + (publications ? 'Drive write' : 'read-only Drive') + ' permission was removed. Connect your school account again.', 409);
      }
      tokens.accessToken = result.access_token;
      tokens.refreshToken = result.refresh_token || tokens.refreshToken;
      tokens.expiresAt = Date.now() + result.expires_in * 1000;
      const saved = await query(`UPDATE ${table} SET encrypted_tokens=$3,updated_at=now()
        WHERE owner_id=$1 AND connection_id=$2 RETURNING connection_id`,
      [req.user.id, row.connection_id, encryptTokens(tokens, config.key, ownerContext(req.user.id))]);
      if (!saved.rows.length) throw new MontyConnectionError('Your Google connection changed. Refresh the page.', 409);
    }
    return { token: tokens.accessToken, connectionId: row.connection_id };
  }
  const verified = action => async (...args) => {
    try { return await action(...args); }
    catch (error) {
      if (error instanceof MontyConnectionError) throw error;
      console.error(publications ? 'Publication saved Google connection failed:' : 'MONTY saved Google connection failed:', error.name);
      throw new MontyConnectionError('The saved Google connection could not be read or renewed. Check LA Manager storage and GOOGLE_DRIVE_TOKEN_KEY, or connect Google again.', 503);
    }
  };
  return { router, callback, access: verified(access), unchanged: verified(unchanged) };
}

module.exports = { createMontyConnection, configuration, MontyConnectionError };
