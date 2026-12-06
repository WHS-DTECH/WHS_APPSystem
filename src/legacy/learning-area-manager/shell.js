const UPDATED_AT = '2026-12-03T06:13:30.000Z';
const escape = (value) => String(value).replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[char]));

function departmentTasks(baseUrl, coreUrl) {
  return [
    { title: 'Unit & Lesson Planning', example: 'Review the Year 10 WOOD unit plan', label: 'Open WHS Unit Library', url: coreUrl + '/launchpad/apps/whs-unit-library' },
    { title: 'Assessment and moderation', example: 'Confirm the internal moderation schedule', label: 'Open Assessment Manager', url: coreUrl + '/launchpad/apps/whs-assessment-manager' },
    { title: 'Reporting and awards', example: 'Complete the report audit for each subject', label: 'Open Student Tracker / Awards', url: coreUrl + '/launchpad/apps/whs-techstudent-tracker' },
    { title: 'Staff development and PGC', example: 'Complete Term 1 lesson observations', label: 'Open staff development', url: baseUrl + 'staff-development' }
  ];
}

function renderTeamHero({ baseUrl, coreUrl, heading, description, viewLabel, viewLinks, homeLink = '' }) {
  return `<section class="la-team-hero">
    <div class="la-team-intro">
      <p class="la-team-kicker">People first</p><h2>${escape(heading)}</h2>
      <p>${escape(description)}</p>
    </div>
    <div class="la-team-controls">
      ${viewLinks ? `<nav class="la-view-switch" aria-label="${escape(viewLabel)}">
        ${viewLinks}
      </nav>` : ''}
      <nav class="la-team-shortcuts" aria-label="Department task shortcuts">
        ${departmentTasks(baseUrl, coreUrl).map(task => `<a href="${escape(task.url)}">${escape(task.title)}</a>`).join('\n        ')}
        <a href="${escape(baseUrl + 'course-development')}">Disciplines &amp; Strands</a>
        <a href="${escape(baseUrl + 'budget-resources')}">Budget &amp; Resources</a>
        <a href="${escape(baseUrl + 'technology-publications')}">Tech Publications</a>
        <a href="${escape(baseUrl + 'health-safety')}">Health &amp; Safety</a>
      </nav>
    </div>
    ${homeLink}
  </section>`;
}

function renderSubjects(label = 'Filter by subject') {
  return `<div class="la-section-heading"><div><p class="la-eyebrow">Browse by learning area</p><h2 id="subjects-heading">Subjects</h2></div></div>
    <div class="la-subject-list" role="group" aria-label="${escape(label)}">
      <button type="button" class="la-subject is-active" data-subject="all" aria-pressed="true">All subjects</button>
      ${['FOOD', 'DTECH', 'TEXT', 'DVC', 'WOOD'].map(subject =>
        `<button type="button" class="la-subject" data-subject="${subject}" aria-pressed="false">${subject}</button>`).join('')}
    </div>`;
}

function renderPage({ baseUrl, coreUrl, standalone, title, body, heading = 'Staff development and PGC', script = false, documentScript = false, subjectScript = false, budgetScript = false, publicationScript = false, workScript = false, safetyScript = false, wide = false }) {
  const asset = file => escape(baseUrl + 'framework/' + file);
  const date = new Intl.DateTimeFormat('en-NZ', {
    day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Pacific/Auckland'
  }).format(new Date(UPDATED_AT));
  const month = new Intl.DateTimeFormat('en-NZ', {
    month: 'long', year: 'numeric', timeZone: 'Pacific/Auckland'
  }).format(new Date());
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)} | Learning Area Manager</title>
${standalone ? `<meta name="whs-global-control" content="${escape(coreUrl)}">` : ''}
<link rel="icon" type="image/png" href="${asset('whs-logo.png')}">
<link rel="stylesheet" href="${asset('account-controls.css')}">
<link rel="stylesheet" href="${asset('module-shell.css')}">
<link rel="stylesheet" href="${asset('learning-area-manager.css')}">
</head><body class="whs-module-shell">
<main class="whs-module-main la-home${wide ? ' la-profile-page' : ''}">
  <header class="la-brand">
    <img src="${asset('whs-logo.png')}" alt="Westland High School" width="72" height="72">
    <div><p class="la-eyebrow">Learning Area Manager</p><h1>${escape(heading)}</h1></div>
    ${standalone ? '<p class="la-development-label">Development workspace</p>' : ''}
  </header>
  ${body}
