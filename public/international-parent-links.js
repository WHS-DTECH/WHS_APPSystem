'use strict';

(() => {
  const form = document.getElementById('link-review-form');
  const live = form.dataset.live === 'true';
  const postgres = form.dataset.postgres === 'true';
  const parentInput = document.getElementById('parent-uid');
  const studentInput = document.getElementById('student-uid');
  const status = document.getElementById('link-status');
  const reviewPanel = document.getElementById('link-review');
  const actions = document.getElementById('link-actions');
  const verified = document.getElementById('relationship-verified');
  const approve = document.getElementById('approve-link');
  const revoke = document.getElementById('revoke-link');
  const submit = form.querySelector('button[type="submit"]');
  let review = null;
  let generation = 0;

  const text = (id, value) => { document.getElementById(id).textContent = value; };
  const shown = (value) => typeof value === 'string' && value ? value : '(not recorded)';
  const yesNo = (value) => value === true ? 'yes' : value === false ? 'no' : 'unknown';
  const setBusy = (busy) => { parentInput.disabled = busy; studentInput.disabled = busy; submit.disabled = busy; };

  function clearReview() {
    generation += 1;
    review = null;
    reviewPanel.hidden = true;
    actions.hidden = true;
    verified.checked = false;
    approve.disabled = true;
    revoke.disabled = true;
  }

  function updateButtons() {
    if (!review) return;
    const { data, parentUid, studentUid } = review;
    const parent = data.parent;
    const student = data.student;
    const link = data.currentLink;
    const email = typeof parent?.email === 'string' ? parent.email.trim().toLowerCase() : '';
    const selected = link?.studentIds.includes(studentUid) === true;
    const otherInactive = link && !link.active && link.studentIds.some((id) => id !== studentUid);
    const parentRecordAllowed = !data.parentRecord || data.parentRecord.role === 'parent';
    const canApprove = parent && parent.emailVerified && !parent.disabled && email &&
      !email.endsWith('@westlandhigh.school.nz') && parentUid !== studentUid &&
      parentRecordAllowed && student && student.role === 'student' && student.isActive === true &&
      !(link?.active && selected) && !otherInactive;
    approve.disabled = !review.token || !verified.checked || !canApprove;
    revoke.disabled = !review.token || !selected;
    if (review.token) {
      let note = 'Changes affect only the selected student and are audited. This review expires in 10 minutes.';
      if (!canApprove) note += ' Approval is unavailable for these account or link details.';
      if (otherInactive) note += ' Remove other inactive student links individually before approving.';
      if (!selected) note += ' There is no selected-student link to revoke.';
      text('link-actions-note', note);
    }
  }

  async function post(url, body) {
    const response = await fetch(url, {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'The request could not be completed.');
    return result;
  }

  for (const input of [parentInput, studentInput]) {
    input.addEventListener('input', () => { clearReview(); status.textContent = ''; });
  }
  verified.addEventListener('change', updateButtons);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearReview();
    const currentGeneration = generation;
    const parentUid = parentInput.value.trim();
    const studentUid = studentInput.value.trim();
    setBusy(true);
    status.textContent = `Loading ${live ? '' : 'test '}account details...`;
    try {
      const data = await post('/international-school/parent-link-review', { parentUid, studentUid });
      if (currentGeneration !== generation) return;
      review = { data, parentUid, studentUid, token: data.reviewToken };
      text('review-parent-uid', parentUid);
      text('review-student-uid', studentUid);
      text('review-parent', data.parent
        ? `Email: ${shown(data.parent.email)}; verified: ${yesNo(data.parent.emailVerified)}; disabled: ${yesNo(data.parent.disabled)}`
        : 'No Firebase account found.');
      text('review-parent-record', data.parentRecord
        ? `Role: ${shown(data.parentRecord.role)} (historical, not proof of identity)`
        : 'No historical user record.');
      text('review-student', data.student
        ? `Name: ${shown(data.student.name)}; email: ${shown(data.student.email)}; role: ${shown(data.student.role)}; active: ${yesNo(data.student.isActive)}`
        : postgres ? 'No International student profile found.' : 'No historical student record found.');
      text('review-link', data.currentLink
        ? `${data.currentLink.active ? 'Active' : 'Inactive'}; student UIDs: ${data.currentLink.studentIds.join(', ') || '(none)'}`
        : 'No existing link.');
      text('link-actions-note', data.reviewToken
        ? 'Changes affect only the selected student and are audited. This review expires in 10 minutes.'
        : `Read-only: ${live ? '' : 'test '}link changes are disabled.`);
      actions.hidden = !data.reviewToken;
      reviewPanel.hidden = false;
      status.textContent = 'Review the account details and verify the relationship independently.';
      updateButtons();
    } catch (error) {
      if (currentGeneration === generation) status.textContent = error.message || 'The review could not be loaded.';
    } finally {
      setBusy(false);
    }
  });

  async function change(action) {
    if (!review || (action === 'approve' && (!verified.checked || approve.disabled)) ||
        (action === 'revoke' && revoke.disabled)) return;
    const { parentUid, studentUid, token } = review;
    const message = action === 'approve'
      ? `Approve parent ${parentUid} to view submitted reports for student ${studentUid}?`
      : `Revoke parent ${parentUid}'s link to student ${studentUid}?`;
    if (!window.confirm(message)) return;
    const relationshipVerified = verified.checked;
    clearReview();
    setBusy(true);
    status.textContent = `Saving the ${live ? '' : 'test '}link change...`;
    try {
      await post('/international-school/parent-link-change', {
        reviewToken: token, action, confirmed: true, relationshipVerified
      });
      status.textContent = `${live ? 'Link' : 'Test link'} updated and audited. Review the accounts again to see the current state.`;
    } catch (error) {
      status.textContent = `${error.message || 'The change could not be completed.'} Review the accounts again before retrying.`;
    } finally {
      setBusy(false);
    }
  }
  approve.addEventListener('click', () => change('approve'));
  revoke.addEventListener('click', () => change('revoke'));
})();
