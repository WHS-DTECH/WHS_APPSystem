const UPDATED_AT = '2026-12-18T00:00:00.000Z';
const escape = (value) => String(value).replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[char]));

function renderShell({ baseUrl, coreUrl, standalone, now = new Date() }) {
  const asset = (file) => escape(baseUrl + 'framework/' + file);
  const monthYear = new Intl.DateTimeFormat('en-NZ', {
    month: 'long', year: 'numeric', timeZone: 'Pacific/Auckland'
  }).format(now);
  const updated = new Intl.DateTimeFormat('en-NZ', {
    day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Pacific/Auckland'
  }).format(new Date(UPDATED_AT));
  const title = 'WHS Unit Library';
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)} | WHS APPSystem</title>
${standalone ? `<meta name="whs-global-control" content="${escape(coreUrl)}">` : ''}
<link rel="icon" type="image/png" href="${asset('whs-logo.png')}">
<link rel="stylesheet" href="${asset('account-controls.css')}">
<link rel="stylesheet" href="${asset('module-shell.css')}">
</head><body class="whs-module-shell" data-library-api="${escape(baseUrl)}api/" data-library-core="${escape(coreUrl)}">
<main class="whs-module-main" aria-label="${escape(title)}">
<header class="whs-library-heading">
<img src="${asset('whs-logo.png')}" alt="Westland High School" width="70" height="70">
<div><h1>${escape(title)}</h1><p>Learning Area Profiles · Staff only</p></div>
<nav aria-label="Library resources">
<a class="whs-library-button" href="${escape(coreUrl)}/ReleverPlan/">Relief Plan</a>
</nav>
</header>
<section class="library-card" id="library-profile-filters" aria-label="Learning area filters">
<form id="library-filters">
<label>School year <input id="library-year" type="number" min="2000" max="2100" value="${escape(new Intl.DateTimeFormat('en-NZ', { year: 'numeric', timeZone: 'Pacific/Auckland' }).format(now))}" required></label>
<label>Department <select id="library-department" disabled><option value="">Loading departments...</option></select></label>
<label>Discipline <select id="library-discipline" disabled><option value="">All disciplines</option></select></label>
<label>Year Group <select id="library-year-group" disabled>
<option value="">All year groups</option>
<option value="junior">Junior (Years 7–8)</option><option value="7">Year 7</option><option value="8">Year 8</option>
<option value="middle">Middle (Years 9–10)</option><option value="9">Year 9</option><option value="10">Year 10</option>
<option value="senior">Senior (Years 11–13)</option><option value="11">Year 11</option><option value="12">Year 12</option><option value="13">Year 13</option>
</select></label>
<label>Subject <select id="library-subject" disabled><option value="">All subjects</option></select></label>
<button type="submit">Refresh profile</button>
</form>
<p id="library-status" role="status" aria-live="polite">Loading Learning Area Profiles...</p>
<p id="library-year-group-status" role="status" aria-live="polite">Loading year-group evidence...</p>
</section>
<div class="library-tabs" role="tablist" aria-label="Unit Library pages">
<button type="button" id="library-tab-profile" role="tab" data-library-tab aria-controls="library-panel-profile" aria-selected="false" tabindex="-1">Learning Area Profile</button>
<button type="button" id="library-tab-outline" role="tab" data-library-tab aria-controls="library-panel-outline" aria-selected="true">Course Overview</button>
<button type="button" id="library-tab-units" role="tab" data-library-tab aria-controls="library-panel-units" aria-selected="false" tabindex="-1">Unit Library</button>
<button type="button" id="library-tab-themes" role="tab" data-library-tab aria-controls="library-panel-themes" aria-selected="false" tabindex="-1">Theme Guides</button>
<button type="button" id="library-tab-lessons" role="tab" data-library-tab aria-controls="library-panel-lessons" aria-selected="false" tabindex="-1">Lessons</button>
</div>
<section class="library-tab-panel" id="library-panel-profile" role="tabpanel" aria-labelledby="library-tab-profile" tabindex="0" hidden>
<div class="library-workspace">
<div id="library-profile"></div>
<aside id="library-sync" class="library-card library-sync" aria-label="Learning Sites Sync" hidden>
<h2>Learning Sites Sync</h2>
<p>Preview and merge Junior unit names or Senior standards into the selected Learning Sites course.</p>
<p id="library-sync-status" role="status" aria-live="polite">Checking Learning Sites access…</p>
<div id="library-sync-cards"></div>
</aside>
</div>
</section>
<section class="library-tab-panel" id="library-panel-outline" role="tabpanel" aria-labelledby="library-tab-outline" tabindex="0">
<div class="library-card course-outline">
<div class="course-outline-heading">
<div><h2>Course Overview</h2><p>Browse courses within the selected filters.</p></div>
<div class="course-navigation">
<label for="outline-course">Course</label>
<select id="outline-course" disabled><option value="">No courses available</option></select>
<button type="button" id="outline-prev" disabled>Previous</button>
<button type="button" id="outline-next" disabled>Next</button>
</div>
</div>
<p id="outline-status" role="status" aria-live="polite">Loading courses...</p>
<div class="course-overview">
<h3>Course Overview</h3>
<p class="course-template-note">Time allocation, instructors, rooms and weekly periods use confirmed timetable evidence. Listed instructors are linked to the class and period, but may not teach together. Standards and SLOs use saved audit evidence; other details are not linked or editable yet.</p>
<div class="course-overview-grid">
<div>
<dl class="course-details">
<div><dt>Course</dt><dd id="outline-selected">No course selected</dd></div>
<div><dt>Class / teaching period</dt><dd id="outline-class">Not available</dd></div>
<div><dt>Time Allocation</dt><dd id="outline-allocation">Not confirmed</dd></div>
<div><dt>Instructor</dt><dd id="outline-instructor">Not confirmed</dd></div>
<div><dt>Room</dt><dd id="outline-room">Not confirmed</dd></div>
</dl>
<section class="course-outline-section"><h4>Credit Points &amp; Grade Breakdown</h4><div id="outline-evidence" aria-live="polite"><p>Select a course to see available standards or SLOs.</p></div></section>
<section class="course-outline-section">
<h4>Major Due Dates</h4>
<table><thead><tr><th scope="col">Date</th><th scope="col">Topics</th><th scope="col">Grade</th></tr></thead><tbody><tr><td colspan="3">Not linked yet</td></tr></tbody></table>
</section>
</div>
<div>
<section class="course-outline-section"><h4>Weekly Periods</h4><div id="outline-periods"><p>Loading timetable periods...</p></div></section>
</div>
</div>
</div>
</div>
</section>
<section class="library-tab-panel" id="library-panel-units" role="tabpanel" aria-labelledby="library-tab-units" tabindex="0" hidden>
<div class="library-card unit-index">
<div id="unit-index-list">
<h2>Unit Library</h2>
<p>Curriculum planning topics from the Technology Topic Index. Select a topic for an overview or a year group for its details. This list is independent of current timetable classes.</p>
<div class="unit-index-filters">
<label>Search <input id="unit-index-search" type="search" placeholder="Search topics"></label>
<label>Years <select id="unit-index-years"><option value="">All years</option></select></label>
<label>Pathway <select id="unit-index-pathway"><option value="">All pathways</option></select></label>
</div>
<p id="unit-index-status" role="status" aria-live="polite">Loading Unit Library...</p>
<div id="unit-index-admin" hidden>
<p id="unit-index-automatic-status" role="status"></p>
<a id="unit-index-automatic-connect" href="api/unit-index/automatic/connect" hidden>Connect automatic spreadsheet sync</a>
<button id="unit-index-automatic-disconnect" type="button" hidden>Disconnect automatic sync</button>
<button id="unit-index-sync" type="button" disabled>Sync from Spreadsheet</button>
<p id="unit-index-sync-status" role="status" aria-live="polite"></p>
<div id="unit-index-preview" hidden></div>
<button id="unit-index-apply" type="button" hidden>Apply sync</button>
</div>
<div id="unit-index-rows" class="unit-index-table"></div>
</div>
<section id="unit-index-overview" hidden>
<a href="#unit-library">← Back to Unit Library</a>
<h2 id="unit-index-overview-title"></h2>
<p id="unit-index-overview-status" role="status"></p>
<div id="unit-index-overview-units"></div>
<div id="unit-index-overview-content"></div>
</section>
<section id="unit-index-topic" hidden>
<a id="unit-index-topic-back" class="topic-page-back" href="#unit-library">← Back to Unit Library</a>
<header class="topic-page-hero">
<p id="unit-index-topic-kind" class="topic-page-kind"></p>
<h2 id="unit-index-topic-title"></h2>
<p id="unit-index-topic-parent" class="topic-page-parent" hidden></p>
</header>
<div id="unit-index-topic-content"></div>
</section>
<section id="unit-index-unit" hidden>
<a id="unit-index-unit-back" href="#unit-library">← Back to Unit Library</a>
<h2 id="unit-index-unit-title"></h2>
<div id="unit-index-unit-content"></div>
</section>
</div>
</section>
<section class="library-tab-panel" id="library-panel-themes" role="tabpanel" aria-labelledby="library-tab-themes" tabindex="0" hidden>
<div class="library-card theme-index">
<div id="theme-index-list">
<h2>Theme Guides</h2>
<p>Search and select a guide to explore its teaching programme and linked Unit Plans.</p>
<label for="theme-index-search">Search</label>
<input id="theme-index-search" type="search" placeholder="Search Theme Guides">
<p id="theme-index-status" role="status" aria-live="polite">Loading Theme Guides...</p>
<div id="theme-index-rows"></div>
</div>
<article id="theme-guide-page" hidden></article>
</div>
</section>
<section class="library-tab-panel" id="library-panel-lessons" role="tabpanel" aria-labelledby="library-tab-lessons" tabindex="0" hidden>
<div class="library-card unit-index">
<h2>Lessons</h2>
<p>Lesson activities from the Activity Index. <a href="https://docs.google.com/spreadsheets/d/1ImHlV08wJ8olACNWlZm17aKd4GTkVhs5sLwHWiILD5Q/edit#gid=1057297904">Open Activity Index source</a></p>
<div class="unit-index-filters">
<label>Search <input id="lesson-index-search" type="search" placeholder="Search activities"></label>
<label>Year levels <select id="lesson-filter-years"><option value="">All year levels</option></select></label>
<label>Unit Topics <select id="lesson-filter-topics"><option value="">All topics</option></select></label>
<label>Activity type <select id="lesson-filter-type"><option value="">All activity types</option></select></label>
<label>Delivery method <select id="lesson-filter-delivery"><option value="">All delivery methods</option></select></label>
<label>Priority <select id="lesson-filter-priority"><option value="">All priorities</option></select></label>
<label>Status <select id="lesson-filter-status"><option value="">All statuses</option></select></label>
<label>Sort by <select id="lesson-sort-field">
<option value="">Spreadsheet order</option><option value="id">Activity ID</option><option value="name">Activity name</option>
<option value="years">Year levels</option><option value="topics">Unit Topics</option><option value="type">Activity type</option>
<option value="delivery">Delivery method</option><option value="priority">Priority</option><option value="status">Status</option>
<option value="context">Theme / context</option>
</select></label>
<label>Sort order <select id="lesson-sort-order" disabled><option value="asc">Ascending</option><option value="desc">Descending</option></select></label>
<button id="lesson-index-clear" type="button">Reset search, filters and sort</button>
</div>
<p id="lesson-index-status" role="status" aria-live="polite">Loading activities...</p>
<p id="lesson-index-count" role="status" aria-live="polite"></p>
<div id="lesson-index-rows" class="theme-table-wrap"></div>
</div>
</section>
</main>
<footer class="whs-module-footer">
<p>&copy; ${escape(monthYear)} Westland High School</p>
<p>Last Updated: <time datetime="${UPDATED_AT}">${escape(updated)}</time></p>
<p><a href="${escape(coreUrl)}/contact">Contact Web Master</a></p>
</footer>
${standalone ? `<script src="${asset('global-nav.js')}" defer></script>` : ''}
<script src="${asset('library-tabs.js')}" defer></script>
<script src="${asset('library.js')}" defer></script>
<script src="${asset('unit-index.js')}" defer></script>
<script src="${asset('theme-guides.js')}" defer></script>
<script src="${asset('lesson-activities.js?v=2')}" defer></script>
</body></html>`;
}

module.exports = { renderShell };
