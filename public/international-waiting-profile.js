'use strict';

(() => {
  const root = document.getElementById('waiting-profile');
  const id = new URLSearchParams(window.location.search).get('id') || '';
  const endpoint = '/international-school/profiles/pending/' + encodeURIComponent(id);
  const status = document.getElementById('waiting-parent-status');
  const list = document.getElementById('waiting-profile-parents');
  const form = document.getElementById('waiting-parent-form');

  async function request(url, body) {
    const response = await fetch(url, {
      credentials: 'same-origin', cache: 'no-store',
      ...(body === undefined ? {} : {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
      })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'The request could not be completed.');
    return result;
  }

  async function load() {
    const { student, parents } = await request(endpoint);
    document.getElementById('waiting-profile-name').textContent = [student.first_name, student.last_name].filter(Boolean).join(' ');
    const matched = Boolean(student.matched_student_id);
    document.getElementById('waiting-profile-state').textContent = matched
      ? 'A KAMAR student was matched. Independently verify the identity and parent relationship before granting student data access.'
      : 'This student cannot sign in until they have a KAMAR school account.';
    const link = document.getElementById('waiting-matched-link');
    link.hidden = !matched;
    if (matched) link.href = '/international-school/profile-view?id=' + encodeURIComponent(student.matched_student_id);
    if (form) form.hidden = matched;
    list.replaceChildren();
    for (const parent of parents) {
      const row = document.createElement('p');
      const name = document.createElement('span');
      name.textContent = parent.authorised_email;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = 'Remove registration';
      remove.className = 'international-switch-account';
      remove.addEventListener('click', async () => {
        if (!window.confirm('Remove this parent registration?')) return;
        try {
          await request(endpoint + '/parents/revoke', { parentUid: parent.parent_uid, confirmed: true });
          await load();
          status.textContent = 'Registration removed.';
        } catch (error) { status.textContent = error.message; }
      });
      row.append(name, document.createTextNode(' '), remove);
      if (matched && root.dataset.linkEnabled === 'true') {
        const approve = document.createElement('button');
        approve.type = 'button';
        approve.className = 'international-control';
        approve.textContent = 'Confirm student and link parent';
        approve.addEventListener('click', async () => {
          if (!window.confirm('Have you independently verified that this KAMAR student and parent belong together?')) return;
          try {
            await request(endpoint + '/parents/link', { parentUid: parent.parent_uid, confirmed: true, identityVerified: true });
            await load();
            status.textContent = 'Parent linked. Manage their access in the KAMAR student profile.';
          } catch (error) { status.textContent = error.message; }
        });
        row.append(document.createTextNode(' '), approve);
      }
      list.append(row);
    }
    if (!parents.length) list.textContent = 'No waiting-list parent registrations.';
    if (matched && root.dataset.linkEnabled !== 'true' && parents.length) {
      status.textContent = 'Parent registration is saved. Student data access can be reviewed after the International data cutover.';
    }
  }

  if (form) form.addEventListener('submit', async event => {
    event.preventDefault();
    const button = form.querySelector('button');
    button.disabled = true;
    try {
      await request(endpoint + '/parents', {
        email: document.getElementById('waiting-parent-email').value,
        relationshipVerified: document.getElementById('waiting-parent-verified').checked, confirmed: true
      });
      form.reset();
      try { await load(); }
      catch { throw new Error('Invitation sent, but the parent list could not refresh. Reload the page.'); }
      status.textContent = 'Invitation sent. Student information is not available until the access review is completed.';
    } catch (error) { status.textContent = error.message || 'The invitation could not be sent.'; }
    finally { button.disabled = false; }
  });
  load().catch(error => { status.textContent = error.message || 'The student profile could not be loaded.'; });
})();
