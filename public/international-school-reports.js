'use strict';

(() => {
  const live = document.getElementById('load-reports').dataset?.live === 'true';
  const scope = live ? '' : 'test ';
  const loadPeriod = document.getElementById('load-period');
  if (loadPeriod) {
    const periodStatus = document.getElementById('period-status');
    const openForm = document.getElementById('open-period');
    const closeButton = document.getElementById('close-period');
    let current = null;
    const hideControls = () => { openForm.hidden = true; closeButton.hidden = true; };
    async function refreshPeriod() {
      loadPeriod.disabled = true;
      hideControls();
      current = null;
      periodStatus.textContent = `Loading ${scope}reporting period...`;
      try {
        const response = await fetch('/international-school/reporting-period', { credentials: 'same-origin', cache: 'no-store' });
        if (!response.ok) throw new Error(`The ${scope}reporting period is unavailable. Please try again.`);
        const data = await response.json();
        if (!data || !/^[0-9a-f]{64}$/.test(data.revision) ||
            (data.period !== null && (typeof data.period?.month !== 'string' || typeof data.period?.year !== 'string'))) {
          throw new Error('The reporting period response is invalid.');
        }
        current = data;
        if (data.period) {
          periodStatus.textContent = `Open for ${data.period.month} ${data.period.year}.`;
          closeButton.hidden = false;
        } else {
          periodStatus.textContent = `No ${scope}reporting period is open.`;
          openForm.hidden = false;
        }
      } catch (error) {
        periodStatus.textContent = error.message || 'The reporting period could not be loaded.';
      } finally {
        loadPeriod.disabled = false;
      }
    }
    async function changePeriod(action, period) {
      if (!current || !window.confirm(action === 'open'
        ? `Open the ${scope}reporting period for ${period.month} ${period.year}?`
        : `Close the ${scope}reporting period for ${current.period.month} ${current.period.year}?`)) return;
      const revision = current.revision;
      current = null;
      hideControls();
      loadPeriod.disabled = true;
      periodStatus.textContent = `Updating ${scope}reporting period...`;
      try {
        const response = await fetch('/international-school/reporting-period', {
          method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action, period, revision, confirmed: true })
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || `The ${scope}reporting period could not be changed.`);
        if (data.changed !== true) throw new Error('The reporting period response is invalid.');
        await refreshPeriod();
      } catch (error) {
        periodStatus.textContent = `${error.message || `The ${scope}reporting period could not be changed.`} Load the period again.`;
      } finally {
        loadPeriod.disabled = false;
      }
    }
    loadPeriod.addEventListener('click', refreshPeriod);
    openForm.addEventListener('submit', (event) => {
      event.preventDefault();
      if (openForm.reportValidity()) changePeriod('open', {
        month: document.getElementById('period-month').value,
        year: document.getElementById('period-year').value
      });
    });
    closeButton.addEventListener('click', () => changePeriod('close', null));
    if (loadPeriod.dataset?.autoLoad === 'true') refreshPeriod();
  }

  const loadTracker = document.getElementById('load-tracker');
  const trackerStatus = document.getElementById('tracker-status');
  const trackerList = document.getElementById('tracker-list');
  loadTracker.addEventListener('click', async () => {
    loadTracker.disabled = true;
    trackerList.replaceChildren();
    trackerStatus.textContent = `Loading ${scope}reporting tracker...`;
    try {
      const response = await fetch('/international-school/reporting-tracker', { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) throw new Error('The reporting tracker is unavailable. Please try again.');
      const data = await response.json();
      if (!data || !Array.isArray(data.students) ||
          (data.period !== null && (typeof data.period?.month !== 'string' || typeof data.period?.year !== 'string'))) {
        throw new Error('The reporting tracker response is invalid.');
      }
      if (!data.period) {
        trackerStatus.textContent = `No ${scope}reporting period is open.`;
        return;
      }
      const labels = { submitted: 'Submitted', 'not-submitted': 'Not submitted', 'needs-review': 'Needs review' };
      const fragment = document.createDocumentFragment();
      for (const student of data.students) {
        if (!student || typeof student.uid !== 'string' || !Object.hasOwn(labels, student.status)) {
          throw new Error('The reporting tracker response is invalid.');
        }
        const item = document.createElement('li');
        item.textContent = `${student.name || 'Unknown student'} (${student.uid}): ${labels[student.status]}`;
        fragment.append(item);
      }
      trackerList.append(fragment);
      trackerStatus.textContent = `${data.period.month} ${data.period.year}: ${data.students.length} active student(s).`;
    } catch (error) {
      trackerStatus.textContent = error.message || 'The reporting tracker could not be loaded.';
    } finally {
      loadTracker.disabled = false;
    }
  });
  if (loadTracker.dataset?.autoLoad === 'true') loadTracker.click();

  const load = document.getElementById('load-reports');
  const status = document.getElementById('reports-status');
  const list = document.getElementById('reports-list');
  const shown = (value) => typeof value === 'string' && value.trim() ? value : '(not recorded)';
  const period = (value) => typeof value === 'string' || typeof value === 'number' ? String(value) : '';

  status.textContent = `Load ${scope}reports when ready.`;
  load.addEventListener('click', async () => {
    load.disabled = true;
    list.replaceChildren();
    status.textContent = `Loading ${scope}reports...`;
    try {
      const response = await fetch('/international-school/reports', { credentials: 'same-origin', cache: 'no-store' });
      if (response.status === 401) throw new Error('Your school session has ended. Sign in again.');
      if (response.status === 403) throw new Error('Your school account cannot review International reports.');
      if (!response.ok) throw new Error(`${live ? 'Reports' : 'Test reports'} are temporarily unavailable. Please try again.`);
      const data = await response.json();
      if (!Array.isArray(data.reports)) throw new Error('The report response is invalid.');
      const fragment = document.createDocumentFragment();
      for (const report of data.reports) {
        if (!report || typeof report !== 'object' || Array.isArray(report) || typeof report.submitted !== 'boolean') {
          throw new Error('The report response is invalid.');
        }
        const article = document.createElement('article');
        const title = document.createElement('h2');
        const details = document.createElement('p');
        const content = document.createElement('pre');
        title.textContent = shown(report.studentName);
        details.textContent = [
          report.studentId ? `Student UID: ${shown(report.studentId)}` : 'Unassigned - identity not confirmed',
          [period(report.month), period(report.year)].filter(Boolean).join(' ') || 'Period not recorded',
          report.submitted === true ? 'Submitted' : 'Draft'
        ].join(' | ');
        window.renderInternationalContentText(content,
          typeof report.report === 'string' ? report.report : 'Report content is unavailable.', { bold: true });
        article.append(title, details, content);
        if (Array.isArray(report.versions)) {
          for (const version of report.versions) {
            const history = document.createElement('details');
            const summary = document.createElement('summary');
            const text = document.createElement('pre');
            summary.textContent = `Version ${version.revision} - ${version.savedAt || 'date unavailable'}`;
            window.renderInternationalContentText(text, version.report, { bold: true });
            history.append(summary, text);
            article.append(history);
          }
        }
        fragment.append(article);
      }
      list.append(fragment);
      status.textContent = data.reports.length ? `Loaded ${data.reports.length} ${scope}report(s).` : `No ${scope}reports are available.`;
    } catch (error) {
      status.textContent = error.message || 'Reports could not be loaded.';
    } finally {
      load.disabled = false;
    }
  });
  if (load.dataset?.autoLoad === 'true') load.click();
})();
