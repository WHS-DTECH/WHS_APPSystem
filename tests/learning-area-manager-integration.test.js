const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createLearningAreaManagerRouter, databaseOptions } = require('../src/modules/learningAreaManager');

test('embedded LA Manager requires its own existing database without a Core fallback', () => {
  const core = 'postgresql://core-user@db.example.test/core';
  assert.throws(() => databaseOptions({}, core), /existing LA Manager database/);
  assert.throws(() => databaseOptions({ LEARNING_AREA_MANAGER_DATABASE_URL: core }, core), /own separate database/);
  assert.throws(() => databaseOptions({
    LEARNING_AREA_MANAGER_DATABASE_URL: 'postgresql://different-user@db.example.test/assessment',
    ASSESSMENT_MANAGER_DATABASE_URL: 'postgresql://assessment-user@db.example.test:5432/assessment'
  }, core), /own separate database/);
  assert.equal(databaseOptions({
    LEARNING_AREA_MANAGER_DATABASE_URL: 'postgresql://la-user@db.example.test/la',
    LEARNING_AREA_MANAGER_DATABASE_SSL: 'false'
  }, core).ssl, false);
});

test('embedded LA Manager rechecks access and uses scoped directory providers behind its separate database', async t => {
  let user = null, permitted = false, databaseReady = true, teamReads = 0;
  const identity = { id: 'teacher', email: 'teacher@example.test', roles: ['Teacher'], module_roles: ['teacher'] };
  const app = express();
  app.use((req, res, next) => { req.user = user; next(); });
  app.use('/whs-learning-area-manager', createLearningAreaManagerRouter({
    authorizeUser: async (id, key) => {
      assert.equal(key, 'whs-learning-area-manager');
      return permitted && id === identity.id ? identity : undefined;
    },
    moduleQuery: async (sql, values) => {
      assert.match(sql, /module_migrations/);
      assert.deepEqual(values, ['001_initial.sql']);
      if (!databaseReady) throw new Error('test outage');
      return { rows: [{ name: '001_initial.sql' }] };
    },
    loadTeam: async current => {
      assert.equal(current, identity);
      teamReads++;
      return { access: { all: false, departments: [] }, departments: [], myId: '1', unmatched: false,
        people: [{ id: '1', name: 'Example Teacher', code: 'ET', departments: [], own: true }] };
    },
    loadTimetable: async (current, id) => {
      assert.equal(current, identity);
      assert.equal(id, '1');
      return { year: 2026, term: '', uploadedOn: '', periods: [{ label: 'Period 1', cells: ['DTECH', '', '', '', ''] }] };
    }
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/whs-learning-area-manager`;
  assert.equal((await fetch(base + '/', { redirect: 'manual' })).status, 302);
  user = identity;
  assert.equal((await fetch(base + '/')).status, 403);
  permitted = true;
  databaseReady = false;
  assert.equal((await fetch(base + '/')).status, 503);
  assert.equal(teamReads, 0);
  databaseReady = true;
  const home = await fetch(base + '/');
  assert.equal(home.status, 200);
  const html = await home.text();
  assert.match(html, /\/whs-learning-area-manager\/staff-development/);
  assert.doesNotMatch(html, /Development workspace|Development only/);
  const profile = await fetch(base + '/staff-development/profile/1');
  assert.equal(profile.status, 200);
  assert.match(profile.headers.get('content-security-policy'), /https:\/\/accounts\.google\.com/);
  assert.equal(profile.headers.get('cross-origin-opener-policy'), 'same-origin-allow-popups');
  const body = await profile.text();
  assert.match(body, /Example Teacher/);
  assert.match(body, /DTECH/);
  assert.match(body, /Connect Google Drive/);
  assert.match(body, /pgc-documents\.js/);
  assert.doesNotMatch(body, /Development workspace/);
  permitted = false;
  assert.equal((await fetch(base + '/staff-development')).status, 403);
  assert.equal(teamReads, 2, 'home and profile requests both recheck department access');
});

test('embedded administrator HoLA is verified against current leadership, not the broad admin grant', async t => {
  const identity = { id: 'admin', email: 'synthetic@example.test', roles: ['ADMIN'] };
  const staff = [{ code: 'TST', first_name: 'Synthetic', last_name: 'Teacher', email_school: identity.email }];
  const account = { id: identity.id, display_name: 'Synthetic Teacher', student_account: false };
  let leaders = [{ first_name: 'Synthetic', last_name: 'Teacher', department: 'Technology', leadership_roles: [{
    role: 'HOLA', department: 'Technology', source: 'https://school.example.test/staff', reviewedOn: '2026-11-18'
  }] }];
  const app = express();
  app.use((req, res, next) => { req.user = identity; next(); });
  app.use('/module', createLearningAreaManagerRouter({
    authorizeUser: async () => identity,
    moduleQuery: async () => ({ rows: [{ name: '001_initial.sql' }] }),
    directoryQuery: async () => ({ rows: staff }),
    dbQuery: async sql => ({ rows: sql.includes('FROM public.department') ? leaders : [account] }),
    loadTeam: async () => ({
      access: { all: true, departments: [] }, departments: ['Technology'], myId: null, unmatched: false, people: []
    })
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/module`;
  assert.match(await (await fetch(base + '/')).text(), /id="la-staff-overview"/);
  leaders = [];
  assert.doesNotMatch(await (await fetch(base + '/')).text(), /id="la-staff-overview"/);
  assert.equal((await fetch(base + '/api/staff-overview')).status, 403);
});
