const pool = require('../db');
const { pool: appPool } = require('../../../db');

const SYNC_TTL_MS = 60 * 1000;
const lastSynced = new Map();

const normalizeEmail = (value) => String(value || '').trim().toLowerCase();
const isAdminUser = (user) => Boolean(user && user.roles && user.roles.includes('ADMIN'));

async function hasFoodRoomHubRole(userId, roleKey) {
  const result = await appPool.query(
    `SELECT 1
     FROM user_hub_roles assignments
     INNER JOIN hub_roles roles ON roles.id = assignments.hub_role_id
     WHERE assignments.user_id = $1 AND roles.hub_key = 'food-room' AND roles.role_key = $2
       AND assignments.area_key IS NULL
     LIMIT 1`,
    [userId, roleKey]
  );
  return result.rowCount > 0;
}

// Maps the app's roles onto the legacy Food Room role names (admin, lead_teacher, teacher, technician, student).
async function legacyRolesFor(user) {
  const roles = new Set();
  if (isAdminUser(user)) roles.add('admin');
  if (await hasFoodRoomHubRole(user.id, 'lead-teacher')) {
    roles.add('lead_teacher');
    roles.add('admin');
  }
  if (await hasFoodRoomHubRole(user.id, 'technician')) {
    roles.add('technician');
    roles.add('teacher');
  }
  if (user.roles.includes('Teacher') || user.roles.includes('Staff') || await hasFoodRoomHubRole(user.id, 'teacher')) roles.add('teacher');
  if (user.roles.includes('Student') || await hasFoodRoomHubRole(user.id, 'student')) roles.add('student');
  return [...roles];
}

// The legacy pages and queries resolve roles from user_additional_roles, so the app's roles are
// mirrored there (rows flagged app_synced). Roles carried over from the legacy database are untouched.
async function syncRoles(user, email) {
  const roles = await legacyRolesFor(user);
  const signature = JSON.stringify(roles);
  const cached = lastSynced.get(email);
  if (cached && cached.signature === signature && Date.now() - cached.time < SYNC_TTL_MS) return roles;
  const userType = user.roles.includes('Student') && !user.roles.includes('Teacher') && !user.roles.includes('Staff') && !isAdminUser(user)
    ? 'student'
    : 'staff';

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM user_additional_roles WHERE app_synced = TRUE AND lower(email) = $1', [email]);
    for (const role of roles) {
      await client.query(
        `INSERT INTO user_additional_roles (email, role_name, user_type, app_synced)
         VALUES ($1, $2, $3, TRUE)
         ON CONFLICT (email, role_name) DO NOTHING`,
        [email, role, userType]
      );
    }
    await client.query('COMMIT');
    lastSynced.set(email, { time: Date.now(), signature });
    return roles;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

// Several legacy routes decide "admin" from ADMIN_BOOTSTRAP_EMAILS. The app's ADMIN users are merged into
// that list (refreshed regularly) so those checks follow the app's roles instead of a separate setting.
const configuredAdmins = String(process.env.ADMIN_BOOTSTRAP_EMAILS || '');
let adminRefreshedAt = 0;

async function refreshAdminEmails() {
  if (Date.now() - adminRefreshedAt < SYNC_TTL_MS) return;
  adminRefreshedAt = Date.now();
  try {
    const result = await appPool.query(
      `SELECT DISTINCT lower(u.email) AS email
       FROM users u
       INNER JOIN user_roles ur ON ur.user_id = u.id
       INNER JOIN roles r ON r.id = ur.role_id
       WHERE r.name = 'ADMIN' AND u.email IS NOT NULL`
    );
    const emails = [...new Set([...configuredAdmins.split(','), ...result.rows.map((row) => row.email)].map((entry) => entry.trim()).filter(Boolean))];
    process.env.ADMIN_BOOTSTRAP_EMAILS = emails.join(',');
  } catch (error) {
    adminRefreshedAt = 0;
    console.error('[FOOD-ROOM] Admin list refresh failed:', error.message);
  }
}

// Replaces the legacy JWT cookie: the signed-in Google user comes from the app session, and the
// identity headers the legacy code used to trust are overwritten so they cannot be spoofed.
async function attachAuthUser(req, res, next) {
  await refreshAdminEmails();
  const email = normalizeEmail(req.user && req.user.email);

  delete req.headers['x-user-email'];
  delete req.headers['x-staff-email'];
  if (req.query) delete req.query.userEmail;
  if (req.body && typeof req.body === 'object') delete req.body.userEmail;

  if (!email) {
    req.authUser = null;
    req.authUserEmail = '';
    return next();
  }

  req.authUser = { email, name: req.user.display_name || email, picture: '' };
  req.authUserEmail = email;
  req.headers['x-user-email'] = email;

  try {
    const roles = await syncRoles(req.user, email);
    req.foodRoomAdmin = roles.includes('admin');
    req.foodRoomRoles = roles;
  } catch (error) {
    console.error('[FOOD-ROOM] Role sync failed:', error.message);
    return next(error);
  }
  return next();
}

async function requireAdmin(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ success: false, error: 'Sign in required.' });
  }
  if (req.user.is_active === false) {
    return res.status(403).json({ success: false, error: 'An active account is required.' });
  }
  try {
    if (isAdminUser(req.user) || await hasFoodRoomHubRole(req.user.id, 'lead-teacher')) return next();
    return res.status(403).json({ success: false, error: 'Food Room administration access required.' });
  } catch (error) { next(error); }
}

module.exports = { attachAuthUser, requireAdmin };
