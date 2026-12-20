'use strict';

(() => {
  const form = document.getElementById('parent-preview-form');
  const student = document.getElementById('parent-preview-student');
  const parent = document.getElementById('parent-preview-parent');
  const openButton = form.querySelector('button');
  const status = document.getElementById('parent-preview-status');
  const select = document.getElementById('parent-preview-select');
  const account = document.getElementById('parent-account');
  const tiles = document.getElementById('parent-dashboard-tiles');
  const dashboardStatus = document.getElementById('parent-dashboard-status');
  const reportView = document.getElementById('parent-report-view');
  const reports = document.getElementById('parent-reports');
  const reportList = document.getElementById('parent-report-list');
  const content = document.getElementById('audience-content');
  const settings = document.getElementById('parent-settings');
  const output = document.createElement('p');
  output.setAttribute('role', 'status');
  dashboardStatus.append(output);
  let baseUrl;
  const viewer = content ? window.createInternationalContentViewer({
    baseUrl: '/international-parent-view/shared', sharedMapUrl: '/international-parent-view/shared-map',
    calendarUrl: () => baseUrl ? `${baseUrl}/calendar` : null
  }) : null;

  function option(value, label) {
    const item = document.createElement('option');
    item.value = value;
    item.textContent = label;
    return item;
  }
  async function loadStudents() {
    try {
      const response = await fetch('/international-parent-view/students', { credentials: 'same-origin', cache: 'no-store' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Students could not be loaded.');
      if (!Array.isArray(result.students) || !result.students.every(item =>
        item && typeof item.uid === 'string' && (item.name === null || typeof item.name === 'string') &&
        (item.email === null || typeof item.email === 'string'))) throw new Error('Invalid student list.');
      student.replaceChildren(option('', 'Select a student'));
      for (const item of result.students) {
        student.append(option(item.uid, `${item.name || 'Name not recorded'} (${item.email || item.uid})${item.isActive === false ? ' - inactive' : ''}`));
      }
      student.disabled = false;
      status.textContent = result.students.length ? '' : 'No students are available.';
    } catch (error) {
      status.textContent = error.message || 'Students could not be loaded.';
    }
  }
  let lookupVersion = 0;
  student.addEventListener('change', async () => {
    const version = ++lookupVersion;
    parent.disabled = true;
    openButton.disabled = true;
    parent.replaceChildren(option('', 'Select a student first'));
    if (!student.value) return;
    status.textContent = 'Loading verified linked parents...';
    try {
      const response = await fetch('/international-parent-view/parents', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentUid: student.value })
      });
      const result = await response.json();
      if (version !== lookupVersion) return;
      if (!response.ok) throw new Error(result.error || 'Linked parents could not be loaded.');
      if (!Array.isArray(result.parents) || !result.parents.every(item =>
        item && typeof item.uid === 'string' && typeof item.email === 'string')) throw new Error('Invalid parent list.');
      parent.replaceChildren(option('', 'Select a parent'));
      for (const item of result.parents) parent.append(option(item.uid, item.email));
      parent.disabled = !result.parents.length;
      if (result.parents.length === 1) parent.value = result.parents[0].uid;
      openButton.disabled = !parent.value;
      status.textContent = result.parents.length ? '' : 'No verified linked parents were found for this student.';
    } catch (error) {
      if (version === lookupVersion) status.textContent = error.message || 'Linked parents could not be loaded.';
    }
  });
  parent.addEventListener('change', () => { openButton.disabled = !parent.value; });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = form.querySelector('button');
    button.disabled = true;
    student.disabled = true;
    parent.disabled = true;
    status.textContent = 'Opening Parent View...';
    try {
      const response = await fetch('/international-parent-view/select', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentUid: student.value, parentUid: parent.value })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Parent View could not be opened.');
      if (!/^[0-9a-f]{64}$/.test(result.token) || typeof result.email !== 'string' || typeof result.verified !== 'boolean') {
        throw new Error('Parent View returned an invalid response.');
      }
      baseUrl = `/international-parent-view/data/${result.token}`;
      document.getElementById('parent-email-display').textContent = `Read-only Parent View: ${result.email}`;
      document.getElementById('parent-signout').textContent = 'Choose another parent';
      document.getElementById('parent-signout').hidden = false;
      document.getElementById('parent-verification').hidden = result.verified;
      document.getElementById('parent-send-verification').hidden = true;
      document.getElementById('parent-check-verification').hidden = true;
      document.getElementById('parent-load-reports').disabled = !result.verified;
      const studentButton = document.getElementById('parent-load-students');
      if (studentButton) studentButton.disabled = !result.verified;
      if (!result.verified) {
        output.textContent = 'This parent email is not verified; reports are unavailable.';
      }
      select.hidden = true;
      account.hidden = false;
      document.body.classList.add('international-parent-signed-in');
    } catch (error) {
      status.textContent = error.message || 'Parent View could not be opened.';
    } finally {
      student.disabled = false;
      parent.disabled = false;
      button.disabled = !parent.value;
    }
  });
  document.getElementById('parent-signout').addEventListener('click', () => location.reload());
  document.getElementById('parent-open-settings').addEventListener('click', () => {
    tiles.hidden = true;
    settings.hidden = false;
  });
  document.getElementById('parent-close-settings').addEventListener('click', () => {
    const language = document.getElementById('audience-content-language');
    if (language && viewer) {
      language.value = document.getElementById('languageSwitcher').value;
      viewer.reset();
    }
    settings.hidden = true;
    tiles.hidden = false;
  });
  for (const button of document.querySelectorAll('[data-parent-content]')) {
    button.addEventListener('click', () => {
      if (!viewer || button.disabled) return;
      const kind = document.getElementById('audience-content-kind');
      kind.value = button.dataset.parentContent;
      kind.dispatchEvent(new Event('change'));
      const headings = { information: 'Information', calendar: 'Event Calendar', activities: 'Activities', map: 'School Map' };
      document.getElementById('audience-content-heading').textContent = headings[kind.value];
      tiles.hidden = true;
      content.hidden = false;
      document.getElementById('audience-content-form').requestSubmit();
    });
  }
  document.getElementById('parent-content-back')?.addEventListener('click', () => {
    content.hidden = true;
    viewer.reset();
    tiles.hidden = false;
  });
  document.getElementById('parent-reports-back').addEventListener('click', () => {
    reportView.hidden = true;
    reports.hidden = true;
    reportList.replaceChildren();
    tiles.hidden = false;
  });
  document.getElementById('parent-load-reports').addEventListener('click', async () => {
    tiles.hidden = true;
    reportView.hidden = false;
    reports.hidden = true;
    reportList.replaceChildren();
    output.textContent = 'Loading reports...';
    try {
      const response = await fetch(`${baseUrl}/reports`, { credentials: 'same-origin', cache: 'no-store' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Reports could not be loaded.');
      if (!Array.isArray(result.reports)) throw new Error('Invalid reports response.');
      window.renderInternationalParentReports(reportList, result.reports);
      reports.hidden = false;
      output.textContent = result.reports.length ? 'Submitted reports loaded.' : 'No submitted reports are available.';
    } catch (error) {
      output.textContent = error.message || 'Reports could not be loaded.';
    }
  });
  const studentButton = document.getElementById('parent-load-students');
  if (studentButton) {
    const studentView = document.getElementById('parent-student-view');
    const studentList = document.getElementById('parent-students-list');
    document.getElementById('parent-students-back').addEventListener('click', () => {
      studentView.hidden = true;
      studentList.replaceChildren();
      tiles.hidden = false;
    });
    studentButton.addEventListener('click', async () => {
      output.textContent = 'Loading student details...';
      try {
        const response = await fetch(`${baseUrl}/students`, { credentials: 'same-origin', cache: 'no-store' });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Student details could not be loaded.');
        if (!Array.isArray(result.students)) throw new Error('Invalid student response.');
        window.renderInternationalParentStudents(studentList, result.students);
        tiles.hidden = true;
        studentView.hidden = false;
        output.textContent = 'Student details loaded.';
      } catch (error) {
        output.textContent = error.message || 'Student details could not be loaded.';
      }
    });
  }
  loadStudents();
})();
