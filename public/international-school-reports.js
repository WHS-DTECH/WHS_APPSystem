'use strict';

(() => {
  const load = document.getElementById('load-reports');
  const status = document.getElementById('reports-status');
  const list = document.getElementById('reports-list');
  const shown = (value) => typeof value === 'string' && value.trim() ? value : '(not recorded)';
  const period = (value) => typeof value === 'string' || typeof value === 'number' ? String(value) : '';

  status.textContent = 'Load test reports when ready.';
  load.addEventListener('click', async () => {
    load.disabled = true;
    list.replaceChildren();
    status.textContent = 'Loading test reports...';
    try {
      const response = await fetch('/international-school/reports', { credentials: 'same-origin', cache: 'no-store' });
      if (response.status === 401) throw new Error('Your school session has ended. Sign in again.');
      if (response.status === 403) throw new Error('Your school account cannot review International reports.');
      if (!response.ok) throw new Error('Test reports are temporarily unavailable. Please try again.');
      const data = await response.json();
      if (!Array.isArray(data.reports)) throw new Error('The test report response is invalid.');
      const fragment = document.createDocumentFragment();
      for (const report of data.reports) {
        if (!report || typeof report !== 'object' || Array.isArray(report) || typeof report.submitted !== 'boolean') {
          throw new Error('The test report response is invalid.');
        }
        const article = document.createElement('article');
        const title = document.createElement('h2');
        const details = document.createElement('p');
        const content = document.createElement('pre');
        title.textContent = shown(report.studentName);
        details.textContent = [
          `Student UID: ${shown(report.studentId)}`,
          [period(report.month), period(report.year)].filter(Boolean).join(' ') || 'Period not recorded',
          report.submitted === true ? 'Submitted' : 'Draft'
        ].join(' | ');
        content.textContent = typeof report.report === 'string' ? report.report : 'Report content is unavailable.';
        article.append(title, details, content);
        fragment.append(article);
      }
      list.append(fragment);
      status.textContent = data.reports.length ? `Loaded ${data.reports.length} test report(s).` : 'No test reports are available.';
    } catch (error) {
      status.textContent = error.message || 'Test reports could not be loaded.';
    } finally {
      load.disabled = false;
    }
  });
})();
