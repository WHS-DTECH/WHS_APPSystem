'use strict';

(() => {
  const live = document.getElementById('load-reports').dataset?.live === 'true';
  const scope = live ? '' : 'test ';
  if (document.getElementById('google-forms-management')?.dataset?.enabled === 'true') {
    const form = document.getElementById('connect-google-form');
    const loadForms = document.getElementById('load-google-forms');
    const formStatus = document.getElementById('google-forms-status');
    const formList = document.getElementById('google-forms-list');
    const connectStatus = document.getElementById('google-connect-status');
    const connectSubmit = document.getElementById('connect-google-submit');
    const mode = document.getElementById('google-period-mode');
    const fixed = document.getElementById('google-fixed-period');
    const month = document.getElementById('google-period-month');
    const year = document.getElementById('google-period-year');
    const updateMode = () => {
      fixed.hidden = mode.value !== 'fixed';
      month.required = !fixed.hidden;
      year.required = !fixed.hidden;
    };
    mode.addEventListener('change', updateMode);
    updateMode();

    async function changeActive(formId, active) {
      if (!window.confirm(active
        ? 'Make this the current form? The previous form remains in the archive.'
        : 'Stop offering this form in the app? Close it in Google Forms too.')) return;
      formStatus.textContent = 'Updating Google form...';
      try {
        const response = await fetch('/international-school/google-forms/active', {
          method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ formId, active, confirmed: true })
        });
        const data = await response.json();
        if (!response.ok || data.changed !== true) throw new Error(data.error || 'Could not change the form.');
        await refreshForms();
      } catch (error) {
        formStatus.textContent = error.message || 'Could not change the form.';
      }
    }

    async function refreshForms() {
      loadForms.disabled = true;
      formList.replaceChildren();
      formStatus.textContent = 'Loading Google Forms...';
      try {
        const response = await fetch('/international-school/google-forms', { credentials: 'same-origin', cache: 'no-store' });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Could not load Google Forms.');
        if (!Array.isArray(data.forms)) throw new Error('The Google Forms response is invalid.');
        for (const entry of data.forms) {
          if (!entry || !/^[a-zA-Z0-9_-]{20,200}$/.test(entry.formId) ||
              typeof entry.title !== 'string' || typeof entry.active !== 'boolean') {
            throw new Error('The Google Forms response is invalid.');
          }
          const item = document.createElement('li');
          item.className = 'report-form-card';
          const label = document.createElement('h4');
          label.textContent = entry.title;
          const detail = document.createElement('p');
          detail.textContent = `${entry.active ? 'Current in app' : 'Previous form'} | ` +
            (entry.period ? `${entry.period.month} ${entry.period.year}` : 'Every month');
          const actions = document.createElement('div');
          actions.className = 'report-form-actions';
          const edit = document.createElement('a');
          edit.href = `https://docs.google.com/forms/d/${entry.formId}/edit`;
          edit.target = '_blank';
          edit.rel = 'noopener noreferrer';
          edit.className = 'report-forms-action';
          edit.textContent = 'Open form & charts';
          item.append(label, detail);
          actions.append(edit);
          if (typeof entry.sheetId === 'string' && /^[a-zA-Z0-9_-]+$/.test(entry.sheetId)) {
            const sheet = document.createElement('a');
            sheet.href = `https://docs.google.com/spreadsheets/d/${entry.sheetId}/edit`;
            sheet.target = '_blank';
            sheet.rel = 'noopener noreferrer';
            sheet.className = 'report-forms-action';
            sheet.textContent = 'Open spreadsheet';
            actions.append(sheet);
          }
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'report-forms-action report-forms-action-muted';
          button.textContent = entry.active ? 'Stop showing to students' : 'Make current';
          button.addEventListener('click', () => changeActive(entry.formId, !entry.active));
          actions.append(button);
          item.append(actions);
          formList.append(item);
        }
        formStatus.textContent = data.forms.length
          ? `${data.forms.length} connected ${data.forms.length === 1 ? 'form' : 'forms'}.` : 'No forms connected yet.';
      } catch (error) {
        formList.replaceChildren();
        formStatus.textContent = error.message || 'Could not load Google Forms.';
      } finally {
        loadForms.disabled = false;
      }
    }
    loadForms.addEventListener('click', refreshForms);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (!form.reportValidity() || !window.confirm('Connect this form and make it current? Existing reports remain archived.')) return;
      const period = mode.value === 'fixed' ? { month: month.value, year: year.value } : null;
      connectSubmit.disabled = true;
      connectStatus.textContent = 'Connecting form...';
      try {
        const response = await fetch('/international-school/google-forms', {
          method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ form: document.getElementById('google-form-id').value, period, confirmed: true })
        });
        const data = await response.json();
        if (!response.ok || data.connected !== true) throw new Error(data.error || 'Could not connect the form.');
        form.reset();
        updateMode();
        await refreshForms();
        connectStatus.textContent = 'Form connected. Publish it in Google to let students respond.';
      } catch (error) {
        connectStatus.textContent = error.message || 'Could not connect the form.';
      } finally {
        connectSubmit.disabled = false;
      }
    });
    refreshForms();
  }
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
        item.className = `tracker-student tracker-${student.status}`;
        const name = document.createElement('span');
        const badge = document.createElement('span');
        name.textContent = (student.name || 'Unknown student') + (student.test === true ? ' (test)' : '');
        badge.className = 'tracker-badge';
        badge.textContent = labels[student.status];
        item.append(name, badge);
        fragment.append(item);
      }
      trackerList.append(fragment);
      const testCount = data.students.filter(student => student.test === true).length;
      trackerStatus.textContent = `${data.period.month} ${data.period.year}: ${data.students.length - testCount} current student(s).` +
        (testCount ? ` ${testCount} test student(s).` : '') +
        (data.googleUnmatched ? ' Some Google responses could not be matched; check students marked Needs review.' : '');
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
  const months = ['January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'];
  const filterMonth = document.getElementById('archive-month');
  const filterYear = document.getElementById('archive-year');
  const filterStatus = document.getElementById('archive-filter-status');
  const printButton = document.getElementById('archive-print');
  const printStatus = document.getElementById('archive-print-status');
  const currentYear = () => new Intl.DateTimeFormat('en-NZ', {
    timeZone: 'Pacific/Auckland', year: 'numeric'
  }).format(new Date());
  const initialYear = document.createElement('option');
  initialYear.value = currentYear();
  initialYear.textContent = initialYear.value;
  filterYear.append(initialYear);
  filterYear.value = initialYear.value;
  let archiveStudents = [];
  let printable = false;
  let archiveRevision = 0;

  function applyArchiveFilters() {
    const month = (filterMonth.value || '').toLowerCase();
    const year = filterYear.value || '';
    let count = 0;
    for (const student of archiveStudents) {
      let visible = false;
      for (const entry of student.periods) {
        const matches = (!month || entry.month.toLowerCase() === month) && (!year || entry.year === year);
        entry.element.hidden = !matches;
        if (matches) {
          visible = true;
          count += entry.count;
        }
      }
      student.element.hidden = !visible;
    }
    filterStatus.textContent = !month && !year ? '' :
      count ? `${count} report(s) shown.` : 'No reports match the selected filters.';
    printButton.disabled = !printable || !month || !year || count === 0;
  }
  filterMonth.addEventListener('change', applyArchiveFilters);
  filterYear.addEventListener('change', applyArchiveFilters);
  document.getElementById('archive-clear-filters').addEventListener('click', () => {
    filterMonth.value = '';
    filterYear.value = '';
    applyArchiveFilters();
  });

  printButton.addEventListener('click', async () => {
    const selectedMonth = filterMonth.value || '';
    const month = selectedMonth.toLowerCase();
    const year = filterYear.value || '';
    const revision = archiveRevision;
    const selected = archiveStudents.map(student => ({
      ...student, periods: student.periods.filter(entry => entry.month.toLowerCase() === month && entry.year === year)
    })).filter(student => student.periods.length);
    if (!printable || !month || !year || !selected.length) {
      printStatus.textContent = 'Select a month and year with reports before printing.';
      return;
    }
    const output = document.getElementById('monthly-print-content');
    const title = document.getElementById('monthly-print-title');
    let originalTitle;
    const make = (tag, text, className) => {
      const element = document.createElement(tag);
      if (text) element.textContent = text;
      if (className) element.className = className;
      return element;
    };
    const cleanup = () => {
      window.removeEventListener('afterprint', cleanup);
      if (originalTitle !== undefined) {
        document.title = originalTitle;
        originalTitle = undefined;
      }
      document.body.classList.remove('printing-monthly-report');
      output.replaceChildren();
      title.textContent = '';
    };
    printButton.disabled = true;
    printStatus.textContent = '';
    try {
      await document.getElementById('monthly-print-logo').decode();
      if (!printable || archiveRevision !== revision || filterMonth.value !== selectedMonth || filterYear.value !== year) {
        printStatus.textContent = 'The reports or selected period changed. Please try again.';
        return;
      }
      title.textContent = `${live ? '' : 'Test '}${selectedMonth} ${year} - Monthly reports`;
      output.replaceChildren();
      output.append(make('p', 'Only students and unmatched responses with entries are listed; this is not a complete student roll. Earlier saved draft versions are not included.', 'monthly-print-intro'));
      output.append(make('h2', 'Submission overview', 'monthly-print-heading'));
      const table = make('table', '', 'monthly-print-table');
      const head = make('thead');
      const headerRow = make('tr');
      for (const label of ['Student / response', 'Submitted', 'Drafts']) {
        const heading = make('th', label);
        heading.scope = 'col';
        headerRow.append(heading);
      }
      head.append(headerRow);
      const rows = make('tbody');
      for (const student of selected) {
        const records = student.periods.flatMap(entry => entry.records);
        const row = make('tr');
        row.append(make('td', student.printName), make('td', String(records.filter(record => record.submitted).length)),
          make('td', String(records.filter(record => !record.submitted).length)));
        rows.append(row);
      }
      table.append(head, rows);
      output.append(table, make('h2', 'Report details', 'monthly-print-heading'));
      for (const student of selected) {
        const section = make('section', '', 'monthly-print-student');
        section.append(make('h3', student.printName));
        for (const entry of student.periods) {
          for (const record of entry.records) {
            const article = make('article', '', 'monthly-print-record');
            article.append(make('h4', `${record.source} | ${record.submitted ? 'Submitted' : 'Draft'}`));
            const text = make('pre');
            window.renderInternationalContentText(text, record.text, { bold: true });
            article.append(text);
            section.append(article);
          }
        }
        output.append(section);
      }
      window.addEventListener('afterprint', cleanup, { once: true });
      document.body.classList.add('printing-monthly-report');
      originalTitle = document.title;
      document.title = title.textContent;
      window.print();
    } catch (error) {
      cleanup();
      printStatus.textContent = 'The summary could not be prepared for printing. Please try again.';
    } finally {
      applyArchiveFilters();
    }
  });

  status.textContent = `Load ${scope}reports when ready.`;
  load.addEventListener('click', async () => {
    load.disabled = true;
    list.replaceChildren();
    archiveStudents = [];
    printable = false;
    archiveRevision++;
    printButton.disabled = true;
    printStatus.textContent = '';
    filterStatus.textContent = '';
    status.textContent = `Loading ${scope}reports...`;
    try {
      const response = await fetch('/international-school/reports', { credentials: 'same-origin', cache: 'no-store' });
      if (response.status === 401) throw new Error('Your school session has ended. Sign in again.');
      if (response.status === 403) throw new Error('Your school account cannot review International reports.');
      if (!response.ok) throw new Error(`${live ? 'Reports' : 'Test reports'} are temporarily unavailable. Please try again.`);
      const data = await response.json();
      if (!Array.isArray(data.reports)) throw new Error('The report response is invalid.');
      const students = new Map();
      for (const [index, report] of data.reports.entries()) {
        if (!report || typeof report !== 'object' || Array.isArray(report) || typeof report.submitted !== 'boolean') {
          throw new Error('The report response is invalid.');
        }
        const studentId = typeof report.studentId === 'string' ? report.studentId.trim() : '';
        const name = typeof report.studentName === 'string' ? report.studentName.trim() : '';
        const key = studentId ? JSON.stringify(['student', studentId])
          : report.source === 'google' && name ? JSON.stringify(['google', name.toLowerCase()])
            : JSON.stringify(['unassigned', index]);
        if (!students.has(key)) students.set(key, {
          name: studentId || (report.source === 'google' && name) ? name || '(not recorded)'
            : `${name || 'Unknown student'} (identity not confirmed)`,
          printName: report.source === 'google' && !studentId && name
            ? `${name} (unmatched Google response)` : studentId ? name || '(not recorded)'
              : `${name || 'Unknown student'} (identity not confirmed)`,
          periods: new Map()
        });
        const student = students.get(key);
        const month = period(report.month).trim();
        const year = period(report.year).trim();
        const monthIndex = months.findIndex(value => value.toLowerCase() === month.toLowerCase());
        const periodKey = JSON.stringify([month.toLowerCase(), year]);
        if (!student.periods.has(periodKey)) student.periods.set(periodKey, {
          label: [monthIndex < 0 ? month : months[monthIndex], year].filter(Boolean).join(' ') || 'Period not recorded',
          month, year,
          order: monthIndex >= 0 && /^\d{4}$/.test(year) ? Number(year) * 12 + monthIndex : null,
          articles: [], records: []
        });
        const article = document.createElement('article');
        const title = document.createElement('h2');
        const details = document.createElement('p');
        const content = document.createElement('pre');
        title.textContent = shown(report.studentName);
        details.textContent = [
          report.source === 'google' ? 'Google Form response' :
            studentId ? '' : 'Unassigned - identity not confirmed',
          [period(report.month), period(report.year)].filter(Boolean).join(' ') || 'Period not recorded',
          report.submitted === true ? 'Submitted' : 'Draft'
        ].filter(Boolean).join(' | ');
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
        student.periods.get(periodKey).articles.push(article);
        student.periods.get(periodKey).records.push({
          submitted: report.submitted,
          source: report.source === 'google' ? (studentId ? 'Google Form response' : 'Unmatched Google response')
            : report.source === 'test' ? 'Test report' : studentId ? 'Previous report system' : 'Unassigned report',
          text: typeof report.report === 'string' ? report.report : 'Report content is unavailable.'
        });
      }
      const fragment = document.createDocumentFragment();
      const years = new Set();
      for (const student of [...students.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))) {
        const studentGroup = document.createElement('details');
        const archiveStudent = { element: studentGroup, printName: student.printName, periods: [] };
        studentGroup.className = 'archive-student';
        const studentSummary = document.createElement('summary');
        const studentName = document.createElement('span');
        studentName.textContent = student.name;
        studentSummary.append(studentName);
        studentGroup.append(studentSummary);
        const periods = [...student.periods.values()].sort((a, b) => {
          if (a.order === null) return b.order === null ? 0 : 1;
          if (b.order === null) return -1;
          return b.order - a.order;
        });
        for (const entry of periods) {
          const monthGroup = document.createElement('details');
          monthGroup.className = 'archive-month';
          const monthSummary = document.createElement('summary');
          const label = document.createElement('span');
          const count = document.createElement('span');
          label.textContent = entry.label;
          count.className = 'archive-count';
          count.textContent = `${entry.articles.length} ${entry.articles.length === 1 ? 'record' : 'records'}`;
          monthSummary.append(label, count);
          monthGroup.append(monthSummary, ...entry.articles);
          studentGroup.append(monthGroup);
          archiveStudent.periods.push({
            element: monthGroup, month: entry.month, year: entry.year, count: entry.articles.length, records: entry.records
          });
          if (/^\d{4}$/.test(entry.year)) years.add(entry.year);
        }
        archiveStudents.push(archiveStudent);
        fragment.append(studentGroup);
      }
      list.append(fragment);
      const selectedYear = filterYear.value || '';
      years.add(currentYear());
      const allYears = document.createElement('option');
      allYears.value = '';
      allYears.textContent = 'All years';
      filterYear.replaceChildren(allYears);
      for (const year of [...years].sort().reverse()) {
        const option = document.createElement('option');
        option.value = year;
        option.textContent = year;
        filterYear.append(option);
      }
      filterYear.value = years.has(selectedYear) ? selectedYear : '';
      printable = !data.googleError;
      if (!printable) printStatus.textContent = 'Printing is unavailable while Google Form reports cannot be loaded.';
      applyArchiveFilters();
      status.textContent = data.reports.length ? `Loaded ${data.reports.length} ${scope}report(s).` : `No ${scope}reports are available.`;
      if (data.googleError) status.textContent += ` ${data.googleError}`;
    } catch (error) {
      status.textContent = error.message || 'Reports could not be loaded.';
    } finally {
      load.disabled = false;
    }
  });
  if (load.dataset?.autoLoad === 'true') load.click();
})();