</main>
<footer class="whs-module-footer"><p>&copy; ${escape(month)} Westland High School</p>
<p>Last Updated: <time datetime="${UPDATED_AT}">${escape(date)}</time></p>
<p><a href="${escape(coreUrl)}/contact">Contact Web Master</a></p></footer>
${script ? `<script src="${asset('staff-development.js')}" defer></script>` : ''}
${documentScript ? `<script src="${asset('pgc-documents.js')}" defer></script>` : ''}
${subjectScript ? `<script src="${asset('learning-area-manager.js')}" defer></script>` : ''}
${budgetScript ? `<script src="${asset('monty-finance.js')}" defer></script>` : ''}
${publicationScript ? `<script src="${asset('publications.js')}" defer></script>` : ''}
${workScript ? `<script src="${asset('department-work.js')}" defer></script>` : ''}
${safetyScript ? `<script src="${asset('health-safety.js')}" defer></script>` : ''}
${standalone ? `<script src="${asset('global-nav.js')}" defer></script>` : ''}
</body></html>`;
}

function renderCourseDevelopment({ baseUrl, coreUrl, standalone }) {
  const body = `
  <a class="la-back-link" href="${escape(baseUrl)}">&larr; Learning Area Manager</a>
  <section class="la-panel" aria-labelledby="subjects-heading">
    ${renderSubjects('Choose a subject')}
    <p id="la-subject-status" class="la-help" role="status" aria-live="polite" data-context="course">Choose a subject. Disciplines &amp; Strands resources are not connected yet.</p>
  </section>
  <section class="la-panel" aria-labelledby="course-development-heading">
    <h2 id="course-development-heading">Disciplines &amp; Strands resources</h2>
    <ul>
      <li>Learning Site</li>
      <li>Practical HUB</li>
      <li>Workbook</li>
      <li>Textbook</li>
      <li>Newsletter</li>
      <li>School magazine</li>
      <li>Budgets</li>
      <li>Health &amp; Safety</li>
    </ul>
  </section>`;
  return renderPage({ baseUrl, coreUrl, standalone, title: 'Disciplines & Strands', heading: 'Disciplines & Strands', body, subjectScript: true });
}

function renderHealthSafety({ baseUrl, coreUrl, standalone }) {
  const strands = [
    { id: 'wood', label: 'WOOD / DVC', description: 'Machines and guards, tools, dust extraction and protective equipment.' },
    { id: 'food', label: 'FOOD', description: 'Food hygiene, allergens, knives, heat and cleaning chemicals.' },
    { id: 'text', label: 'TEXT', description: 'Sewing machines, irons, needles and cutting tools.' },
    { id: 'dtech', label: 'DTECH / COMP', description: 'Electrical equipment and, where used, soldering, 3D printers and laser cutters.' }
  ];
  const resources = `<div class="la-safety-grid">
      <article class="la-safety-card"><h3>Safe operating procedures</h3><p>Current procedures for machines, rooms and activities, including owners and review dates.</p><span class="la-safety-unavailable">School resources not connected</span></article>
      <article class="la-safety-card"><h3>Student instruction &amp; competency</h3><p>Induction, supervision expectations and existing competency records. Keep student information in its authorised system.</p><span class="la-safety-unavailable">School resources not connected</span></article>
      <article class="la-safety-card"><h3>Equipment &amp; room checks</h3><p>Pre-use checks, maintenance records and out-of-service procedures. Report hazards in GoNoGo.</p><span class="la-safety-unavailable">School resources not connected</span></article>
      <article class="la-safety-card"><h3>Substances &amp; emergencies</h3><p>Safety data sheets, storage, first aid, fire and evacuation procedures.</p><span class="la-safety-unavailable">School resources not connected</span></article>
    </div>`;
  const body = `
  <a class="la-back-link" href="${escape(baseUrl)}">&larr; Learning Area Manager</a>
  ${renderTeamHero({
    baseUrl, coreUrl, heading: 'Your team, in one place.',
    description: 'Find your department work and access the tools that support your team.',
    viewLabel: 'Work view',
    viewLinks: `<a class="la-view-link" href="${escape(baseUrl + '?view=department')}">Department Overview</a>`
  })}
  <section class="la-safety-intro" aria-labelledby="health-safety-heading">
    <div><p class="la-eyebrow">Technology team</p><h2 id="health-safety-heading">A safer space to learn and create</h2>
      <p>Find the right starting point, plan your checks and keep safety work visible across the team.</p></div>
    <nav class="la-safety-jumps" aria-label="Health and Safety sections">
      <a href="#safety-report">Report or respond</a><a href="#safety-strands">Safety by strand</a>
      <a href="#safety-resources">Resources</a><a href="#safety-tracking">Team tracking</a>
    </nav>
  </section>
  <section class="la-safety-report" id="safety-report" aria-labelledby="safety-report-heading">
    <div><p class="la-safety-kicker">First things first</p><h2 id="safety-report-heading">Report or respond</h2>
      <p>For immediate danger, make the area safe if you can and follow the school emergency procedure. Call 111 in an emergency.</p>
      <p>Report incidents, near misses and hazards using GoNoGo. Urgent notification to school leadership and any required regulator notification must not wait for a GoNoGo entry.</p></div>
    <div class="la-safety-report-links">
      <a class="la-safety-primary" href="https://gonogo.knack.com/westland-high-school#7yfnas6s/" target="_blank" rel="noopener noreferrer">Report an incident in GoNoGo</a>
      <a href="https://gonogo.knack.com/westland-high-school#incident-register" target="_blank" rel="noopener noreferrer">GoNoGo admin login</a>
      <small>GoNoGo is the school-wide register. This page does not copy its reports.</small>
    </div>
  </section>
  <div class="la-safety-columns">
  <div class="la-safety-information">
  <section class="la-safety-section" id="safety-strands" aria-labelledby="safety-strands-heading">
    <p class="la-eyebrow">Choose your area</p><h2 id="safety-strands-heading">Safety by strand</h2>
    <p>Use your school-approved procedures for the equipment and activities actually in use.</p>
    <div class="la-safety-tabs" role="tablist" aria-label="Technology safety strands">
      ${strands.map((strand, index) => `<button type="button" id="safety-tab-${strand.id}" role="tab" data-safety-tab aria-controls="safety-panel-${strand.id}" aria-selected="${index === 0}"${index ? ' tabindex="-1"' : ''}>${strand.label}</button>`).join('\n      ')}
    </div>
    <div id="safety-resources">
      ${strands.map((strand, index) => `<section class="la-safety-tab-panel" id="safety-panel-${strand.id}" role="tabpanel" aria-labelledby="safety-tab-${strand.id}" tabindex="0"${index ? ' hidden' : ''}>
        <p class="la-safety-strand-description">${strand.description}</p>
        <h3>Safety resources</h3>
        <p>School-approved resource links have not been supplied yet. Follow existing school procedures in the meantime.</p>
        ${resources}
      </section>`).join('\n      ')}
    </div>
    <p class="la-safety-reference">Reference: <a href="https://www.legislation.govt.nz/act/public/2015/70/en/latest/" target="_blank" rel="noopener noreferrer">Health and Safety at Work Act 2015</a>. Have the school health and safety lead review local procedures; this page does not establish compliance.</p>
  </section>
  </div>
  <section class="la-safety-section" id="safety-tracking" aria-labelledby="safety-tracking-heading" data-api="${escape(baseUrl + 'api/health-safety/actions')}">
    <p class="la-eyebrow">Department overview</p><h2 id="safety-tracking-heading">Team safety tracking</h2>
    <p>Track procedure reviews, equipment checks and staff training. Technology staff can add and update these actions. Do not enter incident reports or student details here.</p>
    <p id="safety-status" class="la-safety-status" role="status" aria-live="polite">Loading team tracking...</p>
    <button type="button" class="la-safety-reload" id="safety-reload">Reload tracking</button>
    <div id="safety-dashboard" class="la-safety-dashboard" hidden></div>
    <div id="safety-records"></div>
    <form id="safety-form" class="la-safety-form" hidden>
      <h3 id="safety-form-heading">Add an action</h3>
      <div class="la-safety-fields">
        <label>Category<select name="category" required><option value="procedure">Procedure review</option><option value="equipment">Equipment check</option><option value="training">Staff training</option></select></label>
        <label>Action<input name="title" maxlength="160" required></label>
        <label>Owner<input name="owner" maxlength="120" required></label>
        <label>Due date<input name="due" type="date" required></label>
        <label>Status<select name="status"><option value="open">Open</option><option value="completed">Completed</option></select></label>
        <label class="la-safety-notes">Notes (optional)<input name="notes" maxlength="500"></label>
      </div>
      <div class="la-safety-form-actions"><button type="submit">Save action</button><button type="button" id="safety-cancel" hidden>Cancel edit</button></div>
    </form>
  </section>
  </div>`;
  return renderPage({ baseUrl, coreUrl, standalone, title: 'Health & Safety', heading: 'Health & Safety', body, safetyScript: true, wide: true });
}

function renderTechnologyPublications({ baseUrl, coreUrl, standalone }) {
  const body = `
  <a class="la-back-link" href="${escape(baseUrl)}">&larr; Learning Area Manager</a>
  ${renderTeamHero({
    baseUrl, coreUrl, heading: 'Your team, in one place.',
    description: 'Find your department work and access the tools that support your team.',
    viewLabel: 'Work view',
    viewLinks: `<a class="la-view-link" href="${escape(baseUrl + '?view=department')}">Department Overview</a>`
  })}
  <section class="la-panel" aria-labelledby="publications-newsletters-heading">
    <h2 id="publications-newsletters-heading">Newsletters</h2>
    <p>Prepare Technology contributions for school newsletters.</p>
    <p class="la-empty">No newsletter source-file links have been added yet.</p>
  </section>
  <section class="la-panel la-publications-panel" aria-labelledby="publications-magazine-heading">
    <h2 id="publications-magazine-heading">School Magazine</h2>
    <p>Pounamu School Magazine. Staff work stays in Technology working folders; the HOLA manually files approved work in Pounamu.</p>
    <p><a href="${escape(baseUrl + 'publication-submissions?year=2027')}">Open Staff Submission Portal</a></p>
    ${publicationContent(baseUrl, false)}
  </section>`;
  return renderPage({ baseUrl, coreUrl, standalone, title: 'Technology Publications', heading: 'Technology Publications', body, publicationScript: true, wide: true });
}

function renderPublicationTabs(baseUrl, departmentWork = false) {
  const audit = departmentWork ? baseUrl + 'technology-publications' : '';
  return `<nav class="la-budget-tabs" aria-label="School magazine views">
    <a id="pub-audit-tab" href="${escape(audit + '?tab=audit')}">Publication Audit</a><a id="pub-sources-tab" href="${escape(audit + '?tab=sources')}">Source Links</a>
    <a id="pub-dept-work" href="${escape(baseUrl + 'technology-publications/my-dept-work')}"${departmentWork ? ' class="is-active" aria-current="page"' : ' hidden'}>My DEPT Work</a>
  </nav>`;
}

function publicationContent(baseUrl, portal) {
  return `<div id="la-publications" data-base="${escape(baseUrl)}" data-portal="${portal}">
    <div class="la-document-actions">
      <label>Contribution year <select id="pub-year"><option>2026</option><option>2027</option></select></label>
      <button type="button" id="pub-connect">Connect school Google account</button>
      <button type="button" id="pub-refresh">${portal ? 'Reload contributions' : 'Check documents / refresh audit'}</button>
      ${portal ? '<button type="button" id="pub-story">Save a story for later</button>' : ''}
    </div>
    <p class="la-help">Each staff member connects their own school Google account. Google requests Drive access so this portal can save files; server-side uploads are restricted to the Technology working archive. Existing permissions are not changed.</p>
    <p id="pub-status" role="status" aria-live="polite">Loading contributions...</p>
    <p id="pub-deadline"></p>
    ${portal ? '' : renderPublicationTabs(baseUrl)}
    <section id="pub-audit"><h3>${portal ? 'Your assigned contributions and saved stories' : 'Publication Audit'}</h3>
      <p id="pub-summary"></p><div id="pub-table" class="la-budget-scroll"></div>
    </section>
    <section id="pub-sources" hidden><h3>Source Links</h3><div id="pub-source-links"></div>
      ${portal ? '' : `<form id="pub-tech-source-form" class="la-publication-form" hidden>
        <h4>Tech Event Summary for the selected publication year</h4>
        <p>The builder reads Top10 only. Each event needs a unique ID; the spreadsheet is never changed by the builder.</p>
        <label>Tech Event Summary spreadsheet ID (blank for no source)<input id="pub-tech-source-id" maxlength="200"></label>
        <div class="la-document-actions"><button type="submit">Save Tech Event Summary source</button></div>
      </form>`}
    </section>
    <section id="pub-detail" class="la-panel" aria-label="Contribution details" hidden></section>
    ${portal ? '' : `<details id="pub-settings" hidden><summary>School deadline and HOLA email settings</summary>
      <p>Alerts are disabled until settings are saved, a test email is successfully delivered, and you explicitly enable them. Current working drafts and Pounamu copies are checked. Email reports only new or changed findings where a document contains images but its folder has no separate JPG/PNG/TIF files. Unchanged findings never generate repeat emails; uncertain matches remain in the audit.</p>
      <form id="pub-settings-form" class="la-publication-form">
        <label>School deadline (New Zealand time)<input id="pub-school-deadline" type="datetime-local"></label>
        <label>Pounamu Technology submission folder ID (read-only audit source)<input id="pub-editor-folder" maxlength="200"></label>
        <label>Verified HOLA recipient<input id="pub-recipient" type="email" required readonly></label>
        <label>Test recipient<input id="pub-test-recipient" type="email" required></label>
        <label><input id="pub-alerts" type="checkbox"> Enable change-only HOLA alerts (documents checked hourly)</label>
        <div class="la-document-actions"><button type="submit">Save settings</button>
          <button type="button" id="pub-preview-email">Preview email</button><button type="button" id="pub-test-email">Send test email</button></div>
      </form><pre id="pub-email-preview" class="la-publication-preview" hidden></pre>
    </details>`}
    <noscript>Enable JavaScript to view contributions and save publication work.</noscript>
  </div>`;
}

function renderPublicationPortal({ baseUrl, coreUrl, standalone }) {
  const body = `<a class="la-back-link" href="${escape(baseUrl + 'technology-publications')}">&larr; Technology Publications</a>
    <section class="la-panel la-publications-panel"><h2>Pounamu Staff Submission Portal</h2>
    <p>Save your text today and add separate photos later to the same contribution. Submitting puts it in the HOLA's review queue, not in Pounamu.</p>
    ${publicationContent(baseUrl, true)}</section>`;
  return renderPage({ baseUrl, coreUrl, standalone, title: 'Staff Submission Portal', heading: 'Staff Submission Portal', body, publicationScript: true, wide: true });
}

function renderBudgetResources({ baseUrl, coreUrl, standalone, activeTab = 'dtech' }) {
  const tabs = [
    ['dtech', 'DTECH'], ['text', 'TEXT'], ['food', 'FOOD'], ['wood', 'WOOD'], ['sources', 'Source Files']
  ];
  const selectedTab = tabs.find(([id]) => id === activeTab) || tabs[0];
  const disciplineTab = selectedTab[0] === 'sources' ? tabs[0] : selectedTab;
  const montyYears = [
    { year: 2026, reports: [
      ['2026-10-05', '1pfZAT8HMZEjm__fqPhBdO1LydtWhIpab'],
      ['2026-09-10', '1c5YJ9X_9M9rGv-OmpiBSa7gL80PYxhT2'],
      ['2026-08-11', '1xnWIq-Al1vHsV5BNbJ7cxYvjnitL5sOB'],
      ['2026-06-17', '1mqqlS-Voe2HiK53fJRE-KAJI5lOR7Fj2'],
      ['2026-05-13', '1tTC3v01KsXnA76K1UaiADLYfHIy4o2_p'],
      ['2026-04-18', '1tuG6QzQt77ajE8yaJLmH9XBiF78XqnJi']
    ] }
  ];
  const rows = [
    { discipline: 'TEXT', budgets: [
      [['Textiles budget spreadsheet', '1J8jq9cS8w_0WoYFKinXwt4XfN-vjGP_n']],
      [['Textiles budget spreadsheet', '1m9tUGei2VNz12YD4Zk94pHk8vJBuzyJt']]
    ] },
    { discipline: 'WOOD/DVC', budgets: [
      [['Hard Materials budget spreadsheet', '1XhRnV_sX86ZKuZOIbz5guYPrAmBl4TCS']],
      [['Hard Materials Tech budget spreadsheet', '1TUite42F848QheNX9xq4qPxsyluB7a2D']]
    ] },
    { discipline: 'DTECH', budgets: [
      [
        ['Digital Technology budget spreadsheet', '1AdYPUEQx_wbhDesZtiHXCNZ1ShtLu9Pe'],
        ['DTECH working budget plan', '1QffU7VDs-8_eGpgSMOzPROVDPTPfYZfQDHydI3WFfxk'],
        ['DTECH master capital items request form', '18u1RLwuWrqljtQjITOwY_r2MPis66Wiar8Il0RCMB0A']
      ],
      [
        ['Digital Technology budget spreadsheet', '1MrZy1jeergwWZ70zGxay1NYiLwwbIfj4'],
        ['DTECH working budget plan', '1vNtpwpcRVkLyLjwX-Ep5q3-AkzQWoWum6FKERkiJwDg'],
        ['DTECH master budget application form', '1uY3w5mICy2MiC5BnzrEzKdN4-zlVj_wVP4XTG3hT0cc']
      ]
    ] },
    { discipline: 'FOOD', budgets: [
      [
        ['Food budget spreadsheet', '1yux8VLMNw3I0iKVCRj3minaY8izaiyEl'],
        ['Capital request \u2014 Food Room Fridge', '1ZMBcEQbsViZGFByxYwzqZ8LAQ0sDuB_otlAvix0trTg']
      ],
      [['Food budget spreadsheet', '1K24al2su0i6G1MKYIMn9F3ay8y1iCgpE']]
    ] }
  ];
  const sourceFiles = `
  <section class="la-panel" aria-labelledby="budget-resources-heading">
    <h2 id="budget-resources-heading">Budget &amp; Resources</h2>
    <div class="la-budget-scroll">
      <table class="la-budget-table" aria-labelledby="budget-resources-heading">
        <thead><tr><th scope="col">Disciplines</th><th scope="col">Budgets 2026</th><th scope="col">Budgets 2027</th></tr></thead>
        <tbody>
          ${rows.map(row => `<tr><th scope="row">${escape(row.discipline)}</th>${row.budgets.map(files =>
            `<td>${files.map(([label, id]) => `<a href="https://docs.google.com/spreadsheets/d/${escape(id)}/edit">${escape(label)}</a>`).join('\n')}</td>`
          ).join('')}</tr>`).join('\n          ')}
        </tbody>
      </table>
    </div>
  </section>
  <section class="la-panel la-monty-reports" aria-labelledby="monty-reports-heading">
    <h2 id="monty-reports-heading">MONTY Finance Reports</h2>
    <p>Reports are listed by year folder, newest received date first. Links open the original PDFs in Google Drive.</p>
    ${montyYears.map(({ year, reports }) => `
    <h3>${escape(year)}</h3>
    <ul>
      ${reports.map(([date, id]) => `<li><a href="https://drive.google.com/file/d/${escape(id)}/view">MONTY Budget Holder Report - received ${escape(date)}.pdf</a></li>`).join('\n      ')}
    </ul>`).join('')}
    <p><a href="https://drive.google.com/drive/folders/1M2A2nsd-IZtApEnu2GDbKXkXEFKU0cWj">Open budget folders in Google Drive</a></p>
  </section>`;
  const body = `
  <a class="la-back-link" href="${escape(baseUrl)}">&larr; Learning Area Manager</a>
  <section class="la-budget-controls" aria-label="MONTY Google Drive connection">
    <div class="la-document-actions">
      <button type="button" id="la-monty-connect">Connect Google Drive</button>
      <button type="button" id="la-monty-refresh" disabled>Refresh</button>
    </div>
    <p id="la-monty-status" class="la-help" role="status" aria-live="polite">Preparing Google Drive connection...</p>
    <noscript>Enable JavaScript to connect Google Drive and read the latest MONTY summary.</noscript>
  </section>
  <div class="la-budget-pages">
    <nav class="la-budget-tabs" aria-label="Budget &amp; Resources pages">
      ${tabs.map(([id, label]) => `<a href="${escape(baseUrl + 'budget-resources?tab=' + id)}"${id === selectedTab[0] ? ' class="is-active" aria-current="page"' : ''}>${escape(label)}</a>`).join('\n      ')}
    </nav>
    <div class="la-budget-sheet">
      <section id="la-budget-workspace" class="la-budget-workspace" aria-labelledby="budget-workspace-heading"${selectedTab[0] === 'sources' ? ' hidden' : ''}>
        <h2 id="budget-workspace-heading">${escape(disciplineTab[1])}</h2>
        <div id="la-monty-summary" data-discipline="${escape(disciplineTab[0])}" data-api="${escape(baseUrl + 'api/budget/monty/')}">
          <h3>MONTY finance summary</h3>
          <p>Connect your school Google account to read the newest MONTY report you can access. Figures refresh when you switch disciplines or choose Refresh.</p>
          <div id="la-monty-content"></div>
        </div>
      </section>
      <div id="la-budget-sources" class="la-budget-sources"${selectedTab[0] !== 'sources' ? ' hidden' : ''}>${sourceFiles}</div>
    </div>
  </div>`;
  return renderPage({ baseUrl, coreUrl, standalone, title: 'Budget & Resources', heading: 'Budget & Resources', body,
    budgetScript: true });
}

function renderShell({ baseUrl, coreUrl, standalone, activeView = 'department', showStaffOverview = false, now = new Date() }) {
  const asset = (file) => escape(baseUrl + 'framework/' + file);
  const monthYear = new Intl.DateTimeFormat('en-NZ', {
    month: 'long', year: 'numeric', timeZone: 'Pacific/Auckland'
  }).format(now);
  const updated = new Intl.DateTimeFormat('en-NZ', {
    day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Pacific/Auckland'
  }).format(new Date(UPDATED_AT));
  const title = 'WHS Learning Area Manager';
  const selectedView = activeView === 'department' ? 'department' : 'my-work';
  const viewLink = (view, label) => `<a class="la-view-link${selectedView === view ? ' is-active' : ''}" href="?view=${view}"${selectedView === view ? ' aria-current="page"' : ''}>${label}</a>`;
  const workSection = (id, heading, message) => `
    <section class="la-work-card" aria-labelledby="${id}-heading">
      <h3 id="${id}-heading">${heading}</h3>
      <p class="la-empty" data-empty-state>${message}</p>
    </section>`;
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)} | WHS APPSystem</title>
${standalone ? `<meta name="whs-global-control" content="${escape(coreUrl)}">` : ''}
<link rel="icon" type="image/png" href="${asset('whs-logo.png')}">
<link rel="stylesheet" href="${asset('account-controls.css')}">
<link rel="stylesheet" href="${asset('module-shell.css')}">
<link rel="stylesheet" href="${asset('learning-area-manager.css')}">
</head><body class="whs-module-shell">
<main class="whs-module-main la-home" aria-label="${escape(title)}">
  <header class="la-brand">
    <img src="${asset('whs-logo.png')}" alt="Westland High School" width="72" height="72">
    <div><p class="la-eyebrow">Core Administration</p><h1>Learning Area Manager</h1></div>
    ${standalone ? '<p class="la-development-label">Development workspace</p>' : ''}
  </header>

  ${renderTeamHero({
    baseUrl, coreUrl, heading: 'Your team, in one place.',
    description: 'Find your department work and access the tools that support your team.',
    viewLabel: 'Work view',
    viewLinks: viewLink('department', 'Department Overview'),
    homeLink: `<a class="la-team-home${selectedView === 'my-work' ? ' is-active' : ''}" href="?view=my-work" aria-label="My Dept Work" title="My Dept Work"${selectedView === 'my-work' ? ' aria-current="page"' : ''}><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 8h12l-2 7H7L5 8Zm12 0 4-3M7 15l-2 3m10-3 2 3"/><circle cx="5" cy="19" r="2"/></svg></a>`
  })}

  <section id="my-work-view" class="la-view" aria-labelledby="my-work-heading"${selectedView === 'my-work' ? '' : ' hidden'}>
    <div class="la-section-heading"><div><p class="la-eyebrow">Your workload</p><h2 id="my-work-heading">My Dept Work</h2></div></div>
    <p class="la-view-note">Connected work will show its owner, due date and a direct link to the record.</p>
    <div class="la-work-grid">
      ${workSection('due-soon', 'Due soon', 'No connected tasks due soon.')}
      ${workSection('in-progress', 'In progress', 'No connected work in progress.')}
      ${workSection('returned', 'Returned for changes', 'Nothing has been returned for changes.')}
    </div>
  </section>

  <section id="department-view" class="la-view" aria-labelledby="department-heading"${selectedView === 'department' ? '' : ' hidden'}>
    <div class="la-section-heading"><div><h2 id="department-heading">Department Overview</h2></div></div>
    <div class="la-overview-grid">
      ${showStaffOverview && selectedView === 'department' ? `<aside class="la-panel la-checklist-panel" id="la-checklist-panel" aria-labelledby="la-checklist-heading" hidden>
        <div class="la-checklist-toolbar">
          <h3 id="la-checklist-heading" tabindex="-1">Staff checklist</h3>
          <button type="button" id="la-checklist-close" aria-label="Close checklist">Close</button>
        </div>
        <p id="la-checklist-status" class="la-help" role="status" aria-live="polite"></p>
        <div id="la-checklist-items"></div>
        <div class="la-checklist-toolbar">
          <button type="button" id="la-checklist-refresh">Refresh checklist</button>
          <a id="la-checklist-trello" target="_blank" rel="noopener noreferrer">Open in Trello</a>
        </div>
      </aside>` : ''}
      ${showStaffOverview && selectedView === 'department' ? `<aside class="la-panel la-checklist-panel la-strand-panel" id="la-strand-panel" aria-labelledby="la-strand-heading" hidden>
        <div class="la-checklist-toolbar">
          <h3 id="la-strand-heading" tabindex="-1">Strand Overview</h3>
          <button type="button" id="la-strand-close" aria-label="Close Strand Overview">Close</button>
        </div>
        <div id="la-strand-summary" data-api="${escape(baseUrl + 'api/strand-overview/budgets')}" data-budget-url="${escape(baseUrl + 'budget-resources')}"
          data-publications-api="${escape(baseUrl + 'api/strand-overview/publications')}" data-publications-url="${escape(baseUrl + 'technology-publications')}">
          <section class="la-checklist-group" aria-labelledby="la-strand-tasks-heading">
            <h4 id="la-strand-tasks-heading">Tasks</h4>
            <a class="la-checklist-item la-strand-budget" id="la-strand-budget" href="${escape(baseUrl + 'budget-resources?tab=dtech')}" aria-live="polite">Budget - % unavailable</a>
            <section class="la-strand-magazine-card" aria-labelledby="la-strand-magazine-heading">
              <h5 id="la-strand-magazine-heading">School Magazine <span id="la-strand-magazine-year"></span></h5>
              <div id="la-strand-magazine-details" aria-live="polite"><p class="la-help">Status not yet loaded.</p></div>
              <a id="la-strand-magazine" href="${escape(baseUrl + 'technology-publications')}">Open Publication Audit</a>
            </section>
          </section>
          <p id="la-strand-status" class="la-help" role="alert" hidden></p>
          <p id="la-strand-magazine-status" class="la-help" role="alert" hidden></p>
          <noscript>Enable JavaScript to open Strand Overview and load budgets and School Magazine statuses.</noscript>
        </div>
      </aside>` : ''}
      <section class="la-panel" aria-labelledby="overview-members-heading">
        <h3 id="overview-members-heading">Learning Area Team</h3>
        ${showStaffOverview && selectedView === 'department' ? `<section class="la-staff-overview" id="la-staff-overview" aria-labelledby="la-staff-overview-heading" data-api="${escape(baseUrl + 'api/staff-overview')}">
          <h4 id="la-staff-overview-heading">Staff Overview</h4>
          <p class="la-help" id="la-staff-overview-status" role="status" aria-live="polite">Loading Staff Overview...</p>
          <div class="la-staff-overview-cards" id="la-staff-overview-cards"></div>
          <button class="la-staff-overview-retry" id="la-staff-overview-retry" type="button" hidden>Retry</button>
        </section>` : ''}
      </section>
      <section class="la-panel" aria-labelledby="overview-disciplines-heading">
        <h3 id="overview-disciplines-heading">Disciplines/Strands</h3>
        ${showStaffOverview && selectedView === 'department' ? `<section class="la-staff-overview" aria-labelledby="la-strand-list-heading">
          <h4 id="la-strand-list-heading">Strand Overview</h4>
          <div class="la-staff-overview-cards">
            ${[['text', 'TEXT'], ['food', 'FOOD'], ['dtech', 'DTECH'], ['wood', 'WOOD']].map(([id, label]) =>
              `<button type="button" class="la-staff-overview-card" data-strand="${id}" aria-controls="la-strand-panel" aria-expanded="false">${label}</button>`).join('\n            ')}
          </div>
        </section>` : ''}
      </section>
    </div>
  </section>

  ${selectedView === 'my-work' ? `<section class="la-panel" aria-labelledby="subjects-heading">
    ${renderSubjects()}
    <p id="la-subject-status" class="la-help" role="status" aria-live="polite">Choose a subject to focus its assignments, submissions and folders.</p>
    <div class="la-subject-grid">
      <section class="la-subject-card" aria-labelledby="assignments-heading">
        <h3 id="assignments-heading">Current assignments</h3>
        <p class="la-empty">No assignment records are connected yet.</p>
      </section>
      <section class="la-subject-card" aria-labelledby="submissions-heading">
        <h3 id="submissions-heading">Submissions awaiting review</h3>
        <p class="la-empty">No submission records are connected yet.</p>
      </section>
      <section class="la-subject-card" aria-labelledby="folders-heading">
        <h3 id="folders-heading">Frequently used folders</h3>
        <p class="la-empty">No department folders have been added yet.</p>
      </section>
    </div>
  </section>` : ''}

  ${selectedView === 'my-work' ? `<section class="la-panel" aria-labelledby="department-tasks-heading">
    <div class="la-section-heading"><div><p class="la-eyebrow">Team management</p><h2 id="department-tasks-heading">Department Tasks</h2></div></div>
    <p class="la-empty">These are examples, not assigned tasks. Department task records are not connected yet.</p>
    <div class="la-task-grid">
      ${departmentTasks(baseUrl, coreUrl).map(task => `<a class="la-task-card la-task-link" href="${escape(task.url)}"><h3>${escape(task.title)}</h3><p>Example task: ${escape(task.example)}</p><span>${escape(task.label)}</span></a>`).join('\n      ')}
    </div>
  </section>` : ''}

  ${selectedView === 'my-work' ? `<p class="la-connection-note">${standalone ? 'Development only. ' : ''}No task records are connected. External Trello and Teacher Planner records will remain read-only.</p>` : ''}
</main>
<footer class="whs-module-footer">
<p>&copy; ${escape(monthYear)} Westland High School</p>
<p>Last Updated: <time datetime="${UPDATED_AT}">${escape(updated)}</time></p>
<p><a href="${escape(coreUrl)}/contact">Contact Web Master</a></p>
</footer>
<script src="${asset('learning-area-manager.js')}" defer></script>
${standalone ? `<script src="${asset('global-nav.js')}" defer></script>` : ''}
</body></html>`;
}

module.exports = { renderShell, renderPage, renderCourseDevelopment, renderHealthSafety, renderTechnologyPublications, renderPublicationPortal, renderBudgetResources, departmentTasks, renderTeamHero, renderPublicationTabs, UPDATED_AT };
