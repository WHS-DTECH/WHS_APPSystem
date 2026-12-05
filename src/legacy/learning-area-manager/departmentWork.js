const { renderPage, renderTeamHero, renderPublicationTabs } = require('./shell');
const escape = value => String(value).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[char]));

function renderDepartmentWork(options) {
  const { baseUrl, coreUrl } = options;
  const body = `<a class="la-back-link" href="${escape(baseUrl + 'technology-publications')}">&larr; Technology Publications</a>
    ${renderTeamHero({ baseUrl, coreUrl, heading: 'My DEPT Work',
      description: 'Prepare department publications from confirmed Staff Profile history.' })}
    ${renderPublicationTabs(baseUrl, true)}
    <section class="la-panel la-publications-panel la-work-editor" id="la-article-builder" data-base="${escape(baseUrl)}">
      <h2>Overall Technology Article Builder</h2>
      <p>One editable draft per publication year. Profile changes refresh suggestions, never your saved prose.
      Connect Google before writing if this is your first visit. Files stay in the Technology working folder; Pounamu handoff is a separate HOLA step.</p>
      <div class="la-document-actions">
        <label>Publication year <select id="work-year"><option>2026</option><option>2027</option></select></label>
        <button type="button" id="work-connect">Connect school Google account</button>
        <button type="button" id="work-refresh">Refresh profile suggestions</button>
        <a id="work-profiles" href="${escape(baseUrl + 'staff-development/staffing-history')}">Staff Profiles: staffing history</a>
      </div>
      <p id="work-google-status" role="status" aria-live="polite">Checking saved school Google connection...</p>
      <p id="work-status" role="status" aria-live="polite">Loading saved article...</p>
      <div id="work-links"></div>
      <form id="work-form">
        <fieldset id="work-fields" disabled>
          <label>Article title<input id="work-title" maxlength="200" required></label>
          <div class="la-budget-tabs" role="tablist" aria-label="Overall Technology article sections">
            <button type="button" id="work-tab-highlight" role="tab" data-work-tab aria-controls="work-panel-highlight" aria-selected="true">Department Highlight</button>
            <button type="button" id="work-tab-team" role="tab" data-work-tab aria-controls="work-panel-team" aria-selected="false" tabindex="-1">Technology Team</button>
            <button type="button" id="work-tab-ahead" role="tab" data-work-tab aria-controls="work-panel-ahead" aria-selected="false" tabindex="-1">Looking Ahead</button>
          </div>
          <section id="work-panel-highlight" class="la-budget-sheet la-work-tab-panel" role="tabpanel" aria-labelledby="work-tab-highlight" tabindex="0">
          <h3>Department highlight</h3>
          <h4>Top 10 Events - choose up to 2</h4>
          <p id="work-top-source"></p>
          <p id="work-top-status" role="status"></p>
          <p id="work-top-count" aria-live="polite">0 of 2 selected</p>
          <div id="work-top-events"></div>
          <div id="work-top-highlights"></div>
          <h4>Manual department highlight</h4>
          <label><input id="work-highlight-include" type="checkbox"> Include this highlight for publication</label>
          <label>Headline example<textarea id="work-headline" maxlength="2000"></textarea></label>
          <label>Supporting figures or details<textarea id="work-details" maxlength="4000"></textarea></label>
          <label>Department response<textarea id="work-response" maxlength="4000"></textarea></label>
          </section>
          <section id="work-panel-team" class="la-budget-sheet la-work-tab-panel" role="tabpanel" aria-labelledby="work-tab-team" tabindex="0" hidden>
          <h3>Technology team</h3>
          <section class="la-work-row" aria-labelledby="work-current-staff-heading">
            <h4 id="work-current-staff-heading">Current Staff</h4>
            <p>Current Learning Area Team members and their teaching subjects for the selected publication year.
            Tick the people to include in the Technology team paragraph. This does not record an arrival, leave or other staffing change.</p>
            <p>Saved selections also define eligible subject-article lead choices in Publication Audit.
            The HOLA nominates one lead there; ticking a person does not automatically assign them.</p>
            <p id="work-current-staff-warning" role="status"></p>
            <div id="work-current-staff"></div>
            <h4>Team article wording and order</h4>
            <p>Public names, subjects and article order remain editable. Save draft keeps these selections and edits.</p>
            <div class="la-document-actions"><button type="button" id="work-add-manual">Add someone manually</button></div>
            <div id="work-team"></div>
          </section>
          <section class="la-work-row" aria-labelledby="work-changes-heading">
          <h4 id="work-changes-heading">Staffing changes</h4>
          <p>Choose a Staff Profile to confirm a change separately from the Current Staff selection.</p>
          <div class="la-document-actions"><label>Staff Profile<select id="work-person"></select></label>
            <button type="button" id="work-add-person">Open staffing change</button></div>
          <p>Start and cover labels use confirmed Staff Profiles. A first timetable appearance is evidence to check, not a confirmed joining date.
          Compare saved term timetables in Staff Profiles to identify earlier changes.
          Save staffing change confirms arrivals, cover, leave, departures or reduced allocations in Staff Profiles and lists them in the appropriate section below; Save draft keeps your team list and edited article.</p>
          <div id="work-change"></div>
          </section>
          <h3>New staff</h3>
          <p>Confirmed arrivals and cover periods, grouped by term. Correct history once in Staff Profiles.
          Add publication-specific wording below any selected entry; private profile context is never built.</p>
          <div id="work-arrivals"></div>
          <h3>Leaving staff and staff going on leave</h3>
          <p>Leave is described as leave, not as a departure.</p><div id="work-departures"></div>
          <h3>Reduced Time Allocation</h3>
          <p>Confirmed reductions in Technology teaching time while serving in an acting leadership role.
          Reduced allocation is not leave or departure. Choose which entries to publish.</p>
          <div id="work-reductions"></div>
          </section>
          <section id="work-panel-ahead" class="la-budget-sheet la-work-tab-panel" role="tabpanel" aria-labelledby="work-tab-ahead" tabindex="0" hidden>
          <h3>Looking ahead (optional)</h3><div id="work-plans"></div>
          <label><input id="work-ahead-include" type="checkbox"> Include these confirmed next-year plans</label>
          <label>Confirmed plans<textarea id="work-ahead" maxlength="4000"></textarea></label>
          </section>
          <div id="work-unavailable"></div>
          <h3>Editable article draft</h3>
          <p>Build article opens a preview. Nothing replaces this prose until you apply the preview.
          Save draft keeps your edited text and selections on this year's Overall Technology audit row and creates a new numbered working file.
          Earlier draft files are never overwritten.</p>
          <label>Article prose<textarea id="work-text" rows="18" maxlength="100000"></textarea></label>
          <div class="la-document-actions"><button type="button" id="work-build">Build article</button>
            <button type="submit">Save draft</button></div>
          <p id="work-save-status" role="status" aria-live="polite"></p>
        </fieldset>
      </form>
      <section id="work-preview-panel" hidden><h3>Revised wording preview</h3>
        <p id="work-preview-label"><strong>Preview (not yet applied)</strong></p>
        <pre id="work-preview" class="la-publication-preview" role="region" aria-labelledby="work-preview-label" tabindex="0"></pre>
        <div class="la-document-actions"><button type="button" id="work-apply">Replace editable prose with this preview</button>
          <button type="button" id="work-cancel-preview">Keep my existing prose</button></div>
      </section>
    </section>`;
  return renderPage({ ...options, title: 'My DEPT Work', heading: 'Technology Publications', body, workScript: true, wide: true });
}

