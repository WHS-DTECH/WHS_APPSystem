const { withTransaction } = require('./internationalDatabase');
const { reviewDigest } = require('./internationalParent');

const uuid = value => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

function conflict() {
  return Object.assign(new Error('International parent link changed.'), { code: 'link-review-conflict' });
}

async function parentFields(auth, uid) {
  let parent;
  try {
    parent = await auth.getUser(uid);
  } catch (error) {
    if (error.code === 'auth/user-not-found') return null;
    throw error;
  }
  return {
    uid: parent.uid,
    email: typeof parent.email === 'string' ? parent.email : null,
    emailVerified: parent.emailVerified === true,
    disabled: parent.disabled === true
  };
}

async function studentFields(query, studentId, lock = false) {
  if (!uuid(studentId)) return null;
  const result = await query(`SELECT id,first_name,last_name,school_email,kamar_status
    FROM international_students WHERE id=$1${lock ? ' FOR SHARE' : ''}`, [studentId]);
  const student = result.rows[0];
  return student ? {
    uid: student.id, name: [student.first_name, student.last_name].filter(Boolean).join(' ') || null,
    email: student.school_email, role: 'student', isActive: student.kamar_status === 'Current'
  } : null;
}

async function linkFields(query, parentUid) {
  const result = await query(`SELECT student_id FROM international_parent_students
    WHERE parent_uid=$1 AND active=true ORDER BY student_id`, [parentUid]);
  return result.rows.length ? { active: true, studentIds: result.rows.map(row => row.student_id) } : null;
}

function createInternationalParentLinkService(pool, auth) {
  async function reviewParentLink(parentUid, studentId) {
    const [parent, student, currentLink] = await Promise.all([
      parentFields(auth, parentUid),
      studentFields(pool.query.bind(pool), studentId),
      linkFields(pool.query.bind(pool), parentUid)
    ]);
    return { parent, parentRecord: null, student, currentLink };
  }

  async function changeParentLink(review, action, actorId, auditId) {
    const { parentUid, studentUid, parentHash, parentRecordHash, studentHash, linkHash } = review;
    if (!uuid(studentUid) || !['approve', 'revoke'].includes(action)) throw conflict();
    const parent = await parentFields(auth, parentUid);
    if (action === 'approve') {
      const email = parent?.email?.trim().toLowerCase();
      if (!parent || parent.uid !== parentUid || parentUid === studentUid ||
          !parent.emailVerified || parent.disabled || !email || email.endsWith('@westlandhigh.school.nz') ||
          reviewDigest(parent) !== parentHash || reviewDigest(null) !== parentRecordHash) throw conflict();
    }
    return withTransaction(pool, async client => {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['international-parent:' + parentUid]);
      const query = client.query.bind(client);
      const previous = await linkFields(query, parentUid);
      if (reviewDigest(previous) !== linkHash) throw conflict();
      if (action === 'approve') {
        const student = await studentFields(query, studentUid, true);
        if (!student || !student.isActive || reviewDigest(student) !== studentHash ||
            previous?.studentIds.includes(studentUid)) throw conflict();
        await query(`INSERT INTO international_parent_students(parent_uid,student_id,active)
          VALUES ($1,$2,true) ON CONFLICT (parent_uid,student_id)
          DO UPDATE SET active=true,updated_at=now()`, [parentUid, studentUid]);
      } else {
        if (!previous?.studentIds.includes(studentUid)) throw conflict();
        await query(`UPDATE international_parent_students SET active=false,updated_at=now()
          WHERE parent_uid=$1 AND student_id=$2`, [parentUid, studentUid]);
      }
      const next = await linkFields(query, parentUid);
      await query(`INSERT INTO international_reporting_audit(event_key,actor_id,action,student_id,details)
        VALUES ($1,$2,$3,$4,$5)`, [auditId, actorId, 'parent-' + action, studentUid,
        JSON.stringify({ parentUid, auditId, previous, next })]);
      return next || { active: false, studentIds: [] };
    });
  }

  async function parentViewLinked(parentUid, studentId) {
    if (!uuid(studentId)) return false;
    const result = await pool.query(`SELECT 1 FROM international_parent_students
      WHERE parent_uid=$1 AND student_id=$2 AND active=true`, [parentUid, studentId]);
    return result.rows.length === 1;
  }

  async function parentViewCandidates(studentId) {
    const student = await studentFields(pool.query.bind(pool), studentId);
    if (!student) return null;
    const result = await pool.query(`SELECT parent_uid FROM international_parent_students
      WHERE student_id=$1 AND active=true`, [studentId]);
    const parents = [];
    for (const row of result.rows) {
      const parent = await parentFields(auth, row.parent_uid);
      const email = parent?.email?.trim().toLowerCase();
      if (parent && parent.uid === row.parent_uid && parent.emailVerified && !parent.disabled &&
          email && !email.endsWith('@westlandhigh.school.nz')) {
        parents.push({ uid: parent.uid, email: parent.email });
      }
    }
    return parents.sort((a, b) => a.email.localeCompare(b.email) || a.uid.localeCompare(b.uid));
  }

  return { reviewParentLink, changeParentLink, parentViewLinked, parentViewCandidates };
}

module.exports = { createInternationalParentLinkService, parentFields };
