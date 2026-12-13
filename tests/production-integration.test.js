const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const express = require('express');
const session = require('express-session');
const { Pool } = require('pg');
const crypto = require('node:crypto');
const { createModuleBuilderRouter } = require('../src/moduleBuilder');
const { releaseInput, conflicts } = require('../src/productionIntegration');
const { refreshRenderCosts, CostReportError } = require('../src/infrastructureCosts');

const checks = { integration: 'yes', database: 'yes', backup: 'yes', access: 'yes', testing: 'yes', rollbackReady: 'yes' };
const input = { ...checks, commit: 'a'.repeat(40), rollback: 'Restore the previous service destination.' };

test('production readiness rejects incomplete checks, invalid commits and secrets', () => {
  assert.equal(releaseInput(input).checks.length, 6);
  assert.throws(() => releaseInput({ ...input, database: 'no' }), /every production readiness/);
  assert.throws(() => releaseInput({ ...input, commit: 'short' }), /40-character/);
  assert.throws(() => releaseInput({ ...input, rollback: 'postgresql://secret-database-url' }), /without secrets/);
});

test('production target detects overlapping registered paths but not unrelated or same-project paths', () => {
  const modules = [
    { module_key: 'other', path: '/example/nested/' },
    { module_key: 'same', path: '/example/' },
    { module_key: 'remote', path: 'https://example.test/' }
  ];
  assert.deepEqual(conflicts('/example/', modules, 'same').map(item => item.module_key), ['other']);
  assert.equal(conflicts('/different/', modules, 'same').length, 0);
});

