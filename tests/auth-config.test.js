const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const originalClientId = process.env.GOOGLE_CLIENT_ID;
const originalClientSecret = process.env.GOOGLE_CLIENT_SECRET;

delete process.env.GOOGLE_CLIENT_ID;
delete process.env.GOOGLE_CLIENT_SECRET;

const authModulePath = require.resolve('../src/auth');

delete require.cache[authModulePath];

const passport = require('../src/auth');

test('auth setup does not throw when Google OAuth config is missing', () => {
  assert.ok(passport);
  assert.equal(typeof passport.authenticate, 'function');
});

test('Core public address uses explicit website, then Render URL, with localhost only for local development', () => {
  const source = fs.readFileSync(require.resolve('../src/config'), 'utf8');
  for (const [env, expected] of [
    [{ APP_BASE_URL: 'https://apps.school.example/', RENDER_EXTERNAL_URL: 'https://service.onrender.com' }, 'https://apps.school.example'],
    [{ RENDER_EXTERNAL_URL: 'https://service.onrender.com/', PORT: '10000' }, 'https://service.onrender.com'],
    [{ APP_BASE_URL: ' ', RENDER_EXTERNAL_URL: 'https://service.onrender.com/' }, 'https://service.onrender.com'],
    [{ PORT: '3000' }, 'http://localhost:3000']
  ]) {
    const context = { process: { env }, module: { exports: {} }, require: () => ({ config() {} }) };
    vm.runInNewContext(source, context);
    assert.equal(context.module.exports.appBaseUrl, expected);
    assert.equal(context.module.exports.google.callbackUrl, expected + '/auth/google/callback');
  }
});

test('Core sign-in always has a normalized school-domain restriction', () => {
  const source = fs.readFileSync(require.resolve('../src/config'), 'utf8');
  for (const [value, expected] of [
    [undefined, 'westlandhigh.school.nz'],
    ['   ', 'westlandhigh.school.nz'],
    ['  EXAMPLE.SCHOOL.NZ  ', 'example.school.nz']
  ]) {
    const context = { process: { env: { GOOGLE_HOSTED_DOMAIN: value } }, module: { exports: {} }, require: () => ({ config() {} }) };
    vm.runInNewContext(source, context);
    assert.equal(context.module.exports.google.hostedDomain, expected);
  }
});

test('Google callback rejects missing or different hosted domains before creating an account', async () => {
  const source = fs.readFileSync(authModulePath, 'utf8');
  let verify;
  let writes = 0;
  class Strategy {
    constructor(options, callback) { verify = callback; }
  }
  const fakePassport = { serializeUser() {}, deserializeUser() {}, use() {} };
  const modules = {
    passport: fakePassport,
    'passport-google-oauth20': { Strategy },
    './config': { google: { isConfigured: true, hostedDomain: 'westlandhigh.school.nz' }, adminEmails: [] },
    './db': { query: async () => { writes++; return { rows: [{ id: 'test-user' }] }; } },
    './roleSync': { syncKamarRoles: async () => {} }
  };
  vm.runInNewContext(source, { module: { exports: {} }, require: name => modules[name] });
  const login = profile => new Promise(resolve => verify('', '', profile, (error, user) => resolve({ error, user })));
  for (const hd of [undefined, 'other.example']) {
    const result = await login({ emails: [{ value: 'test@example.test' }], _json: { hd } });
    assert.equal(result.user, false);
    assert.equal(writes, 0);
  }
  const accepted = await login({ id: 'google-id', emails: [{ value: 'test@westlandhigh.school.nz' }],
    _json: { hd: 'WESTLANDHIGH.SCHOOL.NZ' } });
  assert.equal(accepted.user.id, 'test-user');
  assert.equal(writes, 1);
});

process.env.GOOGLE_CLIENT_ID = originalClientId;
process.env.GOOGLE_CLIENT_SECRET = originalClientSecret;
