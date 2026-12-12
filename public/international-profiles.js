'use strict';

(() => {
  const root = document.getElementById('international-profiles');
  const status = document.getElementById('profiles-status');
  const endpoint = '/international-school/profiles';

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

  function showError(error) {
    status.textContent = error.message || 'The request could not be completed.';
  }

  function studentName(student) {
    return [student.first_name, student.last_name].filter(Boolean).join(' ') || 'Name not recorded';
  }

  if (root.dataset.profile !== 'true') {
    const list = document.getElementById('students-list');
    const filter = document.getElementById('student-filter');
    const searchForm = document.getElementById('kamar-search-form');
    const searchResults = document.getElementById('kamar-results');
    let students = [];
    function render() {
      const term = filter.value.trim().toLowerCase();
      const visible = students.filter(student =>
        [studentName(student), student.school_email, student.kamar_id]
          .some(value => String(value || '').toLowerCase().includes(term)));
      const fragment = document.createDocumentFragment();
      for (const student of visible) {
        const article = document.createElement('article');
        const link = document.createElement('a');
        const heading = document.createElement('h2');
        const details = document.createElement('p');
        link.href = '/international-school/profile-view?id=' + encodeURIComponent(student.id);
        heading.textContent = studentName(student);
        details.textContent = `${student.school_email || 'School email not recorded'} - KAMAR ID: ${student.kamar_id}`;
        link.append(heading, details);
        article.append(link);
        fragment.append(article);
      }
      list.replaceChildren(fragment);
      status.textContent = `${visible.length} student(s) shown.`;
    }
    async function load() {
      const data = await request(endpoint);
      students = data.students;
      render();
    }
    filter.addEventListener('input', render);
    searchForm.addEventListener('submit', async event => {
      event.preventDefault();
      searchResults.replaceChildren();
      status.textContent = 'Searching KAMAR...';
      try {
        const term = document.getElementById('kamar-search').value.trim();
        const data = await request(endpoint + '/kamar-search?q=' + encodeURIComponent(term));
        for (const student of data.students) {
          const row = document.createElement('div');
          const label = document.createElement('span');
          const add = document.createElement('button');
          label.textContent = `${studentName(student)} - ${student.email_school || 'No school email'} - ${student.id_number} - ${student.status}`;
          add.type = 'button';
          add.textContent = 'Add student';
          add.className = 'international-control';
          add.addEventListener('click', async () => {
            add.disabled = true;
            try {
              const added = await request(endpoint, { kamarId: String(student.id_number) });
              window.location.href = '/international-school/profile-view?id=' + encodeURIComponent(added.id);
            } catch (error) {
              add.disabled = false;
              showError(error);
            }
          });
          row.append(label, document.createTextNode(' '), add);
          searchResults.append(row);
        }
        status.textContent = data.students.length ? `${data.students.length} KAMAR result(s).` : 'No matching KAMAR students.';
      } catch (error) {
        showError(error);
      }
    });
    load().catch(showError);
    return;
  }

  const id = new URLSearchParams(window.location.search).get('id') || '';
  const profileUrl = endpoint + '/' + encodeURIComponent(id);
  const details = document.getElementById('profile-details');
  const email = document.getElementById('personal-email');
  async function linkHistoricalRecord(uid) {
    const result = await request(profileUrl + '/legacy', {
      legacyUid: uid, confirmed: true, identityVerified: true
    });
    try { await loadProfile(); }
    catch { throw new Error('Record linked, but the profile could not refresh. Reload the page.'); }
    status.textContent = `Historical record linked: ${result.reports} report(s), ${result.parents} parent link(s).`;
  }
  async function loadSuggestions() {
    const results = document.getElementById('legacy-suggestions');
    results.textContent = 'Loading possible historical records...';
    const data = await request(profileUrl + '/legacy-suggestions');
    results.replaceChildren();
    if (!data.students.length) {
      results.textContent = 'No matching historical records found. You can search below.';
      return;
    }
    for (const student of data.students) {
      const row = document.createElement('p');
      const label = document.createElement('label');
      const text = `${student.name || 'Name not recorded'} - ${student.email || 'Email not recorded'} - ${student.uid} - ${student.active === true ? 'Active' : student.active === false ? 'Inactive' : 'Status unknown'}`;
      if (student.link_status !== 'unlinked') {
        label.textContent = `${text} - ${student.link_status === 'this-student' ? 'Already linked to this student' : 'Already linked to another student'}`;
        row.append(label);
      } else {
        const verified = document.createElement('input');
        const button = document.createElement('button');
        verified.type = 'checkbox';
        label.append(verified, document.createTextNode(` I verified this record belongs to this student: ${text}`));
        button.type = 'button';
        button.className = 'international-control';
        button.textContent = 'Link record';
        button.addEventListener('click', async () => {
          if (!verified.checked) {
            status.textContent = 'Verify this historical identity before linking it.';
            return;
          }
          button.disabled = true;
          try { await linkHistoricalRecord(student.uid); }
          catch (error) { button.disabled = false; showError(error); }
        });
        row.append(label, document.createTextNode(' '), button);
      }
      results.append(row);
    }
  }
  function renderTimetable(timetable) {
    const container = document.getElementById('profile-timetable');
    container.replaceChildren();
    if (!timetable) {
      container.textContent = 'No current KAMAR timetable is available.';
      return;
    }
    const table = document.createElement('table');
    const head = document.createElement('tr');
    for (const label of ['Day', 'P1', 'P1 (2)', 'P2', 'Interval', 'P3', 'P4', 'Lunch', 'P5']) {
      const th = document.createElement('th');
      th.scope = 'col';
      th.textContent = label;
      head.append(th);
    }
    table.append(head);
    for (const [day, title] of [['mon', 'Monday'], ['tue', 'Tuesday'], ['wed', 'Wednesday'], ['thu', 'Thursday'], ['fri', 'Friday']]) {
      const row = document.createElement('tr');
      const heading = document.createElement('th');
      heading.scope = 'row';
      heading.textContent = title;
      row.append(heading);
      for (const period of ['p1_1', 'p1_2', 'p2', 'i', 'p3', 'p4', 'l', 'p5']) {
        const cell = document.createElement('td');
        cell.textContent = timetable[day + '_' + period] || '-';
        row.append(cell);
      }
      table.append(row);
    }
    container.append(table);
  }
  async function loadProfile() {
    const [{ student }, { reports }] = await Promise.all([
      request(profileUrl), request(profileUrl + '/reports')
    ]);
    document.getElementById('profile-name').textContent = studentName(student);
    document.getElementById('profile-school-email').textContent = `School email: ${student.school_email || 'Not recorded'}`;
    document.getElementById('profile-kamar-id').textContent = `KAMAR ID: ${student.kamar_id} - ${student.kamar_status}`;
    document.getElementById('profile-international-id').textContent = `International ID: ${student.id}`;
    document.getElementById('profile-refreshed').textContent = `KAMAR refreshed: ${new Date(student.kamar_refreshed_at).toLocaleString()}`;
    document.getElementById('profile-school-account').textContent = student.core_user_id
      ? 'School account linked.' : 'School account not linked.';
    document.getElementById('school-account-link').hidden = Boolean(student.core_user_id);
    document.getElementById('profile-legacy').textContent = student.legacy_uids.length
      ? `${student.legacy_uids.length} historical International record(s) linked.`
      : 'No historical International record linked.';
    document.getElementById('legacy-link-section').hidden = false;
    document.getElementById('legacy-suggestions-section').hidden = !student.core_user_id;
    email.value = student.personal_email || '';
    renderTimetable(student.timetable);
    const reportList = document.getElementById('profile-reports');
    reportList.replaceChildren();
    for (const report of reports) {
      const item = document.createElement('details');
      const title = document.createElement('summary');
      const content = document.createElement('pre');
      title.textContent = `${[report.month, report.year].filter(Boolean).join(' ') || 'Period not recorded'} - ${report.submitted ? 'Submitted' : 'Draft'}`;
      content.textContent = report.report || 'Report content is unavailable.';
      item.append(title, content);
      reportList.append(item);
    }
    if (!reports.length) reportList.textContent = 'No reports recorded.';
    details.hidden = false;
    status.textContent = '';
    if (student.core_user_id) await loadSuggestions();
  }
  document.getElementById('personal-email-form').addEventListener('submit', async event => {
    event.preventDefault();
    try {
      await request(profileUrl + '/personal-email', { personalEmail: email.value });
      if (!document.getElementById('legacy-suggestions-section').hidden) {
        try { await loadSuggestions(); }
        catch { throw new Error('Email saved, but suggestions could not refresh. Reload the page.'); }
      }
      status.textContent = 'Personal email saved.';
    } catch (error) { showError(error); }
  });
  document.getElementById('link-school-account').addEventListener('click', async event => {
    if (!document.getElementById('school-account-verified').checked) {
      status.textContent = 'Verify the school account before linking it.';
      return;
    }
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await request(profileUrl + '/school-account', { confirmed: true, identityVerified: true });
      try { await loadProfile(); }
      catch { throw new Error('School account linked, but the profile could not refresh. Reload the page.'); }
      status.textContent = 'School account linked.';
    } catch (error) { showError(error); }
    finally { button.disabled = false; }
  });
  document.getElementById('legacy-search-form').addEventListener('submit', async event => {
    event.preventDefault();
    const results = document.getElementById('legacy-results');
    results.replaceChildren();
    document.getElementById('legacy-verified').checked = false;
    try {
      const term = document.getElementById('legacy-search').value.trim();
      const data = await request(endpoint + '/legacy-search?q=' + encodeURIComponent(term));
      for (const student of data.students) {
        const row = document.createElement('p');
        const label = document.createElement('span');
        const button = document.createElement('button');
        label.textContent = `${student.name || 'Name not recorded'} - ${student.email || 'Email not recorded'} - ${student.uid} - ${student.active === true ? 'Active' : student.active === false ? 'Inactive' : 'Status unknown'}`;
        button.type = 'button';
        button.className = 'international-control';
        button.textContent = 'Link record';
        button.addEventListener('click', async () => {
          if (!document.getElementById('legacy-verified').checked) {
            status.textContent = 'Verify the historical identity before linking it.';
            return;
          }
          if (!window.confirm('Link this historical record and its reports and active parent links to this student?')) return;
          button.disabled = true;
          try {
            await linkHistoricalRecord(student.uid);
            document.getElementById('legacy-verified').checked = false;
            results.replaceChildren();
          } catch (error) {
            button.disabled = false;
            showError(error);
          }
        });
        row.append(label, document.createTextNode(' '), button);
        results.append(row);
      }
      if (!data.students.length) status.textContent = 'No matching historical students.';
    } catch (error) { showError(error); }
  });
  document.getElementById('refresh-kamar').addEventListener('click', async event => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await request(profileUrl + '/refresh', {});
      await loadProfile();
      status.textContent = 'KAMAR details refreshed.';
    } catch (error) { showError(error); }
    finally { button.disabled = false; }
  });
  loadProfile().catch(showError);
})();
