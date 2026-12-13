const { query: coreQuery } = require('./db');
const { query: kamarQuery } = require('./legacy/kamar-uploader/db');
const { createInternationalPool, requireCutover } = require('./internationalDatabase');
const { schoolAccounts } = require('./internationalStudentIdentity');

function createInternationalStudentEligibility({ dbQuery = coreQuery, directoryQuery = kamarQuery, pool, env = process.env } = {}) {
  let database = pool;
  const normalise = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
  return async coreUserId => {
    if (!database) database = requireCutover(createInternationalPool(env));
    const profiles = await database.query(`SELECT kamar_id,school_email,kamar_status
      FROM international_students WHERE core_user_id=$1`, [coreUserId]);
    if (profiles.rows.length !== 1) return false;
    const profile = profiles.rows[0];
    const email = normalise(profile.school_email);
    const id = normalise(profile.kamar_id);
    if (profile.kamar_status !== 'Current' || !id || !/^[^\s@]+@westlandhigh\.school\.nz$/.test(email)) return false;
    const [accounts, identities, emails] = await Promise.all([
      schoolAccounts(dbQuery, email),
      directoryQuery(`SELECT id_number,email_school,status FROM student_details_upload
        WHERE lower(trim(id_number))=$1 AND status IN ('Current','Not Current') LIMIT 2`, [id]),
      directoryQuery(`SELECT id_number FROM student_details_upload
        WHERE status='Current' AND lower(trim(email_school))=$1 LIMIT 2`, [email])
    ]);
    return accounts.rows.length === 1 && accounts.rows[0].id === coreUserId &&
      accounts.rows[0].is_active === true && accounts.rows[0].has_student_role === true &&
      identities.rows.length === 1 && identities.rows[0].status === 'Current' &&
      normalise(identities.rows[0].email_school) === email &&
      emails.rows.length === 1 && normalise(emails.rows[0].id_number) === id;
  };
}

const approvedInternationalStudent = createInternationalStudentEligibility();
module.exports = { createInternationalStudentEligibility, approvedInternationalStudent };
