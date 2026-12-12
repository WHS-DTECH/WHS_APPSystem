const cron = require('node-cron');
const config = require('./config');
const { query: coreQuery } = require('./db');
const { sendEmail } = require('./email');
const { createInternationalPool } = require('./internationalDatabase');

const escapeHtml = value => String(value).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[char]);

async function sendPendingNotifications({ pool, dbQuery = coreQuery, mail = sendEmail, baseUrl = config.appBaseUrl }) {
  const client = await pool.connect();
  let locked = false;
  try {
    const lock = await client.query("SELECT pg_try_advisory_lock(hashtext('international-pending-notifications')) AS locked");
    locked = lock.rows[0].locked;
    if (!locked) return;
    const pending = await client.query(`SELECT id,first_name,last_name FROM international_pending_students
      WHERE notification_sent_at IS NULL AND matched_student_id IS NULL AND removed_at IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM international_pending_students
          WHERE notification_sent_at IS NULL AND matched_student_id IS NULL AND removed_at IS NULL
            AND created_at > now() - interval '1 hour'
        )
      ORDER BY created_at,id`);
    if (!pending.rows.length) return;

    const admins = await dbQuery(`SELECT DISTINCT users.email FROM users
      JOIN user_roles ON user_roles.user_id=users.id
      JOIN roles ON roles.id=user_roles.role_id
      WHERE roles.name='ADMIN' AND users.is_active AND users.email IS NOT NULL AND trim(users.email)<>''`);
    const recipients = admins.rows.map(row => row.email.trim());
    if (!recipients.length) throw new Error('No active Global Admin email addresses were found.');

    const url = `${baseUrl.replace(/\/$/, '')}/international-school/students-view`;
    const names = pending.rows.map(row => `${row.first_name} ${row.last_name}`);
    const text = `International students are waiting to be added to KAMAR. Please upload an updated KAMAR list.\n\n${names.join('\n')}\n\nStudent Management: ${url}`;
    const result = await mail({
      to: recipients,
      subject: '[International] Students waiting for KAMAR',
      text,
      html: `<p>International students are waiting to be added to KAMAR. Please upload an updated KAMAR list.</p><ul>${names.map(name => `<li>${escapeHtml(name)}</li>`).join('')}</ul><p><a href="${escapeHtml(url)}">Open Student Management</a></p>`,
      logText: `${names.length} waiting student(s); names omitted from the email log.`,
      logHtml: ''
    });
    if (!result.ok) throw new Error(result.message || result.error || 'Email delivery failed.');
    await client.query(`UPDATE international_pending_students SET notification_sent_at=now()
      WHERE id=ANY($1::uuid[]) AND notification_sent_at IS NULL`, [pending.rows.map(row => row.id)]);
  } finally {
    if (locked) {
      try {
        await client.query("SELECT pg_advisory_unlock(hashtext('international-pending-notifications'))");
      } catch (error) {
        client.release(error);
        throw error;
      }
    }
    client.release();
  }
}

function startInternationalPendingNotifications() {
  if (process.env.INTERNATIONAL_POSTGRES_PROFILES_ENABLED !== 'true') return;
  let pool;
  const run = async () => {
    try {
      if (!pool) pool = createInternationalPool();
      await sendPendingNotifications({ pool });
    } catch (error) {
      console.error('[international] Waiting-list notification failed; it will be retried:', error.message);
    }
  };
  run();
  return cron.schedule('*/5 * * * *', run);
}

module.exports = { sendPendingNotifications, startInternationalPendingNotifications };
