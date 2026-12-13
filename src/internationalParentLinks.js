const crypto = require('crypto');
const { withTransaction } = require('./internationalDatabase');
const { reviewDigest } = require('./internationalParent');
const { sendEmail } = require('./email');

const uuid = value => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

function conflict() {
  return Object.assign(new Error('International parent link changed.'), { code: 'link-review-conflict' });
}

function parentEmail(address) {
  const email = typeof address === 'string' ? address.trim().toLowerCase() : '';
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      email.endsWith('@westlandhigh.school.nz')) {
    throw Object.assign(new Error('Enter a valid external parent email address.'), { status: 400 });
  }
  return email;
}

async function ensureParent(auth, email) {
  let parent;
  try {
    parent = await auth.getUserByEmail(email);
  } catch (error) {
    if (error.code !== 'auth/user-not-found') throw error;
    try {
      parent = await auth.createUser({ email, emailVerified: false, password: crypto.randomBytes(32).toString('hex') });
    } catch (createError) {
      if (createError.code !== 'auth/email-already-exists') throw createError;
      parent = await auth.getUserByEmail(email);
    }
  }
  if (parent.disabled || parent.email?.trim().toLowerCase() !== email) {
    throw Object.assign(new Error('The parent account is disabled or its email changed.'), { status: 409 });
  }
  return parent;
}

