const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs/promises');
const http = require('node:http');
const express = require('express');
const session = require('express-session');
const { Client } = require('pg');
const { authorizeLearningAreaUser, createLearningAreaManagerMcpRouter } = require('../src/learningAreaManagerMcp');
const { createModuleBuilderRouter } = require('../src/moduleBuilder');

test('Learning Area MCP requires an enabled development or released setup and current administrator or module leader access', async () => {
  const version = crypto.randomUUID();
  let setup = { access_policy: 'leaders', version };
  let user = { id: 'user', roles: ['Teacher'], module_roles: ['lead-teacher'] };
  let userReads = 0;
  const query = async (sql, params) => {
    if (sql.includes('module_builder_mcp_setups')) {
      assert.deepEqual(params, ['whs-learning-area-manager']);
      assert.match(sql, /p\.stage IN \('draft','development','released'\)/);
      assert.match(sql, /s\.status='enabled'/);
      return { rows: setup ? [setup] : [] };
    }
    userReads++;
    assert.equal(params[1], 'whs-learning-area-manager');
    return { rows: user ? [user] : [] };
  };
  assert.equal((await authorizeLearningAreaUser('user', query)).mcpSetupVersion, version);
  user = { id: 'user', roles: ['Teacher'], module_roles: ['teacher'] };
  assert.equal(await authorizeLearningAreaUser('user', query), undefined);
  user = { id: 'user', roles: ['ADMIN'], module_roles: [] };
  assert.equal((await authorizeLearningAreaUser('user', query)).id, 'user');
  setup = { access_policy: 'admins', version };
  user = { id: 'user', roles: ['Teacher'], module_roles: ['lead-teacher'] };
  assert.equal(await authorizeLearningAreaUser('user', query), undefined);
  user = null;
  assert.equal(await authorizeLearningAreaUser('user', query), undefined);
  setup = null;
  const reads = userReads;
  assert.equal(await authorizeLearningAreaUser('user', query), undefined);
  assert.equal(userReads, reads);
});

