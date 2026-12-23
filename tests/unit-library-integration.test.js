const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createUnitLibraryRouter, databaseOptions } = require('../src/modules/unitLibrary');

test('embedded Unit Library requires its existing, separate database', () => {
  const core = 'postgresql://core@db.example.test/core';
  assert.throws(() => databaseOptions({}, core), /existing Unit Library database/);
  assert.throws(() => databaseOptions({ UNIT_LIBRARY_DATABASE_URL: core }, core), /own separate database/);
  assert.throws(() => databaseOptions({
    UNIT_LIBRARY_DATABASE_URL: 'postgresql://library@db.example.test/planner',
    TEACHER_PLANNER_DATABASE_URL: 'postgresql://planner@db.example.test:5432/planner'
  }, core), /own separate database/);
  assert.equal(databaseOptions({
    UNIT_LIBRARY_DATABASE_URL: 'postgresql://library@db.example.test/library',
    UNIT_LIBRARY_DATABASE_SSL: 'false'
  }, core).ssl, false);
});

test('embedded Unit Library rechecks access and routes data to its existing scoped services', async t => {
  const teacher = { id: 'teacher', email: 'teacher@example.test', roles: ['Teacher'], module_roles: ['teacher'] };
  let user = null, permitted = false, schemaReady = false, profileError = false;
  const calls = [];
  const pool = {
    async query(sql, params) {
      if (sql.includes('module_migrations')) return { rows: schemaReady ? params[0].map(name => ({ name })) : [] };
      if (sql.includes('FROM library_lesson_activities LIMIT 0')) return { rows: [] };
      if (sql.includes('FROM library_lesson_activities')) return { rows: [{ activities: [{ id: 'LA001' }], syncedAt: '2026-12-24', lastError: null }] };
      throw new Error('Unexpected database query');
    }
  };
  const app = express();
  app.use((req, res, next) => { req.user = user; req.session = { save: callback => callback() }; next(); });
  app.use('/whs-unit-library', createUnitLibraryRouter({
    env: { APP_BASE_URL: 'https://core.example.test', GOOGLE_DRIVE_CLIENT_ID: 'library-client',
      GOOGLE_DRIVE_CLIENT_SECRET: 'library-secret', UNIT_LIBRARY_SPREADSHEET_TOKEN_KEY: 'library-key' },
    modulePool: pool, schedule: false,
    authorizeUser: async (id, key) => {
      assert.equal(key, 'whs-unit-library');
      return permitted && id === teacher.id ? teacher : null;
    },
    tracker: { learningAreas: async (actor, body) => {
      calls.push({ actor, body });
      if (profileError) throw Object.assign(new Error('Profile access denied.'), { status: 403 });
      return { departments: [] };
    } },
    courseEvidence: { read: async (actor, body) => ({ actor: actor.id, year: body.year }) },
    learningAreaSync: async (_actor, body) => ({ canSync: body.action === 'access' })
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/whs-unit-library`;
  assert.equal((await fetch(base + '/api/lesson-activities')).status, 401);
  user = teacher;
  assert.equal((await fetch(base + '/')).status, 403);
  permitted = true;
  assert.equal((await fetch(base + '/')).status, 503);
  schemaReady = true;
  const home = await fetch(base + '/');
  assert.equal(home.status, 200);
  assert.match(await home.text(), /\/whs-unit-library\/framework\/lesson-activities\.js/);
  assert.match(home.headers.get('content-security-policy'), /https:\/\/accounts\.google\.com/);
  assert.deepEqual((await (await fetch(base + '/api/lesson-activities')).json()).activities, [{ id: 'LA001' }]);
  assert.deepEqual(await (await fetch(base + '/api/learning-areas?year=2026')).json(), { departments: [] });
  assert.deepEqual(await (await fetch(base + '/api/sync/access')).json(), { canSync: true });
  assert.deepEqual(calls[0], { actor: teacher, body: { year: 2026 } });
  profileError = true;
  assert.equal((await fetch(base + '/api/learning-areas?year=2026')).status, 403);
  assert.equal((await fetch(base + '/api/course-evidence', { method: 'POST', headers: {
    'Content-Type': 'application/json', Origin: 'https://wrong.example.test'
  }, body: JSON.stringify({ year: 2026 }) })).status, 403);
  const evidence = await fetch(base + '/api/course-evidence', { method: 'POST', headers: {
    'Content-Type': 'application/json', Origin: 'https://core.example.test'
  }, body: JSON.stringify({ year: 2026 }) });
  assert.deepEqual(await evidence.json(), { actor: 'teacher', year: 2026 });
  teacher.roles = ['ADMIN'];
  const connect = await fetch(base + '/api/unit-index/automatic/connect', { redirect: 'manual' });
  const google = new URL(connect.headers.get('location'));
  assert.equal(google.searchParams.get('client_id'), 'library-client');
  assert.equal(google.searchParams.get('redirect_uri'), 'https://core.example.test/whs-unit-library/api/unit-index/automatic/callback');
  permitted = false;
  assert.equal((await fetch(base + '/api/lesson-activities')).status, 403);
});
