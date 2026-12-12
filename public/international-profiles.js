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
        details.textContent = student.school_email || 'School email not recorded';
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
          label.textContent = `${studentName(student)} - ${student.email_school || 'No school email'} - ${student.status}`;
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
  const selectedLegacy = new Set();
  let suggestionInputs = new Map();
  let searchInputs = new Map();
  let searchResults = [];
  let busy = false;

  function pruneSelections() {
    for (const uid of selectedLegacy) {
      if (!suggestionInputs.has(uid) && !searchInputs.has(uid)) selectedLegacy.delete(uid);
    }
  }

  function renderLegacyRecords(container, students, inputs) {
    container.replaceChildren();
    inputs.clear();
    for (const student of students) {
      const row = document.createElement('p');
      const label = document.createElement('label');
      const text = `${student.name || 'Name not recorded'} - ${student.email || 'Email not recorded'} - ${student.uid} - ${student.active === true ? 'Active' : student.active === false ? 'Inactive' : 'Status unknown'}`;
      if (student.link_status !== 'unlinked') {
        selectedLegacy.delete(student.uid);
        const other = (inputs === suggestionInputs ? searchInputs : suggestionInputs).get(student.uid);
        if (other) { other.checked = false; other.disabled = true; }
        label.textContent = `${text} - ${student.link_status === 'this-student' ? 'Already linked to this student' : 'Already linked to another student'}`;
      } else {
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = selectedLegacy.has(student.uid);
        checkbox.disabled = busy;
        checkbox.addEventListener('change', () => {
          if (checkbox.checked) selectedLegacy.add(student.uid);
          else selectedLegacy.delete(student.uid);
          const other = (inputs === suggestionInputs ? searchInputs : suggestionInputs).get(student.uid);
          if (other) other.checked = checkbox.checked;
        });
        inputs.set(student.uid, checkbox);
        label.append(checkbox, document.createTextNode(` ${text}`));
      }
      row.append(label);
      container.append(row);
    }
    pruneSelections();
  }

  async function loadSuggestions() {
    const results = document.getElementById('legacy-suggestions');
    if (!results.children.length) results.textContent = 'Loading possible historical records...';
    const data = await request(profileUrl + '/legacy-suggestions');
    renderLegacyRecords(results, data.students, suggestionInputs);
    const notice = document.getElementById('legacy-suggestions-notice');
    const available = data.students.filter(student => student.link_status === 'unlinked').length;
    notice.hidden = !available;
    notice.textContent = available ? `${available} possible historical record(s) ready to review.` : '';
    if (!data.students.length) {
      results.textContent = 'No matching historical records found. You can search below.';
    }
  }
  document.getElementById('link-legacy-records').addEventListener('click', async event => {
    if (!selectedLegacy.size) {
      status.textContent = 'Tick each historical record you have independently verified.';
      return;
    }
    const button = event.currentTarget;
    busy = true;
    button.disabled = true;
    for (const input of [...suggestionInputs.values(), ...searchInputs.values()]) input.disabled = true;
    let linked = 0;
    let failure = null;
    try {
      for (const uid of [...selectedLegacy]) {
        try {
          await request(profileUrl + '/legacy', { legacyUid: uid, confirmed: true, identityVerified: true });
          selectedLegacy.delete(uid);
          searchResults = searchResults.map(student => student.uid === uid
            ? { ...student, link_status: 'this-student' } : student);
          linked += 1;
        } catch (error) {
          failure = error;
          break;
        }
      }
      renderLegacyRecords(document.getElementById('legacy-results'), searchResults, searchInputs);
      try { await loadProfile(); }
      catch { throw new Error(`${linked} record(s) linked, but the profile could not refresh. Reload the page.`); }
      status.textContent = failure
        ? `${linked} record(s) linked. Linking stopped: ${failure.message} Review the remaining records before retrying.`
        : `${linked} historical record(s) linked.`;
    } catch (error) { showError(error); }
    finally {
      busy = false;
      button.disabled = false;
      for (const input of [...suggestionInputs.values(), ...searchInputs.values()]) input.disabled = false;
    }
  });
  function renderTimetable(timetable) {
    const container = document.getElementById('profile-timetable');
    container.replaceChildren();
    if (!timetable) {
      container.textContent = 'No current KAMAR timetable is available.';
      return;
    }
    const table = document.createElement('table');
    const periods = [['p1_1', 'P1'], ['p1_2', 'P1 (2)'], ['p2', 'P2'], ['i', 'Interval'],
      ['p3', 'P3'], ['p4', 'P4'], ['l', 'Lunch'], ['p5', 'P5']];
    const thead = document.createElement('thead');
    const head = document.createElement('tr');
    for (const label of ['Day', ...periods.map(([, title]) => title)]) {
      const th = document.createElement('th');
      th.scope = 'col';
      th.textContent = label;
      head.append(th);
    }
    thead.append(head);
    const tbody = document.createElement('tbody');
    for (const [day, title] of [['mon', 'Monday'], ['tue', 'Tuesday'], ['wed', 'Wednesday'], ['thu', 'Thursday'], ['fri', 'Friday']]) {
      const row = document.createElement('tr');
      const heading = document.createElement('th');
      heading.scope = 'row';
      heading.textContent = title;
      row.append(heading);
      for (const [period, title] of periods) {
        const cell = document.createElement('td');
        cell.dataset.period = title;
        cell.textContent = timetable[day + '_' + period] || '-';
        row.append(cell);
      }
      tbody.append(row);
    }
    table.append(thead, tbody);
    container.append(table);
  }
  async function loadProfile() {
    const [{ student }, { reports }] = await Promise.all([
      request(profileUrl), request(profileUrl + '/reports')
    ]);
    document.getElementById('profile-name').textContent = studentName(student);
    document.getElementById('profile-school-email').textContent = `School email: ${student.school_email || 'Not recorded'}`;
    document.getElementById('school-account-link').hidden = Boolean(student.core_user_id);
    document.getElementById('profile-legacy').textContent = student.legacy_uids.length
      ? `${student.legacy_uids.length} historical International record(s) linked.`
      : 'No historical International record linked.';
    document.getElementById('legacy-link-section').hidden = false;
    document.getElementById('legacy-suggestions-section').hidden = false;
    email.value = student.personal_email || '';
    renderTimetable(student.timetable);
    const reportList = document.getElementById('profile-reports');
    reportList.replaceChildren();
    for (const report of reports) {
      const item = document.createElement('details');
      const title = document.createElement('summary');
      const period = document.createElement('span');
      const badge = document.createElement('span');
      const content = document.createElement('pre');
      period.textContent = [report.month, report.year].filter(Boolean).join(' ') || 'Period not recorded';
      badge.className = `profile-report-badge ${report.submitted ? 'submitted' : 'draft'}`;
      badge.textContent = report.submitted ? 'Submitted' : 'Draft';
      title.append(period, badge);
      window.renderInternationalContentText(content,
        typeof report.report === 'string' && report.report ? report.report : 'Report content is unavailable.', { bold: true });
      item.append(title, content);
      reportList.append(item);
    }
    if (!reports.length) reportList.textContent = 'No reports recorded.';
    details.hidden = false;
    status.textContent = '';
    if (!student.core_user_id) {
      try {
        await request(profileUrl + '/school-account/auto', {});
        document.getElementById('school-account-link').hidden = true;
        status.textContent = 'School email matched to KAMAR. The student must sign in with their school account for access.';
      } catch (error) {
        status.textContent = `School account not automatically linked: ${error.message}`;
      }
    }
    await loadSuggestions();
  }
  document.getElementById('personal-email-form').addEventListener('submit', async event => {
    event.preventDefault();
    try {
      await request(profileUrl + '/personal-email', { personalEmail: email.value });
      try { await loadSuggestions(); }
      catch { throw new Error('Email saved, but suggestions could not refresh. Reload the page.'); }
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
    searchInputs.clear();
    searchResults = [];
    pruneSelections();
    try {
      const term = document.getElementById('legacy-search').value.trim();
      const data = await request(endpoint + '/legacy-search?q=' + encodeURIComponent(term) + '&profileId=' + encodeURIComponent(id));
      searchResults = data.students;
      renderLegacyRecords(results, searchResults, searchInputs);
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