test('reviewed cutover requires administrator, CSRF, readiness, unchanged records and explicit confirmation', async t => {
  const project = { id: 'project-id', slug: 'example-module', name: 'Example', description: 'Example app',
    repository: 'WHS-DTECH/example-module', branch: 'main', stage: 'development',
    revision: 1, mount_path: '/example-module/', listed_as_student_app: false };
  const environments = [{ kind: 'development', config: { appUrl: 'https://dev.example.test/', serviceId: 'srv-test', serviceName: 'example-development' } }];
  const modules = [];
  const assignments = [{ id: 'person-id', display_name: 'Example', email: 'example@example.test' }];
  const writes = [];
  const suspensions = [];
  const costRefreshes = [];
  let suspensionError;
  const providers = {
    inspectDevelopmentService: async (_project, settings) => ({
      id: settings.serviceId, name: settings.serviceName, url: new URL(settings.appUrl).origin, suspended: 'not_suspended'
    }),
    suspendDevelopmentService: async (_project, settings) => {
      suspensions.push(settings.serviceId);
      if (suspensionError) throw suspensionError;
      return { suspended: 'suspended' };
    }
  };
  const refreshCosts = async actor => { costRefreshes.push(actor); return true; };
  const outcomes = [];
  const dbQuery = async (sql, params = []) => {
    if (sql.startsWith('SELECT * FROM module_builder_projects')) return { rows: [{ ...project }] };
    if (sql.startsWith('SELECT * FROM module_builder_environments')) return { rows: environments };
    if (sql.startsWith('SELECT 1 FROM module_builder_operations')) return { rows: [] };
    if (sql.startsWith('SELECT id,module_key')) return { rows: modules.map(item => ({ ...item })) };
    if (sql.startsWith('SELECT DISTINCT u.id')) return { rows: assignments.map(item => ({ ...item })) };
    if (sql.startsWith('SELECT project_id FROM module_builder_environments')) return { rows: [] };
    if (sql.startsWith('SELECT module_key FROM modules')) return { rows: [] };
    if (sql.startsWith('UPDATE module_builder_projects SET name=')) {
      if (project.revision !== params[9]) return { rows: [] };
      project.mount_path = params[8];
      project.revision++;
      return { rows: [{ id: project.id }] };
    }
    if (sql.startsWith('WITH locked AS MATERIALIZED')) { writes.push(params); return { rows: [{ id: 'audit-id' }] }; }
    if (sql.startsWith('WITH completed AS')) { outcomes.push(params); return { rows: [{ id: 'project-id' }] }; }
    throw new Error('Unexpected query: ' + sql);
  };
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.urlencoded({ extended: false }));
  app.use(session({ secret: 'integration-test-secret', resave: false, saveUninitialized: false }));
  app.use((req, res, next) => {
    req.user = { id: 'admin-id', roles: [req.get('x-role') || 'ADMIN'] };
    res.locals.activeRole = 'ADMIN';
    res.locals.isAdmin = true;
    next();
  });

  await t.test('cutover persists atomically in PostgreSQL for new and existing modules', {
    skip: !process.env.MODULE_BUILDER_TEST_DATABASE_URL
  }, async () => {
    const schema = `release_${crypto.randomUUID().replaceAll('-', '')}`;
    const admin = new Pool({ connectionString: process.env.MODULE_BUILDER_TEST_DATABASE_URL, ssl: false });
    await admin.query(`CREATE SCHEMA "${schema}"`);
    const url = new URL(process.env.MODULE_BUILDER_TEST_DATABASE_URL);
    url.searchParams.set('options', `-c search_path=${schema},public`);
    const pool = new Pool({ connectionString: url.toString(), ssl: false });
    const query = (sql, params) => pool.query(sql, params);
    let server;
    try {
      await query(`
        CREATE TABLE users(id uuid PRIMARY KEY,display_name text,email text,is_active boolean);
        CREATE TABLE modules(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),module_key text UNIQUE NOT NULL,
          display_name text,description text,path text,is_active boolean,updated_at timestamptz DEFAULT NOW());
        CREATE TABLE module_builder_projects(id uuid PRIMARY KEY,slug text UNIQUE,name text,description text,
          repository text,branch text,stage text,revision integer,mount_path text,listed_as_student_app boolean,
          active_operation uuid,deployment_type text,updated_by uuid,updated_at timestamptz);
        CREATE TABLE module_builder_environments(project_id uuid,kind text,config jsonb);
        CREATE TABLE module_builder_operations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),project_id uuid,
          kind text,status text,actor_id uuid,request_summary jsonb,result_summary jsonb,message text,
          created_at timestamptz DEFAULT NOW(),completed_at timestamptz);
        CREATE TABLE infrastructure_cost_report(id integer PRIMARY KEY,snapshot jsonb,updated_by uuid,updated_at timestamptz);
        CREATE TABLE hub_roles(id uuid,hub_key text);
        CREATE TABLE user_hub_roles(user_id uuid,hub_role_id uuid,area_key text);
        CREATE TABLE hub_role_permissions(hub_role_id uuid,hub_permission_id uuid);
        CREATE TABLE hub_permissions(id uuid,hub_key text,permission_key text);
        CREATE TABLE teacher_module_assignments(user_id uuid,module_id uuid);
      `);
      const user = crypto.randomUUID();
      await query('INSERT INTO users VALUES ($1,$2,$3,true)', [user, 'Admin', 'admin@example.test']);
      await query(`INSERT INTO infrastructure_cost_report(id,snapshot) VALUES (1,$1::jsonb)`,
        [JSON.stringify({ github: { data: { retained: true } }, workspaceSubscriptions: { fixture: { monthlyUsd: 25 } } })]);
      let renderFails = false;
      const refreshRealCosts = actorId => refreshRenderCosts({ dbQuery: query, actorId,
        providers: { render: async () => {
          if (renderFails) throw new CostReportError('Render unavailable.');
          return { resources: [{ id: 'srv-fixture', status: 'suspended' }], workspaces: [] };
        } }
      });
      const app = express();
      app.set('view engine', 'ejs');
      app.set('views', path.join(__dirname, '..', 'views'));
      app.use(express.urlencoded({ extended: false }));
      app.use(session({ secret: 'production-test-secret', resave: false, saveUninitialized: false }));
      app.use((req, res, next) => {
        req.user = { id: user, roles: ['ADMIN'] };
        res.locals.activeRole = 'ADMIN';
        next();
      });
      app.use('/module-builder', createModuleBuilderRouter({ dbQuery: query, providers, refreshCosts: refreshRealCosts }));
      app.use((error, req, res, next) => { console.error(error); res.status(500).send('test failure'); });
      server = app.listen(0, '127.0.0.1');
      await new Promise(resolve => server.once('listening', resolve));
      const base = `http://127.0.0.1:${server.address().port}/module-builder/production/`;
      for (const scenario of ['new', 'existing', 'uncertain']) {
        const existing = scenario === 'existing';
        const id = crypto.randomUUID();
        const slug = `${scenario}-app`;
        const developmentUrl = `https://${slug}.example.test/`;
        await query(`INSERT INTO module_builder_projects(id,slug,name,description,repository,branch,stage,revision,
          mount_path,listed_as_student_app,deployment_type) VALUES ($1,$2,'App','Description','owner/repo','main',
          'development',1,$3,false,'independent')`, [id, slug, `/${slug}/`]);
        await query(`INSERT INTO module_builder_environments VALUES ($1,'development',$2::jsonb)`,
          [id, JSON.stringify({ appUrl: developmentUrl, serviceId: `srv-${scenario}`, serviceName: `${slug}-development` })]);
        if (existing) await query(`INSERT INTO modules(module_key,display_name,description,path,is_active)
          VALUES ($1,'Existing name','Existing description',$2,true)`, [slug, developmentUrl]);
        const response = await fetch(base + id);
        assert.equal(response.status, 200);
        const cookie = response.headers.get('set-cookie').split(';')[0];
        const csrf = (await response.text()).match(/name="csrf" value="([^"]+)"/)[1];
        const post = (suffix, body) => fetch(base + id + suffix, {
          method: 'POST', redirect: 'manual', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams(body)
        });
        if (scenario === 'new') {
          await query(`INSERT INTO modules(module_key,path,is_active) VALUES ('other-service',$1,true)`, [developmentUrl + 'nested?view=1']);
          assert.equal((await post('/review', { ...input, csrf })).status, 409);
          await query("DELETE FROM modules WHERE module_key='other-service'");
        }
        const review = await post('/review', { ...input, csrf });
        assert.equal(review.status, 200);
        const approval = (await review.text()).match(/name="approval" value="([^"]+)"/)[1];
        if (scenario === 'uncertain') suspensionError = new Error('provider connection failed');
        renderFails = scenario !== 'new';
        assert.equal((await post('/confirm', { csrf, approval, confirm: slug, consent: 'yes' })).status,
          scenario === 'uncertain' ? 502 : 302);
        suspensionError = null;
        if (existing) {
          const completedPage = await fetch(base + id, { headers: { cookie } });
          assert.match(await completedPage.text(), /Render cost report could not be refreshed/);
        }
        const module = (await query('SELECT * FROM modules WHERE module_key=$1', [slug])).rows[0];
        assert.equal(module.path, `/${slug}/`);
        assert.equal(module.display_name, existing ? 'Existing name' : 'App');
        const saved = (await query('SELECT stage,deployment_type,revision,active_operation FROM module_builder_projects WHERE id=$1', [id])).rows[0];
        assert.equal(saved.stage, 'released');
        assert.equal(saved.deployment_type, 'embedded');
        assert.equal(saved.revision, 2);
        const audit = (await query('SELECT id,kind,status FROM module_builder_operations WHERE project_id=$1', [id])).rows;
        assert.equal(audit.length, 1);
        assert.equal(audit[0].kind, 'production-cutover');
        assert.equal(audit[0].status, scenario === 'uncertain' ? 'uncertain' : 'succeeded');
        assert.equal(saved.active_operation, scenario === 'uncertain' ? audit[0].id : null);
        if (scenario === 'uncertain') {
          assert.equal((await fetch(base + id, { headers: { cookie } })).status, 409);
          const reconciled = await fetch(`http://127.0.0.1:${server.address().port}/module-builder/${id}/reconcile/${audit[0].id}`, {
            method: 'POST', redirect: 'manual', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ csrf, confirm: slug, inspected: 'yes', note: 'Checked the service in Render.' })
          });
          assert.equal(reconciled.status, 302);
          assert.equal((await query('SELECT active_operation FROM module_builder_projects WHERE id=$1', [id])).rows[0].active_operation, null);
          assert.equal((await query('SELECT status FROM module_builder_operations WHERE id=$1', [audit[0].id])).rows[0].status, 'resolved');
        }
        const environment = (await query('SELECT config FROM module_builder_environments WHERE project_id=$1', [id])).rows[0];
        assert.equal(environment.config.appUrl, developmentUrl);
        const costs = (await query('SELECT snapshot FROM infrastructure_cost_report WHERE id=1')).rows[0].snapshot;
        assert.equal(costs.github.data.retained, true);
        assert.equal(costs.workspaceSubscriptions.fixture.monthlyUsd, 25);
        assert.equal(costs.render.data.resources[0].status, 'suspended');
        assert.equal(costs.render.error, scenario !== 'new' ? 'Render unavailable.' : null);
      }
    } finally {
      if (server) await new Promise(resolve => server.close(resolve));
      await pool.end();
      await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
      await admin.end();
    }
  });
  app.use('/module-builder', createModuleBuilderRouter({ dbQuery, providers, refreshCosts }));
  app.use((error, req, res, next) => { console.error(error); res.status(500).send('test failure'); });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const route = '/module-builder/production/project-id';
  let response = await fetch(base + route, { headers: { 'x-role': 'Teacher' } });
  assert.equal(response.status, 403);
  response = await fetch(base + route);
  assert.equal(response.status, 200);
  const cookie = response.headers.get('set-cookie').split(';')[0];
  const html = await response.text();
  assert.match(html, /not an automatic code merge/);
  const csrf = html.match(/name="csrf" value="([^"]+)"/)[1];
  const post = (suffix, body) => fetch(base + route + suffix, {
    method: 'POST', redirect: 'manual', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body)
  });
  assert.equal((await post('/review', input)).status, 403);
  assert.equal((await post('/review', { ...input, csrf, database: 'no' })).status, 400);
  const review = async () => {
    const result = await post('/review', { ...input, csrf });
    assert.equal(result.status, 200);
    return (await result.text()).match(/name="approval" value="([^"]+)"/)[1];
  };
  let approval = await review();
  assert.equal((await post('/confirm', { csrf, approval, confirm: 'wrong', consent: 'yes' })).status, 409);
  assignments.push({ id: 'other-id', display_name: 'Other', email: 'other@example.test' });
  assert.equal((await post('/confirm', { csrf, approval, confirm: project.slug, consent: 'yes' })).status, 409);
  assert.equal(writes.length, 0);
  approval = await review();
  assert.equal((await post('/confirm', { csrf, approval, confirm: project.slug, consent: 'yes' })).status, 302);
  assert.equal(writes.length, 1);
  assert.deepEqual(suspensions.slice(-1), ['srv-test']);
  assert.equal(costRefreshes.at(-1), 'admin-id');
  assert.equal(writes[0][2], '/example-module/');
  assert.doesNotMatch(writes[0][7], /example@example.test/);
  assert.match(await (await fetch(base + route, { headers: { cookie } })).text(), /Cutover recorded/);
  assert.equal((await post('/confirm', { csrf, approval, confirm: project.slug, consent: 'yes' })).status, 409);
  suspensionError = new Error('provider connection failed');
  approval = await review();
  const failed = await post('/confirm', { csrf, approval, confirm: project.slug, consent: 'yes' });
  assert.equal(failed.status, 502);
  assert.match(await failed.text(), /Cutover completed, but the development web service suspension was not confirmed/);
  assert.equal(outcomes.at(-1)[1], 'uncertain');
  assert.equal(outcomes.at(-1)[3], true);
  suspensionError = null;
  modules.push({ id: 'other-module', module_key: 'other', path: '/example-module/child/', is_active: true });
  assert.equal((await fetch(base + route, { headers: { cookie } })).status, 409);
  modules.pop();
  modules.push({ id: 'module', module_key: project.slug, path: 'https://other.example.test/', is_active: true });
  assert.equal((await fetch(base + route, { headers: { cookie } })).status, 409);
  modules.pop();

  approval = await review();
  const projectForm = { csrf, name: project.name, description: project.description, repository: project.repository,
    branch: project.branch, deploymentType: 'embedded', stage: 'development', revision: '1', mountPath: '/international/' };
  const saveProject = body => fetch(base + '/module-builder/project-id/project', {
    method: 'POST', redirect: 'manual', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body)
  });
  assert.equal((await saveProject({ ...projectForm, mountPath: '/invalid/nested/' })).status, 409);
  assert.equal((await saveProject(projectForm)).status, 302);
  assert.equal(project.mount_path, '/international/');
  assert.equal((await saveProject(projectForm)).status, 409);
  assert.equal((await post('/confirm', { csrf, approval, confirm: project.slug, consent: 'yes' })).status, 409);
  assert.equal(writes.length, 2);
});
