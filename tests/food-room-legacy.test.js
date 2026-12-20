const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
test.mock.method(require('../src/db').pool, 'query', async () => ({ rows: [], rowCount: 0 }));
const foodDb = require('../src/legacy/food-room/db');
const foodQuery = test.mock.method(foodDb, 'query', async () => ({ rows: [], rowCount: 0 }));
test.mock.method(foodDb, 'connect', async () => ({
  query: async () => ({ rows: [], rowCount: 0 }),
  release() {}
}));
const foodRoom = require('../src/modules/foodRoom');

function startApp(roles, email = 't@westlandhigh.school.nz') {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.user = roles ? { id: '00000000-0000-0000-0000-000000000001', roles, display_name: 'Test User', email } : undefined;
    req.logout = (done) => done();
    next();
  });
  app.use('/food-room', foodRoom);

  return new Promise((resolve) => {
    const server = app.listen(0, () => resolve({ server, base: `http://127.0.0.1:${server.address().port}/food-room` }));
  });
}

test('legacy Food Room pages are served and call the namespaced legacy API', async () => {
  const { server, base } = await startApp(['Student']);
  try {
    for (const page of ['index.html', 'book_a_class.html', 'place_order.html']) {
      assert.strictEqual((await fetch(`${base}/${page}`)).status, 200, page);
    }
    const script = await (await fetch(`${base}/book_a_class.js`)).text();
    assert.ok(script.includes('/food-room/api/'));
    assert.ok(!/['"`]\/api\//.test(script));
  } finally {
    server.close();
  }
});

test('anonymous visitors are told they are signed out and sent to the app login', async () => {
  const { server, base } = await startApp(null);
  try {
    const me = await (await fetch(`${base}/api/auth/me`)).json();
    assert.strictEqual(me.authenticated, false);
    const config = await (await fetch(`${base}/api/auth/google/config`)).json();
    assert.strictEqual(config.loginUrl, '/auth/google');
    assert.strictEqual((await fetch(`${base}/api/permissions/reset`, { method: 'POST' })).status, 401);
  } finally {
    server.close();
  }
});

test('unassigned students cannot pass the legacy module admin guard', async () => {
  const student = await startApp(['Student']);
  try {
    assert.strictEqual((await fetch(`${student.base}/api/permissions/reset`, { method: 'POST' })).status, 403);
  } finally {
    student.server.close();
  }
});

test('spoofed identity headers are ignored by the legacy API', async () => {
  const { server, base } = await startApp(null);
  try {
    const response = await fetch(`${base}/api/permissions/reset`, {
      method: 'POST',
      headers: { 'x-user-email': 'admin@westlandhigh.school.nz' }
    });
    assert.strictEqual(response.status, 401);
  } finally {
    server.close();
  }
});

test('Food Room write routes enforce sign-in, staff permissions and administration', async () => {
  let bookingAllowed = true;
  let deletions = 0;
  foodQuery.mock.mockImplementation(async (sql, params = []) => {
    if (sql.includes('FROM staff_upload') && sql.includes('primary_role')) {
      return params[0] === 'teacher@westlandhigh.school.nz'
        ? { rows: [{ primary_role: 'teacher' }], rowCount: 1 }
        : { rows: [], rowCount: 0 };
    }
    if (sql.includes('SELECT booking AS allowed')) {
      return { rows: [{ allowed: bookingAllowed }], rowCount: 1 };
    }
    if (sql.includes('DELETE FROM bookings WHERE id=')) {
      deletions += 1;
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });

  const anonymous = await startApp(null);
  const student = await startApp(['Student'], 'student@westlandhigh.school.nz');
  const teacher = await startApp(['Teacher'], 'teacher@westlandhigh.school.nz');
  const admin = await startApp(['ADMIN'], 'admin@westlandhigh.school.nz');
  const request = (base, path, method = 'POST') => fetch(`${base}${path}`, {
    method, headers: { 'content-type': 'application/json', 'x-user-email': 'admin@westlandhigh.school.nz' },
    body: method === 'POST' ? '{}' : undefined
  });
  try {
    for (const path of ['/api/recipes/manual', '/api/food_brands', '/api/aisle_keywords/add',
      '/api/ingredients/aisle_category', '/api/ingredients/inventory/sync',
      '/api/ingredients-inventory/sync', '/api/booking-slot-lists/1/assign', '/api/department/assign',
      '/api/uploads', '/api/title-extractor/solution', '/api/ingredients-extractor/solution',
      '/api/instructions-extractor/solution', '/api/serving-size/solution', '/api/recipe-matching/auto-match']) {
      assert.strictEqual((await request(anonymous.base, path)).status, 401, path);
    }
    assert.strictEqual((await request(student.base, '/api/recipes/manual')).status, 400);
    assert.strictEqual((await request(student.base, '/api/recipes/1/display')).status, 403);
    assert.strictEqual((await request(student.base, '/api/recipes/1/food-truck/approve')).status, 403);
    assert.strictEqual((await request(student.base, '/api/recipes/food-truck/moderation-list', 'GET')).status, 403);
    assert.strictEqual((await request(student.base, '/api/uploads')).status, 403);
    assert.strictEqual((await request(student.base, '/api/title-extractor/solution')).status, 403);
    assert.strictEqual((await request(student.base, '/api/ingredients/inventory/sync')).status, 403);
    assert.strictEqual((await request(student.base, '/api/bookings/1', 'DELETE')).status, 403);
    assert.strictEqual((await request(teacher.base, '/api/food_brands')).status, 403);
    assert.strictEqual((await request(admin.base, '/api/food_brands')).status, 400);
    assert.strictEqual((await request(teacher.base, '/api/bookings/1', 'DELETE')).status, 200);
    bookingAllowed = false;
    assert.strictEqual((await request(teacher.base, '/api/bookings/1', 'DELETE')).status, 403);
    assert.strictEqual(deletions, 1);
  } finally {
    for (const app of [anonymous, student, teacher, admin]) {
      app.server.closeAllConnections();
      await new Promise(resolve => app.server.close(resolve));
    }
    foodQuery.mock.resetCalls();
  }
});

test('raw recipe uploads reject path-like identifiers before writing files', async t => {
  const fs = require('node:fs');
  const originalExists = fs.existsSync;
  let writes = 0;
  t.mock.method(fs, 'existsSync', path => String(path).endsWith('RawDataTXT') || originalExists(path));
  t.mock.method(fs, 'writeFile', (path, data, callback) => { writes++; callback(null); });
  const admin = await startApp(['ADMIN'], 'admin@westlandhigh.school.nz');
  try {
    for (const path of ['/api/uploads/%2e%2e%2foutside/raw', '/api/recipes/%2e%2e%2foutside/raw',
      '/api/_deprecated/uploads/%2e%2e%2foutside/raw']) {
      const response = await fetch(admin.base + path, { method: 'PUT',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ recipe_id: 1, raw_data: 'test' }) });
      assert.strictEqual(response.status, 400, path);
    }
    assert.strictEqual(writes, 0);
    const response = await fetch(admin.base + '/api/uploads/123/raw', { method: 'PUT',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ raw_data: 'test' }) });
    assert.strictEqual(response.status, 200);
    assert.strictEqual(writes, 1);
  } finally {
    admin.server.closeAllConnections();
    await new Promise(resolve => admin.server.close(resolve));
  }
});

