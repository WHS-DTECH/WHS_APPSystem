const UPDATED_AT = '2026-12-03T06:13:30.000Z';
const escape = (value) => String(value).replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[char]));

function renderShell({ baseUrl, coreUrl, standalone, canViewDepartment = false, activeView = 'my-work', now = new Date() }) {
  const asset = (file) => escape(baseUrl + 'framework/' + file);
  const monthYear = new Intl.DateTimeFormat('en-NZ', {
    month: 'long', year: 'numeric', timeZone: 'Pacific/Auckland'
  }).format(now);
  const updated = new Intl.DateTimeFormat('en-NZ', {
    day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Pacific/Auckland'
  }).format(new Date(UPDATED_AT));
  const title = 'WHS Learning Area Manager';
  const selectedView = canViewDepartment && activeView === 'department' ? 'department' : 'my-work';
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

  <section class="la-search-panel" aria-label="Find anything">
    <label for="la-search"><span>Find anything</span>
      <input id="la-search" type="search" maxlength="120" placeholder="Tasks, subjects, staff, terms or resources" autocomplete="off">
    </label>
    <p id="la-search-status" role="status" aria-live="polite">Search will cover connected team work, Trello tasks and resources. No search sources are connected yet.</p>
  </section>

  <div class="la-view-bar">
    <nav class="la-view-switch" aria-label="Work view">
      ${viewLink('my-work', 'My Dept Work')}
      ${canViewDepartment ? viewLink('department', 'Department Overview') : ''}
    </nav>
    <p>${canViewDepartment ? 'Department Overview is available to assigned Lead Teachers and global administrators.' : 'Your assigned work will appear here.'}</p>
  </div>

  <section id="my-work-view" class="la-view" aria-labelledby="my-work-heading"${selectedView === 'my-work' ? '' : ' hidden'}>
    <div class="la-section-heading"><div><p class="la-eyebrow">Your workload</p><h2 id="my-work-heading">My Dept Work</h2></div></div>
    <p class="la-view-note">Connected work will show its owner, due date and a direct link to the record.</p>
    <div class="la-work-grid">
      ${workSection('due-soon', 'Due soon', 'No connected tasks due soon.')}
      ${workSection('in-progress', 'In progress', 'No connected work in progress.')}
      ${workSection('returned', 'Returned for changes', 'Nothing has been returned for changes.')}
    </div>
  </section>

  ${canViewDepartment ? `<section id="department-view" class="la-view" aria-labelledby="department-heading"${selectedView === 'department' ? '' : ' hidden'}>
    <div class="la-section-heading"><div><p class="la-eyebrow">HOLA view</p><h2 id="department-heading">Department Overview</h2></div></div>
    <p class="la-view-note">Connected work will show its owner, due date and a direct link to the record.</p>
    <div class="la-work-grid">
      ${workSection('ready-review', 'Ready for review', 'No connected work is awaiting review.')}
      ${workSection('overdue', 'Overdue', 'No connected overdue work.')}
      ${workSection('blocked', 'Blocked', 'No connected work is marked blocked.')}
    </div>
  </section>` : ''}

  <section class="la-panel" aria-labelledby="subjects-heading">
    <div class="la-section-heading"><div><p class="la-eyebrow">Browse by learning area</p><h2 id="subjects-heading">Subjects</h2></div></div>
    <div class="la-subject-list" role="group" aria-label="Filter by subject">
      <button type="button" class="la-subject is-active" data-subject="all" aria-pressed="true">All subjects</button>
      ${['FOOD', 'DTECH', 'TEXT', 'DVC', 'WOOD'].map((subject) =>
        `<button type="button" class="la-subject" data-subject="${subject}" aria-pressed="false">${subject}</button>`).join('')}
    </div>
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
  </section>

  <section class="la-panel" aria-labelledby="department-tasks-heading">
    <div class="la-section-heading"><div><p class="la-eyebrow">Team management</p><h2 id="department-tasks-heading">Department Tasks</h2></div></div>
    <p class="la-empty">These are examples, not assigned tasks. Department task records are not connected yet.</p>
    <div class="la-task-grid">
      <a class="la-task-card la-task-link" href="${escape(coreUrl)}/launchpad/apps/whs-unit-library"><h3>Curriculum and course planning</h3><p>Example task: Review the Year 10 WOOD unit plan</p><span>Open WHS Unit Library</span></a>
      <a class="la-task-card la-task-link" href="${escape(coreUrl)}/launchpad/apps/whs-assessment-manager"><h3>Assessment and moderation</h3><p>Example task: Confirm the internal moderation schedule</p><span>Open Assessment Manager</span></a>
      <a class="la-task-card la-task-link" href="${escape(coreUrl)}/launchpad/apps/whs-techstudent-tracker"><h3>Reporting and awards</h3><p>Example task: Complete the report audit for each subject</p><span>Open Student Tracker / Awards</span></a>
      <a class="la-task-card la-task-link" href="${escape(baseUrl)}staff-development"><h3>Staff development and PGC</h3><p>Example task: Complete Term 1 lesson observations</p><span>Open staff development</span></a>
      <article class="la-task-card"><h3>Department operations</h3><p>Example task: Collect equipment requests from each subject</p></article>
    </div>
  </section>

  <p class="la-connection-note">${standalone ? 'Development only. ' : ''}No task records are connected. External Trello and Teacher Planner records will remain read-only.</p>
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

module.exports = { renderShell, UPDATED_AT };
