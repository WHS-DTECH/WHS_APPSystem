function schoolAccounts(dbQuery, email) {
  return dbQuery(`SELECT u.id, u.email, u.display_name, u.is_active,
    EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.role_id
      WHERE ur.user_id=u.id AND r.name='Student') AS has_student_role
    FROM users u WHERE LOWER(TRIM(u.email))=LOWER($1) LIMIT 2`, [email]);
}

function schoolAccountFields(account) {
  return account ? {
    id: account.id, email: account.email, displayName: account.display_name,
    isActive: account.is_active === true, hasStudentRole: account.has_student_role === true
  } : null;
}

async function readStudentIdentityReview({ email, studentUid, dbQuery, directoryQuery, firebase }) {
  const [accounts, student, kamar] = await Promise.all([
    schoolAccounts(dbQuery, email),
    firebase.studentRecord(studentUid),
    directoryQuery(`SELECT id_number,first_name,last_name,email_school FROM student_details_upload
      WHERE status='Current' AND LOWER(TRIM(email_school))=LOWER($1) LIMIT 2`, [email])
  ]);
  if (accounts.rows.length > 1) {
    throw Object.assign(new Error('Ambiguous school account.'), { code: 'ambiguous-school-account' });
  }
  const schoolAccount = schoolAccountFields(accounts.rows[0]);
  const kamarRow = kamar.rows[0];
  let kamarStudent = { status: 'not-found' };
  if (kamar.rows.length > 1) {
    kamarStudent = { status: 'ambiguous' };
  } else if (kamarRow) {
    const studentId = String(kamarRow.id_number || '').trim();
    kamarStudent = studentId ? {
      status: 'matched', studentId,
      firstName: String(kamarRow.first_name || '').trim(),
      lastName: String(kamarRow.last_name || '').trim(),
      email: String(kamarRow.email_school || '').trim()
    } : { status: 'incomplete' };
  }
  const links = await firebase.studentIdentityLinks(schoolAccount?.id || null, studentUid);
  return { schoolAccount, kamarStudent, student, links };
}

module.exports = { schoolAccounts, schoolAccountFields, readStudentIdentityReview };
