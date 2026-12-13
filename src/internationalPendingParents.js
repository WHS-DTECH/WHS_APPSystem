const { withTransaction } = require('./internationalDatabase');
const { parentEmail, ensureParent, sendParentInvitation } = require('./internationalParentLinks');
const { sendEmail } = require('./email');

const uuid = value => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const unavailable = () => Object.assign(new Error('The waiting student changed. Reload the page.'), { status: 409 });

function createInternationalPendingParentService(pool, auth, { mail = sendEmail, baseUrl } = {}) {
  async function student(id) {
    if (!uuid(id)) return null;
    const result = await pool.query(`SELECT id,first_name,last_name,matched_student_id,removed_at
      FROM international_pending_students WHERE id=$1`, [id]);
    return result.rows[0] || null;
  }

  async function parents(id) {
    const result = await pool.query(`SELECT parent_uid,authorised_email FROM international_pending_parent_registrations
      WHERE pending_student_id=$1 AND active=true ORDER BY authorised_email`, [id]);
    return result.rows;
  }

  async function invite(id, address, actorId) {
    const email = parentEmail(address);
    if (!baseUrl) throw new Error('Parent invitation base URL is not configured.');
    const current = await student(id);
    if (!current || current.removed_at || current.matched_student_id) throw unavailable();
    const parent = await ensureParent(auth, email);
    const resetLink = await auth.generatePasswordResetLink(email);
    await withTransaction(pool, async client => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('international-pending-students'))");
      const locked = await client.query(`SELECT id FROM international_pending_students
        WHERE id=$1 AND matched_student_id IS NULL AND removed_at IS NULL FOR UPDATE`, [id]);
      if (!locked.rowCount) throw unavailable();
      await client.query(`INSERT INTO international_pending_parent_registrations(pending_student_id,parent_uid,authorised_email)
        VALUES ($1,$2,$3) ON CONFLICT (pending_student_id,parent_uid)
        DO UPDATE SET active=true,authorised_email=EXCLUDED.authorised_email,updated_at=now()`, [id, parent.uid, email]);
      await client.query(`INSERT INTO international_pending_parent_audit(pending_student_id,parent_uid,actor_id,action)
        VALUES ($1,$2,$3,'invite')`, [id, parent.uid, actorId]);
    });
    await sendParentInvitation(mail, baseUrl, email, resetLink, { waiting: true });
    return { invited: true };
  }

  async function revoke(id, parentUid, actorId) {
    if (!uuid(id) || typeof parentUid !== 'string' || !parentUid || parentUid.length > 128 ||
        /[\/\x00-\x1f\x7f]/.test(parentUid)) throw Object.assign(new Error('Invalid parent registration.'), { status: 400 });
    await withTransaction(pool, async client => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('international-pending-students'))");
      const updated = await client.query(`UPDATE international_pending_parent_registrations SET active=false,updated_at=now()
        WHERE pending_student_id=$1 AND parent_uid=$2 AND active=true RETURNING parent_uid`, [id, parentUid]);
      if (!updated.rowCount) throw unavailable();
      await client.query(`INSERT INTO international_pending_parent_audit(pending_student_id,parent_uid,actor_id,action)
        VALUES ($1,$2,$3,'revoke')`, [id, parentUid, actorId]);
    });
  }

  async function linkMatched(id, parentUid, actorId) {
    if (!uuid(id) || typeof parentUid !== 'string' || !parentUid || parentUid.length > 128 ||
        /[\/\x00-\x1f\x7f]/.test(parentUid)) throw Object.assign(new Error('Invalid parent registration.'), { status: 400 });
    const parent = await auth.getUser(parentUid);
    await withTransaction(pool, async client => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('international-pending-students'))");
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['international-parent:' + parentUid]);
      const result = await client.query(`SELECT p.matched_student_id,r.authorised_email
        FROM international_pending_students p JOIN international_pending_parent_registrations r ON r.pending_student_id=p.id
        JOIN international_students s ON s.id=p.matched_student_id
        WHERE p.id=$1 AND p.removed_at IS NULL AND s.kamar_status='Current'
          AND r.parent_uid=$2 AND r.active=true FOR UPDATE OF p,r`, [id, parentUid]);
      const match = result.rows[0];
      if (!match || parent.disabled || parent.uid !== parentUid ||
          parent.email?.trim().toLowerCase() !== match.authorised_email) throw unavailable();
      await client.query(`INSERT INTO international_parent_students(parent_uid,student_id,authorised_email,active)
        VALUES ($1,$2,$3,true) ON CONFLICT (parent_uid,student_id)
        DO UPDATE SET active=true,authorised_email=EXCLUDED.authorised_email,updated_at=now()`,
      [parentUid, match.matched_student_id, match.authorised_email]);
      await client.query(`UPDATE international_pending_parent_registrations SET active=false,updated_at=now()
        WHERE pending_student_id=$1 AND parent_uid=$2`, [id, parentUid]);
      await client.query(`INSERT INTO international_pending_parent_audit(pending_student_id,parent_uid,actor_id,action)
        VALUES ($1,$2,$3,'link-matched')`, [id, parentUid, actorId]);
      await client.query(`INSERT INTO international_reporting_audit(actor_id,action,student_id,details)
        VALUES ($1,'parent-link-matched',$2,$3)`,
      [actorId, match.matched_student_id, JSON.stringify({ parentUid, pendingStudentId: id })]);
    });
  }
  return { student, parents, invite, revoke, linkMatched };
}

module.exports = { createInternationalPendingParentService };
