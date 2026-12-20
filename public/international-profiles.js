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

  function attendanceMonth(value) {
    if (!value) return null;
    const match = /^(\d{4})-(\d{2})-\d{2}$/.exec(value);
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sept', 'Oct', 'Nov', 'Dec'];
    const month = match && months[Number(match[2]) - 1];
    if (!month) throw new Error('The student attendance dates are invalid.');
    return `${month} ${match[1]}`;
  }

  function attendancePeriod(student) {
    const arrival = attendanceMonth(student.arrival_date);
    const leaving = attendanceMonth(student.leaving_date);
    return arrival || leaving
      ? `${arrival || 'Arrival not set'} to ${leaving || 'Leaving not set'}` : 'Dates not set';
  }

  if (root.dataset.profile !== 'true') {
    const list = document.getElementById('profile-students-list');
    const filter = document.getElementById('profile-student-filter');
    const searchForm = document.getElementById('kamar-search-form');
    const searchResults = document.getElementById('kamar-results');
    const pendingForm = document.getElementById('pending-student-form');
    const pendingList = document.getElementById('pending-students-list');
    const pendingStatus = document.getElementById('pending-status');
    const pendingButton = pendingForm.querySelector('button[type="submit"]');
    const printButton = document.getElementById('print-students');
    function profileLink(id) {
      return '/international-school/profile-view?id=' + encodeURIComponent(id) +
        (root.dataset.returnTo === 'overview' ? '&returnTo=overview' : '');
    }
    let students = null;
    let pendingStudents = null;
    let pendingOperations = 0;
    function updatePrintButton() {
      printButton.disabled = !students || !pendingStudents || pendingOperations > 0;
    }
    function visibleStudents() {
      const term = filter.value.trim().toLowerCase();
      return students.filter(student =>
        [studentName(student), student.school_email, student.kamar_id]
          .some(value => String(value || '').toLowerCase().includes(term)));
    }
    function render() {
      if (!students) return;
      const visible = visibleStudents();
      const fragment = document.createDocumentFragment();
      for (const student of visible) {
        const article = document.createElement('article');
        const link = document.createElement('a');
        const heading = document.createElement('h2');
        const details = document.createElement('p');
        const dates = document.createElement('span');
        link.href = profileLink(student.id);
        heading.textContent = studentName(student) + (student.kamar_status === 'Test' ? ' (test student)' : '');
        details.textContent = student.school_email || 'School email not recorded';
        dates.className = 'profile-student-dates';
        dates.textContent = attendancePeriod(student);
        link.append(heading, details, dates);
        article.append(link);
        fragment.append(article);
      }
      list.replaceChildren(fragment);
      status.textContent = `${visible.length} student(s) shown.`;
    }
    async function load() {
      students = null;
      updatePrintButton();
      const data = await request(endpoint);
      if (!Array.isArray(data.students)) throw new Error('The student list response is invalid.');
      students = data.students;
      render();
      updatePrintButton();
    }
    async function loadPending(ambiguousIds = []) {
      pendingStudents = null;
      updatePrintButton();
      const data = await request(endpoint + '/pending');
      if (!Array.isArray(data.students)) throw new Error('The waiting student list response is invalid.');
      const fragment = document.createDocumentFragment();
      for (const student of data.students) {
        const article = document.createElement('article');
        const name = document.createElement('a');
        const info = document.createElement('div');
        const remove = document.createElement('button');
        name.textContent = studentName(student);
        name.href = '/international-school/pending-profile-view?id=' + encodeURIComponent(student.id);
        info.append(name);
        if (ambiguousIds.includes(student.id)) {
          const warning = document.createElement('p');
          warning.textContent = 'KAMAR match needs review';
          warning.className = 'pending-warning';
          info.append(warning);
        }
        remove.type = 'button';
        remove.textContent = 'Remove';
        remove.setAttribute('aria-label', `Remove ${studentName(student)} from waiting list`);
        remove.addEventListener('click', async () => {
          if (!window.confirm(`Remove ${studentName(student)} from the waiting list?`)) return;
          remove.disabled = true;
          pendingOperations++;
          updatePrintButton();
          try {
            await request(endpoint + '/pending/' + encodeURIComponent(student.id) + '/remove', { confirmed: true });
            try { await loadPending(); }
            catch { throw new Error('Student removed, but the waiting list could not refresh. Reload the page.'); }
            await syncPending();
          } catch (error) {
            remove.disabled = false;
            pendingStatus.textContent = error.message || 'The waiting student could not be removed.';
          } finally {
            pendingOperations--;
            updatePrintButton();
          }
        });
        article.append(info, remove);
        fragment.append(article);
      }
      pendingList.replaceChildren(fragment);
      pendingStudents = data.students;
      updatePrintButton();
      return data.students.length;
    }
    async function syncPending() {
      pendingOperations++;
      updatePrintButton();
      pendingButton.disabled = true;
      pendingStatus.textContent = 'Checking KAMAR for waiting students...';
      try {
        const result = await request(endpoint + '/pending/sync', {});
        const [count] = await Promise.all([loadPending(result.ambiguousIds), load()]);
        pendingStatus.textContent = `${count} student(s) waiting.` +
          (result.matched ? ` ${result.matched} moved to KAMAR students.` : '') +
          (result.ambiguous ? ` ${result.ambiguous} could not be matched uniquely; review their names.` : '');
      } catch (error) {
        pendingStatus.textContent = `KAMAR check failed: ${error.message || 'Please try again.'}`;
      } finally {
        pendingButton.disabled = false;
        pendingOperations--;
        updatePrintButton();
      }
    }
    pendingForm.addEventListener('submit', async event => {
      event.preventDefault();
      pendingButton.disabled = true;
      pendingOperations++;
      updatePrintButton();
      try {
        await request(endpoint + '/pending', {
          firstName: document.getElementById('pending-first-name').value,
          lastName: document.getElementById('pending-last-name').value
        });
        pendingForm.reset();
        try { await loadPending(); }
        catch { throw new Error('Student added, but the waiting list could not refresh. Reload the page.'); }
        await syncPending();
      } catch (error) {
        pendingStatus.textContent = error.message || 'The waiting student could not be added.';
      } finally {
        pendingButton.disabled = false;
        pendingOperations--;
        updatePrintButton();
      }
    });
    printButton.addEventListener('click', () => {
      if (!students || !pendingStudents || pendingOperations > 0) return;
      const output = document.createElement('section');
      output.id = 'international-student-list-print';
      const make = (tag, text) => {
        const node = document.createElement(tag);
        node.textContent = text;
        return node;
      };
      const addTable = (heading, rows, withEmail) => {
        output.append(make('h2', heading));
        if (!rows.length) {
          output.append(make('p', 'None.'));
          return;
        }
        const table = document.createElement('table');
        const head = document.createElement('thead');
        const headRow = document.createElement('tr');
        headRow.append(make('th', 'Name'));
        if (withEmail) headRow.append(make('th', 'School email'), make('th', 'Arrival to leaving'));
        head.append(headRow);
        const body = document.createElement('tbody');
        for (const student of rows) {
          const row = document.createElement('tr');
          const name = studentName(student) + (student.kamar_status === 'Test' ? ' (test student)' : '');
          row.append(make('td', name));
          if (withEmail) row.append(make('td', student.school_email || 'School email not recorded'),
            make('td', attendancePeriod(student)));
          body.append(row);
        }
        table.append(head, body);
        output.append(table);
      };
      const originalTitle = document.title;
      const cleanup = () => {
        document.body.classList.remove('printing-international-students');
        document.title = originalTitle;
        output.remove();
      };
      try {
        output.append(make('h1', 'International student list'));
        addTable('KAMAR students', visibleStudents(), true);
        addTable('Not yet in KAMAR', pendingStudents, false);
        document.body.append(output);
        document.body.classList.add('printing-international-students');
        document.title = 'International student list';
        window.addEventListener('afterprint', cleanup, { once: true });
        window.print();
      } catch (error) {
        window.removeEventListener('afterprint', cleanup);
        cleanup();
        status.textContent = 'The student list could not be prepared for printing. Please try again.';
      }
    });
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
              window.location.href = profileLink(added.id);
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
    loadPending().then(syncPending).catch(error => {
      pendingStatus.textContent = error.message || 'Waiting students could not be loaded.';
    });
    return;
  }

  const id = new URLSearchParams(window.location.search).get('id') || '';
  const profileUrl = endpoint + '/' + encodeURIComponent(id);
  const details = document.getElementById('profile-details');
  const email = document.getElementById('personal-email');
  const parentForm = document.getElementById('profile-parent-form');
  const selectedLegacy = new Set();
  let suggestionInputs = new Map();
  let searchInputs = new Map();
  let searchResults = [];
  let busy = false;
  let savedArrivalDate = null;
  let savedLeavingDate = null;

  async function loadParents() {
    if (!parentForm) return;
    const data = await request(profileUrl + '/parents');
    const list = document.getElementById('profile-parents');
    list.replaceChildren();
    for (const parent of data.parents) {
      const row = document.createElement('p');
      const name = document.createElement('span');
      name.textContent = `${parent.email || 'Account unavailable'} - ${parent.disabled ? 'Unavailable' : parent.verified ? 'Verified' : 'Awaiting email verification'}`;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'international-control';
      remove.textContent = 'Remove access';
      remove.addEventListener('click', async () => {
        if (!window.confirm(`Remove parent access for ${parent.email || 'this account'}?`)) return;
        remove.disabled = true;
        try {
          await request(profileUrl + '/parents/revoke', { parentUid: parent.uid, confirmed: true });
          await loadParents();
        } catch (error) {
          remove.disabled = false;
          document.getElementById('profile-parent-status').textContent = error.message || 'Parent access could not be removed.';
        }
      });
      row.append(name, document.createTextNode(' '), remove);
      list.append(row);
    }
    if (!data.parents.length) list.textContent = 'No parents linked yet.';
  }
  if (parentForm) parentForm.addEventListener('submit', async event => {
    event.preventDefault();
    const button = parentForm.querySelector('button[type="submit"]');
    const parentStatus = document.getElementById('profile-parent-status');
    button.disabled = true;
    try {
      await request(profileUrl + '/parents', {
        email: document.getElementById('profile-parent-email').value,
        relationshipVerified: document.getElementById('profile-parent-verified').checked,
        confirmed: true
      });
      parentForm.reset();
      try { await loadParents(); }
      catch { throw new Error('Invitation sent, but the parent list could not refresh. Reload the page.'); }
      parentStatus.textContent = 'Invitation sent. The parent must verify their email before accessing the portal.';
    } catch (error) {
      parentStatus.textContent = error.message || 'The invitation could not be sent.';
    } finally {
      button.disabled = false;
    }
  });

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
    document.getElementById('profile-name').textContent = studentName(student) +
      (student.kamar_status === 'Test' ? ' (test student)' : '');
    document.getElementById('profile-kamar-refresh').hidden = student.kamar_status === 'Test';
    document.getElementById('profile-school-email').textContent = `School email: ${student.school_email || 'Not recorded'}`;
    const waitingRecord = document.getElementById('profile-waiting-record');
    const waitingLink = document.getElementById('profile-waiting-link');
    waitingRecord.hidden = !student.pending_id;
    if (student.pending_id) waitingLink.href = '/international-school/pending-profile-view?id=' + encodeURIComponent(student.pending_id);
    document.getElementById('school-account-link').hidden = Boolean(student.core_user_id);
    document.getElementById('profile-legacy').textContent = student.legacy_uids.length
      ? `${student.legacy_uids.length} historical International record(s) linked.`
      : 'No historical International record linked.';
    document.getElementById('legacy-link-section').hidden = false;
    document.getElementById('legacy-suggestions-section').hidden = false;
    email.value = student.personal_email || '';
    savedArrivalDate = student.arrival_date || null;
    savedLeavingDate = student.leaving_date || null;
    document.getElementById('arrival-date').value = savedArrivalDate || '';
    document.getElementById('leaving-date').value = savedLeavingDate || '';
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
      if (Array.isArray(report.versions)) {
        for (const version of report.versions) {
          const history = document.createElement('details');
          const label = document.createElement('summary');
          const text = document.createElement('pre');
          label.textContent = `Version ${version.revision} - ${version.savedAt || 'date unavailable'}`;
          window.renderInternationalContentText(text, version.report, { bold: true });
          history.append(label, text);
          item.append(history);
        }
      }
      reportList.append(item);
    }
    if (!reports.length) reportList.textContent = 'No reports recorded.';
    details.hidden = false;
    if (parentForm) {
      try { await loadParents(); }
      catch (error) {
        document.getElementById('profile-parent-status').textContent = error.message || 'Parent links could not be loaded.';
      }
    }
    status.textContent = '';
    if (!student.core_user_id) {
      try {
        await request(profileUrl + '/school-account/auto', {});
        document.getElementById('school-account-link').hidden = true;
      } catch (error) {
        status.textContent = `School account not automatically linked: ${error.message}`;
      }
    }
    await loadSuggestions();
  }
  document.getElementById('attendance-dates-form').addEventListener('submit', async event => {
    event.preventDefault();
    const button = event.currentTarget.querySelector('button[type="submit"]');
    const dateStatus = document.getElementById('attendance-dates-status');
    const arrivalDate = document.getElementById('arrival-date').value || null;
    const leavingDate = document.getElementById('leaving-date').value || null;
    button.disabled = true;
    dateStatus.textContent = 'Saving dates...';
    try {
      await request(profileUrl + '/attendance-dates', {
        arrivalDate, leavingDate, previousArrivalDate: savedArrivalDate, previousLeavingDate: savedLeavingDate
      });
      savedArrivalDate = arrivalDate;
      savedLeavingDate = leavingDate;
      dateStatus.textContent = arrivalDate && leavingDate
        ? 'Dates saved. The tracker includes both arrival and leaving months.'
        : 'Dates saved. The tracker will use its current behaviour until both dates are entered.';
    } catch (error) {
      dateStatus.textContent = error.message || 'The dates could not be saved.';
    } finally {
      button.disabled = false;
    }
  });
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
