'use strict';

(() => {
  const load = document.getElementById('load-reports');
  const form = document.getElementById('report-form');
  const submit = document.getElementById('submit-report');
  const status = document.getElementById('reports-status');
  const list = document.getElementById('reports-list');
  const test = document.getElementById('student-reports').dataset.live === 'true' ? '' : 'test ';
  let period = null;
  const fields = ['hostFamily', 'hostSiblings', 'happiness', 'school', 'activities', 'friends', 'concerns'];
  if (document.getElementById('audience-content')) {
    window.createInternationalContentViewer({ baseUrl: '/international-student' });
  }

  async function loadReports() {
    load.disabled = true;
    form.hidden = true;
    period = null;
    list.replaceChildren();
    status.textContent = `Loading ${test}reports...`;
    try {
      const response = await fetch('/international-student/reports', { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Reports are temporarily unavailable.');
      }
      const data = await response.json();
      if (!Array.isArray(data.reports) || typeof data.submitted !== 'boolean' ||
          typeof data.submissionEnabled !== 'boolean' ||
          (data.period !== null && (typeof data.period?.month !== 'string' || typeof data.period?.year !== 'string'))) {
        throw new Error('The report response is invalid.');
      }
      for (const report of data.reports) {
        if (!report || typeof report !== 'object' || Array.isArray(report)) throw new Error('The report response is invalid.');
        const article = document.createElement('article');
        const heading = document.createElement('h3');
        const content = document.createElement('pre');
        heading.textContent = [report.month, report.year].filter((value) =>
          typeof value === 'string' || typeof value === 'number').join(' ') || 'Period not recorded';
        window.renderInternationalContentText(content,
          typeof report.report === 'string' ? report.report : 'Report content is unavailable.', { bold: true });
        article.append(heading, content);
        list.append(article);
      }
      period = data.period;
      if (!period) status.textContent = 'There is no active reporting window.';
      else if (data.submitted) status.textContent = `Your report for ${period.month} ${period.year} has been submitted.`;
      else if (!data.submissionEnabled) status.textContent = 'Report submission is not enabled.';
      else {
        document.getElementById('report-period').textContent = `Submit report for ${period.month} ${period.year}`;
        form.hidden = false;
        status.textContent = `Complete your ${test}report below.`;
      }
      if (!data.reports.length) list.textContent = `No submitted ${test}reports.`;
    } catch (error) {
      list.replaceChildren();
      status.textContent = error.message || 'Reports could not be loaded.';
    } finally {
      load.disabled = false;
    }
  }

  status.textContent = `Load your ${test}reports when ready.`;
  load.addEventListener('click', loadReports);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!period || !form.reportValidity()) return;
    submit.disabled = true;
    load.disabled = true;
    status.textContent = `Submitting ${test}report...`;
    try {
      const body = { ...period };
      for (const field of fields) body[field] = document.getElementById(field).value;
      const response = await fetch('/international-student/reports', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Report submission failed.');
      if (data.submitted !== true) throw new Error('The submission response is invalid.');
      form.reset();
      await loadReports();
    } catch (error) {
      status.textContent = error.message || 'Report submission failed.';
    } finally {
      submit.disabled = false;
      load.disabled = false;
    }
  });
  if (load.dataset?.autoLoad === 'true') loadReports();
})();
