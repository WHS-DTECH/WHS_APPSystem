'use strict';

(() => {
  const load = document.getElementById('load-reports');
  const form = document.getElementById('report-form');
  const submit = document.getElementById('submit-report');
  const save = document.getElementById('save-draft');
  const status = document.getElementById('reports-status');
  const list = document.getElementById('reports-list');
  const draftsSection = document.getElementById('drafts-section');
  const draftsList = document.getElementById('drafts-list');
  const googleSection = document.getElementById('google-report');
  const googleLink = document.getElementById('google-report-link');
  const googleName = document.getElementById('google-report-name');
  const googleGuidance = document.getElementById('google-report-guidance');
  const googleClosed = document.getElementById('google-report-closed');
  const googlePreview = document.getElementById('google-report-preview');
  const test = document.getElementById('student-reports').dataset.live === 'true' ? '' : 'test ';
  let period = null;
  let draftRevision = 0;
  let dirty = false;
  const fields = ['hostFamily', 'hostSiblings', 'happiness', 'school', 'activities', 'friends', 'concerns'];
  if (document.getElementById('audience-content')) {
    window.createInternationalContentViewer({ baseUrl: '/international-student' });
  }

  async function loadReports() {
    load.disabled = true;
    form.hidden = true;
    period = null;
    draftRevision = 0;
    save.hidden = true;
    draftsSection.hidden = true;
    if (googleSection) {
      googleSection.hidden = true;
      googleLink.hidden = true;
      googleLink.href = '';
      googleName.textContent = '';
      googleGuidance.hidden = true;
      googleClosed.hidden = true;
      googlePreview.hidden = true;
    }
    draftsList.replaceChildren();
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
      for (const report of data.reports) {
        if (!report || typeof report !== 'object' || Array.isArray(report)) throw new Error('The report response is invalid.');
        const article = document.createElement('article');
        const heading = document.createElement('h3');
        const content = document.createElement('pre');
        heading.textContent = [report.month, report.year].filter((value) =>
          typeof value === 'string' || typeof value === 'number').join(' ') || 'Period not recorded';
        if (report.source === 'google') heading.textContent += ' - Google Form';
        window.renderInternationalContentText(content,
          typeof report.report === 'string' ? report.report : 'Report content is unavailable.', { bold: true });
        article.append(heading, content);
        list.append(article);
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
          heading.textContent = `${[draft.month, draft.year].filter(Boolean).join(' ') || 'Period not recorded'} - ${draft.revision ? 'Draft' : 'Historical draft (read-only)'}`;
          window.renderInternationalContentText(content,
            typeof draft.report === 'string' ? draft.report : 'Draft content is unavailable.', { bold: true });
          article.append(heading, content);
          for (const version of draft.versions) {
            const details = document.createElement('details');
            const summary = document.createElement('summary');
            const text = document.createElement('pre');
            summary.textContent = `Version ${version.revision} - ${version.savedAt || 'date unavailable'}`;
            window.renderInternationalContentText(text, version.report, { bold: true });
            details.append(summary, text);
            article.append(details);
          }
          draftsList.append(article);
          if (period && !data.submitted && draft.month === period.month && draft.year === period.year &&
              Number.isSafeInteger(draft.revision) && draft.revision > 0 && draft.fields) {
            draftRevision = draft.revision;
            for (const field of fields) document.getElementById(field).value = draft.fields[field];
          }
        }
        if (!draftData.drafts.length) draftsList.textContent = 'No drafts are available.';
        draftsSection.hidden = false;
        save.hidden = !data.submissionEnabled;
      }
      if (data.googleConnected === true) {
        googleSection.hidden = false;
        googlePreview.hidden = data.googlePreview !== true;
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
          googleGuidance.hidden = false;
          status.textContent = data.googlePreview === true
            ? 'You are viewing the form as a test student.'
            : 'Your report form is ready.';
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
      if (!data.reports.length) list.textContent = `No submitted ${test}reports.`;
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