async function sendParentInvitation(mail, baseUrl, email, resetLink, { waiting = false } = {}) {
  const portal = `${baseUrl.replace(/\/$/, '')}/international`;
  const notice = waiting
    ? 'Student information will become available after school staff complete the student record and access review.'
    : "Verify your email address to access your linked student's information.";
  const text = `You have been invited to the Westland High School International parent portal.\n\nSet or reset your password: ${resetLink}\n\nThen sign in at ${portal}. ${notice}`;
  let result;
  try {
    result = await mail({ to: email, subject: '[International] Parent portal invitation', text,
      html: `<p>You have been invited to the Westland High School International parent portal.</p><p><a href="${escapeHtml(resetLink)}">Set or reset your password</a></p><p>Then <a href="${escapeHtml(portal)}">sign in</a>. ${escapeHtml(notice)}</p>`,
      logText: 'Parent invitation sent. The password reset link is omitted from this log.', logHtml: '', redactErrors: true });
  } catch (error) {
    console.error('[international-parent] Parent invitation delivery failed.');
    throw Object.assign(new Error('The parent link was saved, but the invitation email was not sent. Retry the invitation.'), { status: 503 });
  }
  if (!result.ok) throw Object.assign(new Error('The parent link was saved, but the invitation email was not sent. Retry the invitation.'), { status: 503 });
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

function createInternationalParentLinkService(pool, auth, { mail = sendEmail, baseUrl } = {}) {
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
        await query(`INSERT INTO international_parent_students(parent_uid,student_id,active,authorised_email)
          VALUES ($1,$2,true,$3) ON CONFLICT (parent_uid,student_id)
          DO UPDATE SET active=true,authorised_email=EXCLUDED.authorised_email,updated_at=now()`,
        [parentUid, studentUid, parent.email.trim().toLowerCase()]);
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

  async function parentViewLinked(parentUid, studentId, email) {
    if (!uuid(studentId)) return false;
    const result = await pool.query(`SELECT 1 FROM international_parent_students
      WHERE parent_uid=$1 AND student_id=$2 AND active=true
        AND (authorised_email IS NULL OR authorised_email=lower(trim($3)))`, [parentUid, studentId, email || null]);
    return result.rows.length === 1;
  }

  async function parentViewCandidates(studentId) {
    const student = await studentFields(pool.query.bind(pool), studentId);
    if (!student) return null;
    const result = await pool.query(`SELECT parent_uid,authorised_email FROM international_parent_students
      WHERE student_id=$1 AND active=true`, [studentId]);
    const parents = [];
    for (const row of result.rows) {
      const parent = await parentFields(auth, row.parent_uid);
      const email = parent?.email?.trim().toLowerCase();
      if (parent && parent.uid === row.parent_uid && parent.emailVerified && !parent.disabled &&
          email && !email.endsWith('@westlandhigh.school.nz') &&
          (!row.authorised_email || row.authorised_email === email)) {
        parents.push({ uid: parent.uid, email: parent.email });
      }
    }
    return parents.sort((a, b) => a.email.localeCompare(b.email) || a.uid.localeCompare(b.uid));
  }

  async function profileParents(studentId) {
    if (!uuid(studentId) || !await studentFields(pool.query.bind(pool), studentId)) return null;
    const result = await pool.query(`SELECT parent_uid,authorised_email FROM international_parent_students
      WHERE student_id=$1 AND active=true ORDER BY parent_uid`, [studentId]);
    const parents = [];
    for (const row of result.rows) {
      const parent = await parentFields(auth, row.parent_uid);
      const emailChanged = Boolean(row.authorised_email && parent?.email?.trim().toLowerCase() !== row.authorised_email);
      parents.push({ uid: row.parent_uid, email: row.authorised_email || parent?.email || null,
        verified: parent?.emailVerified === true && !emailChanged, disabled: !parent || parent.disabled || emailChanged });
    }
    return parents;
  }

  async function inviteParent(studentId, address, actorId) {
    const email = parentEmail(address);
    if (!uuid(studentId)) throw Object.assign(new Error('Invalid student.'), { status: 400 });
    if (!baseUrl) throw new Error('Parent invitation base URL is not configured.');
    const student = await studentFields(pool.query.bind(pool), studentId);
    if (!student || !student.isActive) throw Object.assign(new Error('The student must be active.'), { status: 409 });
    const parent = await ensureParent(auth, email);
    const resetLink = await auth.generatePasswordResetLink(email);
    await withTransaction(pool, async client => {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['international-parent:' + parent.uid]);
      const currentStudent = await studentFields(client.query.bind(client), studentId, true);
      if (!currentStudent?.isActive || reviewDigest(currentStudent) !== reviewDigest(student)) throw conflict();
      await client.query(`INSERT INTO international_parent_students(parent_uid,student_id,active,authorised_email)
        VALUES ($1,$2,true,$3) ON CONFLICT (parent_uid,student_id)
        DO UPDATE SET active=true,authorised_email=EXCLUDED.authorised_email,updated_at=now()`,
      [parent.uid, studentId, email]);
      await client.query(`INSERT INTO international_reporting_audit(actor_id,action,student_id,details)
        VALUES ($1,'parent-invite',$2,$3)`, [actorId, studentId, JSON.stringify({ parentUid: parent.uid })]);
    });
    await sendParentInvitation(mail, baseUrl, email, resetLink);
    return { invited: true };
  }

  async function revokeProfileParent(studentId, parentUid, actorId) {
    if (!uuid(studentId) || typeof parentUid !== 'string' || !parentUid || parentUid.length > 128 ||
        /[\/\x00-\x1f\x7f]/.test(parentUid)) throw Object.assign(new Error('Invalid parent link.'), { status: 400 });
    await withTransaction(pool, async client => {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['international-parent:' + parentUid]);
      const result = await client.query(`UPDATE international_parent_students SET active=false,updated_at=now()
        WHERE parent_uid=$1 AND student_id=$2 AND active=true RETURNING student_id`, [parentUid, studentId]);
      if (!result.rowCount) throw conflict();
      await client.query(`INSERT INTO international_reporting_audit(actor_id,action,student_id,details)
        VALUES ($1,'parent-revoke',$2,$3)`, [actorId, studentId, JSON.stringify({ parentUid })]);
    });
  }

  return { reviewParentLink, changeParentLink, parentViewLinked, parentViewCandidates,
    profileParents, inviteParent, revokeProfileParent };
}

const escapeHtml = value => String(value).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[char]);

module.exports = { createInternationalParentLinkService, parentFields, parentEmail, ensureParent, sendParentInvitation };
