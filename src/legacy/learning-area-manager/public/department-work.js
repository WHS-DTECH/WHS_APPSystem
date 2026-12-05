(() => {
  'use strict';
  const root = document.getElementById('la-article-builder') || document.getElementById('la-staffing-history');
  if (!root) return;
  const builder = root.id === 'la-article-builder';
  const prefix = builder ? 'work-' : 'history-';
  const $ = id => document.getElementById(prefix + id);
  const e = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));
  const option = (value, label, chosen) => `<option value="${e(value)}"${String(chosen ?? '') === String(value) ? ' selected' : ''}>${e(label)}</option>`;
  const api = root.dataset.base + 'api/publications/';
  const params = new URLSearchParams(location.search);
  let state, dirty = false, busy = false, profileId, google, topHighlights = [];
  const types = {
    'school-start': 'Joined WHS', 'school-end': 'Left WHS',
    'technology-start': 'New to Technology', 'technology-end': 'Left Technology (not necessarily WHS)',
    leave: 'Temporary leave', cover: 'Temporary cover', 'reduced-allocation': 'Reduced Time Allocation',
    continuation: 'Confirmed continuation / return'
  };
  const changeTypes = ['technology-start', 'cover', 'leave', 'technology-end', 'school-end', 'reduced-allocation'];
  const actingRoles = ['Principal', 'Deputy Principal', 'Assistant Principal', 'APL'];
  const actingOptions = selected => option('', 'Choose an acting role', selected) +
    actingRoles.map(role => option(role, 'Acting ' + role, selected)).join('');
  const changeGroup = type => ['technology-start', 'cover'].includes(type) ? ['technology-start', 'cover'] : [type];
  const terms = selected => option('', 'Choose a term', selected) + [1, 2, 3, 4].map(term => option(term, 'Term ' + term, selected)).join('');
  async function request(path, method = 'GET', body, csrf = state?.csrf) {
    const response = await fetch(api + path, { method, credentials: 'same-origin',
      headers: { ...(method !== 'GET' ? { 'x-publication-csrf': csrf || '' } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    const data = response.headers.get('content-type')?.includes('application/json')
      ? await response.json() : { error: await response.text() };
    if (!response.ok) throw new Error(data.error || 'Department work could not be loaded or saved.');
    return data;
  }
  async function run(action) {
    if (busy) return;
    busy = true;
    const controls = [...root.querySelectorAll('button,input,textarea,select')].filter(control => !control.matches(':disabled'));
    controls.forEach(control => { control.disabled = true; });
    $('status').textContent = 'Loading or saving...';
    try { await action(); }
    catch (error) { $('status').textContent = error.message; }
    finally { controls.filter(control => control.isConnected).forEach(control => { control.disabled = false; }); busy = false; }
  }
  function changed() {
    dirty = true;
    if (builder) {
      $('preview-panel').hidden = true;
      $('save-status').textContent = '';
    }
  }
  $('form').addEventListener('input', event => {
    if (builder && (event?.target?.id === 'work-person' || event?.target?.closest('[data-change-row]'))) return;
    changed();
  });
  window.addEventListener('beforeunload', event => { if (dirty) { event.preventDefault(); event.returnValue = ''; } });
  const discard = () => !dirty || window.confirm('Discard unsaved changes and open another record?');

  function teamRow(person = {}) {
    const matches = state.people.filter(item => person.staffId ? item.id === person.staffId : item.name === person.name);
    const linked = matches.length === 1 ? matches[0] : null;
    return `<fieldset data-team-row data-staff-id="${e(linked?.id || person.staffId || '')}" class="la-work-row"><legend>Team entry</legend>
      <label><input name="include" type="checkbox"${person.include ? ' checked' : ''}> Include for publication</label>
      <label>Article order<input name="order" type="number" min="1" max="1000" value="${e(person.order || 1)}" required></label>
      <label>Public display name<input name="name" maxlength="200" value="${e(person.name || '')}"></label>
      <label>Teaching area or role<input name="role" maxlength="200" value="${e(person.role || '')}"></label>
      ${linked ? `<p>Staff Profile: ${e(linked.name)}.
        ${linked.role ? 'Timetable suggestion for ' + e($('year').value) + ': ' + e(linked.role) + '.' :
        'No verified teaching area is available for this year; enter it above.'}</p>
        ${linked.role ? '<div class="la-document-actions"><button type="button" data-use-timetable>Use timetable teaching area</button></div>' : ''}` :
        '<p>Manual names are article wording only, not Staff Profile history.</p>'}
      <button type="button" data-remove>Remove team entry</button></fieldset>`;
  }
  function staffingChangeRow(person) {
    const changes = state.suggestions.filter(entry => entry.staffId === person.id &&
      entry.year === Number($('year').value) && changeTypes.includes(entry.type));
    const existing = changes.length === 1 ? changes[0] : null;
    return `<fieldset data-change-row data-staff-id="${e(person.id)}" class="la-work-row">
        <legend>${e(person.name)} - confirm staffing change for ${e($('year').value)}</legend>
        <label>Teaching area or role<input name="role" maxlength="200" value="${e(existing?.role || person.role || '')}"></label>
        ${person.role ? '<div class="la-document-actions"><button type="button" data-use-timetable>Use timetable teaching area</button></div>' : ''}
        <p>Choose the confirmed status and term. This saves staffing history, not the team list or article prose.
        Arrival, leave, departure and reduced allocation records stay separate. Timetable changes alone never confirm a departure.</p>
        <div class="la-document-actions">
          <label>Staffing change<select name="changeType">${option('', 'Choose a status', existing?.type)}${changeTypes.map(type => option(type, types[type], existing?.type)).join('')}</select></label>
          <label>Effective term<select name="changeTerm">${terms(existing?.term)}</select></label>
          <div data-acting-role${existing?.type === 'reduced-allocation' ? '' : ' hidden'}>
            <label>Acting role<select name="actingRole">${actingOptions(existing?.actingRole)}</select></label>
          </div>
          <button type="button" data-confirm-change>Save staffing change</button>
        </div></fieldset>`;
  }
  const includedStaffIds = () => new Set([...$('team').querySelectorAll('[data-team-row]')]
    .filter(row => row.querySelector('[name=include]').checked).map(row => row.dataset.staffId));
  function syncCurrentStaff() {
    const selected = includedStaffIds();
    $('current-staff').querySelectorAll('[data-current-staff]').forEach(input => { input.checked = selected.has(input.value); });
  }
  function renderCurrentStaff() {
    const selected = includedStaffIds();
    const current = state.currentTeam || [];
    $('current-staff-warning').textContent = state.currentTeamWarning || (!state.currentTeam
      ? 'Current Learning Area Team is unavailable. Refresh before choosing staff.' : '');
    $('current-staff').innerHTML = current.map(person => `<label class="la-work-selection">
      <input type="checkbox" data-current-staff value="${e(person.id)}"${selected.has(person.id) ? ' checked' : ''}>
      ${e(person.name)} - ${e(person.role || 'Teaching subjects not verified for ' + $('year').value + '; enter them in the team wording')}
      </label>`).join('') || '<p>No verified current Technology team members are available. Check Learning Area Team; saved team wording is retained.</p>';
  }
  function metadata() {
    return {
      topHighlights: readTopHighlights(),
      highlight: { include: $('highlight-include').checked, headline: $('headline').value,
        details: $('details').value, response: $('response').value },
      team: [...$('team').querySelectorAll('[data-team-row]')].map(row => ({
        include: row.querySelector('[name=include]').checked, order: Number(row.querySelector('[name=order]').value),
        name: row.querySelector('[name=name]').value, role: row.querySelector('[name=role]').value,
        ...(row.dataset.staffId ? { staffId: row.dataset.staffId } : {})
      })),
      selected: [...root.querySelectorAll('[data-suggestion]:checked')].map(input => input.value),
      wording: Object.fromEntries([...root.querySelectorAll('[data-publication-wording]')].filter(input =>
        input.value !== (state.suggestions.find(entry => entry.id === input.dataset.publicationWording)?.publicationText || '')
      ).map(input => [input.dataset.publicationWording, input.value])),
      includeAhead: $('ahead-include').checked, ahead: $('ahead').value
    };
  }
  function readTopHighlights() {
    return [...$('top-highlights').querySelectorAll('[data-top-highlight]')].map(row => ({
      ...topHighlights.find(entry => entry.id === row.dataset.topHighlight),
      include: row.querySelector('[name=include]').checked,
      headline: row.querySelector('[name=headline]').value,
      details: row.querySelector('[name=details]').value,
      response: row.querySelector('[name=response]').value
    }));
  }
  function renderTopEvents(selected = []) {
    topHighlights = selected.map(entry => ({ ...entry }));
    const source = state.techEvents || { events: [], warning: 'No Tech Event Summary configured for ' + $('year').value };
    $('top-source').innerHTML = source.url ? `<a href="${e(source.url)}" target="_blank" rel="noopener noreferrer">Tech Event Summary ${e($('year').value)} - Top10</a>` : '';
    $('top-status').textContent = source.warning || (source.events.length ? '' : 'No event rows in Top10. Manual highlights remain available.');
    $('top-count').textContent = topHighlights.length + ' of 2 selected';
    const events = [...source.events, ...topHighlights.filter(entry => !source.events.some(event => event.id === entry.id))
      .map(entry => ({ ...entry, retained: true }))];
    $('top-events').innerHTML = events.map(entry => `<label class="la-work-selection">
      <input type="checkbox" data-top-event value="${e(entry.id)}"${topHighlights.some(selected => selected.id === entry.id) ? ' checked' : ''}>
      ${e(entry.title)}${entry.date ? ' - ' + e(entry.date) : ''}${entry.term ? ' - ' + e(entry.term) : ''}
      ${entry.retained ? ' (previously selected; not currently available from Top10, saved wording retained)' : ''}
      </label>`).join('');
    $('top-highlights').innerHTML = topHighlights.map(entry => `<fieldset class="la-work-row" data-top-highlight="${e(entry.id)}">
      <legend>${e(entry.title)}</legend>
      <label><input name="include" type="checkbox"${entry.include ? ' checked' : ''}> Include for publication</label>
      <label>Headline example<textarea name="headline" maxlength="2000">${e(entry.headline)}</textarea></label>
      <label>Supporting figures or details<textarea name="details" maxlength="4000">${e(entry.details)}</textarea></label>
      <label>Department response<textarea name="response" maxlength="4000">${e(entry.response)}</textarea></label>
      </fieldset>`).join('');
  }
  function renderSuggestions(selected, wording = {}) {
    for (const [target, wanted] of [
      ['arrivals', ['technology-start', 'cover']], ['departures', ['technology-end', 'school-end', 'leave']],
      ['reductions', ['reduced-allocation']], ['plans', ['continuation']]
    ]) {
      const entries = state.suggestions.filter(entry => wanted.includes(entry.type));
      $(target).innerHTML = [1, 2, 3, 4].map(term => {
        const group = entries.filter(entry => entry.term === term);
        return group.length ? `<h4>Term ${term}</h4>${group.map(entry => `<label class="la-work-selection">
          <input type="checkbox" data-suggestion value="${e(entry.id)}"${selected.includes(entry.id) ? ' checked' : ''}>
          ${e(entry.name)} - ${e(types[entry.type])}, ${e(entry.year)}${entry.role ? ', ' + e(entry.role) : ''}
          ${entry.endYear ? ' through Term ' + e(entry.endTerm) + ', ' + e(entry.endYear) : ''}
          ${entry.actingRole ? ', Acting ' + e(entry.actingRole) : ''}
          ${entry.plan ? ' (' + e(entry.plan) + ')' : ''}
          </label><label>Publication wording for ${e(entry.name)}
            <textarea maxlength="2000" data-publication-wording="${e(entry.id)}">${e(Object.hasOwn(wording, entry.id) ? wording[entry.id] : entry.publicationText)}</textarea>
          </label>`).join('')}` : '';
      }).join('') || '<p>No confirmed profile entries for this section and year.</p>';
    }
    const unavailable = selected.filter(id => !state.suggestions.some(entry => entry.id === id));
    $('unavailable').innerHTML = unavailable.length ? '<h4>Previously selected entries no longer available</h4><p>Uncheck these before rebuilding. Saved prose is unchanged.</p>' +
      unavailable.map(id => `<label><input type="checkbox" data-suggestion value="${e(id)}" checked> Remove this unavailable selection by unticking it: ${e(id)}</label>
        <label>Retained publication wording for unavailable entry<textarea maxlength="2000" data-publication-wording="${e(id)}">${e(wording[id])}</textarea></label>`).join('') : '';
  }
  function renderBuilder() {
    const row = state.row, data = row.builder || {
      highlight: { include: false, headline: '', details: '', response: '' }, team: [],
      selected: [], includeAhead: false, ahead: ''
    };
    const yearFolderId = state.workingYearId || row.workingYearId;
    $('title').value = row.title;
    $('text').value = row.text;
    $('highlight-include').checked = data.highlight.include;
    for (const field of ['headline', 'details', 'response']) $(field).value = data.highlight[field];
    $('ahead-include').checked = data.includeAhead;
    $('ahead').value = data.ahead;
    $('team').innerHTML = data.team.map(teamRow).join('');
    renderCurrentStaff();
    $('change').innerHTML = '';
    renderTopEvents(data.topHighlights || []);
    renderTeamChoices('');
    renderSuggestions(data.selected, data.wording);
    $('links').innerHTML = `<p><a href="${e(root.dataset.base + 'technology-publications?year=' + $('year').value)}">Open Publication Audit</a>
      ${row.articleId ? ` &middot; <a href="https://drive.google.com/file/d/${e(row.articleId)}/view" target="_blank" rel="noopener noreferrer">Open saved working article</a>` : ''}
      ${yearFolderId ? ` &middot; <a href="https://drive.google.com/drive/folders/${e(yearFolderId)}" target="_blank" rel="noopener noreferrer">Working folder (${$('year').value})</a>` : ''}</p>
      ${!yearFolderId ? `<p>The ${$('year').value} working folder is created on the first saved draft.</p>` : ''}
      ${row.archiveOriginal ? `<p>Historical 2026 original (unchanged):
        <a href="https://drive.google.com/file/d/${e(row.archiveOriginal.articleId || row.archiveOriginal.editorEntryId)}/view" target="_blank" rel="noopener noreferrer">Original article</a>.
        The year's Pounamu article is tracked independently of newer working drafts.</p>` : ''}
      <p>Sent to editor (${e(row.year)} article): ${row.editorPresence?.sent === true ? 'Yes' : row.editorPresence?.sent === false ? 'No' : 'Not verified'}.
      Refresh Publication Audit to recheck the Pounamu folder.</p>`;
    $('fields').disabled = false;
    $('preview-panel').hidden = true;
    $('save-status').textContent = '';
    dirty = false;
  }
  function renderTeamChoices(chosen) {
    $('person').innerHTML = option('', 'Choose a Staff Profile', chosen) + state.people.map(person => {
      const entries = state.suggestions.filter(entry => entry.staffId === person.id &&
        entry.year === Number($('year').value) && changeTypes.includes(entry.type));
      const labels = [...new Set(entries.map(entry =>
        types[entry.type] + ': Term ' + entry.term + ', ' + entry.year +
        (entry.actingRole ? ' (Acting ' + entry.actingRole + ')' : '')))];
      const evidence = state.staffingEvidence?.find(entry => entry.staffId === person.id);
      if (!labels.length && evidence?.firstTerm > 1) labels.push('First timetable appearance: Term ' +
        evidence.firstTerm + ', ' + $('year').value + ' - needs HOLA confirmation');
      return option(person.id, person.name + (labels.length ? ' - ' + labels.join('; ') : ''), chosen);
    }).join('');
  }
  async function loadBuilder() {
    $('profiles').href = root.dataset.base + 'staff-development/staffing-history?year=' + $('year').value;
    for (const id of ['pub-audit-tab', 'pub-sources-tab', 'pub-dept-work']) {
      const link = document.getElementById(id), url = new URL(link.href, location.href);
      url.searchParams.set('year', $('year').value); link.href = url.href;
    }
    state = await request($('year').value + '/builder');
    renderBuilder();
    try {
      google = await request('google/config');
      $('connect').textContent = google.connected ? 'Reconnect school Google account' : 'Connect school Google account';
      $('google-status').textContent = google.connected
        ? 'School Google connection saved. No need to reconnect after reloading this page.'
        : 'Connect your school Google account before saving the draft to the working folder.';
    } catch (error) {
      $('google-status').textContent = 'Google: ' + error.message;
      throw error;
    }
    $('status').textContent = 'Saved article loaded. Build previews never overwrite this prose automatically.';
  }
  function historyRow(event) {
    return `<fieldset class="la-work-row" data-event-row data-id="${e(event.id)}"><legend>Confirmed staffing entry</legend>
      <label>Event<select name="type">${Object.entries(types).map(([id, label]) => option(id, label, event.type)).join('')}</select></label>
      <label>Effective year<input name="year" type="number" min="2000" max="2100" value="${e(event.year)}" required></label>
      <label>Effective term<select name="term" required>${terms(event.term)}</select></label>
      <label>Teaching area or role<input name="role" maxlength="2000" value="${e(event.role)}"></label>
      <label>Acting role (reduced allocation only)<select name="actingRole">${actingOptions(event.actingRole)}</select></label>
      <label>Leave / cover / reduced allocation end year (optional)<input name="endYear" type="number" min="2000" max="2100" value="${e(event.endYear)}"></label>
      <label>Leave / cover / reduced allocation end term (optional)<select name="endTerm">${terms(event.endTerm)}</select></label>
      <label>Continuation / return plan<select name="plan">${option('', 'For future plans only', event.plan)}${option('continuing', 'Continuing', event.plan)}${option('returning', 'Returning', event.plan)}</select></label>
      <label>Private context<textarea name="context" maxlength="2000">${e(event.context)}</textarea></label>
      <label>Public wording: welcome, acknowledgement or confirmed plan<textarea name="publicationText" maxlength="2000">${e(event.publicationText)}</textarea></label>
      <p>Evidence: ${e(event.source || 'HOLA confirmed')}. Corrections do not change saved article prose.</p>
      <button type="button" data-remove>Remove history entry</button></fieldset>`;
  }
  function renderProfile() {
    const person = state.profiles.find(item => item.id === profileId);
    if (!person) {
      $('fields').disabled = true;
      $('status').textContent = 'No authorised Staff Profile was found. Ask an administrator to check the directory assignment.';
      return;
    }
    $('name').textContent = person.name + (person.status !== 'Current' ? ' (historical directory record)' : '');
    $('events').innerHTML = person.data.events.map(historyRow).join('') ||
      '<p data-empty-history>No confirmed history dates yet. Unknown baseline start terms are intentionally blank.</p>';
    $('alerts').innerHTML = Object.entries(person.data.alerts).map(([id, alert]) =>
      `<p>${e(alert.year)} Term ${e(alert.term)}: ${e(alert.message)}</p>
      ${person.editable ? `<label><input type="checkbox" name="dismiss" value="${e(id)}"> Acknowledge this review flag (does not record a departure)</label>` : ''}`).join('');
    $('evidence').innerHTML = Object.entries(person.data.timetableEvidence || {}).sort().map(([year, evidence]) =>
      `<h4>${e(year)} saved Teacher Timetables</h4>
       <p>Technology teaching recorded in Term(s): ${e(evidence.terms.join(', ') || 'none verified')}.
       ${evidence.firstTerm === 1 ? 'Present in the Term 1 baseline; joining date remains unknown.' :
        evidence.firstTerm ? 'First recorded teaching: Term ' + e(evidence.firstTerm) + '. Confirm Technology start, cover or earlier history before recording a date.' : 'Review the source coverage before drawing conclusions.'}
       This does not establish school employment dates or a departure.</p>
       ${evidence.warnings.map(warning => '<p>' + e(warning) + '</p>').join('')}`).join('');
    $('fields').disabled = !person.editable;
    dirty = false;
    $('status').textContent = person.editable ? 'History loaded. Save only confirmed changes; leave is not a departure.' : 'Your confirmed staffing history (read-only). Contact the HOLA for corrections.';
  }
  root.addEventListener('click', event => {
    const button = event.target.closest('[data-remove]');
    if (button && window.confirm('Remove this entry when the record is next saved?')) {
      button.closest(builder ? '[data-team-row]' : '[data-event-row]').remove(); changed();
      if (builder) syncCurrentStaff();
    }
  });
  if (builder) {
    const tabs = [...root.querySelectorAll('[data-work-tab]')];
    function activateTab(selected, focus = false) {
      tabs.forEach(tab => {
        const active = tab === selected;
        tab.setAttribute('aria-selected', String(active));
        tab.tabIndex = active ? 0 : -1;
        document.getElementById(tab.getAttribute('aria-controls')).hidden = !active;
      });
      if (focus) selected.focus();
    }
    tabs.forEach((tab, index) => {
      tab.addEventListener('click', () => activateTab(tab));
      tab.addEventListener('keydown', event => {
        const next = { ArrowRight: (index + 1) % tabs.length, ArrowLeft: (index + tabs.length - 1) % tabs.length,
          Home: 0, End: tabs.length - 1 }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        activateTab(tabs[next], true);
      });
    });
    $('form').addEventListener('invalid', event => {
      const panel = event.target.closest('[role=tabpanel]');
      const tab = panel && tabs.find(item => item.getAttribute('aria-controls') === panel.id);
      if (tab) activateTab(tab);
    }, true);
    $('year').value = ['2026', '2027'].includes(params.get('year')) ? params.get('year') : '2026';
    $('year').addEventListener('change', () => {
      if (!discard()) { $('year').value = String(state.row.year); return; }
      run(async () => { await loadBuilder(); history.replaceState(null, '', '?year=' + $('year').value); });
    });
    $('add-person').addEventListener('click', () => {
      const person = state.people.find(item => item.id === $('person').value);
      if (!person) { $('status').textContent = 'Choose a Staff Profile first.'; return; }
      $('change').innerHTML = staffingChangeRow(person);
    });
    $('add-manual').addEventListener('click', () => {
      $('team').insertAdjacentHTML('beforeend', teamRow({ order: $('team').children.length + 1 }));
      changed();
    });
    root.addEventListener('change', event => {
      if (event.target.matches('[data-current-staff]')) {
        const person = state.currentTeam.find(person => person.id === event.target.value);
        if (!person) { event.target.checked = false; $('status').textContent = 'This Current Staff member is unavailable. Refresh the team before selecting them.'; return; }
        const rows = [...$('team').querySelectorAll('[data-team-row]')].filter(row => row.dataset.staffId === person.id);
        if (event.target.checked && !rows.length) {
          $('team').insertAdjacentHTML('beforeend', teamRow({ staffId: person.id, name: person.name, role: person.role,
            include: true, order: $('team').children.length + 1 }));
        } else rows.forEach(row => { row.querySelector('[name=include]').checked = event.target.checked; });
        changed();
        return;
      }
      if (event.target.matches('[name=include]') && event.target.closest('[data-team-row]')) {
        syncCurrentStaff();
        return;
      }
      if (event.target.matches('[data-top-event]')) {
        const selected = readTopHighlights();
        if (event.target.checked && selected.length === 2) {
          event.target.checked = false;
          $('status').textContent = 'Choose up to 2 Top10 events. Clear one selection before choosing another; your first two selections and edits are unchanged.';
          return;
        }
        if (event.target.checked) {
          const entry = state.techEvents.events.find(entry => entry.id === event.target.value);
          if (!entry) { event.target.checked = false; $('status').textContent = 'This event is unavailable. Refresh Top10 and review your selections.'; return; }
          selected.push({ id: entry.id, title: entry.title, date: entry.date, term: entry.term,
            include: false, headline: entry.title, details: entry.details, response: entry.response });
        } else {
          const index = selected.findIndex(entry => entry.id === event.target.value);
          if (index >= 0) selected.splice(index, 1);
        }
        renderTopEvents(selected);
        changed();
        return;
      }
      if (!event.target.matches('[name=changeType]')) return;
      const row = event.target.closest('[data-change-row]'), group = changeTypes.includes(event.target.value) ? changeGroup(event.target.value) : [];
      const entries = state.suggestions.filter(entry => entry.staffId === row.dataset.staffId &&
        entry.year === Number($('year').value) && group.includes(entry.type));
      row.querySelector('[name=changeTerm]').value = entries.length === 1 ? String(entries[0].term) : '';
      row.querySelector('[data-acting-role]').hidden = event.target.value !== 'reduced-allocation';
      row.querySelector('[name=actingRole]').value = entries.length === 1 ? entries[0].actingRole || '' : '';
    });
    root.addEventListener('click', event => {
      const timetable = event.target.closest('[data-use-timetable]');
      if (timetable) {
        const row = timetable.closest('[data-team-row],[data-change-row]'), person = state.people.find(item => item.id === row.dataset.staffId);
        if (!person?.role) { $('status').textContent = 'No verified timetable teaching area is available for this year. Enter the area manually.'; return; }
        row.querySelector('[name=role]').value = person.role;
        if (row.matches('[data-team-row]')) changed();
      }
      const confirm = event.target.closest('[data-confirm-change]');
      if (!confirm) return;
      run(async () => {
        const row = confirm.closest('[data-change-row]'), id = row.dataset.staffId;
        const type = row.querySelector('[name=changeType]').value;
        const term = Number(row.querySelector('[name=changeTerm]').value), role = row.querySelector('[name=role]').value.trim();
        if (!changeTypes.includes(type) || ![1, 2, 3, 4].includes(term) || !role) {
          throw new Error('Choose a confirmed staffing change and effective term, and enter the teaching area or role.');
        }
        const actingRole = type === 'reduced-allocation' ? row.querySelector('[name=actingRole]').value : undefined;
        if (type === 'reduced-allocation' && !actingRoles.includes(actingRole)) {
          throw new Error('Choose the confirmed acting role for the reduced time allocation.');
        }
        if (!Number.isInteger(state.profileVersions?.[id])) throw new Error('Refresh profile suggestions or compare saved timetables in Staff Profiles before confirming this person.');
        const current = metadata();
        const result = await request('staffing/profiles/' + encodeURIComponent(id) + '/change', 'POST', {
          version: state.profileVersions[id], year: Number($('year').value), type, term, role,
          ...(actingRole ? { actingRole } : {})
        });
        state.profileVersions[id] = result.version;
        state.suggestions = [...state.suggestions.filter(entry => entry.staffId !== id), ...result.suggestions]
          .sort((a, b) => a.term - b.term || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
        renderTeamChoices($('person').value);
        renderSuggestions(current.selected, current.wording);
        $('preview-panel').hidden = true;
        const section = type === 'reduced-allocation' ? 'Reduced Time Allocation' :
          ['technology-start', 'cover'].includes(type) ? 'New staff' : 'Leaving staff and staff going on leave';
        $('status').textContent = 'Confirmed history saved to Staff Profiles and listed under ' + section + '. Tick the entry to include it in the article. Your prose and team edits are unchanged; Save draft keeps the team list.';
      });
    });
    $('refresh').addEventListener('click', () => run(async () => {
      if (!state) return loadBuilder();
      const current = metadata(), updated = await request($('year').value + '/builder');
      state.suggestions = updated.suggestions;
      state.people = updated.people;
      state.staffingEvidence = updated.staffingEvidence;
      state.profileVersions = updated.profileVersions;
      state.techEvents = updated.techEvents;
      state.currentTeam = updated.currentTeam;
      state.currentTeamWarning = updated.currentTeamWarning;
      const selectedPerson = $('person').value;
      renderTeamChoices(selectedPerson);
      renderSuggestions(current.selected, current.wording);
      renderTopEvents(current.topHighlights);
      renderCurrentStaff();
      $('preview-panel').hidden = true;
      $('status').textContent = updated.row.version === state.row.version
        ? 'Profile and Top10 suggestions refreshed; your selections, wording and prose are unchanged.'
        : 'Profile suggestions refreshed. The saved article changed elsewhere; keep your text and reload before saving.';
    }));
    $('build').addEventListener('click', () => {
      if (!$('form').reportValidity()) { $('status').textContent = 'Check the highlighted article fields.'; return; }
      run(async () => {
        const preview = await request($('year').value + '/builder/preview', 'POST', { version: state.row.version, builder: metadata() });
        $('preview').textContent = preview.text;
        $('preview-panel').hidden = false;
        $('preview-panel').scrollIntoView({ block: 'start', behavior: 'smooth' });
        $('status').textContent = 'Preview ready. Your edited prose has not been replaced.';
      });
    });
    $('apply').addEventListener('click', () => {
      $('text').value = $('preview').textContent; changed();
      $('status').textContent = 'Preview applied to editable prose. Save draft to keep it.';
    });
    $('cancel-preview').addEventListener('click', () => { $('preview-panel').hidden = true; });
    $('form').addEventListener('submit', event => {
      event.preventDefault();
      run(async () => {
        $('save-status').textContent = 'Saving draft...';
        let row;
        try {
          row = await request($('year').value + '/builder', 'PUT', {
            version: state.row.version, builder: metadata(), title: $('title').value, text: $('text').value
          });
        } catch (error) {
          $('save-status').textContent = 'Save failed: ' + error.message;
          throw error;
        }
        state.row = row; renderBuilder();
        const message = `Draft version ${row.version} saved for ${row.year} in the working folder.`;
        $('save-status').textContent = message;
        $('status').textContent = message;
      });
    });
    $('connect').addEventListener('click', () => run(async () => {
      if (!discard()) { $('status').textContent = 'Google connection cancelled; keep your unsaved text.'; return; }
      google = await request('google/config');
      const result = await request('google/connect', 'POST', { tab: $('year').value, returnTo: 'builder' }, google.csrf);
      dirty = false; location.assign(result.url);
    }));
    run(loadBuilder);
  } else {
    $('comparison-year').value = ['2026', '2027'].includes(params.get('year')) ? params.get('year') : '2026';
    $('compare').addEventListener('click', () => {
      if (!discard()) return;
      run(async () => {
        const result = await request('staffing/compare', 'POST', { year: Number($('comparison-year').value) });
        state = await request('staffing/profiles');
        if (!state.profiles.some(person => person.id === profileId)) profileId = state.profiles[0]?.id;
        renderProfileChoices(); renderProfile();
        $('status').textContent = 'Compared ' + result.year + ' saved timetables. ' + result.changedProfiles +
          ' profile(s) updated with evidence only; no joining, leaving or leave dates were inferred. ' + result.warnings.join(' ');
      });
    });
    $('person').addEventListener('change', () => {
      if (!discard()) { $('person').value = profileId; return; }
      profileId = $('person').value; renderProfile();
      history.replaceState(null, '', '?staff=' + encodeURIComponent(profileId) + '&year=' + $('comparison-year').value);
    });
    $('add').addEventListener('click', () => {
      $('events').querySelector('[data-empty-history]')?.remove();
      $('events').insertAdjacentHTML('beforeend', historyRow({
        id: crypto.randomUUID(), type: 'technology-start', year: Number($('comparison-year').value), term: '',
        role: '', context: '', publicationText: ''
      }));
      changed();
    });
    $('form').addEventListener('submit', event => {
      event.preventDefault();
      run(async () => {
        const person = state.profiles.find(item => item.id === profileId);
        const events = [...$('events').querySelectorAll('[data-event-row]')].map(row => {
          const value = name => row.querySelector('[name=' + name + ']').value;
          return { id: row.dataset.id, type: value('type'), year: Number(value('year')), term: Number(value('term')),
            role: value('role'), actingRole: value('actingRole'), context: value('context'), publicationText: value('publicationText'), plan: value('plan'),
            ...(value('endYear') || value('endTerm') ? {
              endYear: value('endYear') ? Number(value('endYear')) : null,
              endTerm: value('endTerm') ? Number(value('endTerm')) : null
            } : {}) };
        });
        const updated = await request('staffing/profiles/' + encodeURIComponent(profileId), 'PUT', {
          version: person.version, events, dismissAlerts: [...$('alerts').querySelectorAll('input:checked')].map(input => input.value)
        });
        state.profiles = state.profiles.map(item => item.id === profileId ? updated : item);
        renderProfileChoices();
        renderProfile(); $('status').textContent = 'Confirmed staffing history saved. Existing article prose is unchanged.';
      });
    });
    run(async () => {
      state = await request('staffing/profiles');
      profileId = params.get('staff') || state.profiles[0]?.id;
      renderProfileChoices();
      renderProfile();
    });
  }
  function renderProfileChoices() {
    $('person').innerHTML = state.profiles.map(person => option(person.id, person.name +
      (Object.keys(person.data.alerts).length ? ' - review needed' : ''), profileId)).join('');
    $('comparison-controls').hidden = !state.profiles.some(person => person.editable);
  }
})();
