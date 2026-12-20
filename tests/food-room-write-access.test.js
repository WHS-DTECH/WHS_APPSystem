const test = require('node:test');
const assert = require('node:assert/strict');
const { createWriteAccess } = require('../src/legacy/food-room/middleware/writeAccess');

async function run(guard, req) {
  const result = {};
  const res = {
    status(code) { result.status = code; return this; },
    json(body) { result.body = body; return this; }
  };
  await guard(req, res, error => { result.next = true; result.error = error; });
  return result;
}

test('write access requires sign-in and checks staff role and configured permission', async () => {
  let allowed = true;
  const roles = { student: 'student', teacher: 'teacher', technician: 'technician' };
  const pool = { query: async (sql, params) => {
    assert.match(sql, /SELECT booking AS allowed/);
    assert.ok(['teacher', 'technician'].includes(params[0]));
    return { rows: [{ allowed }] };
  } };
  const { requireSignedIn, requireStaffPermission, guardMutations } =
    createWriteAccess(pool, async email => ({ role: roles[email] }));
  const booking = guardMutations(requireStaffPermission('booking'));
  const request = (email, method = 'DELETE') => ({
    method, user: { roles: email === 'student' ? ['Student'] : ['Teacher'] }, authUserEmail: email
  });

  assert.equal((await run(booking, { method: 'DELETE', headers: { 'x-user-email': 'teacher' } })).status, 401);
  assert.equal((await run(booking, request('student'))).status, 403);
  assert.equal((await run(booking, { ...request('teacher'), user: { roles: ['Student'] } })).status, 403);
  assert.equal((await run(booking, request('teacher'))).next, true);
  allowed = false;
  assert.equal((await run(booking, request('technician'))).status, 403);
  assert.equal((await run(booking, { method: 'GET' })).next, true);
  assert.equal((await run(booking, { ...request('admin'), foodRoomAdmin: true })).next, true);
  assert.equal((await run(requireSignedIn, request('student', 'POST'))).next, true);
  assert.equal((await run(requireSignedIn, { authUserEmail: 'student' })).status, 401);
  assert.equal((await run(requireSignedIn, { ...request('student'), user: { is_active: false } })).status, 403);
  assert.throws(() => requireStaffPermission('not_a_permission'), /Unknown Food Room permission/);
});

test('write access propagates database failures', async () => {
  const failure = new Error('Database unavailable');
  const { requireStaffPermission } = createWriteAccess(
    { query: async () => { throw failure; } },
    async () => ({ role: 'teacher' })
  );
  const result = await run(requireStaffPermission('inventory'), { user: { roles: ['Teacher'] }, authUserEmail: 'teacher' });
  assert.equal(result.error, failure);
  assert.equal(result.status, undefined);
});
