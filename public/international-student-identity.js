'use strict';

(() => {
  const form = document.getElementById('student-identity-form');
  const email = document.getElementById('school-email');
  const uid = document.getElementById('student-uid');
  const submit = form.querySelector('button[type="submit"]');
  const status = document.getElementById('identity-status');
  const review = document.getElementById('identity-review');
  const school = document.getElementById('identity-school');
  const international = document.getElementById('identity-international');
  const shown = (value) => typeof value === 'string' && value ? value : '(not recorded)';
  const yesNo = (value) => value === true ? 'yes' : value === false ? 'no' : 'unknown';
  const optionalString = (value) => value === null || typeof value === 'string';

  function clearReview() {
    review.hidden = true;
    school.textContent = '';
    international.textContent = '';
  }
  for (const input of [email, uid]) {
    input.addEventListener('input', () => { clearReview(); status.textContent = ''; });
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearReview();
    email.disabled = uid.disabled = submit.disabled = true;
    status.textContent = 'Loading test records...';
    try {
      const response = await fetch('/international-school/student-identity-review', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ schoolEmail: email.value.trim(), studentUid: uid.value.trim() })
      });
      if (response.status === 401) throw new Error('Your school session has ended. Sign in again.');
      if (response.status === 403) throw new Error('Your school account cannot review International identities.');
      if (response.status === 409) throw new Error('More than one school account matches this email. Resolve the ambiguity before review.');
      if (response.status === 400) throw new Error('Enter an exact school email and valid original student ID.');
      if (!response.ok) throw new Error('The test records are temporarily unavailable. Please try again.');
      const result = await response.json();
      const account = result?.schoolAccount;
      const student = result?.student;
      if (!result || !Object.hasOwn(result, 'schoolAccount') || !Object.hasOwn(result, 'student') ||
          (account !== null && (typeof account !== 'object' || Array.isArray(account) ||
            typeof account.id !== 'string' || typeof account.email !== 'string' ||
            typeof account.displayName !== 'string' || typeof account.isActive !== 'boolean' ||
            typeof account.hasStudentRole !== 'boolean')) ||
          (student !== null && (typeof student !== 'object' || Array.isArray(student) ||
            student.uid !== uid.value.trim() || !optionalString(student.name) || !optionalString(student.email) ||
            !optionalString(student.role) || (student.isActive !== null && typeof student.isActive !== 'boolean')))) {
        throw new Error('The test review response is invalid.');
      }
      school.textContent = account
        ? `Name: ${shown(account.displayName)}; email: ${shown(account.email)}; Core ID: ${shown(account.id)}; active: ${yesNo(account.isActive)}; recorded Student role: ${yesNo(account.hasStudentRole)}`
        : 'No school account found.';
      international.textContent = student
        ? `Name: ${shown(student.name)}; email: ${shown(student.email)}; Firebase UID: ${shown(student.uid)}; role: ${shown(student.role)}; active: ${yesNo(student.isActive)}`
        : 'No historical International student record found.';
      review.hidden = false;
      status.textContent = 'Compare the records and verify identity independently.';
    } catch (error) {
      status.textContent = error.message || 'The test records could not be reviewed.';
    } finally {
      email.disabled = uid.disabled = submit.disabled = false;
    }
  });
})();