test('Module Builder records opt-in setup and does not activate unsupported modules', async t => {
  const adminId = crypto.randomUUID();
  const projects = {
    la: { id: crypto.randomUUID(), slug: 'whs-learning-area-manager', name: 'Learning Area', stage: 'development', revision: 0 },
    other: { id: crypto.randomUUID(), slug: 'other-app', name: 'Other app', stage: 'development', revision: 0 }
  };
  const setups = new Map();
  const dbQuery = async (sql, values = []) => {
    if (sql.startsWith('SELECT * FROM module_builder_projects')) return { rows: Object.values(projects).filter(project => project.id === values[0]) };
    if (sql.startsWith('SELECT * FROM module_builder_environments')) return { rows: [{ kind: 'development', config: {} }] };
    if (sql.startsWith('SELECT status,access_policy,updated_at')) {
      const setup = setups.get(values[0]);
      return { rows: setup ? [setup] : [] };
    }
    if (sql.startsWith('WITH claimed AS')) {
      const project = Object.values(projects).find(item => item.id === values[0]);
      if (sql.includes('UPDATE module_builder_mcp_setups SET callback_uri')) {
        const setup = setups.get(values[0]);
        if (!project || project.revision !== values[1] || project.active_operation ||
            !['draft', 'development', 'released'].includes(project.stage) || !setup || setup.status !== 'enabled') return { rows: [] };
        assert.match(sql, /DELETE FROM learning_area_manager_mcp_codes/);
        assert.match(sql, /DELETE FROM learning_area_manager_mcp_grants/);
        project.revision++;
        setup.callback_uri = values[2];
        return { rows: [{ project_id: project.id }] };
      }
      if (!project || project.revision !== values[1] || project.active_operation ||
          (values[2] !== 'disabled' && !['draft', 'development'].includes(project.stage) &&
            !(project.slug === 'whs-learning-area-manager' && project.stage === 'released'))) return { rows: [] };
      assert.match(sql, /DELETE FROM learning_area_manager_mcp_grants/);
      project.revision++;
      setups.set(project.id, { status: values[2], access_policy: values[4] });
      return { rows: [{ project_id: project.id }] };
    }
    throw new Error('Unexpected query');
  };
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.urlencoded({ extended: false }));
  app.use(session({ secret: 'builder-mcp-fixture', resave: false, saveUninitialized: false }));
  app.use((req, res, next) => {
    req.user = { id: adminId, roles: [req.get('x-role') || 'ADMIN'] };
    res.locals.activeRole = req.user.roles[0];
    next();
  });
  app.use('/module-builder', createModuleBuilderRouter({ dbQuery, providers: {} }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/module-builder/`;
  const page = await fetch(base + projects.la.id + '/mcp');
  const cookie = page.headers.get('set-cookie').split(';')[0];
  const html = await page.text();
  const csrf = html.match(/name="csrf" value="([^"]+)"/)[1];
  assert.match(html, /connection status only/);
  assert.match(html, /Plugin name<\/dt><dd>WHS Learning Area Manager/);
  assert.match(html, /MCP Server URL<\/dt><dd><code>https?:\/\/[^<]+\/integrations\/learning-area-manager\/mcp<\/code>/);
  assert.match(html, /name="callbackUri"/);
  const post = (project, fields, role = 'ADMIN') => fetch(base + project.id + '/mcp', {
    method: 'POST', redirect: 'manual',
    headers: { cookie, 'Content-Type': 'application/x-www-form-urlencoded', 'x-role': role },
    body: new URLSearchParams(fields)
  });
  const approved = { csrf, confirm: 'yes', enable: 'yes', accessPolicy: 'leaders' };
  assert.equal((await post(projects.la, approved, 'Teacher')).status, 403);
  assert.equal((await post(projects.la, { ...approved, csrf: 'invalid' })).status, 403);
  assert.equal((await post(projects.la, { ...approved, confirm: 'no' })).status, 400);
  const enabled = await post(projects.la, approved);
  assert.equal(enabled.status, 302);
  assert.equal(enabled.headers.get('location'), `/module-builder/${projects.la.id}/mcp#connect-chatgpt`);
  assert.equal(setups.get(projects.la.id).status, 'enabled');
  const savedPage = await (await fetch(base + projects.la.id + '/mcp', { headers: { cookie } })).text();
  assert.match(savedPage, /Setup is saved\./);
  assert.match(savedPage, /every save invalidates existing connections/);
  const callbackPost = (fields, role = 'ADMIN') => fetch(base + projects.la.id + '/mcp/callback', {
    method: 'POST', redirect: 'manual',
    headers: { cookie, 'Content-Type': 'application/x-www-form-urlencoded', 'x-role': role },
    body: new URLSearchParams(fields)
  });
  const callback = 'https://chatgpt.com/connector/oauth/fixture';
  assert.equal((await callbackPost({ csrf, callbackUri: callback }, 'Teacher')).status, 403);
  assert.equal((await callbackPost({ csrf: 'invalid', callbackUri: callback })).status, 403);
  for (const invalid of ['http://chatgpt.com/connector/oauth/test', 'https://evil.example/connector/oauth/test',
    'https://chatgpt.com/connector/oauth/test?next=x', 'https://user@chatgpt.com/connector/oauth/test',
    'https://chatgpt.com/connector/oauth/../oauth/test']) {
    assert.equal((await callbackPost({ csrf, callbackUri: invalid })).status, 400);
  }
  const callbackSaved = await callbackPost({ csrf, callbackUri: callback });
  assert.equal(callbackSaved.status, 302);
  assert.equal(callbackSaved.headers.get('location'), `/module-builder/${projects.la.id}/mcp#callback-setup`);
  assert.equal(setups.get(projects.la.id).callback_uri, callback);
  const callbackPage = await (await fetch(base + projects.la.id + '/mcp', { headers: { cookie } })).text();
  assert.ok(callbackPage.includes(`value="${callback}"`));
  assert.match(callbackPage, /Callback status: <strong>Configured<\/strong>/);
  assert.equal((await callbackPost({ csrf, callbackUri: '' })).status, 302);
  assert.equal(setups.get(projects.la.id).callback_uri, '');
  assert.equal((await post(projects.other, approved)).status, 302);
  assert.equal(setups.get(projects.other.id).status, 'review_required');
  assert.equal((await post(projects.la, { csrf, confirm: 'yes', accessPolicy: 'leaders' })).status, 302);
  assert.equal(setups.get(projects.la.id).status, 'disabled');
  assert.equal((await callbackPost({ csrf, callbackUri: callback })).status, 409);
  projects.la.stage = 'released';
  assert.equal((await post(projects.la, approved)).status, 302);
  assert.equal((await callbackPost({ csrf, callbackUri: callback })).status, 302);
  projects.other.stage = 'released';
  assert.equal((await post(projects.other, approved)).status, 409);
});

test('real PostgreSQL MCP setup changes revoke grants and preserve unsupported requests as inactive', {
  skip: !process.env.MODULE_BUILDER_TEST_DATABASE_URL
}, async t => {
  const client = new Client({ connectionString: process.env.MODULE_BUILDER_TEST_DATABASE_URL, ssl: false });
  await client.connect();
  t.after(() => client.end());
  await client.query(`CREATE TEMP TABLE users (id uuid PRIMARY KEY);
    CREATE TEMP TABLE module_builder_projects (
      id uuid PRIMARY KEY, slug text, name text, stage text, revision integer DEFAULT 0,
      active_operation uuid, updated_by uuid, updated_at timestamptz);
    CREATE TEMP TABLE module_builder_environments (project_id uuid, kind text, config jsonb)`);
  const migration = await fs.readFile(path.join(__dirname, '..', 'migrations', '070_module_builder_mcp.sql'), 'utf8');
  // The migration is exercised in a temporary schema through temp-table equivalents.
  await client.query(migration.replaceAll('CREATE TABLE ', 'CREATE TEMP TABLE '));
  await client.query(await fs.readFile(path.join(__dirname, '..', 'migrations', '071_learning_area_mcp_callback.sql'), 'utf8'));
  const user = crypto.randomUUID(), la = crypto.randomUUID(), other = crypto.randomUUID();
  await client.query('INSERT INTO users VALUES ($1)', [user]);
  await client.query(`INSERT INTO module_builder_projects(id,slug,name,stage) VALUES
    ($1,'whs-learning-area-manager','LA','development'),($2,'other-app','Other','development')`, [la, other]);
  await client.query("INSERT INTO module_builder_environments VALUES ($1,'development','{}'),($2,'development','{}')", [la, other]);
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.urlencoded({ extended: false }));
  app.use(session({ secret: 'builder-mcp-postgres-fixture', resave: false, saveUninitialized: false }));
  app.use((req, res, next) => { req.user = { id: user, roles: ['ADMIN'] }; res.locals.activeRole = 'ADMIN'; next(); });
  const origin = 'https://school.example.test', callback = 'https://chatgpt.com/connector/oauth/fixture';
  app.use(createLearningAreaManagerMcpRouter({
    env: { APP_BASE_URL: origin, LEARNING_AREA_MANAGER_MCP_REDIRECT_URI: 'https://chatgpt.com/connector/oauth/old' },
    dbQuery: (...args) => client.query(...args),
    authorizeUser: async id => {
      const row = (await client.query("SELECT version FROM module_builder_mcp_setups WHERE project_id=$1 AND status='enabled'", [la])).rows[0];
      return row && id === user ? { id, mcpSetupVersion: row.version } : undefined;
    }
  }));
  app.use('/module-builder', createModuleBuilderRouter({ dbQuery: (...args) => client.query(...args), providers: {} }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/module-builder/`;
  const page = await fetch(base + la + '/mcp');
  const cookie = page.headers.get('set-cookie').split(';')[0];
  const csrf = (await page.text()).match(/name="csrf" value="([^"]+)"/)[1];
  const post = (id, fields) => fetch(base + id + '/mcp', {
    method: 'POST', redirect: 'manual', headers: { cookie, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ csrf, confirm: 'yes', accessPolicy: 'leaders', ...fields })
  });
  assert.equal((await post(la, { enable: 'yes' })).status, 302);
  const callbackPost = value => fetch(base + la + '/mcp/callback', {
    method: 'POST', redirect: 'manual', headers: { cookie, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ csrf, callbackUri: value })
  });
  const prefix = '/integrations/learning-area-manager', resource = origin + prefix + '/mcp';
  const root = `http://127.0.0.1:${server.address().port}`;
  const verifier = crypto.randomBytes(32).toString('base64url');
  const params = new URLSearchParams({ client_id: 'learning-area-manager-chatgpt', redirect_uri: callback, resource,
    response_type: 'code', code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256', scope: 'learning-area:read', state: 'fixture' });
  const initial = (await client.query('SELECT * FROM module_builder_mcp_setups WHERE project_id=$1', [la])).rows[0];
  assert.equal(initial.callback_uri, null);
  const legacyParams = new URLSearchParams(params);
  legacyParams.set('redirect_uri', 'https://chatgpt.com/connector/oauth/old');
  assert.equal((await fetch(root + prefix + '/oauth/authorize?' + legacyParams, { headers: { cookie, host: 'school.example.test' } })).status, 200);
  assert.equal((await callbackPost(callback)).status, 302);
  const before = (await client.query('SELECT * FROM module_builder_mcp_setups WHERE project_id=$1', [la])).rows[0];
  assert.equal(before.status, 'enabled');
  assert.equal(before.callback_uri, callback);
  assert.notEqual(before.version, initial.version);
  const consent = await fetch(root + prefix + '/oauth/authorize?' + params, { headers: { cookie, host: 'school.example.test' } });
  assert.equal(consent.status, 200);
  const fields = Object.fromEntries([...(await consent.text()).matchAll(/name="([^"]+)" value="([^"]*)"/g)]
    .map(match => [match[1], match[2].replaceAll('&amp;', '&')]));
  const approval = await fetch(root + prefix + '/oauth/authorize', { method: 'POST', redirect: 'manual',
    headers: { cookie, host: 'school.example.test', origin, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ...fields, decision: 'allow' }) });
  assert.equal(approval.status, 302);
  const code = new URL(approval.headers.get('location')).searchParams.get('code');
  const tokenResponse = await fetch(root + prefix + '/oauth/token', { method: 'POST',
    headers: { host: 'school.example.test', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: 'learning-area-manager-chatgpt', grant_type: 'authorization_code',
      code, code_verifier: verifier, redirect_uri: callback, resource }) });
  assert.equal(tokenResponse.status, 200);
  const token = (await tokenResponse.json()).access_token;
  const tools = () => new Promise((resolve, reject) => {
    const request = http.request(root + prefix + '/mcp', { method: 'POST',
      headers: { Host: 'school.example.test', Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream' }
    }, response => {
      let body = '';
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, body }));
      response.on('error', reject);
    });
    request.on('error', reject);
    request.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }));
  });
  const toolResponse = await tools();
  assert.equal(toolResponse.status, 200, toolResponse.body);
  await client.query("UPDATE module_builder_projects SET stage='released' WHERE id=$1", [la]);
  assert.equal((await tools()).status, 200, 'existing read-only grant remains valid after release');
  await client.query(`INSERT INTO learning_area_manager_mcp_codes(code_hash,user_id,client_id,redirect_uri,challenge,resource,setup_version)
    VALUES('code',$1,'learning-area-manager-chatgpt','https://chatgpt.com','challenge','resource',$2)`, [user, before.version]);
  await client.query(`INSERT INTO learning_area_manager_mcp_grants(token_hash,user_id,client_id,resource,scope,setup_version)
    VALUES('grant',$1,'learning-area-manager-chatgpt','resource','learning-area:read',$2)`, [user, before.version]);
  const pending = await fetch(root + prefix + '/oauth/authorize?' + params, { headers: { cookie, host: 'school.example.test' } });
  const pendingFields = Object.fromEntries([...(await pending.text()).matchAll(/name="([^"]+)" value="([^"]*)"/g)]
    .map(match => [match[1], match[2].replaceAll('&amp;', '&')]));
  assert.equal((await callbackPost('https://chatgpt.com/connector/oauth/replacement')).status, 302);
  const changed = (await client.query('SELECT * FROM module_builder_mcp_setups WHERE project_id=$1', [la])).rows[0];
  assert.notEqual(changed.version, before.version);
  assert.equal((await client.query('SELECT * FROM learning_area_manager_mcp_codes')).rows.length, 0);
  assert.equal((await client.query('SELECT * FROM learning_area_manager_mcp_grants')).rows.length, 0);
  assert.equal((await tools()).status, 401);
  const oldApproval = await fetch(root + prefix + '/oauth/authorize', { method: 'POST', redirect: 'manual',
    headers: { cookie, host: 'school.example.test', origin, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ...pendingFields, decision: 'allow' }) });
  assert.equal(oldApproval.status, 400);
  assert.notEqual((await fetch(root + prefix + '/oauth/authorize?' + params, { headers: { cookie, host: 'school.example.test' } })).status, 200);
  assert.equal((await callbackPost('')).status, 302);
  assert.equal((await fetch(root + prefix + '/oauth/authorize?' + params, { headers: { cookie, host: 'school.example.test' } })).status, 503);
  assert.equal((await post(la, {})).status, 302);
  const after = (await client.query('SELECT * FROM module_builder_mcp_setups WHERE project_id=$1', [la])).rows[0];
  assert.equal(after.status, 'disabled');
  assert.notEqual(after.version, changed.version);
  assert.equal((await client.query('SELECT * FROM learning_area_manager_mcp_codes')).rows.length, 0);
  assert.equal((await client.query('SELECT * FROM learning_area_manager_mcp_grants')).rows.length, 0);
  assert.equal((await tools()).status, 401);
  assert.equal((await post(other, { enable: 'yes' })).status, 302);
  assert.equal((await client.query('SELECT status FROM module_builder_mcp_setups WHERE project_id=$1', [other])).rows[0].status, 'review_required');
});
