const { query: directoryQuery } = require('../../kamar-uploader/db');

function requireActiveUser(req, res, next) {
  if (!req.user) return res.status(401).json({ success: false, error: 'Sign in required.' });
  if (req.user.is_active === false) return res.status(403).json({ success: false, error: 'An active account is required.' });
  return next();
}

function isTimetableStaff(req) {
  const globalRoles = Array.isArray(req.user?.roles) ? req.user.roles : [];
  const foodRoles = Array.isArray(req.foodRoomRoles) ? req.foodRoomRoles : [];
  return req.foodRoomAdmin || globalRoles.some(role => ['ADMIN', 'Teacher', 'Staff'].includes(role)) ||
    foodRoles.some(role => ['admin', 'lead_teacher', 'teacher', 'technician'].includes(role));
}

function requireTimetableStaff(req, res, next) {
  if (!isTimetableStaff(req)) return res.status(403).json({ success: false, error: 'Food Room staff access required.' });
  return next();
}

async function requireTimetableStaffOrStudent(req, res, next) {
  if (isTimetableStaff(req)) return next();
  if (!req.user.roles?.includes('Student') || typeof req.user.email !== 'string' || !req.user.email.trim()) {
    return res.status(403).json({ success: false, error: 'Student or staff access required.' });
  }
  try {
    const email = req.user.email.trim().toLowerCase();
    const matches = await directoryQuery(`SELECT id_number FROM student_details_upload
      WHERE status='Current' AND lower(trim(email_school))=$1 LIMIT 2`, [email]);
    const id = matches.rows.length === 1 ? String(matches.rows[0].id_number || '').trim() : '';
    if (!id) return res.status(403).json({ success: false, error: 'A unique current student identity is required.' });
    const identities = await directoryQuery(`SELECT id_number,email_school,status FROM student_details_upload
      WHERE lower(trim(id_number))=$1 AND status IN ('Current','Not Current') LIMIT 2`, [id.toLowerCase()]);
    if (identities.rows.length !== 1 || identities.rows[0].status !== 'Current' ||
        String(identities.rows[0].email_school || '').trim().toLowerCase() !== email) {
      return res.status(403).json({ success: false, error: 'A unique current student identity is required.' });
    }
    req.foodRoomStudentId = id;
    return next();
  } catch (error) {
    console.error('[FOOD-ROOM] Student identity verification failed:', error.code || error.name);
    return res.status(503).json({ success: false, error: 'Student identity could not be verified.' });
  }
}

module.exports = { requireActiveUser, requireTimetableStaff, requireTimetableStaffOrStudent };
