(() => {
  'use strict';
  const root = document.getElementById('la-publications');
  if (!root) return;
  const $ = id => document.getElementById('pub-' + id);
  const portal = root.dataset.portal === 'true';
  const api = root.dataset.base + 'api/publications/';
  const params = new URLSearchParams(location.search);
  const selectedYear = ['2026', '2027'].includes(params.get('year')) ? params.get('year') : portal ? '2027' : '2026';
  $('year').value = selectedYear;
  let state, google, selected, dirty = false, busy = false;
  const e = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  const fileLink = (id, label) => id ? `<a href="https://drive.google.com/file/d/${e(id)}/view" target="_blank" rel="noopener noreferrer">${e(label)}</a>` : '';
  const folderLink = (id, label) => id ? `<a href="https://drive.google.com/drive/folders/${e(id)}" target="_blank" rel="noopener noreferrer">${e(label)}</a>` : '';
  const labels = { overall: 'Overall Technology', dtech: 'DTECH / COMP', hard: 'Hard Materials (WOOD/FURN and DVC)', text: 'TEXT', food: 'FOOD / HOSP', story: 'Story for later' };
  const leadLabels = { overall: 'HOLA LEAD', dtech: 'DTECH-LEAD', hard: 'WOOD-LEAD', text: 'TEXT-LEAD', food: 'FOOD-LEAD', story: 'LEAD' };
  const reviews = { pending: 'Pending', changes: 'Changes requested', ready: 'Ready for editor' };
  const articles = { awaiting: 'Awaiting contribution', draft: 'Draft', submitted: 'Submitted for review' };
  const date = value => value ? new Intl.DateTimeFormat('en-NZ', { dateStyle: 'full', timeStyle: 'short', timeZone: 'Pacific/Auckland' }).format(new Date(value)) + ' NZ time' : 'Not set';
  const option = (value, label, chosen) => `<option value="${e(value)}"${String(chosen ?? '') === String(value) ? ' selected' : ''}>${e(label)}</option>`;
  const embeddedCount = check => check?.articleId && check.status !== 'Unable to check' && Array.isArray(check.checks) ? check.checks.length : null;
  const hasEmbeddedImages = row => [row.workingCheck, row.editorCheck].some(check => embeddedCount(check) > 0);
  const hasMissingEmbeddedImages = row => [row.workingCheck, row.editorCheck].some(check =>
    embeddedCount(check) > 0 && check.status === 'Missing image files');
  const count = check => check ? `Embedded: ${embeddedCount(check) === null ? 'Not verified' : embeddedCount(check) + ' images'}; Separate: ${check.countVerified === false ? 'File count unverified' : (check.separate?.length || 0) + ' files'} - ${check.status}${check.error ? ': ' + check.error : ''}` : 'Not yet checked';
  const leadName = row => state.people.find(person => person.id === row.leadId)?.name ||
    row.contributors?.find(person => person.id === row.leadId)?.name || 'Not nominated';
  const leadMarkup = row => `<strong>${e(leadLabels[row.discipline])}: ${e(leadName(row))}</strong>`;
  const consultingNames = row => (row.contributors || []).filter(person => person.id !== row.leadId).map(person => person.name).join(', ');
  const contributorMarkup = row => row.contributors?.length
    ? row.contributors.map(person => person.id === row.leadId ? `<strong>${e(person.name)}</strong>` : e(person.name)).join(', ')
    : row.leadId ? `<strong>${e(leadName(row))}</strong>` : 'Unassigned';
  function localDate(value) {
    if (!value) return '';
    const parts = new Intl.DateTimeFormat('en-NZ', { timeZone: 'Pacific/Auckland', year: 'numeric', month: '2-digit',
      day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(value));
    const at = type => parts.find(part => part.type === type).value;
    return `${at('year')}-${at('month')}-${at('day')}T${at('hour')}:${at('minute')}`;
  }
  function nzTimestamp(value) {
    if (!value) return '';
    const nominal = Date.parse(value + ':00Z');
    let instant = nominal;
    for (let i = 0; i < 3; i++) instant += nominal - Date.parse(localDate(new Date(instant).toISOString()) + ':00Z');
    if (!Number.isFinite(instant) || localDate(new Date(instant).toISOString()) !== value) throw new Error('Choose a valid New Zealand school deadline.');
    return new Date(instant).toISOString();
  }
  async function request(path, { method = 'GET', body, csrf = state?.csrf } = {}) {
    const form = body instanceof FormData;
    const response = await fetch(api + path, { method, credentials: 'same-origin',
      headers: { ...(method !== 'GET' ? { 'x-publication-csrf': csrf || '' } : {}), ...(!form && body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: form ? body : JSON.stringify(body) } : {}) });
    const json = response.headers.get('content-type')?.includes('application/json');
    const result = json ? await response.json() : { error: await response.text() };
    if (!response.ok) throw new Error(result.error || 'Publication request failed.');
    return result;
  }
  async function run(action) {
    if (busy) return;
    busy = true;
    const enabled = [...root.querySelectorAll('button,#pub-year')].filter(control => !control.disabled);
    enabled.forEach(control => { control.disabled = true; });
    $('status').textContent = 'Saving or checking publication records...';
    try { await action(); }
    catch (error) { $('status').textContent = error.message; }
    finally { enabled.filter(control => control.isConnected).forEach(control => { control.disabled = false; }); busy = false; }
  }
  function render() {
    $('deadline').textContent = 'School deadline: ' + date(state.deadline) + '. Internal due dates are shown separately.';
    const expected = state.rows.filter(row => row.discipline !== 'story');
    $('summary').textContent = state.hola && !portal
      ? `${expected.filter(row => row.editorPresence?.sent === true).length} of ${expected.length} articles sent to editor for ${state.year}. Newer working drafts and photo completeness are independent.`
      : 'Only contributions assigned to your verified school staff identity are shown.';
    $('table').innerHTML = state.rows.length ? `<table class="la-budget-table la-publication-table"><thead><tr>
      <th>Contribution, contributors and lead</th><th>Article</th><th>Separate images</th>${portal ? '<th>HOLA review</th>' : ''}<th>Sent to editor</th><th>Next action</th>
      </tr></thead><tbody>${state.rows.map(row => `<tr><th scope="row"><button type="button" class="la-publication-open" data-record="${e(row.id)}">${e(labels[row.discipline])}</button>
        <p class="la-publication-contributors">${leadMarkup(row)}${consultingNames(row) ? `<br>Consult: ${e(consultingNames(row))}` : ''}</p>
        ${row.leadWarning || row.contributorEvidence?.status === 'needs-confirmation' ? '<small>Needs HOLA confirmation</small><br>' : ''}
        <small>Internal due: ${e(row.internalDue || 'Not set')}</small></th>
        <td${hasMissingEmbeddedImages(row) ? ' class="la-publication-image-warning"' : ''}>${e(articles[row.state])}<br>${fileLink(row.articleId || row.editorEntryId, row.title)}
          ${hasEmbeddedImages(row) ? '<p class="la-help">Images in the article must also be supplied as matching separate JPG/PNG/TIF files. Images may remain in the article.</p>' : ''}</td>
        <td>Working: ${e(count(row.workingCheck))}<br>Pounamu: ${e(count(row.editorCheck))}</td>
        ${portal ? `<td>${e(row.state === 'submitted' && row.review === 'pending' ? 'Awaiting HOLA review (Pending)' : reviews[row.review])}</td>` : ''}
        <td>${row.editorPresence?.sent === true ? fileLink(row.editorPresence.articleId, 'Yes') || 'Yes' : row.editorPresence?.sent === false ? 'No' : 'Not verified'}${row.editorPresence?.initialInventory ? '<br><small>Initial 2026 folder inventory</small>' : ''}
        ${row.editorPresence?.error ? '<br>' + e(row.editorPresence.error) : ''}</td><td>${e(row.nextAction)}</td></tr>`).join('')}</tbody></table>` :
      '<p>No contributions are assigned to you for this year. Ask the HOLA to assign a contribution, or save a story for later.</p>';
    for (const button of root.querySelectorAll('[data-record]')) button.addEventListener('click', () => {
      if (dirty && !window.confirm('Discard unsaved text and open this contribution?')) return;
      selected = button.dataset.record; dirty = false; detail();
    });
    if (!portal) {
      $('dept-work').hidden = !state.hola;
      $('dept-work').href = root.dataset.base + 'technology-publications/my-dept-work?year=' + state.year;
      const sources = params.get('tab') === 'sources';
      $('audit').hidden = sources || !state.hola;
      $('sources').hidden = !sources;
      for (const tab of ['audit', 'sources']) {
        const link = $(tab + '-tab');
        link.href = '?year=' + state.year + '&tab=' + tab;
        link.classList.toggle('is-active', (tab === 'sources') === sources);
        if ((tab === 'sources') === sources) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
      }
      if (!state.hola) $('summary').textContent = 'Publication Audit is available to the verified Technology HOLA. Use the Staff Submission Portal for your contributions.';
      $('settings').hidden = !state.hola;
      const archive = '1fqQj8I4KK97eVbby6TgEHag6rMu43frl';
      $('source-links').innerHTML = `<ul><li>${folderLink(archive, 'Technology School Magazine working archive - staff drafts and uploads')}</li>
        <li>${state.techEventSource?.url ? `<a href="${e(state.techEventSource.url)}" target="_blank" rel="noopener noreferrer">Tech Event Summary ${e(state.year)} - Top10</a>` :
          'No Tech Event Summary configured for ' + e(state.year)}</li>
        <li>${folderLink('1go1tbanZrkjGnCVuGpuDoRT16LwvPGo7', '2024 working year')}</li>
        <li>${folderLink('1Bpvpj3vaxMEQav3UuxQkY4KtW-fqVoBk', '2025 working year')}</li>
        <li>${folderLink('1p3r34FyglWqbfAXMZlY27Emoe7kBzmVH', '2026 working year')}</li>
        ${state.year === 2027 ? '<li>' + (state.workingYearId ? folderLink(state.workingYearId, '2027 working year') : '2027 working year is created on the first saved draft.') + '</li>' : ''}
        ${state.rows.map(row => `<li>${e(labels[row.discipline])}: ${folderLink(row.workingFolderId, 'Working folder')} ${folderLink(row.editorPresence?.folderId, 'Pounamu submission folder (read-only audit source)')}</li>`).join('')}
        ${state.settings?.editorFolderId ? '<li>' + folderLink(state.settings.editorFolderId, state.year + ' Pounamu Technology submission folder (manual HOLA handoff only)') + '</li>' : ''}
        </ul><p>Original files and their existing permissions are retained. The app never writes into Pounamu.</p>`;
      if (state.hola) {
        const settings = state.settings;
        $('school-deadline').value = localDate(settings.deadline);
        $('editor-folder').value = settings.editorFolderId;
        $('recipient').value = state.schoolEmail;
        $('test-recipient').value = settings.testRecipient;
        $('alerts').checked = settings.enabled;
        $('tech-source-id').value = settings.techEventSpreadsheetId || '';
      }
      $('tech-source-form').hidden = !state.hola;
    }
    if (selected) detail(false);
  }
  function checkPanel(row, location) {
    const check = row[location + 'Check'];
    if (!check) return `<h4>${location === 'working' ? 'Working-folder' : 'Pounamu'} image check</h4><p>Not yet checked.</p>`;
    return `<h4>${location === 'working' ? 'Working-folder' : 'Pounamu'} image check</h4><p>${e(count(check))}</p>
      <ul>${(check.separate || []).map(file => `<li>${fileLink(file.id, file.name)}</li>`).join('')}</ul>
      ${state.hola && !check.checks?.length && check.setKey && check.separate?.length ? `<div class="la-document-actions"><button type="button" data-confirm-set="${location}">Confirm separate photo set checked</button></div>` : ''}
      ${(check.checks || []).map(item => `<div class="la-document-record"><p>Embedded ${e(item.name)}: ${e(item.status)} ${item.fileId ? fileLink(item.fileId, 'Separate image') : ''}</p>
        ${state.hola ? `<div class="la-document-actions"><select aria-label="Separate image for ${e(item.name)}" id="match-${location}-${e(item.sha)}">
          <option value="">Choose corresponding separate image</option>${(check.separate || []).filter(file => file.sha).map(file => option(file.id, file.name, item.fileId)).join('')}</select>
          <button type="button" data-match="${e(item.sha)}" data-location="${location}">Confirm match</button>
          <button type="button" data-exempt="${e(item.sha)}" data-location="${location}">Exempt decorative image</button></div>` : ''}</div>`).join('')}`;
  }
  function detail(scroll = true) {
    const row = state.rows.find(item => item.id === selected);
    const panel = $('detail');
    if (!row) { panel.hidden = true; return; }
    const editable = row.year === 2027 && row.review !== 'ready';
    const leadPeople = row.contributorEvidence ? row.leadCandidates || [] : state.people;
    const teachingPeople = state.people.filter(person => row.currentStaffCandidates?.some(entry => entry.id === person.id) ||
      row.confirmedTeachers?.some(entry => entry.id === person.id));
    panel.hidden = false;
    panel.innerHTML = `<h3 tabindex="-1">${e(labels[row.discipline])} - ${e(row.title)}</h3>
      <p>Contributors: ${contributorMarkup(row)}<br>${leadMarkup(row)}</p>
      ${row.leadWarning && row.discipline !== 'overall' ? `<p role="status">${e(row.leadWarning)}</p>` : ''}
      ${row.discipline === 'overall' ? `<p>Automatically assigned to the verified Technology HOLA. The lead cannot be changed manually.</p>
        ${row.leadWarning ? `<p role="status">${e(row.leadWarning)}</p>` : ''}` : ''}
      ${row.contributorEvidence ? `<p>${row.contributorsOverride ? 'HOLA contributor override. ' : 'Year-specific KAMAR timetable assignments. '}
        ${row.contributorEvidence.status === 'needs-confirmation' ? 'Needs HOLA confirmation.' : 'Verified timetable coverage across all four terms.'}</p>
        <ul>${row.contributorEvidence.warnings.map(message => `<li>${e(message)}</li>`).join('')}</ul>` : ''}
      <p>School deadline: ${e(date(state.deadline))}<br>Internal due: ${e(row.internalDue || 'Not set')}</p>
      <p>${fileLink(row.articleId || row.editorEntryId, 'Open article')} ${fileLink(row.editorPresence?.articleId, 'Article filed in Pounamu')}
        ${folderLink(row.workingFolderId, 'Working folder')} ${folderLink(row.editorPresence?.folderId || state.settings?.editorFolderId, 'Pounamu submission folder')}</p>
      <p>${e(row.initialNote || '')}</p><h4>HOLA review notes</h4><p class="la-publication-text">${e(row.notes || 'No review notes yet.')}</p>
      ${editable ? `<form id="pub-draft-form" class="la-publication-form"><label>Title<input id="pub-title" maxlength="200" value="${e(row.title)}" required></label>
        <label>Article text<textarea id="pub-text" maxlength="100000" rows="12" required>${e(row.text)}</textarea></label>
        <div class="la-document-actions"><button type="submit">Save draft</button><button type="button" id="pub-submit"${row.articleId && row.canSubmit && !(row.contributors?.length > 1 && !row.leadId) ? '' : ' disabled'}>Submit saved draft for review</button></div>
        <p>All contributors edit this same draft. Only the nominated lead or HOLA submits it for review. Save changes first. Editing a submitted draft returns it to Draft.</p></form>
        <form id="pub-image-form" class="la-publication-form"><h4>Add a separate photo</h4>
        <label>JPG, PNG or TIF (under 8 MB)<input name="image" type="file" accept="image/jpeg,image/png,image/tiff,image/x-tiff,.tif,.tiff" required></label>
        <label>Caption<textarea name="caption" maxlength="2000" rows="2"></textarea></label>
        <label>Names, where required<input name="names" maxlength="2000"></label>
        <label>Cleared for publication<select name="cleared"><option value="unknown">Not yet confirmed</option><option value="yes">Yes</option><option value="no">No</option></select></label>
        <div class="la-document-actions"><button type="submit"${row.articleId ? '' : ' disabled'}>Add photo to this contribution</button></div></form>` :
        '<p>This article is read-only here. Historical originals are preserved; approved articles require HOLA changes-requested status before staff revisions.</p>'}
      <h4>Photos, captions and clearance</h4>${row.images.length ? row.images.map(image => `
        <form class="la-publication-form la-document-record" data-image="${e(image.id)}">${fileLink(image.id, image.name)}
        <label>Caption<textarea name="caption" maxlength="2000"${editable ? '' : ' readonly'}>${e(image.caption)}</textarea></label>
        <label>Names<input name="names" maxlength="2000" value="${e(image.names)}"${editable ? '' : ' readonly'}></label>
        <label>Cleared for publication<select name="cleared"${editable ? '' : ' disabled'}>${[['unknown', 'Not confirmed'], ['yes', 'Yes'], ['no', 'No']].map(([value, label]) => option(value, label, image.cleared)).join('')}</select></label>
        ${editable ? '<div class="la-document-actions"><button type="submit">Save photo details</button></div>' : ''}</form>`).join('') :
        '<p>No portal photo details recorded. Existing Drive images are listed below; captions and publication clearance remain unverified.</p>'}
      ${checkPanel(row, 'working')}${checkPanel(row, 'editor')}
      ${state.hola && !portal ? `<form id="pub-review-form" class="la-publication-form"><h4>HOLA review and assignment</h4>
        ${row.contributorEvidence ? `<label>Contributor assignment<select name="contributorMode">
          ${option('timetable', 'Use year-specific timetable suggestions', row.contributorsOverride ? 'manual' : 'timetable')}
          ${option('manual', 'Preserve HOLA contributor override', row.contributorsOverride ? 'manual' : 'timetable')}</select></label>
          <fieldset id="pub-contributors"><legend>Contributors to this one shared article</legend>
          ${state.people.map(person => `<label><input type="checkbox" name="contributorIds" value="${e(person.id)}"${row.contributors?.some(item => item.id === person.id) ? ' checked' : ''}${row.contributorsOverride ? '' : ' disabled'}> ${e(person.name)}</label>`).join('')}
          </fieldset><p>Choose HOLA override to change contributors. The lead must be one of the selected contributors. New timetable suggestions never replace a HOLA override.</p>
          <details><summary>HOLA-confirmed subject teaching for ${e(row.year)}</summary>
            <p>Confirm actual teaching in this discipline that is missing from KAMAR. This adds the subject to Current Staff labels and lead eligibility for this year only; it never changes the timetable or saved article wording.
            Save the confirmation, then choose the lead.</p>
            <fieldset><legend>Additional confirmed teachers</legend>${teachingPeople.map(person =>
              `<label><input type="checkbox" name="confirmedTeacherIds" value="${e(person.id)}"${row.confirmedTeachers?.some(entry => entry.id === person.id) ? ' checked' : ''}> ${e(person.name)}</label>`).join('')}
            </fieldset></details>` : ''}
        ${row.discipline === 'overall' ? `<p>Assigned lead: ${e(leadName(row))} (Technology HOLA)</p>
          <input type="hidden" name="leadId" value="${e(row.leadId || '')}">` :
          `<label>Assigned lead<select name="leadId">${option('', 'Unassigned', row.leadId)}
            ${row.leadId && !leadPeople.some(person => person.id === row.leadId) ? option(row.leadId, leadName(row) + ' (saved lead; needs confirmation)', row.leadId) : ''}
            ${leadPeople.map(person => option(person.id, person.name, row.leadId)).join('')}</select></label>
            ${row.contributorEvidence ? `<p>Choose one lead from Current Staff ticked and saved for ${e(row.year)}, with KAMAR evidence or explicit HOLA-confirmed teaching in this discipline.
              Other contributors remain listed for consultation. No lead is chosen automatically.
              ${!leadPeople.length ? 'No eligible current staff are selected yet. ' : ''}
              <a href="${e(root.dataset.base + 'technology-publications/my-dept-work?year=' + row.year)}">Update and save Current Staff in the Overall Article Builder</a>.</p>` : ''}`}
        <label>Internal due date<input name="internalDue" type="date" value="${e(row.internalDue)}"></label>
        <label>Separate photos required<select name="photosRequired">${[['', 'To confirm'], ['true', 'Yes'], ['false', 'No']].map(([value, label]) => option(value, label, row.photosRequired)).join('')}</select></label>
        <label>Review status<select name="review">${Object.entries(reviews).map(([value, label]) => option(value, label, row.review)).join('')}</select></label>
        <label>Review notes<textarea name="notes" maxlength="10000" rows="4">${e(row.notes)}</textarea></label>
        <div class="la-document-actions"><button type="submit">Save review and assignment</button></div>
        <p>Ready for editor does not mark Sent to editor. Manually file the approved article and separate photos in Pounamu, then refresh the audit.</p></form>` : ''}`;
    if (scroll) { panel.querySelector('h3').focus(); panel.scrollIntoView({ block: 'start', behavior: 'smooth' }); }
    const path = 'contributions/' + row.id;
    $('draft-form')?.addEventListener('input', () => { dirty = true; });
    $('draft-form')?.addEventListener('submit', event => { event.preventDefault(); run(async () => {
      await request(path + '/draft', { method: 'PUT', body: { version: row.version, title: $('title').value, text: $('text').value } });
      dirty = false; await load(); $('status').textContent = 'Draft saved in the Technology working folder.';
    }); });
    $('submit')?.addEventListener('click', () => run(async () => {
      if (dirty) throw new Error('Save your draft changes before submitting.');
      await request(path + '/submit', { method: 'POST', body: { version: row.version } });
      await load(); $('status').textContent = 'Submitted for review - awaiting HOLA review. Not sent to Pounamu.';
    }));
    $('image-form')?.addEventListener('submit', event => { event.preventDefault(); run(async () => {
      if (dirty) throw new Error('Save your text changes before adding a photo.');
      const data = new FormData(event.target); data.set('version', String(row.version));
      await request(path + '/images', { method: 'POST', body: data });
      await load(); $('status').textContent = 'Photo added to the same contribution.';
    }); });
    for (const form of panel.querySelectorAll('[data-image]')) form.addEventListener('submit', event => {
      event.preventDefault(); run(async () => {
        if (dirty) throw new Error('Save article text changes before updating photo details.');
        await request(path + '/images/' + form.dataset.image, { method: 'PUT', body: { ...Object.fromEntries(new FormData(form)), version: row.version } });
        await load(); $('status').textContent = 'Photo details saved.';
      });
    });
    $('review-form')?.elements.contributorMode?.addEventListener('change', event => {
      for (const input of $('contributors').querySelectorAll('input')) input.disabled = event.target.value !== 'manual';
    });
    $('review-form')?.addEventListener('submit', event => { event.preventDefault(); run(async () => {
      if (dirty) throw new Error('Save article text changes before updating the review.');
      const form = new FormData(event.target), data = Object.fromEntries(form);
      await request(path + '/review', { method: 'PUT', body: { ...data, leadId: data.leadId || null,
        ...(row.contributorEvidence ? { contributorIds: form.getAll('contributorIds'),
          confirmedTeacherIds: form.getAll('confirmedTeacherIds') } : {}),
        photosRequired: data.photosRequired === '' ? null : data.photosRequired === 'true', version: row.version } });
      await load(); $('status').textContent = 'Review and assignment saved. Refresh the audit to rerun image checks.';
    }); });
    for (const button of panel.querySelectorAll('[data-match],[data-exempt]')) button.addEventListener('click', () => run(async () => {
      if (dirty) throw new Error('Save article text changes before confirming images.');
      const location = button.dataset.location, sha = button.dataset.match || button.dataset.exempt;
      const fileId = document.getElementById('match-' + location + '-' + sha).value;
      await request(path + '/image-decision', { method: 'POST', body: { version: row.version, location, sha,
        ...(button.dataset.exempt ? { exempt: true } : { fileId }) } });
      await load(); $('status').textContent = 'HOLA image decision saved. Refresh the audit to apply it to current files.';
    }));
    for (const button of panel.querySelectorAll('[data-confirm-set]')) button.addEventListener('click', () => run(async () => {
      await request(path + '/image-decision', { method: 'POST', body: { version: row.version,
        location: button.dataset.confirmSet, confirmSeparate: true } });
      await load(); $('status').textContent = 'Separate photo set confirmed. Refresh the audit to recheck the current files.';
    }));
  }
  async function load() {
    state = await request($('year').value);
    render();
    $('status').textContent = state.hola || portal ? 'Contributions loaded.' : 'Open the Staff Submission Portal to manage your assigned contributions.';
    $('refresh').disabled = !portal && !state.hola;
  }
  $('year').addEventListener('change', () => {
    if (dirty && !window.confirm('Discard unsaved text and change year?')) { $('year').value = String(state.year); return; }
    const url = new URL(location.href); url.searchParams.set('year', $('year').value); dirty = false; location.assign(url.href);
  });
  $('refresh').addEventListener('click', () => run(async () => {
    if (dirty) throw new Error('Save your text before refreshing.');
    if (!portal) await request(state.year + '/refresh', { method: 'POST' });
    await load(); $('status').textContent = portal ? 'Contributions reloaded.' : 'Audit refreshed from the configured working and Pounamu folders.';
  }));
  $('connect').addEventListener('click', () => run(async () => {
    if (dirty) throw new Error('Save or copy your text before connecting Google.');
    if (!google?.csrf) throw new Error('Google connection setup is unavailable. Reload or ask the administrator to check publication OAuth setup.');
    const result = await request('google/connect', { method: 'POST', csrf: google.csrf,
      body: { tab: $('year').value, returnTo: portal ? 'portal' : 'audit' } });
    location.assign(result.url);
  }));
  $('story')?.addEventListener('click', () => run(async () => {
    if (dirty) throw new Error('Save your current text before creating another story.');
    const row = await request(state.year + '/stories', { method: 'POST' });
    selected = row.id; await load(); $('status').textContent = 'Story created. Add text and save the draft.';
  }));
  $('settings-form')?.addEventListener('submit', event => { event.preventDefault(); run(async () => {
    await request(state.year + '/settings', { method: 'PUT', body: { version: state.settings.version,
      deadline: nzTimestamp($('school-deadline').value), editorFolderId: $('editor-folder').value.trim(),
      recipient: $('recipient').value.trim(), testRecipient: $('test-recipient').value.trim(), enabled: $('alerts').checked } });
    await load(); $('status').textContent = 'Publication settings saved.';
  }); });
  $('tech-source-form')?.addEventListener('submit', event => { event.preventDefault(); run(async () => {
    if (dirty) throw new Error('Save your current contribution edits before changing the event source.');
    await request(state.year + '/tech-event-source', { method: 'PUT', body: {
      version: state.settings.version, spreadsheetId: $('tech-source-id').value.trim()
    } });
    await load(); $('status').textContent = 'Tech Event Summary source saved for ' + state.year + '. Existing article selections and prose are unchanged.';
  }); });
  $('preview-email')?.addEventListener('click', () => run(async () => {
    const preview = await request(state.year + '/email-preview');
    $('email-preview').textContent = preview.subject + '\n\n' + preview.text;
    $('email-preview').hidden = false; $('status').textContent = 'Email preview only - nothing sent.';
  }));
  $('test-email')?.addEventListener('click', () => run(async () => {
    const result = await request(state.year + '/test-email', { method: 'POST' });
    await load(); $('status').textContent = result.message + ' You may now explicitly enable scheduled alerts for these saved settings.';
  }));
  window.addEventListener('beforeunload', event => { if (dirty) { event.preventDefault(); event.returnValue = ''; } });
  (async () => {
    try { await load(); } catch (error) { $('status').textContent = error.message; }
    try {
      google = await request('google/config');
      $('connect').textContent = google.connected ? 'Reconnect school Google account' : 'Connect school Google account';
    } catch (error) { $('status').textContent += ' Google: ' + error.message; }
  })();
})();