test('students can change photos only on their own pending Food Truck recipes', {
  skip: !process.env.FOOD_ROOM_SECURITY_TEST_DATABASE_URL && 'Set an isolated PostgreSQL test database.'
}, async () => {
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: process.env.FOOD_ROOM_SECURITY_TEST_DATABASE_URL });
  const client = await pool.connect();
  let student;
  try {
    await client.query(`CREATE TEMP TABLE recipes (
      id integer PRIMARY KEY, name text, created_by_email text, submitted_channel text,
      moderation_status text, ft_images text, ft_primary_slot integer)`);
    await client.query('CREATE TEMP TABLE recipe_display (id integer, recipeid integer, name text, ft_images text, ft_primary_slot integer)');
    await client.query(`INSERT INTO recipes(id,name,created_by_email,submitted_channel,moderation_status) VALUES
      (1,'Own pending','student@westlandhigh.school.nz','food_truck','pending'),
      (2,'Other pending','other@westlandhigh.school.nz','food_truck','pending'),
      (3,'Own approved','student@westlandhigh.school.nz','food_truck','approved')`);
    foodQuery.mock.mockImplementation(async (sql, params = []) => {
      if ((sql.includes('FROM recipe_display') && sql.includes('ft_images')) ||
          (sql.includes('FROM recipes') && sql.includes('ft_images')) ||
          sql.includes('UPDATE recipes SET ft_images') ||
          (sql.includes('UPDATE recipe_display') && sql.includes('ft_images'))) {
        return client.query(sql, params);
      }
      return { rows: [], rowCount: 0 };
    });
    student = await startApp(['Student'], 'student@westlandhigh.school.nz');
    const changePhoto = id => fetch(`${student.base}/api/ft/recipe-images/${id}`, {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ slot: 1, imageUrl: 'https://example.test/photo.png' })
    });
    assert.strictEqual((await changePhoto(1)).status, 200);
    assert.strictEqual((await changePhoto(2)).status, 403);
    assert.strictEqual((await changePhoto(3)).status, 403);
    const result = await client.query('SELECT id FROM recipes WHERE ft_images IS NOT NULL ORDER BY id');
    assert.deepStrictEqual(result.rows.map(row => row.id), [1]);
  } finally {
    if (student) {
      student.server.closeAllConnections();
      await new Promise(resolve => student.server.close(resolve));
    }
    foodQuery.mock.resetCalls();
    client.release();
    await pool.end();
  }
});
