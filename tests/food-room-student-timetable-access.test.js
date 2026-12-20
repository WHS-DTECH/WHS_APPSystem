const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const foodDb = require('../src/legacy/food-room/db');
const kamar = require('../src/legacy/kamar-uploader/db');
const coreDb = require('../src/db');

let identityMode = 'unique';
let timetableReads = 0;
let sqlClient;
test.mock.method(coreDb.pool, 'query', async () => ({ rows: [], rowCount: 0 }));
test.mock.method(kamar.pool, 'query', async (sql, params) => {
  if (identityMode === 'unavailable') throw new Error('Directory unavailable');
  if (sql.includes('email_school') && sql.includes('id_number')) {
    if (identityMode === 'ambiguous-email') return { rows: [{ id_number: 'DUMMY-1' }, { id_number: 'DUMMY-2' }] };
    if (sql.includes('lower(trim(id_number))')) {
      if (identityMode === 'ambiguous-id') return { rows: [{}, {}] };
      return { rows: [{ id_number: 'DUMMY-1', email_school: 'student@example.test', status: 'Current' }] };
    }
    return { rows: [{ id_number: 'DUMMY-1' }] };
  }
  throw new Error('Unexpected directory query');
});
test.mock.method(foodDb, 'query', async (sql, params = []) => {
  if (sql.includes('FROM student_timetable')) {
    timetableReads++;
    if (sqlClient) return sqlClient.query(sql, params);
    const row = { id_number: 'DUMMY-1', student_name: 'Dummy Student', status: 'Current',
      mon_p1_1: 'DUMMY-CLASS', form_class: 'DUMMY', year_level: '9' };
    return { rows: [row], rowCount: 1 };
  }
  return { rows: [], rowCount: 0 };
});

const studentUpload = require('../src/legacy/food-room/routes/student_upload');
const userRoles = require('../src/legacy/food-room/routes/user_roles');

test('Food Room timetable routes enforce staff, administration and verified student ownership', async t => {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    const actor = req.get('x-test-actor');
    const roles = { student: ['Student'], teacher: ['Teacher'], admin: ['ADMIN'], inactive: ['ADMIN'] }[actor];
    if (roles) req.user = { id: actor, email: `${actor}@example.test`, roles, is_active: actor !== 'inactive' };
    if (actor === 'student') req.user.email = 'student@example.test';
    req.foodRoomAdmin = actor === 'admin';
    req.foodRoomRoles = actor === 'teacher' ? ['teacher'] : [];
    next();
  });
  app.use('/student_upload', studentUpload);
  app.use('/user_roles', userRoles);
  const server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  t.after(() => server.close());
  const root = `http://127.0.0.1:${server.address().port}`;
  const request = (path, actor, method = 'GET') => fetch(root + path, { method,
    headers: { 'x-test-actor': actor || '', 'content-type': 'application/json', 'x-user-email': 'admin@example.test' },
    body: method === 'POST' ? JSON.stringify({ students: [] }) : undefined });
  const sensitive = ['/student_upload/all', '/student_upload/by-class/DUMMY', '/student_upload/student-day?idNumber=DUMMY-1&date=2026-01-05',
    '/user_roles/options?userType=student', '/user_roles/all', '/user_roles/profile?userType=student&identifier=DUMMY-1'];
  for (const path of sensitive) assert.equal((await request(path)).status, 401, path);
  assert.equal((await request('/student_upload', '', 'POST')).status, 401);
  assert.equal((await request('/student_upload/all', 'inactive')).status, 403);
  assert.equal((await request('/student_upload/all', 'student')).status, 403);
  assert.equal((await request('/student_upload/all', 'teacher')).status, 403);
  assert.equal((await request('/student_upload', 'teacher', 'POST')).status, 403);
  assert.equal((await request('/user_roles/options?userType=student', 'student')).status, 403);
  assert.equal((await request('/student_upload/by-class/DUMMY', 'student')).status, 403);
  assert.equal((await request('/student_upload/student-day?idNumber=DUMMY-2&date=2026-01-05', 'student')).status, 403);
  assert.equal((await request('/user_roles/profile?userType=student&identifier=DUMMY-2', 'student')).status, 403);
  assert.equal(timetableReads, 0);
  assert.equal((await request('/student_upload/student-day?idNumber=DUMMY-1&date=2026-01-05', 'student')).status, 200);
  assert.equal((await request('/user_roles/profile?userType=student&identifier=student%40example.test', 'student')).status, 200);
  assert.equal((await request('/student_upload/by-class/DUMMY', 'teacher')).status, 200);
  assert.equal((await request('/student_upload/all', 'admin')).status, 200);
  assert.equal((await request('/student_upload', 'admin', 'POST')).status, 400);
  for (const mode of ['ambiguous-email', 'ambiguous-id']) {
    identityMode = mode;
    assert.equal((await request('/student_upload/student-day?idNumber=DUMMY-1&date=2026-01-05', 'student')).status, 403, mode);
  }
  identityMode = 'unavailable';
  assert.equal((await request('/student_upload/student-day?idNumber=DUMMY-1&date=2026-01-05', 'student')).status, 503);
});

test('student profile uses the verified ID in PostgreSQL rather than a name guess', {
  skip: !process.env.FOOD_ROOM_SECURITY_TEST_DATABASE_URL && 'Set an isolated PostgreSQL test database.'
}, async t => {
  const { Pool } = require('pg');
  const crypto = require('node:crypto');
  const pool = new Pool({ connectionString: process.env.FOOD_ROOM_SECURITY_TEST_DATABASE_URL });
  const client = await pool.connect();
  const schema = 'food_room_security_' + crypto.randomBytes(8).toString('hex');
  let server;
  try {
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}"`);
    const periods = ['mon', 'tue', 'wed', 'thu', 'fri']
      .flatMap(day => ['p1_1', 'p1_2', 'p2', 'p3', 'p4', 'p5'].map(period => `${day}_${period} text`));
    await client.query(`CREATE TABLE student_timetable
      (id_number text, student_name text, form_class text, year_level text, status text, ${periods.join(',')})`);
    await client.query(`INSERT INTO student_timetable(id_number, student_name, status)
      VALUES ('DUMMY-1', 'Dummy Student', 'Current'), ('DUMMY-2', 'Other Student', 'Current')`);
    sqlClient = client;
    identityMode = 'unique';
    const app = express();
    app.use((req, res, next) => {
      req.user = { id: 'student', email: 'student@example.test', roles: ['Student'], is_active: true };
      next();
    });
    app.use('/user_roles', userRoles);
    server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
    const base = `http://127.0.0.1:${server.address().port}/user_roles/profile?userType=student&identifier=`;
    const response = await fetch(base + 'student%40example.test');
    assert.equal(response.status, 200);
    assert.equal((await response.json()).student.id_number, 'DUMMY-1');
    assert.equal((await fetch(base + 'DUMMY-2')).status, 403);
    await client.query("INSERT INTO student_timetable(id_number, student_name, status) VALUES ('DUMMY-1', 'Conflicting Student', 'Current')");
    assert.equal((await fetch(base + 'student%40example.test')).status, 409);
    app.use('/student_upload', studentUpload);
    assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/student_upload/student-day?idNumber=DUMMY-1&date=2026-01-05`)).status, 409);
  } finally {
    sqlClient = null;
    if (server) await new Promise(resolve => server.close(resolve));
    await client.query('SET search_path TO public');
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    client.release();
    await pool.end();
  }
});
