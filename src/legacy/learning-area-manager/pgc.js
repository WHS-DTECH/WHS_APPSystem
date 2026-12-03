const { UPDATED_AT, departmentTasks } = require('./shell');

const escape = value => String(value).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[char]));
const normalise = value => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
const staffCodeBadge = (person, large = false) => `<span class="la-avatar${large ? ' la-avatar-large' : ''}" role="img" aria-label="${person.code ? 'Staff code ' + escape(person.code) : 'Staff code unavailable'}">${person.code ? escape(person.code) : '&mdash;'}</span>`;
const profilePath = (baseUrl, id, filter) => escape(baseUrl + 'staff-development/profile/' + encodeURIComponent(id)
  + (filter ? '?department=' + encodeURIComponent(filter) : ''));

function departmentFilter(team, requested, useDefault = true) {
  const self = team.people.find(person => person.id === team.myId);
  const mine = team.departments.filter(name => self?.departments.some(item => normalise(item) === normalise(name)));
  const options = new Set(['all', ...team.departments.map(name => 'dept:' + name), ...(mine.length > 1 ? ['mine'] : [])]);
  const selected = typeof requested === 'string' && options.has(requested) ? requested
    : useDefault && mine.length === 1 ? 'dept:' + mine[0] : '';
  return { mine, selected };
}

