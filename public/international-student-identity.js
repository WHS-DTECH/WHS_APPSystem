'use strict';

(() => {
  const form = document.getElementById('student-identity-form');
  const email = document.getElementById('school-email');
  const uid = document.getElementById('student-uid');
  const submit = form.querySelector('button[type="submit"]');
  const status = document.getElementById('identity-status');
  const review = document.getElementById('identity-review');
  const school = document.getElementById('identity-school');
  const kamar = document.getElementById('identity-kamar');
  const international = document.getElementById('identity-international');
  const linksText = document.getElementById('identity-links');
  const actionsNote = document.getElementById('identity-actions-note');
  const actions = document.getElementById('identity-actions');
  const live = actions.dataset?.live === 'true';
  const verified = document.getElementById('identity-verified');
  const approve = document.getElementById('identity-approve');
  const revoke = document.getElementById('identity-revoke');
  let current = null;
  const shown = (value) => typeof value === 'string' && value ? value : '(not recorded)';
  const yesNo = (value) => value === true ? 'yes' : value === false ? 'no' : 'unknown';
  const optionalString = (value) => value === null || typeof value === 'string';

  function clearReview() {
    review.hidden = true;
    school.textContent = '';
    kamar.textContent = '';
    international.textContent = '';
    linksText.textContent = '';
    actions.hidden = true;
    verified.checked = false;
    approve.disabled = revoke.disabled = true;
    current = null;
  }
  function updateButtons() {
    if (!current) return;
    const { account, student, links, token, studentUid } = current;
    const canApprove = account && account.isActive && account.hasStudentRole && student &&
      student.role === 'student' && student.isActive === true &&
      !links.schoolLink?.active && !links.studentLink?.active &&
      (!live || current.kamarStudent.status === 'matched');
    const canRevoke = links.schoolLink?.active && links.studentLink?.active &&
      links.schoolLink.studentUid === studentUid &&
      links.studentLink?.coreUserId === links.coreUserId;
    approve.disabled = !token || !verified.checked || !canApprove;
    revoke.disabled = !token || !canRevoke;
  }
  verified.addEventListener('change', updateButtons);
  for (const input of [email, uid]) {
    input.addEventListener('input', () => { clearReview(); status.textContent = ''; });
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearReview();
    email.disabled = uid.disabled = submit.disabled = true;
    status.textContent = 'Loading records...';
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
      if (!response.ok) throw new Error('The records are temporarily unavailable. Please try again.');
      const result = await response.json();
      const account = result?.schoolAccount;
      const kamarStudent = result?.kamarStudent;
      const student = result?.student;
      const links = result?.links;
      if (!result || !Object.hasOwn(result, 'schoolAccount') || !Object.hasOwn(result, 'student') ||
          !kamarStudent || !['matched', 'not-found', 'ambiguous', 'incomplete'].includes(kamarStudent.status) ||
          (kamarStudent.status === 'matched' &&
            (typeof kamarStudent.studentId !== 'string' || !kamarStudent.studentId ||
             typeof kamarStudent.firstName !== 'string' || typeof kamarStudent.lastName !== 'string' ||
             typeof kamarStudent.email !== 'string')) ||
          !links || typeof links !== 'object' ||
          !(links.coreUserId === null || typeof links.coreUserId === 'string') ||
          (links.schoolLink !== null && (!links.schoolLink || typeof links.schoolLink.active !== 'boolean' ||
            typeof links.schoolLink.studentUid !== 'string')) ||
          (links.studentLink !== null && (!links.studentLink || typeof links.studentLink.active !== 'boolean' ||
            typeof links.studentLink.coreUserId !== 'string')) ||
          (account && links.coreUserId !== account.id) ||
          (account !== null && (typeof account !== 'object' || Array.isArray(account) ||
            typeof account.id !== 'string' || typeof account.email !== 'string' ||
            typeof account.displayName !== 'string' || typeof account.isActive !== 'boolean' ||
            typeof account.hasStudentRole !== 'boolean')) ||
          (student !== null && (typeof student !== 'object' || Array.isArray(student) ||
            student.uid !== uid.value.trim() || !optionalString(student.name) || !optionalString(student.email) ||
            !optionalString(student.role) || (student.isActive !== null && typeof student.isActive !== 'boolean')))) {
        throw new Error('The review response is invalid.');
      }
      school.textContent = account
        ? `Name: ${shown(account.displayName)}; email: ${shown(account.email)}; Core ID: ${shown(account.id)}; active: ${yesNo(account.isActive)}; recorded Student role: ${yesNo(account.hasStudentRole)}`
        : 'No school account found.';
      kamar.textContent = kamarStudent.status === 'matched'
        ? `Name: ${shown(`${kamarStudent.firstName} ${kamarStudent.lastName}`.trim())}; school email: ${shown(kamarStudent.email)}; student ID: ${kamarStudent.studentId}.`
        : {
          'not-found': 'No current KAMAR student matches this school email.',
          ambiguous: 'More than one current KAMAR student matches this email. Resolve the ambiguity.',
          incomplete: 'The current KAMAR record has no student ID. Review the record.'
        }[kamarStudent.status];
      international.textContent = student
        ? `Name: ${shown(student.name)}; email: ${shown(student.email)}; Firebase UID: ${shown(student.uid)}; role: ${shown(student.role)}; active: ${yesNo(student.isActive)}`
        : 'No historical International student record found.';
      linksText.textContent = `School account ID: ${shown(links.coreUserId)}; ` +
        `school link student UID: ${shown(links.schoolLink?.studentUid)} (active: ${yesNo(links.schoolLink?.active)}); ` +
        `student link school account ID: ${shown(links.studentLink?.coreUserId)} (active: ${yesNo(links.studentLink?.active)}).`;
      const token = typeof result.reviewToken === 'string' ? result.reviewToken : null;
      current = { account, kamarStudent, student, links, token, studentUid: uid.value.trim() };
      actions.hidden = !token;
      actionsNote.textContent = token
        ? 'Changes are audited and this review expires in 10 minutes. Conflicting links must be resolved separately.'
        : live ? 'No change is available: the feature is disabled or the records are not eligible.' : 'Read-only: link changes are unavailable.';
      review.hidden = false;
      status.textContent = 'Compare the records and verify identity independently.';
      updateButtons();
    } catch (error) {
      status.textContent = error.message || 'The records could not be reviewed.';
    } finally {
      email.disabled = uid.disabled = submit.disabled = false;
    }
  });

  async function change(action) {
    if (!current || (action === 'approve' && approve.disabled) || (action === 'revoke' && revoke.disabled)) return;
    const { token, links, studentUid } = current;
    if (!window.confirm(`${action === 'approve' ? 'Approve' : 'Revoke'} the ${live ? 'live' : 'test'} link between school account ${links.coreUserId} and International student ${studentUid}?`)) return;
    const identityVerified = verified.checked;
    clearReview();
    email.disabled = uid.disabled = submit.disabled = true;
    status.textContent = `Saving the ${live ? 'live' : 'test'} identity change...`;
    try {
      const response = await fetch('/international-school/student-identity-change', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reviewToken: token, action, confirmed: true, identityVerified })
      });
      if (response.status === 401) throw new Error('Your school session has ended. Sign in again.');
      if (response.status === 403) throw new Error('The review or your authority is no longer valid.');
      if (response.status === 409) throw new Error('The identity or link changed, or this action is not allowed.');
      if (!response.ok) throw new Error('The identity change is temporarily unavailable.');
      const result = await response.json();
      if (result?.link?.active !== (action === 'approve')) throw new Error('The identity response is invalid.');
      status.textContent = `${live ? 'Live' : 'Test'} identity link updated and audited. Review the records again to see the current state.`;
    } catch (error) {
      status.textContent = `${error.message || 'The test identity change failed.'} Review the records again before retrying.`;
    } finally {
      email.disabled = uid.disabled = submit.disabled = false;
    }
  }
  approve.addEventListener('click', () => change('approve'));
  revoke.addEventListener('click', () => change('revoke'));
})();
