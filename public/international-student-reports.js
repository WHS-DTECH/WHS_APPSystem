'use strict';

(() => {
  const load = document.getElementById('load-reports');
  const form = document.getElementById('report-form');
  const submit = document.getElementById('submit-report');
  const save = document.getElementById('save-draft');
  const status = document.getElementById('reports-status');
  const list = document.getElementById('reports-list');
  const googleSection = document.getElementById('google-report');
  const googleLink = document.getElementById('google-report-link');
  const googleName = document.getElementById('google-report-name');
  const googleClosed = document.getElementById('google-report-closed');
  const googleMonths = document.getElementById('google-report-months');
  const currentMonth = document.getElementById('google-report-current-month');
  const periodNote = document.getElementById('google-report-period-note');
  const submittedMonths = document.getElementById('google-report-submitted-months');
  const noMonths = document.getElementById('google-report-no-months');
  const unknownMonths = document.getElementById('google-report-unknown-months');
  const test = document.getElementById('student-reports').dataset.live === 'true' ? '' : 'test ';
  let period = null;
  let draftRevision = 0;
  let dirty = false;
  const fields = ['hostFamily', 'hostSiblings', 'happiness', 'school', 'activities', 'friends', 'concerns'];
  const months = ['January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'];
  if (document.getElementById('audience-content')) {
    window.createInternationalContentViewer({ baseUrl: '/international-student', embedGoogle: true });
  }

  async function loadReports() {
    load.disabled = true;
    form.hidden = true;
    period = null;
    draftRevision = 0;
    save.hidden = true;
    if (googleSection) {
      googleSection.hidden = true;
      googleLink.hidden = true;
      googleLink.href = '';
      googleName.textContent = '';
      googleClosed.hidden = true;
      googleMonths.hidden = true;
      currentMonth.textContent = '';
      periodNote.textContent = '';
      submittedMonths.replaceChildren();
      noMonths.hidden = true;
      unknownMonths.hidden = true;
    }
    form.reset();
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
      const groups = new Map();
      const addToHistory = (record, article, kind) => {
        const month = typeof record.month === 'string' || typeof record.month === 'number' ? String(record.month).trim() : '';
        const year = typeof record.year === 'string' || typeof record.year === 'number' ? String(record.year).trim() : '';
        const monthIndex = months.findIndex(value => value.toLowerCase() === month.toLowerCase());
        const label = [monthIndex < 0 ? month : months[monthIndex], year].filter(Boolean).join(' ') || 'Period not recorded';
        const key = JSON.stringify([month.toLowerCase(), year]);
        if (!groups.has(key)) groups.set(key, {
          label, order: monthIndex >= 0 && /^\d{4}$/.test(year) ? Number(year) * 12 + monthIndex : null,
          articles: [], submitted: 0, drafts: 0, testSubmitted: 0, testDrafts: 0
        });
        const group = groups.get(key);
        group.articles.push(article);
        group[kind]++;
      };
      const reports = data.reports.map(report => {
        if (!report || typeof report !== 'object' || Array.isArray(report)) throw new Error('The report response is invalid.');
        return report;
      }).sort((a, b) => {
        const aTime = Number.isFinite(a.timestamp) ? a.timestamp : null;
        const bTime = Number.isFinite(b.timestamp) ? b.timestamp : null;
        if (aTime === null) return bTime === null ? 0 : 1;
        if (bTime === null) return -1;
        return bTime - aTime;
      });
      for (const report of reports) {
        const article = document.createElement('article');
        const heading = document.createElement('h3');
        const content = document.createElement('pre');
        heading.textContent = report.source === 'google' ? 'Submitted report - Google Form'
          : report.source === 'test' ? 'Test report' : 'Submitted report';
        window.renderInternationalContentText(content,
          typeof report.report === 'string' ? report.report : 'Report content is unavailable.', { bold: true });
        article.append(heading, content);
        addToHistory(report, article, report.source === 'test' ? 'testSubmitted' : 'submitted');
      }
      period = data.period;
      if (data.draftsEnabled === true) {
        const draftResponse = await fetch('/international-student/drafts', { credentials: 'same-origin', cache: 'no-store' });
        if (!draftResponse.ok) throw new Error('Drafts could not be loaded. Copy any unsaved work and try again.');
        const draftData = await draftResponse.json();
        if (!Array.isArray(draftData.drafts)) throw new Error('The draft response is invalid.');
        for (const draft of draftData.drafts) {
          if (!draft || !Array.isArray(draft.versions)) throw new Error('The draft response is invalid.');
          const article = document.createElement('article');
          const heading = document.createElement('h3');
          const content = document.createElement('pre');
          heading.textContent = data.testStudent === true
            ? 'Test draft' : draft.revision ? 'Draft' : 'Historical draft (read-only)';
          window.renderInternationalContentText(content,
            typeof draft.report === 'string' ? draft.report : 'Draft content is unavailable.', { bold: true });
          article.append(heading, content);
          for (const version of draft.versions) {
            const details = document.createElement('details');
            details.className = 'student-history-version';
            const summary = document.createElement('summary');
            const text = document.createElement('pre');
            summary.textContent = `Version ${version.revision} - ${version.savedAt || 'date unavailable'}`;
            window.renderInternationalContentText(text, version.report, { bold: true });
            details.append(summary, text);
            article.append(details);
          }
          addToHistory(draft, article, data.testStudent === true ? 'testDrafts' : 'drafts');
          if (period && !data.submitted && draft.month === period.month && draft.year === period.year &&
              Number.isSafeInteger(draft.revision) && draft.revision > 0 && draft.fields) {
            draftRevision = draft.revision;
            for (const field of fields) document.getElementById(field).value = draft.fields[field];
          }
        }
        save.hidden = !data.submissionEnabled;
      }
      const history = [...groups.values()].sort((a, b) => {
        if (a.order === null) return b.order === null ? 0 : 1;
        if (b.order === null) return -1;
        return b.order - a.order;
      });
      for (const group of history) {
        const details = document.createElement('details');
        details.className = 'student-history-month';
        const summary = document.createElement('summary');
        const label = document.createElement('span');
        const count = document.createElement('span');
        label.textContent = group.label;
        count.className = 'student-history-count';
        count.textContent = [
          group.submitted ? `${group.submitted} submitted` : '',
          group.drafts ? `${group.drafts} ${group.drafts === 1 ? 'draft' : 'drafts'}` : '',
          group.testSubmitted ? `${group.testSubmitted} ${group.testSubmitted === 1 ? 'test report' : 'test reports'}` : '',
          group.testDrafts ? `${group.testDrafts} ${group.testDrafts === 1 ? 'test draft' : 'test drafts'}` : ''
        ].filter(Boolean).join(' | ');
        summary.append(label, count);
        details.append(summary, ...group.articles);
        list.append(details);
      }
      if (!history.length) list.textContent = `No ${test}reports or drafts yet.`;
      if (data.googleConnected === true) {
        googleSection.hidden = false;
        if (data.googleError) {
          status.textContent = data.googleError;
          googleSection.hidden = true;
        } else if (data.googleForm) {
          const url = new URL(data.googleForm.url);
          if (url.protocol !== 'https:' || url.hostname !== 'docs.google.com' ||
              !/^\/forms\/d\/e\/[a-zA-Z0-9_-]+\/viewform$/.test(url.pathname)) {
            throw new Error('The Google form link is invalid.');
          }
          googleLink.href = url.href;
          googleName.textContent = typeof data.googleForm.title === 'string' && data.googleForm.title.trim()
            ? data.googleForm.title : 'Monthly report';
          googleLink.textContent = 'Open my report (opens in a new tab)';
          googleLink.hidden = false;
          const current = data.googleForm.period;
          if (current && months.includes(current.month) && typeof current.year === 'string' && /^\d{4}$/.test(current.year) &&
              ['fixed', 'submission'].includes(data.googleForm.periodMode)) {
            currentMonth.textContent = `${current.month} ${current.year}`;
            periodNote.textContent = data.googleForm.periodMode === 'submission'
              ? 'Based on when you submit in New Zealand time.' : 'This form is set for this month.';
          } else {
            currentMonth.textContent = 'Month unavailable';
            periodNote.textContent = 'Contact International staff to check the reporting month.';
          }
          const completed = history.filter(group => group.submitted > 0 && group.order !== null);
          for (const group of completed) {
            const item = document.createElement('li');
            item.textContent = group.label;
            submittedMonths.append(item);
          }
          const unknown = history.some(group => group.submitted > 0 && group.order === null);
          noMonths.hidden = completed.length > 0 || unknown;
          unknownMonths.hidden = !unknown;
          googleMonths.hidden = false;
          status.textContent = 'Your report form is ready.';
        } else {
          googleClosed.hidden = false;
          status.textContent = 'The Google form is not currently open.';
        }
      } else if (!period) status.textContent = 'There is no active reporting window.';
      else if (data.submitted) status.textContent = `Your report for ${period.month} ${period.year} has been submitted.`;
      else if (!data.submissionEnabled) status.textContent = 'Report submission is not enabled.';
      else {
        document.getElementById('report-period').textContent = `Submit report for ${period.month} ${period.year}`;
        form.hidden = false;
        status.textContent = `Complete your ${test}report below.`;
      }
    } catch (error) {
      list.replaceChildren();
      status.textContent = error.message || 'Reports could not be loaded.';
    } finally {
      load.disabled = false;
    }
  }

  status.textContent = `Load your ${test}reports when ready.`;
  form.addEventListener('input', () => { dirty = true; });
  form.addEventListener('change', () => { dirty = true; });
  load.addEventListener('click', () => {
    if (dirty && !window.confirm('Reloading will discard unsaved changes. Continue?')) return;
    dirty = false;
    return loadReports();
  });
  save.addEventListener('click', async () => {
    if (!period) return;
    save.disabled = true;
    submit.disabled = true;
    load.disabled = true;
    for (const field of fields) document.getElementById(field).disabled = true;
    status.textContent = 'Saving draft...';
    try {
      const values = {};
      for (const field of fields) values[field] = document.getElementById(field).value;
      const response = await fetch('/international-student/drafts', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ period, fields: values, revision: draftRevision })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Draft could not be saved.');
      if (data.saved !== true || !Number.isSafeInteger(data.revision)) throw new Error('The draft response is invalid.');
      dirty = false;
      await loadReports();
    } catch (error) {
      status.textContent = error.message || 'Draft could not be saved.';
    } finally {
      for (const field of fields) document.getElementById(field).disabled = false;
      save.disabled = false;
      submit.disabled = false;
      load.disabled = false;
    }
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!period || !form.reportValidity()) return;
    submit.disabled = true;
    save.disabled = true;
    load.disabled = true;
    for (const field of fields) document.getElementById(field).disabled = true;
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
      dirty = false;
      form.reset();
      await loadReports();
    } catch (error) {
      status.textContent = error.message || 'Report submission failed.';
    } finally {
      for (const field of fields) document.getElementById(field).disabled = false;
      save.disabled = false;
      submit.disabled = false;
      load.disabled = false;
    }
  });
  if (load.dataset?.autoLoad === 'true') loadReports();
})();
