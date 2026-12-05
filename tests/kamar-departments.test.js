const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Pool } = require('pg');
const express = require('express');
const { departmentDirectory } = require('../src/legacy/kamar-uploader/departments');
const { staffAssignments, importStaffDepartments } = require('../src/legacy/kamar-uploader/staffDepartments');
const vm = require('node:vm');

test('department leadership matches Kamar names, retains substantive leaders and prefers acting appointments', () => {
  const rows = [
    { first_name: 'Sarah', last_name: 'Bateup', departments_comma: 'P.E. / Health', leadership_roles: [
      { department: 'P.E. / Health', role: 'HOL', acting: false, onLeave: true }] },
    { first_name: 'Mike', last_name: 'Talbot', leadership_roles: [
      { department: 'P.E. / Health', role: 'HOLA', acting: true, onLeave: false },
      { department: 'Outdoor Education', role: 'TIC', acting: false, onLeave: false }] },
    { first_name: 'Siobhan', last_name: 'O\u2019Malley', leadership_roles: [
      { department: 'English', role: 'HOL', acting: false, onLeave: false }] }
  ];
  const staff = [{ first_name: 'Mike', last_name: 'Talbot', code: 'MTA' },
    { first_name: 'Siobhan', last_name: "O'Malley", code: 'SOM' }];
  const result = departmentDirectory(rows, staff);
  assert.equal(result.find(item => item.name === 'P.E. / Health').teacher, 'Mike Talbot (MTA)');
  assert.equal(result.find(item => item.name === 'P.E. / Health').leaders.find(leader => leader.acting).staffCode, 'MTA');
  assert.equal(result.find(item => item.name === 'P.E. / Health').leaders.length, 2);
  assert.equal(result.find(item => item.name === 'Outdoor Education').teacher, 'Mike Talbot (MTA)');
  assert.equal(result.find(item => item.name === 'English').teacher, "Siobhan O'Malley (SOM)");
});
test('ambiguous or unavailable leaders are not guessed; legacy assignments still supply department choices', () => {
  const leader = { first_name: 'A', last_name: 'Teacher', department: 'Science', departments_comma: 'Science, Technology',
    leadership_roles: [{ department: 'Science', role: 'HOL', acting: false, onLeave: false }] };
  const result = departmentDirectory([leader, { ...leader, first_name: 'B' }], []);
  assert.equal(result.find(item => item.name === 'Science').teacher, '');
  assert.equal(result.find(item => item.name === 'Technology').teacher, '');
  const onLeave = departmentDirectory([{ ...leader, leadership_roles: [{ ...leader.leadership_roles[0], onLeave: true }] }], []);
  assert.equal(onLeave.find(item => item.name === 'Science').teacher, '');
  assert.equal(onLeave.find(item => item.name === 'Science').leaders[0].staffCode, '');
  assert.throws(() => departmentDirectory([{ ...leader, leadership_roles: [{ department: 'Science', role: 'invalid' }] }], []), /Invalid/);
});
test('Food Room cannot bulk-delete the shared Kamar department directory', async t => {
  const app = express();
  app.use(require('../src/legacy/food-room/routes/department'));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/delete-all`, { method: 'POST' });
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /Kamar Uploader/);
});

test('staff list shows only uniquely matched saved department assignments', () => {
  const staff = [
    { id: 1, code: 'AA', first_name: 'Alex', last_name: 'Example' },
    { id: 2, code: 'BB', first_name: 'Blake', last_name: 'Example' },
    { id: 3, code: 'CC', first_name: 'Casey', last_name: 'Example' }
  ];
  const assignments = [
    { code: 'AA', first_name: 'Alex', last_name: 'Example', department: 'Technology', departments_comma: 'Technology, Science' },
    { code: 'BB', first_name: 'Different', last_name: 'Person', department: 'Science' }
  ];
  assert.deepEqual(staffAssignments(staff, assignments), [
    { id: 1, status: 'matched', department: 'Technology', departments_comma: 'Technology, Science' },
    { id: 2, status: 'review', department: '', departments_comma: '' },
    { id: 3, status: 'unassigned', department: '', departments_comma: '' }
  ]);
  assert.equal(staffAssignments([...staff, { ...staff[0], id: 4 }], assignments)[0].status, 'review');
});

test('department import updates unique current staff only, preserves blank and ambiguous records and rolls back failures', async () => {
  const staff = [
    { code: 'AA', first_name: 'Alex', last_name: 'Example' },
    { code: 'BB', first_name: 'Blake', last_name: 'Example' },
    { code: 'CC', first_name: 'Casey', last_name: 'Example' },
    { code: 'DD', first_name: 'Drew', last_name: 'Example' }
  ];
  const assignments = [
    { id: 1, code: 'AA', first_name: 'Alex', last_name: 'Example', department: 'Old', departments_comma: 'Old' },
    { id: 2, code: 'CC', first_name: 'Casey', last_name: 'Example', department: 'Existing', departments_comma: 'Existing' },
    { id: 3, code: 'DD', first_name: 'Drew', last_name: 'Example' },
    { id: 4, code: 'DD', first_name: 'Drew', last_name: 'Example' }
  ];
  const calls = [];
  let fail = false;
  const client = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.startsWith('SELECT id,code')) return { rows: structuredClone(assignments) };
      if (sql.startsWith('INSERT INTO public.department')) return { rows: [{ id: 5 }] };
      if (fail && sql.startsWith('UPDATE public.department')) throw new Error('Synthetic failure');
      return { rows: [] };
    },
    release() {}
  };
  const pool = { connect: async () => client };
  const record = (code, first_name, departments) => ({ code, first_name, last_name: 'Example', title: 'Mx', departments });
  const result = await importStaffDepartments(pool, staff, [
    record('AA', 'Alex', 'Technology, Science'), record('BB', 'Blake', 'Technology'),
    record('CC', 'Casey', ''), record('DD', 'Drew', 'Science'),
    record('XX', 'Unknown', 'Science')
  ]);
  assert.equal(result.updated, 1);
  assert.equal(result.inserted, 1);
  assert.equal(result.skipped.length, 3);
  const update = calls.find(call => call.sql.startsWith('UPDATE public.department'));
  assert.deepEqual(update.params, [1, 'AA', 'Technology', 'Technology, Science']);
  assert.doesNotMatch(update.sql, /leadership_roles|classes|status/);
  assert.equal(calls.at(-1).sql, 'COMMIT');

  calls.length = 0;
  const duplicate = await importStaffDepartments(pool, staff, [record('AA', 'Alex', 'Science'), record('AA', 'Alex', 'Technology')]);
  assert.equal(duplicate.updated, 0);
  assert.equal(duplicate.skipped.length, 2);
  fail = true;
  calls.length = 0;
  await assert.rejects(importStaffDepartments(pool, staff, [record('AA', 'Alex', 'Science')]), /Synthetic failure/);
  assert.equal(calls.at(-1).sql, 'ROLLBACK');
});

test('staff department CSV uses named columns and preserves quoted multiple departments', () => {
  const file = path.join(__dirname, '..', 'src', 'legacy', 'kamar-uploader', 'site', 'staff_upload.js');
  const element = { addEventListener() {} };
  const context = { Papa: require('papaparse'), document: { getElementById: () => element },
    window: { addEventListener() {} } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), context);
  const rows = context.parseDepartmentCsv('Code,Last Name,First Name,Title,Departments (Comma),Staff Code,Email (School)\n' +
    'AA,Example,Alex,Mx,"Technology, Science",AA,alex@school.test\n');
  assert.deepEqual(JSON.parse(JSON.stringify(rows)), [{ code: 'AA', last_name: 'Example', first_name: 'Alex',
    title: 'Mx', departments: 'Technology, Science' }]);
  assert.throws(() => context.parseDepartmentCsv('Code,First Name,Last Name\nAA,Alex,Example'), /Departments/);
});

test('admin department endpoints read and update Core assignments without updating KAMAR staff', async t => {
  const staff = [{ id: 1, code: 'AA', first_name: 'Alex', last_name: 'Example' }];
  const saved = [{ id: 10, code: 'AA', first_name: 'Alex', last_name: 'Example',
    department: 'Science', departments_comma: 'Science' }];
  const calls = [];
  const client = {
    async query(sql, params) {
      calls.push(sql);
      if (sql.includes('FROM public.department')) return { rows: structuredClone(saved) };
      if (sql.startsWith('UPDATE public.department')) {
        saved[0].department = params[2];
        saved[0].departments_comma = params[3];
      }
      return { rows: [] };
    },
    release() {}
  };
  const dependencies = {
    './db': { pool: { query: async sql => {
      if (sql.includes('kamar_history_migrations')) return { rows: [{}] };
      assert.match(sql, /SELECT .* FROM staff_upload/);
      return { rows: staff };
    } } },
    '../../db': { query: async () => ({ rows: structuredClone(saved) }), pool: { connect: async () => client } },
    './store': { init: async () => {} },
    './departments': require('../src/legacy/kamar-uploader/departments'),
    './staffDepartments': require('../src/legacy/kamar-uploader/staffDepartments'),
    './history': require('../src/legacy/kamar-uploader/history'),
    './staffingHistory': require('../src/legacy/kamar-uploader/staffingHistory'),
    './studentTimetable': require('../src/legacy/kamar-uploader/studentTimetable'),
    './assessment': require('../src/legacy/kamar-uploader/assessment'),
    '../../config': { appBaseUrl: 'https://school.example.test' }
  };
  const module = { exports: {} };
  const file = path.join(__dirname, '..', 'src', 'legacy', 'kamar-uploader', 'routes.js');
  vm.runInThisContext('(function(require,module,exports){' + fs.readFileSync(file, 'utf8') + '\n})')(
    key => dependencies[key] || require(key), module, module.exports);
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = { roles: ['ADMIN'] }; next(); });
  app.use(module.exports);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/api/staff_upload/departments`;
  const before = await (await fetch(url)).json();
  assert.equal(before.assignments[0].department, 'Science');
  const upload = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ staff: [{ code: 'AA', first_name: 'Alex', last_name: 'Example', title: 'Mx',
      departments: 'Technology, Science' }] }) });
  assert.equal(upload.status, 200);
  assert.deepEqual(await upload.json(), { success: true, updated: 1, inserted: 0, skipped: [] });
  const after = await (await fetch(url)).json();
  assert.equal(after.assignments[0].department, 'Technology');
  assert.equal(after.assignments[0].departments_comma, 'Technology, Science');
  assert.ok(calls.every(sql => !/UPDATE staff_upload|DELETE|TRUNCATE/.test(sql)));
});
test('migration moves existing department rows and extends them without resetting IDs or losing Food Room compatibility', {
  skip: !process.env.MODULE_BUILDER_TEST_DATABASE_URL
}, async () => {
  const name = 'departments_' + crypto.randomBytes(6).toString('hex');
  const food = name + '_food';
  const pool = new Pool({ connectionString: process.env.MODULE_BUILDER_TEST_DATABASE_URL, ssl: false });
  const client = await pool.connect();
  try {
    await client.query(`CREATE SCHEMA ${name}; CREATE SCHEMA ${food};
      CREATE TABLE ${food}.department(id serial PRIMARY KEY,first_name text,last_name text,staff_name text,
        department text,departments_comma text,staff_email text,classes text,code text,title text);
      INSERT INTO ${food}.department(first_name,last_name,classes) VALUES ('Vanessa','Pringle','Existing classes');`);
    const migration = fs.readFileSync(path.join(__dirname, '..', 'migrations', '037_kamar_departments.sql'), 'utf8')
      .replaceAll('food_room.', food + '.').replaceAll('public.', name + '.').replace('SET SCHEMA public', 'SET SCHEMA ' + name);
    await client.query(migration);
    await client.query(`SET search_path TO ${food}, ${name}`);
    const saved = (await client.query("SELECT * FROM department WHERE id=1")).rows[0];
    assert.equal(saved.classes, 'Existing classes');
    assert.equal(saved.leadership_roles[0].department, 'Technology');
    assert.equal(saved.leadership_roles[0].role, 'HOL');
    const inserted = await client.query("INSERT INTO department(first_name,last_name) VALUES ('Another','Teacher') RETURNING id");
    assert.equal(inserted.rows[0].id, 2);
    assert.equal((await client.query(`SELECT 1 FROM information_schema.tables WHERE table_schema=$1 AND table_name='department' AND table_type='BASE TABLE'`, [food])).rowCount, 0);
  } finally {
    await client.query(`SET search_path TO public; DROP SCHEMA ${food} CASCADE; DROP SCHEMA ${name} CASCADE`);
    client.release(); await pool.end();
  }
});