function renderStaffingHistory(options) {
  const body = `<a class="la-back-link" href="${escape(options.baseUrl + 'staff-development')}">&larr; Staff Profiles</a>
    <section class="la-panel la-publications-panel la-work-editor" id="la-staffing-history" data-base="${escape(options.baseUrl)}">
      <h2>Staff Profiles: staffing history</h2>
      <p>School employment and Technology membership are separate. Initial uploads establish a baseline with unknown start terms.
      Missing staff or classes require review; they never confirm a departure.</p>
      <div class="la-document-actions" id="history-comparison-controls" hidden>
        <label>Timetable comparison year<select id="history-comparison-year"><option>2026</option><option>2027</option></select></label>
        <button type="button" id="history-compare">Compare saved Teacher Timetables</button>
      </div>
      <label>Staff Profile<select id="history-person"></select></label>
      <p id="history-status" role="status" aria-live="polite">Loading staffing history...</p>
      <form id="history-form"><fieldset id="history-fields" disabled>
        <h3 id="history-name"></h3><div id="history-alerts"></div><div id="history-evidence"></div>
        <p>Record confirmed dates and correct missing earlier history here. A continuation/return plan uses its future effective year.
        Private context stays in the profile. Public wording can contain a welcome, acknowledgement or confirmed plan;
        the HOLA still chooses whether to include each entry in the article builder.</p>
        <div id="history-events"></div>
        <div class="la-document-actions"><button type="button" id="history-add">Add confirmed history entry</button>
          <button type="submit">Save staffing history</button></div>
      </fieldset></form>
    </section>`;
  return renderPage({ ...options, title: 'Staff Profile staffing history', body, workScript: true, wide: true });
}

module.exports = { renderDepartmentWork, renderStaffingHistory };
