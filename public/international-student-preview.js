'use strict';

(() => {
  const form = document.getElementById('student-preview-form');
  const student = document.getElementById('student-preview-student');
  const button = form.querySelector('button');
  const status = document.getElementById('student-preview-status');
  const details = document.getElementById('student-preview-details');
  const reports = document.getElementById('student-preview-reports');

  function option(value, text) {
    const item = document.createElement('option');
    item.value = value;
    item.textContent = text;
    return item;
  }
  async function loadStudents() {
    try {
      const response = await fetch('/international-student-view/students', { credentials: 'same-origin', cache: 'no-store' });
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
  student.addEventListener('change', () => {
    details.hidden = true;
    reports.replaceChildren();
    button.disabled = !student.value;
    status.textContent = '';
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    student.disabled = true;
    button.disabled = true;
    details.hidden = true;
    reports.replaceChildren();
    status.textContent = 'Loading student record...';
    try {
      const selected = await fetch('/international-student-view/select', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentUid: student.value })
      });
      const selection = await selected.json();
      if (!selected.ok) throw new Error(selection.error || 'Student View could not be opened.');
      const response = await fetch('/international-student-view/record', { credentials: 'same-origin', cache: 'no-store' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Student record could not be loaded.');
      if (!result.student || result.student.uid !== student.value || !Array.isArray(result.reports)) {
        throw new Error('Invalid student record.');
      }
      document.getElementById('student-preview-name').textContent = result.student.name || 'Name not recorded';
      const state = result.student.isActive === true ? 'Active' : result.student.isActive === false ? 'Inactive' : 'Status unknown';
      document.getElementById('student-preview-profile').textContent = `${result.student.email || 'Email not recorded'} - ${state}`;
      for (const report of result.reports) {
        const article = document.createElement('article');
        const heading = document.createElement('h4');
        const text = document.createElement('pre');
        const period = [report.month, report.year].filter(value => typeof value === 'string' || typeof value === 'number').join(' ') || 'Period not recorded';
        heading.textContent = `${period} - ${report.submitted ? 'Submitted' : 'Draft / not submitted'}`;
        window.renderInternationalContentText(text, typeof report.report === 'string' ? report.report : 'Report content is unavailable.', { bold: true });
        article.append(heading, text);
        reports.append(article);
      }
      if (!result.reports.length) reports.textContent = 'No reports are available.';
      details.hidden = false;
      status.textContent = 'Read-only student record loaded.';
    } catch (error) {
      status.textContent = error.message || 'Student record could not be loaded.';
    } finally {
      student.disabled = false;
      button.disabled = !student.value;
    }
  });
  loadStudents();
})();