function frame({ baseUrl, coreUrl, standalone, title, body, script = false, documentScript = false, wide = false }) {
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
    <div><p class="la-eyebrow">Learning Area Manager</p><h1>Staff development and PGC</h1></div>
    ${standalone ? '<p class="la-development-label">Development workspace</p>' : ''}
  </header>
  ${body}
</main>
<footer class="whs-module-footer"><p>&copy; ${escape(month)} Westland High School</p>
<p>Last Updated: <time datetime="${UPDATED_AT}">${escape(date)}</time></p>
<p><a href="${escape(coreUrl)}/contact">Contact Web Master</a></p></footer>
${script ? `<script src="${asset('staff-development.js')}" defer></script>` : ''}
${documentScript ? `<script src="${asset('pgc-documents.js')}" defer></script>` : ''}
${standalone ? `<script src="${asset('global-nav.js')}" defer></script>` : ''}
</body></html>`;
}

function memberCard(person, baseUrl, filter = '', hidden = false) {
  return `<article class="la-person-card" data-person data-name="${escape(person.name.toLowerCase())}" data-code="${escape(person.code.toLowerCase())}" data-departments="${escape(JSON.stringify(person.departments))}"${hidden ? ' hidden' : ''}>
  <div class="la-person-heading">${staffCodeBadge(person)}
    <div><h3>${escape(person.name)}</h3><p>${escape(person.departments.join(' / ') || 'Department not confirmed')}</p></div></div>
  <p class="la-person-status">PGC progress <span>Not connected</span></p>
  <a class="la-profile-link" href="${profilePath(baseUrl, person.id, filter)}">View profile <span aria-hidden="true">&rarr;</span></a>
</article>`;
}

function renderPgc({ baseUrl, coreUrl, standalone, team, canViewDepartment, activeView, requestedDepartment }) {
  const overview = canViewDepartment && activeView === 'department';
  const self = team.people.find(person => person.id === team.myId);
  const visible = team.people.filter(person => person.departments.some(name =>
    team.access.all || team.access.departments.some(item => normalise(item) === normalise(name))));
  const { mine, selected } = departmentFilter(team, requestedDepartment);
  const matches = person => selected === 'all' || (selected === 'mine'
    ? person.departments.some(name => mine.some(item => normalise(item) === normalise(name)))
    : selected.startsWith('dept:') && person.departments.some(name => normalise(name) === normalise(selected.slice(5))));
  const count = visible.filter(matches).length;
  const viewLink = (view, label) => `<a class="la-view-link${activeView === view ? ' is-active' : ''}" href="?view=${view}"${activeView === view ? ' aria-current="page"' : ''}>${label}</a>`;
  const body = `
  <a class="la-back-link" href="${escape(baseUrl)}">&larr; Learning Area Manager</a>
  <section class="la-team-hero">
    <div class="la-team-intro">
      <p class="la-team-kicker">People first</p><h2>${overview ? 'Your team, in one place.' : 'Your professional growth.'}</h2>
      <p>${overview ? 'Get to know where each team member is at, with a dedicated space for their professional growth.' : 'A personal space for your check-ins, observations, feedback and next steps.'}</p>
    </div>
    <div class="la-team-controls">
      <nav class="la-view-switch" aria-label="Staff development view">
        ${canViewDepartment ? viewLink('department', 'Department Overview') : ''}
        ${viewLink('my-work', 'My profile')}
      </nav>
      <nav class="la-team-shortcuts" aria-label="Department task shortcuts">
        ${departmentTasks(baseUrl, coreUrl).map(task => `<a href="${escape(task.url)}">${escape(task.title)}</a>`).join('\n        ')}
      </nav>
    </div>
  </section>
  ${overview ? `<section class="la-panel la-team-section" aria-labelledby="team-heading">
    <div class="la-section-heading"><div><p class="la-eyebrow">Your people</p><h2 id="team-heading">Team members</h2></div></div>
    <p class="la-view-note">Choose a person to open their profile. Team membership comes from current KAMAR staff and saved department assignments.</p>
    <div class="la-team-filters">
      <label>Find a team member<input type="search" id="team-search" placeholder="Search by name or staff code" autocomplete="off"></label>
      <label>Department<select id="team-department" data-my-departments="${escape(JSON.stringify(mine))}">
        <option value=""${selected ? '' : ' selected'}>Choose a department</option>
        ${mine.length > 1 ? `<option value="mine"${selected === 'mine' ? ' selected' : ''}>All my departments</option>` : ''}
        ${team.departments.map(name => `<option value="${escape('dept:' + name)}"${selected === 'dept:' + name ? ' selected' : ''}>${escape(name)}</option>`).join('')}
        <option value="all"${selected === 'all' ? ' selected' : ''}>All available departments</option>
      </select></label>
    </div>
    ${mine.length > 1 ? '<p class="la-help">Choose one of your departments, or show all your departments together.</p>' : ''}
    ${!mine.length ? '<p class="la-directory-warning" role="status">Your department could not be verified. Choose an available department or ask an administrator to review your assignment.</p>' : ''}
    ${team.unmatched ? '<p class="la-directory-warning" role="status">Some department assignments are conflicting or could not be matched uniquely to current staff. Ask a KAMAR administrator to review them.</p>' : ''}
    <p class="la-help" id="team-result-status" role="status" aria-live="polite">${selected ? `${count} team ${count === 1 ? 'member' : 'members'}` : 'Choose a department to see team members.'}</p>
    <div class="la-person-grid">${visible.map(person => memberCard(person, baseUrl, selected, !matches(person))).join('')}</div>
    <p id="team-no-results" class="la-empty"${selected && !count ? '' : ' hidden'}>No team members match these filters.</p>
  </section>` : `<section class="la-panel la-team-section" aria-labelledby="my-profile-heading">
    <div class="la-section-heading"><div><p class="la-eyebrow">Your space</p><h2 id="my-profile-heading">My profile</h2></div></div>
    ${self ? `<div class="la-person-grid">${memberCard(self, baseUrl)}</div>` : '<p class="la-empty">Your school sign-in could not be uniquely matched to a current KAMAR staff record. Ask an administrator to check your name and school email.</p>'}
  </section>`}
  <p class="la-connection-note">PGC progress is not connected yet. Documents can be imported from individual profiles; no observations, feedback or check-ins are inferred from the staff directory.</p>`;
  return frame({ baseUrl, coreUrl, standalone, title: 'Staff development and PGC', body, script: overview });
}

function renderProfile({ baseUrl, coreUrl, standalone, person, timetable, timetableError, team, requestedDepartment, documentTab = 'pgc', documentsAvailable = false }) {
  const section = (heading, description) => `<section class="la-profile-section"><div><h3>${heading}</h3><p>${description}</p></div><span class="la-status-pill">Not connected</span></section>`;
  const backFilter = team && (team.access.all || team.access.departments.length)
    ? departmentFilter(team, requestedDepartment, false).selected : '';
  const documentUrl = tab => `?document=${tab}${backFilter ? '&amp;department=' + encodeURIComponent(backFilter) : ''}`;
  const documentLink = (tab, label) => `<a href="${documentUrl(tab)}"${documentTab === tab ? ' class="is-active" aria-current="page"' : ''} data-document-tab="${tab}">${label}</a>`;
  const documentSection = (kind, heading, description) => `<section class="la-profile-section"><div><h3>${documentsAvailable ? `<a href="${documentUrl(kind)}#pgc-documents-heading" data-document-tab="${kind}" data-document-jump>${heading}</a>` : heading}</h3><p>${description}</p></div><span class="la-status-pill"${documentsAvailable ? ` id="la-${kind}-upload-status" role="status"` : ''}>${documentsAvailable ? 'Not checked' : 'Unavailable'}</span></section>`;
  const timetableContent = timetable ? `<p class="la-view-note">Current KAMAR upload: ${escape(timetable.year)}${timetable.term ? ' &middot; ' + escape(timetable.term) : ''}${timetable.uploadedOn ? ' &middot; uploaded ' + escape(timetable.uploadedOn) : ''}. A dash means no entry was supplied.</p>
    <div class="la-timetable-scroll"><table class="la-timetable"><thead><tr><th scope="col">Period</th>${['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'].map(day => `<th scope="col">${day}</th>`).join('')}</tr></thead>
      <tbody>${timetable.periods.map(period => `<tr><th scope="row">${escape(period.label)}</th>${period.cells.map(cell => `<td>${cell ? cell.split(/;\s*/).map(escape).join('<br>') : '&mdash;'}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` :
    `<p class="la-empty" role="status">${escape(timetableError || 'The KAMAR staff timetable is unavailable.')}</p>`;
  const body = `
  <a class="la-back-link" href="${escape(baseUrl)}staff-development${backFilter ? '?view=department&amp;department=' + encodeURIComponent(backFilter) : ''}">&larr; Back to staff development</a>
  <div class="la-profile-layout"><div class="la-profile-details">
  <section class="la-profile-hero">
    ${staffCodeBadge(person, true)}
    <div><p class="la-eyebrow">Team member profile</p><h2>${escape(person.name)}</h2>
      <p>${escape(person.departments.join(' / ') || 'Department not confirmed')}${person.code ? ' &middot; ' + escape(person.code) : ''}</p></div>
  </section>
  <section class="la-panel la-profile-content">
    <div class="la-section-heading"><div><p class="la-eyebrow">Professional growth</p><h2>At a glance</h2></div></div>
    <p class="la-view-note">Connect Google Drive once to check and open both document types. Uploads do not indicate completion of check-ins, observations or feedback.</p>
    ${documentsAvailable ? '<div class="la-document-actions la-profile-connect"><button type="button" id="la-connect-documents">Connect Google Drive</button></div>' : ''}
    ${documentSection('pgc', 'PGC form', 'Uploaded PGC documents available to your Google account.')}
    ${section('PGC check-ins', 'Check-in dates and progress will appear here when connected.')}
    ${documentSection('observation', 'Lesson observation', 'Uploaded observation documents available to your Google account. Observation progress is not connected.')}
    ${section('Observation feedback', 'Feedback is a separate step and may still be owed after an observation.')}
    ${section('Next steps', 'Agreed follow-up and next steps will appear here when connected.')}
  </section>
  </div>
  <section class="la-panel la-timetable-panel" aria-labelledby="timetable-heading">
    <div class="la-section-heading"><div><p class="la-eyebrow">Teaching week</p><h2 id="timetable-heading">Timetable</h2></div></div>
    ${timetableContent}
  </section>
  <section class="la-panel la-document-panel" aria-labelledby="pgc-documents-heading">
    <h2 id="pgc-documents-heading">PGC documents</h2>
    <nav class="la-document-tabs" aria-label="PGC document sections">
      ${documentLink('pgc', 'PGC form')}
      ${documentLink('observation', 'Lesson observation')}
    </nav>
    <h3 id="la-document-heading">${documentTab === 'observation' ? 'Lesson observation' : 'PGC form'}</h3>
    ${documentsAvailable ? `<div id="la-documents" data-kind="${documentTab}" data-api="${escape(baseUrl + 'staff-development/profile/' + encodeURIComponent(person.id) + '/documents/')}">
      <p class="la-view-note">Import an existing Google Drive document to review its read-only form and export a Word copy. Each viewer must have current access to the source document. The original is never changed; Google Docs conversion may omit comments, history or formatting.</p>
      <div class="la-document-actions"><button type="button" id="la-import-document" disabled>Choose and import document</button></div>
      <label class="la-document-link-label" for="la-document-link">Or paste a Google Docs or Drive document link</label>
      <div class="la-document-actions"><input id="la-document-link" type="url" maxlength="2000" placeholder="https://docs.google.com/document/d/..." disabled>
      <button type="button" id="la-import-link" disabled>Import document link</button></div>
      <p class="la-view-note">If the Google chooser reports an invalid developer key, use the document link while the Google_Drive API key is corrected.</p>
      <p id="la-document-status" role="status" aria-live="polite">Connect your school Google account to view imported documents.</p>
      <div id="la-document-list"></div>
    </div>` : '<p class="la-empty">Document import is not available in this workspace.</p>'}
  </section>
  </div>`;
  return frame({ baseUrl, coreUrl, standalone, title: person.name + ' | Staff development', body, documentScript: documentsAvailable, wide: true });
}

module.exports = { renderPgc, renderProfile };
