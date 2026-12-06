const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const express = require('express');
const { createModuleRouter } = require('./app');
const { renderShell, renderCourseDevelopment, renderTechnologyPublications, renderBudgetResources } = require('./shell');
const { renderPgc } = require('./pgc');

test('builder team choices label confirmed year-specific starts and cover, preserve edits on refresh and carry the year across tabs', async () => {
  const elements = new Map();
  const tabIds = ['work-tab-highlight', 'work-tab-team', 'work-tab-ahead'];
  let focused;
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      id, value: '', innerHTML: '', textContent: '', checked: false, disabled: false, isConnected: true,
      dataset: { base: '/module/' }, listeners: {}, children: [], attributes: {},
      addEventListener(name, handler) { this.listeners[name] = handler; },
      querySelectorAll(selector) { return id === 'la-article-builder' && selector === '[data-work-tab]' ? tabIds.map(element) : []; },
      getAttribute(name) { return this.attributes[name]; },
      setAttribute(name, value) { this.attributes[name] = value; },
      focus() { focused = id; },
      scrollIntoView() {},
      matches() { return false; },
      insertAdjacentHTML(_where, html) { this.innerHTML += html; }
    });
    return elements.get(id);
  }
  tabIds.forEach((id, index) => {
    element(id).attributes['aria-controls'] = id.replace('-tab-', '-panel-');
    element(id.replace('-tab-', '-panel-')).hidden = index !== 0;
  });
  for (const [id, path] of [['pub-audit-tab', '?tab=audit'], ['pub-sources-tab', '?tab=sources'],
    ['pub-dept-work', '/my-dept-work']]) {
    element(id).href = 'https://school.example/module/technology-publications' + path;
  }
  const people = [{ id: '1', name: 'New Teacher', role: 'Digital Technology' },
    { id: '2', name: 'Cover Teacher', role: 'Textiles' }, { id: '3', name: 'Unconfirmed Teacher', role: '' }];
  const confirmations = [];
  const recordedChanges = new Map();
  const previews = [];
  const drafts = [];
  let saveUnavailable = false;
  const previewText = 'Technology team\n\n' + '<b>Publication wording stays plain text</b>\n'.repeat(80);
  let refreshed = false, googleReads = 0, googleUnavailable = false;
  vm.runInNewContext(fs.readFileSync(require.resolve('./public/department-work.js'), 'utf8'), {
    document: { getElementById: element }, URL, URLSearchParams,
    location: { search: '?year=2026', href: 'https://school.example/module/technology-publications/my-dept-work?year=2026' },
    history: { replaceState() {} }, window: { addEventListener() {}, confirm: () => true },
    fetch: async (input, options) => {
      if (input.endsWith('/google/config')) {
        googleReads++;
        return googleUnavailable ? Response.json({ error: 'Saved Google connection unavailable.' }, { status: 503 }) :
          Response.json({ mode: 'persistent', connected: true, csrf: 'google-test' });
      }
      if (input.endsWith('/builder') && options.method === 'PUT') {
        const draft = JSON.parse(options.body);
        drafts.push(draft);
        return saveUnavailable ? Response.json({ error: 'Working folder unavailable.' }, { status: 503 }) :
          Response.json({ year: input.includes('/2027/') ? 2027 : 2026, version: draft.version + 1,
            title: draft.title, text: draft.text, builder: draft.builder, review: 'pending' });
      }
      if (input.endsWith('/builder/preview')) {
        previews.push(JSON.parse(options.body));
        return Response.json({ text: previewText });
      }
      if (input.endsWith('/staffing/profiles/2/change')) {
        confirmations.push(JSON.parse(options.body));
        const entry = {
          id: '2/' + confirmations.at(-1).type, staffId: '2', type: confirmations.at(-1).type, year: 2026, term: confirmations.at(-1).term,
          name: 'Cover Teacher', role: 'Edited teaching area', actingRole: confirmations.at(-1).actingRole, publicationText: ''
        };
        recordedChanges.set(entry.id, entry);
        return Response.json({ version: 2, suggestions: [...recordedChanges.values()] });
      }
      const year = input.includes('/2027/') ? 2027 : 2026;
      return Response.json({ row: { year, title: 'Saved article', text: 'Saved prose', review: 'Pending', version: 1,
        workingFolderId: 'incorrect_legacy_folder' }, workingYearId: 'selected_working_year_' + year,
        people: people.map(person => ({ ...person, role: year === 2026 ? person.role : '' })),
        currentTeam: people.slice(0, 2).map(person => ({ ...person, role: year === 2026 ? person.role : '' })),
        profileVersions: { 2: 1 }, csrf: 'test', suggestions: year === 2026 ? [
          { id: 'start', staffId: '1', type: 'technology-start', year, term: refreshed ? 2 : 3, name: people[0].name, publicationText: '' },
          { id: 'cover', staffId: '2', type: 'cover', year, term: 4, name: people[1].name, publicationText: '' }
        ] : [],
        staffingEvidence: year === 2026 ? [{ staffId: '3', firstTerm: 4 }] : [] });
    }
  });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  await settle();
  assert.equal(element('work-connect').textContent, 'Reconnect school Google account');
  assert.match(element('work-google-status').textContent, /connection saved/);
  assert.match(element('work-links').innerHTML, /folders\/selected_working_year_2026/);
  assert.doesNotMatch(element('work-links').innerHTML, /incorrect_legacy_folder/);
  assert.match(element('work-person').innerHTML, /New Teacher - New to Technology: Term 3, 2026/);
  assert.match(element('work-person').innerHTML, /Cover Teacher - Temporary cover: Term 4, 2026/);
  assert.match(element('work-person').innerHTML, /Unconfirmed Teacher - First timetable appearance: Term 4, 2026 - needs HOLA confirmation/);
  assert.match(element('work-current-staff').innerHTML, /Cover Teacher - Textiles/);
  assert.doesNotMatch(element('work-current-staff').innerHTML, /Temporary cover|New to Technology|Unconfirmed Teacher/);
  assert.equal(new URL(element('pub-sources-tab').href).searchParams.get('year'), '2026');
  element('work-text').value = 'My edited prose';
  element('work-person').value = '2';
  element('work-form').listeners.input();
  refreshed = true;
  element('work-refresh').listeners.click();
  await settle();
  assert.equal(element('work-text').value, 'My edited prose');
  assert.match(element('work-person').innerHTML, /New to Technology: Term 2, 2026/);
  assert.match(element('work-person').innerHTML, /value="2" selected/);
  const currentInput = { checked: true, value: '2', matches: selector => selector === '[data-current-staff]' };
  element('la-article-builder').listeners.change({ target: currentInput });
  assert.match(element('work-team').innerHTML, /name="name" maxlength="200" value="Cover Teacher"/, 'annotation never becomes publication wording');
  assert.match(element('work-team').innerHTML, /data-staff-id="2"/);
  assert.match(element('work-team').innerHTML, /name="role" maxlength="200" value="Textiles"/);
  assert.doesNotMatch(element('work-team').innerHTML, /data-confirm-change|name="changeType"|Effective term/);
  const teamMarkup = element('work-team').innerHTML;
  const teamControls = {
    '[name=include]': { checked: true }, '[name=order]': { value: '3' },
    '[name=name]': { value: 'Edited current display name' }, '[name=role]': { value: 'Edited current subjects' }
  };
  const currentRow = { dataset: { staffId: '2' }, querySelector: selector => teamControls[selector] };
  element('work-team').querySelectorAll = () => element('work-team').innerHTML.includes('data-staff-id="2"') ? [currentRow] : [];
  currentInput.checked = false;
  element('la-article-builder').listeners.change({ target: currentInput });
  assert.equal(teamControls['[name=include]'].checked, false);
  currentInput.checked = true;
  element('la-article-builder').listeners.change({ target: currentInput });
  assert.equal(teamControls['[name=include]'].checked, true);
  assert.equal(teamControls['[name=name]'].value, 'Edited current display name');
  assert.equal(element('work-team').innerHTML, teamMarkup, 'reselecting does not duplicate the member or discard wording');
  element('work-add-person').listeners.click();
  assert.match(element('work-change').innerHTML, /data-change-row data-staff-id="2"/);
  assert.match(element('work-change').innerHTML, /name="role" maxlength="200" value="Textiles"/);
  assert.match(element('work-change').innerHTML, /data-confirm-change/);
  assert.equal(element('work-team').innerHTML, teamMarkup, 'opening staffing changes does not alter the Current Staff list');
  let arrivalType = '', effectiveTerm = '4';
  const termControl = { get value() { return effectiveTerm; }, set value(value) { effectiveTerm = value; } };
  const actingControl = { value: '' }, actingLabel = { hidden: true };
  const row = { dataset: { staffId: '2' }, querySelector: selector => selector === '[name=changeTerm]' ? termControl :
    selector === '[name=actingRole]' ? actingControl : selector === '[data-acting-role]' ? actingLabel : ({
    value: selector === '[name=changeType]' ? arrivalType : 'Edited teaching area'
  }) };
  const target = { closest: selector => selector === '[data-confirm-change]' ? { closest: () => row } : null };
  element('la-article-builder').listeners.click({ target });
  await settle();
  assert.equal(confirmations.length, 0, 'saving requires an explicit status confirmation');
  arrivalType = 'cover';
  element('la-article-builder').listeners.click({ target });
  await settle();
  assert.equal(confirmations[0].version, 1);
  assert.equal(confirmations[0].role, 'Edited teaching area', 'HOLA edits win over the timetable suggestion');
  assert.match(element('work-arrivals').innerHTML, /Cover Teacher - Temporary cover, 2026, Edited teaching area/);
  assert.equal(element('work-team').innerHTML, teamMarkup, 'saving history does not rebuild or discard team edits');
  assert.equal(element('work-text').value, 'My edited prose');
  element('la-article-builder').listeners.click({ target });
  await settle();
  assert.equal(confirmations[1].version, 2, 'the returned profile version is used for subsequent saves');
  arrivalType = 'leave';
  element('la-article-builder').listeners.change({ target: {
    matches: selector => selector === '[name=changeType]', value: arrivalType, closest: () => row
  } });
  assert.equal(effectiveTerm, '', 'a new leave period must not inherit the arrival or cover term');
  effectiveTerm = '3';
  element('la-article-builder').listeners.click({ target });
  await settle();
  assert.match(element('work-departures').innerHTML, /Cover Teacher - Temporary leave, 2026, Edited teaching area/);
  assert.match(element('work-arrivals').innerHTML, /Cover Teacher - Temporary cover/);
  assert.doesNotMatch(element('work-arrivals').innerHTML, /Temporary leave/);
  assert.match(element('work-person').innerHTML, /Temporary leave: Term 3, 2026/);
  assert.equal(element('work-text').value, 'My edited prose');
  arrivalType = 'reduced-allocation';
  element('la-article-builder').listeners.change({ target: {
    matches: selector => selector === '[name=changeType]', value: arrivalType, closest: () => row
  } });
  assert.equal(actingLabel.hidden, false);
  effectiveTerm = '2';
  element('la-article-builder').listeners.click({ target });
  await settle();
  assert.equal(confirmations.length, 3, 'an acting role must be confirmed before saving reduced time');
  actingControl.value = 'APL';
  element('la-article-builder').listeners.click({ target });
  await settle();
  assert.equal(confirmations[3].actingRole, 'APL');
  assert.match(element('work-reductions').innerHTML, /Cover Teacher - Reduced Time Allocation/);
  assert.match(element('work-reductions').innerHTML, /Acting APL/);
  assert.doesNotMatch(element('work-departures').innerHTML, /Reduced Time Allocation/);
  assert.match(element('work-arrivals').innerHTML, /Temporary cover/);
  assert.match(element('work-departures').innerHTML, /Temporary leave/);
  assert.equal(element('work-text').value, 'My edited prose');
  element('work-headline').value = 'Edited department highlight';
  element('work-ahead').value = 'Edited next-year plans';
  element('work-tab-team').listeners.click();
  assert.equal(element('work-panel-highlight').hidden, true);
  assert.equal(element('work-panel-team').hidden, false);
  assert.equal(element('work-tab-team').getAttribute('aria-selected'), 'true');
  element('work-tab-team').listeners.keydown({ key: 'End', preventDefault() {} });
  assert.equal(focused, 'work-tab-ahead');
  assert.equal(element('work-panel-ahead').hidden, false);
  element('work-tab-ahead').listeners.keydown({ key: 'ArrowRight', preventDefault() {} });
  assert.equal(focused, 'work-tab-highlight', 'keyboard navigation wraps');
  element('work-form').reportValidity = () => {
    element('work-form').listeners.invalid({ target: { closest: () => element('work-panel-team') } });
    return false;
  };
  element('work-build').listeners.click();
  assert.equal(element('work-panel-team').hidden, false, 'validation reveals a hidden invalid field');
  assert.equal(previews.length, 0, 'invalid fields are checked before sending a build request');
  element('work-form').reportValidity = () => true;
  element('work-build').listeners.click();
  await settle();
  assert.equal(previews[0].builder.highlight.headline, 'Edited department highlight');
  assert.equal(previews[0].builder.ahead, 'Edited next-year plans', 'building includes fields from hidden tabs');
  assert.equal(previews[0].builder.team[0].name, 'Edited current display name');
  assert.equal(previews[0].builder.team[0].role, 'Edited current subjects', 'staffing-history corrections do not replace team article wording');
  assert.equal(element('work-text').value, 'My edited prose');
  assert.equal(element('work-preview').textContent, previewText, 'long previews retain all line breaks as plain text');
  assert.equal(element('work-preview').innerHTML, '', 'publication wording is never inserted as HTML');
  element('work-apply').listeners.click();
  assert.equal(element('work-text').value, previewText, 'applying the expanded preview preserves the complete prose');
  element('work-form').listeners.submit({ preventDefault() {} });
  assert.equal(element('work-save-status').textContent, 'Saving draft...', 'success is not shown before the save completes');
  await settle();
  assert.equal(drafts[0].text, previewText);
  assert.equal(element('work-save-status').textContent, 'Draft version 2 saved for 2026 in the working folder.');
  element('work-text').value = 'Unsaved edits after the successful save';
  element('work-form').listeners.input();
  assert.equal(element('work-save-status').textContent, '', 'edits clear the previous save confirmation');
  saveUnavailable = true;
  element('work-form').listeners.submit({ preventDefault() {} });
  await settle();
  assert.equal(element('work-save-status').textContent, 'Save failed: Working folder unavailable.');
  assert.doesNotMatch(element('work-save-status').textContent, /version 2 saved/);
  assert.equal(element('work-text').value, 'Unsaved edits after the successful save', 'failed saves retain unsaved prose');
  assert.equal(drafts[1].version, 2, 'the returned saved version is used on the next attempt');
  element('work-year').value = '2027';
  element('work-year').listeners.change();
  await settle();
  assert.equal(element('work-save-status').textContent, '', 'a year change clears the previous year save message');
  assert.doesNotMatch(element('work-person').innerHTML, /2026|New to Technology|Temporary cover|First timetable appearance/);
  assert.match(element('work-current-staff').innerHTML, /Teaching subjects not verified for 2027/);
  assert.equal(new URL(element('pub-audit-tab').href).searchParams.get('year'), '2027');
  assert.equal(new URL(element('pub-sources-tab').href).searchParams.get('tab'), 'sources');
  assert.equal(new URL(element('pub-dept-work').href).searchParams.get('year'), '2027');
  assert.equal(googleReads, 2, 'the saved Google connection is restored when loading another year');
  assert.equal(element('work-connect').textContent, 'Reconnect school Google account');
  assert.match(element('work-links').innerHTML, /folders\/selected_working_year_2027/);
  assert.doesNotMatch(element('work-links').innerHTML, /selected_working_year_2026/);
  googleUnavailable = true;
  element('work-year').value = '2026';
  element('work-year').listeners.change();
  await settle();
  assert.match(element('work-google-status').textContent, /Saved Google connection unavailable/);
  assert.match(element('work-status').textContent, /Saved Google connection unavailable/);
  assert.equal(element('work-text').value, 'Saved prose', 'Google status failure leaves the loaded draft available');
});

test('publication audit bolds only the lead and restricts its picker to current saved candidates, retaining warned nominations', async () => {
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      id, value: '', innerHTML: '', textContent: '', disabled: false, isConnected: true, listeners: {}, elements: {},
      dataset: { base: '/module/', portal: 'false', record: 'shared-text' },
      classList: { toggle() {} }, setAttribute() {}, removeAttribute() {}, focus() {}, scrollIntoView() {},
      addEventListener(name, handler) { this.listeners[name] = handler; },
      querySelectorAll(selector) { return id === 'la-publications' && selector === '[data-record]' ? [element('record-button')] : []; },
      querySelector() { return element('detail-heading'); }
    });
    return elements.get(id);
  }
  const lead = { id: 'lead', name: 'Lead & Teacher' };
  const consulting = { id: 'consulting', name: 'Consult <Teacher>' };
  const unselected = { id: 'unselected', name: 'Unticked current teacher' };
  const row = { id: 'shared-text', discipline: 'text', year: 2026, title: 'Shared article', leadId: lead.id,
    leadSource: 'hola', leadCandidates: [lead], contributors: [lead, consulting], images: [], notes: '', internalDue: '',
    review: 'pending', state: 'submitted', articleId: 'working-text', editorPresence: { sent: true, articleId: 'annual-text' },
    workingCheck: { articleId: 'working-text', status: 'Missing image files', checks: [{ sha: 'embedded-picture' }], separate: [] },
    confirmedTeachers: [lead], currentStaffCandidates: [lead],
    contributorEvidence: { status: 'verified', warnings: [], suggestions: [lead, consulting] } };
  const snapshot = { rows: [row], year: 2026, hola: true, people: [lead, consulting, unselected], settings: {}, deadline: '' };
  const client = fs.readFileSync(require.resolve('./public/publications.js'), 'utf8');
  const context = {
    document: { getElementById: element }, URL, URLSearchParams, Intl, FormData,
    location: { search: '?year=2026', href: 'https://school.example/module/technology-publications?year=2026' },
    window: { addEventListener() {}, confirm: () => true },
    fetch: async input => Response.json(input.endsWith('/google/config') ? { connected: true } : snapshot)
  };
  vm.runInNewContext(client, context);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  await settle();
  const table = element('pub-table').innerHTML;
  assert.doesNotMatch(table, /<th>HOLA review<\/th>|Awaiting HOLA review \(Pending\)/);
  assert.equal((table.match(/<th>/g) || []).length, 5);
  assert.match(table, /href="https:\/\/drive.google.com\/file\/d\/annual-text\/view"[^>]*>Yes<\/a>/);
  assert.match(table, /Embedded: 1 images; Separate: 0 files/);
  assert.match(table, /Images in the article must also be supplied as matching separate JPG\/PNG\/TIF files/);
  assert.doesNotMatch(table, /image-free/);
  assert.match(table, /<td class="la-publication-image-warning">[\s\S]*?Images in the article must also be supplied/);
  assert.equal((table.match(/class="la-publication-image-warning"/g) || []).length, 1, 'only the Article cell is highlighted');
  assert.match(table, /class="la-publication-contributors"><strong>TEXT-LEAD: Lead &amp; Teacher<\/strong><br>Consult: Consult &lt;Teacher&gt;<\/p>/);
  assert.doesNotMatch(table, /<strong>Consult/);
  element('record-button').listeners.click();
  let picker = /<select name="leadId">([\s\S]*?)<\/select>/.exec(element('pub-detail').innerHTML)[1];
  assert.match(picker, /value="lead" selected/);
  assert.doesNotMatch(picker, /value="consulting"|value="unselected"/);
  assert.match(element('pub-detail').innerHTML, /Current Staff ticked and saved for 2026/);
  assert.match(element('pub-detail').innerHTML, /HOLA review and assignment/);
  assert.match(element('pub-detail').innerHTML, /name="confirmedTeacherIds" value="lead" checked/);
  assert.doesNotMatch(element('pub-detail').innerHTML, /name="confirmedTeacherIds" value="unselected"/);
  row.leadId = consulting.id;
  row.leadCandidates = [];
  row.leadWarning = 'Saved lead retained; needs HOLA confirmation.';
  row.workingCheck.checks = [];
  row.editorCheck = { articleId: 'annual-text', status: 'Matched', checks: [{ sha: 'annual-picture' }], separate: [{ id: 'photo-file' }] };
  element('pub-refresh').listeners.click();
  await settle();
  assert.doesNotMatch(element('pub-table').innerHTML, /class="la-publication-image-warning"/, 'matched separate files allow images to remain in Pounamu articles');
  assert.match(element('pub-table').innerHTML, /Images may remain in the article/);
  row.editorCheck.status = 'Missing image files';
  element('pub-refresh').listeners.click();
  await settle();
  assert.match(element('pub-table').innerHTML, /class="la-publication-image-warning"/, 'present files that do not match embedded images still need attention');
  picker = /<select name="leadId">([\s\S]*?)<\/select>/.exec(element('pub-detail').innerHTML)[1];
  assert.match(picker, /value="consulting" selected>Consult &lt;Teacher&gt; \(saved lead; needs confirmation\)/);
  assert.match(element('pub-detail').innerHTML, /Saved lead retained; needs HOLA confirmation/);
  assert.match(element('pub-detail').innerHTML, /No eligible current staff are selected yet/);
  row.editorCheck.checks = [];
  element('pub-refresh').listeners.click();
  await settle();
  assert.doesNotMatch(element('pub-table').innerHTML, /la-publication-image-warning|Images in the article must also be supplied/, 'copies without embedded images have no embedded-image warning');
  element('la-publications').dataset.portal = 'true';
  vm.runInNewContext(client, context);
  await settle();
  assert.match(element('pub-table').innerHTML, /<th>HOLA review<\/th>/);
  assert.match(element('pub-table').innerHTML, /Awaiting HOLA review \(Pending\)/);
  assert.equal((element('pub-table').innerHTML.match(/<th>/g) || []).length, 6);
});

test('MONTY endpoints require module teacher access, use the signed-in identity and return explicit failures', async () => {
  let user, fail = false, calls = 0;
  const app = express();
  app.use((req, res, next) => { req.user = user; next(); });
  app.use('/module/', createModuleRouter({
    montyConnection: {
      router: express.Router().get('/config', (_req, res) => res.json({ connected: true, csrf: 'synthetic-csrf' })),
      access: async () => ({ token: 'synthetic-token', connectionId: 'synthetic-connection' }),
      unchanged: async () => {}
    },
    montyFinance: { read: async (token, current, discipline) => {
      calls++;
      assert.equal(current, user);
      assert.equal(token, 'synthetic-token');
      assert.equal(discipline, 'wood');
      if (fail) throw new Error('The latest MONTY PDF cannot be verified.');
      return { heading: '335 Graphics', rows: [], totals: [] };
    } }
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/module/api/budget/monty/`;
  try {
    for (const path of ['config', 'wood']) {
      assert.equal((await fetch(base + path)).status, 401);
    }
    user = { roles: ['Student'] };
    assert.equal((await fetch(base + 'wood')).status, 403);
    user = { roles: ['Teacher'], email: 'teacher@example.invalid' };
    const config = await (await fetch(base + 'config')).json();
    assert.deepEqual(config, { connected: true, csrf: 'synthetic-csrf' });
    const response = await fetch(base + 'wood');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal((await response.json()).heading, '335 Graphics');
    assert.equal((await fetch(base + 'other')).status, 400);
    assert.equal(calls, 1);
    fail = true;
    const unavailable = await fetch(base + 'wood');
    assert.equal(unavailable.status, 502);
    assert.deepEqual(await unavailable.json(), { error: 'The latest MONTY PDF cannot be verified.' });
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('Strand Overview exposes only live aggregate budgets to the verified Technology department', async t => {
  let now = Date.parse('2026-12-31T10:59:59Z');
  t.mock.method(Date, 'now', () => now);
  let user, department = 'Technology', adminDepartments = [], reads = 0, unavailable = false, directoryUnavailable = false, publicationReads = 0, publicationUnavailable = false;
  const percentages = { text: '30', food: '97', dtech: '90', wood: '52' };
  const source = { receivedDate: '2026-10-05', year: '2026', title: 'Synthetic MONTY',
    url: 'https://drive.google.com/file/d/synthetic/view' };
  const app = express();
  app.use((req, _res, next) => { req.user = user; next(); });
  app.use('/module', createModuleRouter({
    loadTeam: async () => ({ access: { all: user.roles.includes('ADMIN'), departments: [department] },
      departments: [department], myId: null, unmatched: false, people: [] }),
    loadLeadershipDepartments: async () => {
      if (directoryUnavailable) throw new Error('Directory unavailable');
      return adminDepartments;
    },
    montyConnection: { router: express.Router(),
      access: async req => { assert.equal(req.user, user); return { token: 'synthetic-owner-token', connectionId: 'current' }; },
      unchanged: async (_req, id) => { assert.equal(id, 'current'); } },
    montyFinance: { read: async (token, current, discipline, options) => {
      reads++;
      assert.equal(token, 'synthetic-owner-token');
      assert.equal(current, user);
      assert.equal(discipline, 'dtech');
      assert.deepEqual(options, { percentagesOnly: true });
      if (unavailable) throw new Error('Latest MONTY unavailable.');
      return { percentages, period: 'Synthetic period', source, rows: [['Private account row']], totals: [] };
    } },
    trelloFetch: async () => { assert.fail('Strand Overview must not read or write Trello'); },
    publications: { strandSummary: async (req, year) => {
      publicationReads++;
      assert.equal(req.canViewStaffOverview, true);
      if (publicationUnavailable) throw Object.assign(new Error('Publication audit unavailable.'), { status: 503 });
      return { year: Number(year), subjects: {} };
    } }
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/module/`;
  const endpoint = base + 'api/strand-overview/budgets';
  const magazineEndpoint = base + 'api/strand-overview/publications';
  assert.equal((await fetch(endpoint)).status, 401);
  assert.equal((await fetch(magazineEndpoint)).status, 401);
  user = { roles: ['Student'] };
  assert.equal((await fetch(endpoint)).status, 403);
  assert.equal((await fetch(magazineEndpoint)).status, 403);
  user = { id: 'teacher', email: 'teacher@example.invalid', roles: ['Teacher'] };
  const html = await (await fetch(base)).text();
  assert.deepEqual([...html.matchAll(/data-strand="([^"]+)"[^>]*>([^<]+)<\/button>/g)].map(match => [match[1], match[2]]),
    [['text', 'TEXT'], ['food', 'FOOD'], ['dtech', 'DTECH'], ['wood', 'WOOD']]);
  const panel = html.match(/<aside[^>]+id="la-strand-panel"[\s\S]*?<\/aside>/)[0];
  assert.match(panel, /Tasks/);
  assert.doesNotMatch(panel, /checkbox|trello|la-monty-connect|la-monty-refresh|la-monty-status|la-monty-content/i);
  assert.doesNotMatch(html, /framework\/monty-finance\.js/);
  assert.match(panel, /data-api="\/module\/api\/strand-overview\/budgets"/);
  assert.match(panel, /id="la-strand-budget"[\s\S]*id="la-strand-magazine"/);
  assert.doesNotMatch(panel, /la-strand-publication-year|School Magazine year|<select/);
  const magazineResponse = await fetch(magazineEndpoint);
  assert.equal(magazineResponse.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await magazineResponse.json(), { year: 2026, subjects: {} });
  now = Date.parse('2026-12-31T11:00:00Z');
  assert.deepEqual(await (await fetch(magazineEndpoint + '?year=2026')).json(), { year: 2027, subjects: {} },
    'the contribution year changes at New Zealand midnight, not UTC midnight or a query override');
  publicationUnavailable = true;
  assert.equal((await fetch(magazineEndpoint)).status, 503);
  publicationUnavailable = false;
  const response = await fetch(endpoint);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { percentages, period: 'Synthetic period', source });
  percentages.dtech = '91';
  assert.equal((await (await fetch(endpoint)).json()).percentages.dtech, '91');
  unavailable = true;
  const failure = await fetch(endpoint);
  assert.equal(failure.status, 502);
  assert.deepEqual(await failure.json(), { error: 'Latest MONTY unavailable.' });
  unavailable = false;
  const previousReads = reads;
  const previousPublicationReads = publicationReads;
  department = 'Science';
  assert.doesNotMatch(await (await fetch(base)).text(), /data-strand=|id="la-strand-panel"/);
  assert.equal((await fetch(endpoint)).status, 403);
  assert.equal((await fetch(magazineEndpoint)).status, 403);
  user = { ...user, roles: ['ADMIN'] };
  assert.equal((await fetch(endpoint)).status, 403);
  assert.equal((await fetch(magazineEndpoint)).status, 403);
  assert.equal(reads, previousReads, 'denied departments never read finance');
  assert.equal(publicationReads, previousPublicationReads, 'denied departments never read publication records');
  adminDepartments = ['Technology'];
  assert.equal((await fetch(endpoint)).status, 200);
  assert.equal((await fetch(magazineEndpoint)).status, 200);
  directoryUnavailable = true;
  assert.equal((await fetch(endpoint)).status, 503);
  assert.equal((await fetch(magazineEndpoint)).status, 503);
});

test('Strand Overview refreshes independent budgets and year-specific magazine statuses without overlapping automatic reads', async () => {
  const classes = new Set(['la-checklist-open']);
  const main = { classList: { add: name => classes.add(name), remove: name => classes.delete(name) } };
  function node() {
    return { dataset: {}, hidden: false, disabled: false, textContent: '', children: [], listeners: {}, attributes: {},
      addEventListener(event, listener) { this.listeners[event] = listener; },
      setAttribute(name, value) { this.attributes[name] = value; }, closest: () => main, focus() {},
      append(...children) { this.children.push(...children); }, replaceChildren(...children) { this.children = children; },
      click() { if (!this.disabled) return this.listeners.click?.(); } };
  }
  const elements = Object.fromEntries(['la-strand-summary', 'la-strand-status',
    'la-strand-panel', 'la-strand-budget', 'la-strand-heading', 'la-strand-close',
    'la-strand-magazine', 'la-strand-magazine-details', 'la-strand-magazine-year', 'la-strand-magazine-status',
    'la-checklist-panel', 'la-checklist-close'].map(id => [id, node()]));
  elements['la-strand-panel'].hidden = true;
  elements['la-checklist-close'].listeners.click = () => {
    elements['la-checklist-panel'].hidden = true;
    classes.delete('la-checklist-open');
  };
  elements['la-strand-summary'].dataset = { api: '/module/api/strand-overview/budgets', budgetUrl: '/module/budget-resources',
    publicationsApi: '/module/api/strand-overview/publications', publicationsUrl: '/module/technology-publications' };
  const buttons = ['text', 'food', 'dtech', 'wood'].map(strand => Object.assign(node(), { dataset: { strand } }));
  const percentages = { text: '30', food: '97', dtech: '90', wood: '52' };
  let reads = 0, fail = false, plainFailure = false, defer = false, finish, poll;
  let magazineReads = 0, magazineFail = false, magazineInvalidYear = false, magazineYear = 2026, magazineDefer = false, finishMagazine;
  const listeners = {};
  const document = { getElementById: id => elements[id],
    createElement: tag => Object.assign(node(), { tagName: tag }),
    querySelectorAll: selector => selector === '[data-strand]' ? buttons : [],
    visibilityState: 'visible', addEventListener(event, listener) { listeners[event] = listener; } };
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const contents = element => [element.textContent, ...element.children.map(contents)].filter(Boolean).join(' ');
  const cardText = () => contents(elements['la-strand-magazine-details']);
  const cardRows = () => elements['la-strand-magazine-details'].children[1].children;
  vm.runInNewContext(fs.readFileSync(require.resolve('./public/learning-area-manager.js'), 'utf8'), {
    document, URL, location: { href: 'https://school.example/module/' },
    addEventListener(event, listener) { listeners[event] = listener; },
    setInterval(callback) { poll = callback; },
    fetch: async (url, options) => {
      if (url === '/module/api/strand-overview/publications') {
        magazineReads++;
        assert.equal(options.cache, 'no-store');
        assert.equal(options.credentials, 'same-origin');
        const year = magazineYear;
        const result = { year: magazineInvalidYear ? 2028 : year, subjects: Object.fromEntries(buttons.map(button => {
          const embedded = ['text', 'food'].includes(button.dataset.strand) ? 15 : 0;
          const separate = button.dataset.strand === 'wood' ? 6 : 0;
          const counts = { embedded: year === 2026 ? embedded : null, separate: year === 2026 ? separate : null };
          return [button.dataset.strand, { lead: year === 2026 ? 'Current <Teacher>' : 'Future Teacher',
            articleStatus: year === 2026 ? 'Submitted' : 'Not Submitted',
            imageStatus: year === 2026 ? separate ? 'Submitted (needs confirmation)' : 'Not Submitted' : 'Not verified',
            textStatus: year === 2026 ? embedded ? 'Embedded images' : 'No embedded images' : 'Not verified',
            working: counts, pounamu: counts,
            nextAction: embedded ? 'Add photos' : 'Review image correspondence and captions',
            ...(button.dataset.strand === 'dtech' ? { holaStatus: year === 2026 ? 'Submitted' : 'Not Submitted' } : {}) }];
        })) };
        const response = { ok: !magazineFail, headers: { get: () => 'application/json' },
          json: async () => magazineFail ? { error: 'Saved publication evidence unavailable.' } : result };
        if (magazineDefer) return new Promise(resolve => { finishMagazine = () => resolve(response); });
        return response;
      }
      assert.equal(url, '/module/api/strand-overview/budgets');
      assert.equal(options.cache, 'no-store');
      assert.equal(options.credentials, 'same-origin');
      assert.equal(options.headers, undefined, 'Google credentials remain on the server');
      reads++;
      if (plainFailure) return { ok: false, headers: { get: () => 'text/plain' },
        json: async () => assert.fail('Plain-text access errors must not be parsed as JSON') };
      if (defer) return new Promise(resolve => { finish = () => resolve({ ok: true, json: async () => ({ percentages }) }); });
      return { ok: !fail, status: fail ? 502 : 200, headers: { get: () => 'application/json' },
        json: async () => fail ? { error: 'New report unavailable.' } :
        { percentages: { ...percentages }, period: 'Synthetic period',
          source: { receivedDate: '2026-10-05', year: '2026', title: 'Synthetic MONTY', url: 'https://drive.google.com/file/d/synthetic/view' } } };
    }
  });
  await flush();
  assert.equal(reads, 0, 'closed panels do not download finance reports');
  for (const button of buttons) {
    button.click();
    await flush();
    assert.equal(elements['la-strand-heading'].textContent, button.dataset.strand.toUpperCase() + ' Strand Overview');
    assert.equal(elements['la-strand-budget'].textContent, 'Budget - ' + percentages[button.dataset.strand] + '%');
    assert.equal(elements['la-strand-budget'].href, '/module/budget-resources?tab=' + button.dataset.strand);
    assert.match(cardText(), new RegExp(button.dataset.strand.toUpperCase() + '-LEAD: Current <Teacher>'));
    assert.match(cardText(), /Pounamu article Filed in Pounamu/);
    assert.equal(elements['la-strand-magazine-year'].textContent, '2026');
    assert.equal(elements['la-strand-magazine-details'].children[0].tagName, 'strong');
    assert.equal(cardText().includes('Overall HOLA article'), button.dataset.strand === 'dtech');
    if (['text', 'food'].includes(button.dataset.strand)) {
      assert.match(cardText(), /Article images Contains images - matching separate files required Working: 15 embedded images; Pounamu: 15 embedded images/);
      assert.doesNotMatch(cardRows()[1].className, /magazine-danger|magazine-clear/);
      assert.doesNotMatch(cardText(), /image-free/);
      assert.match(cardRows()[2].className, /magazine-danger/);
    } else {
      assert.doesNotMatch(cardRows()[1].className, /magazine-danger|magazine-clear/);
      if (button.dataset.strand === 'wood') assert.match(cardRows()[2].className, /magazine-review/);
    }
    assert.equal(elements['la-strand-magazine'].href, '/module/technology-publications?year=2026');
    assert.equal(button.attributes['aria-expanded'], 'true');
  }
  assert.equal(elements['la-checklist-panel'].hidden, true);
  assert.equal(classes.has('la-checklist-open'), false);
  assert.equal(classes.has('la-strand-open'), true);
  percentages.wood = '0';
  await poll();
  assert.equal(elements['la-strand-budget'].textContent, 'Budget - 0%');
  assert.equal(elements['la-strand-status'].hidden, true, 'successful updates add no connection/report clutter');
  percentages.wood = '';
  await poll();
  assert.equal(elements['la-strand-budget'].textContent, 'Budget - % unavailable');
  assert.match(cardText(), /WOOD-LEAD: Current <Teacher>/);
  assert.equal(elements['la-strand-status'].hidden, false);
  fail = true;
  await poll();
  assert.match(elements['la-strand-status'].textContent, /New report unavailable/);
  assert.match(elements['la-strand-status'].textContent, /budget link/);
  assert.equal(elements['la-strand-budget'].textContent, 'Budget - % unavailable');
  fail = false;
  percentages.wood = '55';
  document.visibilityState = 'hidden';
  const beforeHidden = reads;
  await poll();
  assert.equal(reads, beforeHidden, 'background tabs do not fetch PDFs');
  document.visibilityState = 'visible';
  await listeners.visibilitychange();
  assert.equal(elements['la-strand-budget'].textContent, 'Budget - 55%');
  assert.equal(elements['la-strand-status'].hidden, true);
  defer = true;
  const automatic = poll();
  await flush();
  assert.equal(elements['la-strand-budget'].textContent, 'Budget - 55%', 'background checks do not replace the displayed total with loading');
  finish();
  await automatic;
  defer = false;
  plainFailure = true;
  await poll();
  assert.equal(elements['la-strand-budget'].textContent, 'Budget - % unavailable');
  assert.match(elements['la-strand-status'].textContent, /Budget access could not be verified/);
  plainFailure = false;
  await listeners.focus();
  assert.equal(elements['la-strand-budget'].textContent, 'Budget - 55%');
  defer = true;
  buttons[0].click();
  await flush();
  const beforePending = reads;
  await poll();
  await listeners.focus();
  assert.equal(reads, beforePending, 'automatic triggers cannot overlap a pending read');
  const beforeClose = elements['la-strand-budget'].textContent;
  elements['la-strand-close'].click();
  finish();
  await flush();
  assert.equal(elements['la-strand-panel'].hidden, true);
  assert.equal(elements['la-strand-budget'].textContent, beforeClose, 'responses cannot update closed panels');
  await poll();
  assert.equal(reads, beforePending, 'closed panels do not fetch PDFs');
  assert.equal(buttons[0].attributes['aria-expanded'], 'false');
  defer = false;
  magazineDefer = true;
  buttons[0].click();
  await flush();
  const finishOldYear = finishMagazine;
  const pendingReads = magazineReads;
  await poll();
  assert.equal(magazineReads, pendingReads, 'automatic magazine refreshes do not overlap pending reads');
  magazineDefer = false;
  magazineYear = 2027;
  buttons[1].click();
  await flush();
  assert.match(cardText(), /FOOD-LEAD: Future Teacher/);
  assert.match(cardText(), /Pounamu article Not filed Article images Not verified/);
  assert.doesNotMatch(cardText(), /Overall HOLA/);
  assert.equal(elements['la-strand-magazine'].href, '/module/technology-publications?year=2027');
  const budgetBeforeYear = elements['la-strand-budget'].textContent;
  assert.equal(budgetBeforeYear, 'Budget - 97%', 'Budget continues using its independent report');
  finishOldYear();
  await flush();
  assert.doesNotMatch(cardText(), /Current <Teacher>/, 'late 2026 responses cannot replace 2027 statuses');
  magazineFail = true;
  await poll();
  assert.equal(cardText(), 'School Magazine status unavailable');
  assert.match(elements['la-strand-magazine-status'].textContent, /Saved publication evidence unavailable/);
  assert.equal(elements['la-strand-budget'].textContent, budgetBeforeYear, 'publication errors do not hide a valid budget');
  magazineFail = false;
  magazineInvalidYear = true;
  await poll();
  assert.match(elements['la-strand-magazine-status'].textContent, /current contribution year has no verified School Magazine summary/);
  assert.equal(elements['la-strand-magazine'].href, '/module/technology-publications');
  magazineInvalidYear = false;
  magazineDefer = true;
  buttons[1].click();
  await flush();
  const beforeMagazineClose = cardText();
  elements['la-strand-close'].click();
  finishMagazine();
  await flush();
  assert.equal(cardText(), beforeMagazineClose, 'late responses do not update closed panels');
});

test('budget page indexes only MONTY PDFs below the table, newest first with the latest duplicate files', () => {
  const html = renderBudgetResources({ baseUrl: '/module/', coreUrl: '', standalone: false, activeTab: 'sources' });
  const section = html.match(/<section class="la-panel la-monty-reports"[^>]*>(.*?)<\/section>/s)[1];
  assert.ok(html.indexOf('id="monty-reports-heading"') > html.indexOf('</table>'));
  assert.match(section, /<h2 id="monty-reports-heading">MONTY Finance Reports<\/h2>/);
  assert.deepEqual([...section.matchAll(/<h3>(\d+)<\/h3>/g)].map(match => match[1]), ['2026']);
  const reports = [...section.matchAll(/href="https:\/\/drive\.google\.com\/file\/d\/([^/]+)\/view">MONTY Budget Holder Report - received ([\d-]+)\.pdf<\/a>/g)]
    .map(match => [match[2], match[1]]);
  assert.deepEqual(reports, [
    ['2026-10-05', '1pfZAT8HMZEjm__fqPhBdO1LydtWhIpab'],
    ['2026-09-10', '1c5YJ9X_9M9rGv-OmpiBSa7gL80PYxhT2'],
    ['2026-08-11', '1xnWIq-Al1vHsV5BNbJ7cxYvjnitL5sOB'],
    ['2026-06-17', '1mqqlS-Voe2HiK53fJRE-KAJI5lOR7Fj2'],
    ['2026-05-13', '1tTC3v01KsXnA76K1UaiADLYfHIy4o2_p'],
    ['2026-04-18', '1tuG6QzQt77ajE8yaJLmH9XBiF78XqnJi']
  ]);
  assert.equal((section.match(/https:\/\/drive\.google\.com\/file\/d\//g) || []).length, 6);
  assert.match(section, /href="https:\/\/drive\.google\.com\/drive\/folders\/1M2A2nsd-IZtApEnu2GDbKXkXEFKU0cWj"/);
});

test('budget Google controls are shared above the tab set, including Source Files', () => {
  for (const activeTab of ['dtech', 'text', 'food', 'wood', 'sources']) {
    const html = renderBudgetResources({ baseUrl: '/module/', coreUrl: '', standalone: false, activeTab });
    const controls = html.match(/<section class="la-budget-controls"[^>]*>[\s\S]*?<\/section>/)[0];
    for (const id of ['la-monty-connect', 'la-monty-refresh', 'la-monty-status']) {
      assert.ok(controls.includes(`id="${id}"`));
      assert.equal(html.split(`id="${id}"`).length - 1, 1);
    }
    assert.ok(html.indexOf(controls) < html.indexOf('<div class="la-budget-pages">'));
    assert.doesNotMatch(controls, /\shidden(?:\s|>)/);
  }
});

test('saved Google connection restores on each page load and covers every tab without authorising again', async () => {
  for (const initialTab of ['dtech', 'sources']) {
    function node() {
      return {
        dataset: {}, children: [], listeners: {}, attributes: {}, hidden: false, disabled: false, textContent: '',
        classList: { toggle() {} },
        addEventListener(event, listener) { this.listeners[event] = listener; },
        setAttribute(name, value) { this.attributes[name] = value; },
        removeAttribute(name) { delete this.attributes[name]; },
        append(...children) { this.children.push(...children); },
        replaceChildren(...children) { this.children = children; }
      };
    }
    const ids = ['la-monty-summary', 'la-monty-connect', 'la-monty-refresh', 'la-monty-status',
      'la-monty-content', 'budget-workspace-heading', 'la-budget-workspace', 'la-budget-sources'];
    const elements = Object.fromEntries(ids.map(id => [id, node()]));
    elements['la-monty-summary'].dataset = { api: '/module/api/budget/monty/', discipline: 'dtech' };
    elements['la-budget-workspace'].hidden = initialTab === 'sources';
    elements['la-budget-sources'].hidden = initialTab !== 'sources';
    const tabs = ['dtech', 'text', 'food', 'wood', 'sources'].map(tab =>
      Object.assign(node(), { href: 'https://school.example/module/budget-resources?tab=' + tab,
        textContent: tab === 'sources' ? 'Source Files' : tab.toUpperCase() }));
    const location = { href: tabs.find(tab => tab.href.endsWith(initialTab)).href,
      assign(url) { assert.match(url, /^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth/); authorizations++; },
      reload() { assert.fail('Budget tab switching must not reload the page'); } };
    const listeners = {}, reads = [];
    let authorizations = 0, deferNext = false, finishRead, failNext = false, revoked = false;
    const percentages = { dtech: '90', text: '30', food: '97', wood: '52' };
    const flush = () => new Promise(resolve => setImmediate(resolve));
    vm.runInNewContext(fs.readFileSync(require.resolve('./public/monty-finance.js'), 'utf8'), {
      document: { getElementById: id => elements[id], querySelectorAll: () => tabs, createElement: node },
      URL, location, history: { pushState(_state, _title, href) { location.href = href; } },
      addEventListener(event, listener) { listeners[event] = listener; },
      clearTimeout() {},
      setTimeout() { assert.fail('Persistent access renews on the server, not a browser expiry timer'); },
      fetch: async (url, options) => {
        if (url.endsWith('config')) return { ok: true, json: async () => ({ mode: 'persistent', connected: true, csrf: 'synthetic-csrf' }) };
        if (url.endsWith('connect')) {
          assert.equal(options.method, 'POST');
          assert.equal(options.headers['x-monty-csrf'], 'synthetic-csrf');
          assert.equal(JSON.parse(options.body).tab, 'dtech');
          return { ok: true, json: async () => ({ url: 'https://accounts.google.com/o/oauth2/v2/auth?synthetic=1' }) };
        }
        assert.equal(options.headers, undefined, 'Drive credentials never reach the browser');
        const discipline = url.split('/').at(-1);
        assert.notEqual(discipline, 'sources', 'source links must not trigger a finance read');
        reads.push(discipline);
        if (revoked) return { ok: false, status: 409, json: async () => ({ error: 'Google access was revoked. Connect again.' }) };
        if (failNext) {
          failNext = false;
          return { ok: false, status: 502, json: async () => ({ error: 'Latest MONTY unavailable.' }) };
        }
        const result = { ok: true, json: async () => ({
          heading: discipline, period: 'Synthetic period', headers: ['Account'],
          rows: [['Materials']], totals: ['Totals'], percentages: { ...percentages },
          source: { receivedDate: '2026-10-05', year: '2026', title: 'Synthetic report',
            url: 'https://drive.google.com/file/d/synthetic/view' }
        }) };
        if (deferNext) {
          deferNext = false;
          return new Promise(resolve => { finishRead = () => resolve(result); });
        }
        return result;
      }
    });
    await flush();
    const clickTab = async selected => {
      let prevented = false;
      tabs.find(tab => tab.href.endsWith(selected)).listeners.click({
        button: 0, preventDefault() { prevented = true; }
      });
      assert.equal(prevented, true);
      await flush();
    };
    assert.deepEqual(tabs.map(tab => tab.textContent), ['DTECH 90%', 'TEXT 30%', 'FOOD 97%', 'WOOD 52%', 'Source Files']);
    for (const selected of ['text', 'sources', 'food', 'wood', 'sources', 'dtech']) {
      await clickTab(selected);
      assert.equal(elements['la-budget-workspace'].hidden, selected === 'sources');
      assert.equal(elements['la-budget-sources'].hidden, selected !== 'sources');
      if (selected !== 'sources') assert.equal(elements['la-monty-content'].children[0].textContent, selected);
    }
    assert.equal(authorizations, 0);
    assert.equal(elements['la-monty-connect'].textContent, 'Reconnect Google Account');
    Object.assign(percentages, { dtech: '88', text: '0', food: '123.45', wood: '' });
    await elements['la-monty-refresh'].listeners.click();
    assert.deepEqual(tabs.map(tab => tab.textContent), ['DTECH 88%', 'TEXT 0%', 'FOOD 123.45%', 'WOOD', 'Source Files']);
    failNext = true;
    await elements['la-monty-refresh'].listeners.click();
    assert.deepEqual(tabs.map(tab => tab.textContent), ['DTECH', 'TEXT', 'FOOD', 'WOOD', 'Source Files']);
    assert.equal(elements['la-monty-status'].textContent, 'Latest MONTY unavailable.');
    location.href = tabs.at(-1).href;
    listeners.popstate();
    await flush();
    assert.equal(elements['la-budget-sources'].hidden, false);
    location.href = tabs[2].href;
    listeners.popstate();
    await flush();
    assert.equal(elements['la-monty-content'].children[0].textContent, 'food');
    assert.equal(authorizations, 0);
    deferNext = true;
    await clickTab('wood');
    await clickTab('sources');
    finishRead();
    await flush();
    assert.equal(elements['la-budget-workspace'].hidden, true);
    assert.equal(elements['la-budget-sources'].hidden, false);
    assert.equal(elements['la-monty-content'].children[0].textContent, 'wood');
    assert.equal(elements['la-monty-refresh'].disabled, false, 'shared controls remain usable after a read finishes on Source Files');
    percentages.wood = '54';
    await elements['la-monty-refresh'].listeners.click();
    assert.equal(reads.at(-1), 'wood');
    assert.equal(tabs[3].textContent, 'WOOD 54%', 'Refresh on Source Files updates the shared tab percentages');
    assert.equal(elements['la-budget-sources'].hidden, false);
    assert.equal(authorizations, 0);
    revoked = true;
    await clickTab('dtech');
    const count = reads.length;
    await clickTab('text');
    assert.equal(reads.length, count, 'revoked access is not retried until reconnecting');
    assert.equal(elements['la-monty-content'].children.length, 0);
    assert.equal(elements['la-monty-connect'].textContent, 'Connect Google Drive');
    assert.deepEqual(tabs.map(tab => tab.textContent), ['DTECH', 'TEXT', 'FOOD', 'WOOD', 'Source Files']);
    await clickTab('dtech');
    await elements['la-monty-connect'].listeners.click();
    assert.equal(authorizations, 1, 'only an explicit reconnect opens Google');
  }
});

test('module denies anonymous/student access and accepts a supplied teacher identity', async () => {
  let user;
  const app = express();
  app.use((req, res, next) => { req.user = user; next(); });
  app.use('/module/', createModuleRouter({
    loadTeam: async req => {
      const isHola = req.user.module_roles?.includes('lead-teacher');
      const departments = isHola ? ['Technology'] : [];
      return {
        access: { all: false, departments }, departments, myId: null, unmatched: false, people: []
      };
    }
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}/module/`;
  try {
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await fetch(url + 'course-development')).status, 401);
    assert.equal((await fetch(url + 'budget-resources')).status, 401);
    assert.equal((await fetch(url + 'health-safety')).status, 401);
    user = { roles: ['Student'] };
    assert.equal((await fetch(url)).status, 403);
    assert.equal((await fetch(url + 'course-development')).status, 403);
    assert.equal((await fetch(url + 'budget-resources')).status, 403);
    assert.equal((await fetch(url + 'health-safety')).status, 403);
    user = { roles: ['Teacher'] };
    const response = await fetch(url + '?view=my-work');
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/html/);
    const html = await response.text();
    assert.match(html, /framework\/whs-logo.png/);
    assert.doesNotMatch(html, /Find anything|la-search-panel/);
    assert.match(html, /class="la-team-hero"/);
    assert.match(html, /href="\/module\/course-development">Disciplines &amp; Strands<\/a>/);
    assert.match(html, /href="\/module\/budget-resources">Budget &amp; Resources<\/a>/);
    assert.match(html, /href="\/module\/health-safety">Health &amp; Safety<\/a>/);
    const safetyResponse = await fetch(url + 'health-safety');
    assert.equal(safetyResponse.status, 200);
    const safety = await safetyResponse.text();
    assert.match(safety, /<h1>Health &amp; Safety<\/h1>/);
    assert.match(safety, /School resources not connected/);
    assert.match(safety, /Report an incident in GoNoGo/);
    assert.match(safety, /id="safety-tracking"/);
    assert.match(safety, /href="\/module\/\?view=department">Department Overview<\/a>/);
    assert.match(safety, /href="\/module\/health-safety">Health &amp; Safety<\/a>/);
    const budgetResponse = await fetch(url + 'budget-resources?tab=sources');
    assert.equal(budgetResponse.status, 200);
    const budgetHtml = await budgetResponse.text();
    assert.match(budgetHtml, /<h1>Budget &amp; Resources<\/h1>/);
    assert.match(budgetHtml, /<th scope="col">Disciplines<\/th><th scope="col">Budgets 2026<\/th><th scope="col">Budgets 2027<\/th>/);
    const budgetRows = [...budgetHtml.matchAll(/<tr><th scope="row">([^<]+)<\/th>(.*?)<\/tr>/gs)];
    assert.deepEqual(budgetRows.map(row => row[1]), ['TEXT', 'WOOD/DVC', 'DTECH', 'FOOD']);
    const cells = budgetRows.flatMap(row => [...row[2].matchAll(/<td>(.*?)<\/td>/gs)]
      .map(cell => [...cell[1].matchAll(/<a href="([^"]+)">([^<]+)<\/a>/g)].map(link => [link[2], link[1]])));
    const sheet = id => `https://docs.google.com/spreadsheets/d/${id}/edit`;
    assert.equal(cells.length, 8);
    assert.equal(cells.flat().length, 13);
    assert.deepEqual(cells, [
      [['Textiles budget spreadsheet', sheet('1J8jq9cS8w_0WoYFKinXwt4XfN-vjGP_n')]],
      [['Textiles budget spreadsheet', sheet('1m9tUGei2VNz12YD4Zk94pHk8vJBuzyJt')]],
      [['Hard Materials budget spreadsheet', sheet('1XhRnV_sX86ZKuZOIbz5guYPrAmBl4TCS')]],
      [['Hard Materials Tech budget spreadsheet', sheet('1TUite42F848QheNX9xq4qPxsyluB7a2D')]],
      [
        ['Digital Technology budget spreadsheet', sheet('1AdYPUEQx_wbhDesZtiHXCNZ1ShtLu9Pe')],
        ['DTECH working budget plan', sheet('1QffU7VDs-8_eGpgSMOzPROVDPTPfYZfQDHydI3WFfxk')],
        ['DTECH master capital items request form', sheet('18u1RLwuWrqljtQjITOwY_r2MPis66Wiar8Il0RCMB0A')]
      ],
      [
        ['Digital Technology budget spreadsheet', sheet('1MrZy1jeergwWZ70zGxay1NYiLwwbIfj4')],
        ['DTECH working budget plan', sheet('1vNtpwpcRVkLyLjwX-Ep5q3-AkzQWoWum6FKERkiJwDg')],
        ['DTECH master budget application form', sheet('1uY3w5mICy2MiC5BnzrEzKdN4-zlVj_wVP4XTG3hT0cc')]
      ],
      [
        ['Food budget spreadsheet', sheet('1yux8VLMNw3I0iKVCRj3minaY8izaiyEl')],
        ['Capital request \u2014 Food Room Fridge', sheet('1ZMBcEQbsViZGFByxYwzqZ8LAQ0sDuB_otlAvix0trTg')]
      ],
      [['Food budget spreadsheet', sheet('1K24al2su0i6G1MKYIMn9F3ay8y1iCgpE')]]
    ]);
    assert.match(budgetHtml, /href="\/module\/">&larr; Learning Area Manager<\/a>/);
    for (const [tab, label] of [['dtech', 'DTECH'], ['text', 'TEXT'], ['food', 'FOOD'], ['wood', 'WOOD']]) {
      const workspaceResponse = await fetch(url + `budget-resources?tab=${tab}`);
      assert.equal(workspaceResponse.status, 200);
      const workspace = await workspaceResponse.text();
      assert.ok(workspace.includes(`<h2 id="budget-workspace-heading">${label}</h2>`));
      assert.ok(workspace.includes(`href="/module/budget-resources?tab=${tab}" class="is-active" aria-current="page"`));
      assert.ok(workspace.includes(`data-discipline="${tab}" data-api="/module/api/budget/monty/"`));
      assert.match(workspace, /framework\/monty-finance\.js/);
      assert.match(workspace, /id="la-budget-workspace" class="la-budget-workspace" aria-labelledby="budget-workspace-heading">/);
      assert.match(workspace, /id="la-budget-sources" class="la-budget-sources" hidden/);
    }
    const defaultBudget = await (await fetch(url + 'budget-resources')).text();
    assert.match(defaultBudget, /id="budget-workspace-heading">DTECH<\/h2>/);
    const tabLinks = [...defaultBudget.matchAll(/href="\/module\/budget-resources\?tab=([^"]+)"[^>]*>([^<]+)<\/a>/g)];
    assert.deepEqual(tabLinks.map(link => [link[1], link[2]]), [
      ['dtech', 'DTECH'], ['text', 'TEXT'], ['food', 'FOOD'], ['wood', 'WOOD'], ['sources', 'Source Files']
    ]);
    assert.match(budgetHtml, /href="\/module\/budget-resources\?tab=sources" class="is-active" aria-current="page"/);
    assert.match(budgetHtml, /id="la-budget-workspace" class="la-budget-workspace" aria-labelledby="budget-workspace-heading" hidden/);
    assert.match(budgetHtml, /id="la-budget-sources" class="la-budget-sources">/);
    assert.match(budgetHtml, /framework\/monty-finance\.js/);
    assert.match(html, /class="la-team-home is-active" href="\?view=my-work" aria-label="My Dept Work" title="My Dept Work" aria-current="page"/);
    assert.match(html, /<circle cx="5" cy="19" r="2"\/>/);
    assert.doesNotMatch(html, /M3 10\.5 12 3 9 7\.5/);
    assert.match(html, /id="my-work-heading">My Dept Work<\/h2>/);
    assert.match(html, /Due soon/);
    assert.match(html, /In progress/);
    assert.match(html, /Returned for changes/);
    assert.match(html, /FOOD/);
    assert.match(html, /DTECH/);
    assert.doesNotMatch(html, /Department calendar|calendar-heading/);
    assert.match(html, /id="department-tasks-heading">Department Tasks<\/h2>/);
    assert.match(html, /These are examples, not assigned tasks\./);
    assert.match(html, /Department task records are not connected yet\./);
    assert.match(html, /href="\/module\/staff-development"><h3>Staff development and PGC<\/h3>/);
    for (const [responsibility, example] of [
      ['Unit &amp; Lesson Planning', 'Review the Year 10 WOOD unit plan'],
      ['Assessment and moderation', 'Confirm the internal moderation schedule'],
      ['Reporting and awards', 'Complete the report audit for each subject'],
      ['Staff development and PGC', 'Complete Term 1 lesson observations']
    ]) {
      assert.ok(html.includes(`<h3>${responsibility}</h3><p>Example task: ${example}</p>`));
    }
    assert.doesNotMatch(html, /Department operations/);
    assert.doesNotMatch(html, /Shared knowledge|id="resources-heading"/);
    assert.match(html, /Submissions awaiting review/);
    assert.match(html, /Frequently used folders/);
    assert.match(html, /Department Overview<\/a>/);
    assert.match(html, /Last Updated:/);
    assert.ok(!html.includes('name="whs-global-control"'));
    const courseResponse = await fetch(url + 'course-development');
    assert.equal(courseResponse.status, 200);
    const course = await courseResponse.text();
    assert.match(course, /<h1>Disciplines &amp; Strands<\/h1>/);
    for (const subject of ['all', 'FOOD', 'DTECH', 'TEXT', 'DVC', 'WOOD']) {
      assert.match(course, new RegExp(`data-subject="${subject}"`));
    }
    assert.match(course, /data-context="course">Choose a subject\. Disciplines &amp; Strands resources are not connected yet\./);
    assert.match(course, /framework\/learning-area-manager.js/);
    assert.match(course, /<li>Learning Site<\/li>\s*<li>Practical HUB<\/li>\s*<li>Workbook<\/li>\s*<li>Textbook<\/li>\s*<li>Newsletter<\/li>\s*<li>School magazine<\/li>\s*<li>Budgets<\/li>\s*<li>Health &amp; Safety<\/li>/);
    assert.match(course, /href="\/module\/">&larr; Learning Area Manager<\/a>/);

    user = { roles: ['Teacher'], module_roles: ['lead-teacher'] };
    const defaultOverview = await (await fetch(url)).text();
    assert.match(defaultOverview, /id="department-view" class="la-view" aria-labelledby="department-heading">/);
    assert.match(defaultOverview, /<section class="la-panel" aria-labelledby="overview-members-heading">\s*<h3 id="overview-members-heading">Learning Area Team<\/h3>\s*<section class="la-staff-overview" id="la-staff-overview"[\s\S]*?<\/section>\s*<\/section>\s*<section class="la-panel" aria-labelledby="overview-disciplines-heading">\s*<h3 id="overview-disciplines-heading">Disciplines\/Strands<\/h3>\s*<section class="la-staff-overview" aria-labelledby="la-strand-list-heading">/);
    assert.doesNotMatch(defaultOverview, /Your department|View subjects/);
    const overview = await (await fetch(url + '?view=department')).text();
    assert.match(overview, /Department Overview/);
    assert.match(overview, /class="la-view-link is-active" href="\?view=department" aria-current="page">Department Overview/);
    assert.doesNotMatch(overview, /Ready for review|Overdue|Blocked|id="subjects-heading"/);
    assert.match(overview, /id="department-view" class="la-view" aria-labelledby="department-heading"/);
    assert.doesNotMatch(overview, /id="department-view" class="la-view" aria-labelledby="department-heading" hidden/);
    assert.doesNotMatch(overview, /id="department-tasks-heading"|Example task:/);
    assert.doesNotMatch(overview, /Submissions awaiting review|Frequently used folders/);
    assert.match(overview, /aria-label="Department task shortcuts"/);
    assert.match(overview, /href="\/module\/staff-development">Staff development and PGC<\/a>/);
    assert.match(overview, /class="la-team-home" href="\?view=my-work" aria-label="My Dept Work"/);
    const myWork = await (await fetch(url + '?view=my-work')).text();
    assert.match(myWork, /id="my-work-view" class="la-view" aria-labelledby="my-work-heading">/);
    assert.match(myWork, /id="department-view" class="la-view" aria-labelledby="department-heading" hidden/);

    user = { roles: ['ADMIN'] };
    const adminHome = await (await fetch(url)).text();
    assert.match(adminHome, /id="department-view" class="la-view" aria-labelledby="department-heading">/);

    user = { roles: ['Teacher'] };
    const teacherHome = await (await fetch(url)).text();
    assert.match(teacherHome, /id="department-view" class="la-view" aria-labelledby="department-heading">/);
    const teacherOverview = await (await fetch(url + '?view=department')).text();
    assert.match(teacherOverview, /id="department-view" class="la-view" aria-labelledby="department-heading">/);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test('Disciplines & Strands subject choices update selection without claiming connected resources', () => {
  const status = { dataset: { context: 'course' }, textContent: '' };
  const buttons = ['all', 'DTECH'].map(subject => ({
    dataset: { subject }, attributes: {}, classList: { toggle() {} },
    addEventListener(_event, listener) { this.click = listener; },
    setAttribute(name, value) { this.attributes[name] = value; }
  }));
  const document = {
    getElementById: id => id === 'la-subject-status' ? status : null,
    querySelectorAll: () => buttons
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('./public/learning-area-manager.js'), 'utf8'), { document });
  buttons[1].click();
  assert.equal(buttons[1].attributes['aria-pressed'], 'true');
  assert.equal(buttons[0].attributes['aria-pressed'], 'false');
  assert.equal(status.textContent, 'DTECH selected. Disciplines & Strands resources are not connected yet.');
  buttons[0].click();
  assert.equal(status.textContent, 'Choose a subject. Disciplines & Strands resources are not connected yet.');
});

test('Staff Overview reports loading, empty and unavailable states and retries with checklist buttons', async () => {
  function node(dataset = {}) {
    return {
      dataset, children: [], listeners: {}, attributes: {}, hidden: false, disabled: false, textContent: '',
      addEventListener(event, listener) { this.listeners[event] = listener; },
      setAttribute(name, value) { this.attributes[name] = value; },
      appendChild(child) { this.children.push(child); },
      replaceChildren(...children) { this.children = children; }
    };
  }
  const elements = {
    'la-staff-overview': node({ api: '/module/api/staff-overview' }),
    'la-staff-overview-status': node(),
    'la-staff-overview-cards': node(),
    'la-staff-overview-retry': node()
  };
  const outcomes = [
    new Error('offline'),
    { ok: true, json: async () => ({ cards: [] }) },
    { ok: true, json: async () => ({ cards: [{ id: '1'.repeat(24), title: 'Staff checklist', url: 'https://trello.com/c/card123/staff-checklist' }] }) }
  ];
  const document = {
    getElementById: id => elements[id] || null,
    querySelectorAll: () => [],
    createElement: () => node()
  };
  const fetchImpl = async () => {
    const outcome = outcomes.shift();
    if (outcome instanceof Error) throw outcome;
    return outcome;
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('./public/learning-area-manager.js'), 'utf8'), {
    document, fetch: fetchImpl, URL
  });
  assert.equal(elements['la-staff-overview-status'].textContent, 'Loading Staff Overview...');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(elements['la-staff-overview-status'].textContent, 'Staff Overview is unavailable');
  assert.equal(elements['la-staff-overview-retry'].hidden, false);

  await elements['la-staff-overview-retry'].listeners.click();
  assert.equal(elements['la-staff-overview-status'].textContent, 'No Staff Overview cards.');
  assert.equal(elements['la-staff-overview-retry'].hidden, true);

  await elements['la-staff-overview-retry'].listeners.click();
  const link = elements['la-staff-overview-cards'].children[0];
  assert.equal(elements['la-staff-overview-status'].textContent, '');
  assert.equal(link.textContent, 'Staff checklist');
  assert.equal(link.type, 'button');
  assert.equal(link.attributes['aria-controls'], 'la-checklist-panel');
});

test('staff code opens the checklist, saves confirmed ticks and requires refresh after a failed save', async () => {
  const classes = new Set();
  const main = { classList: { add: name => classes.add(name), remove: name => classes.delete(name) } };
  function node(tag = '') {
    return {
      tag, children: [], listeners: {}, attributes: {}, dataset: {}, hidden: false, disabled: false,
      textContent: '', checked: false,
      addEventListener(event, listener) { this.listeners[event] = listener; },
      setAttribute(name, value) { this.attributes[name] = value; },
      appendChild(child) { this.children.push(child); },
      replaceChildren(...children) { this.children = children; },
      closest() { return main; },
      focus() { this.focused = true; },
      querySelectorAll(selector) {
        return this.children.flatMap(child => [...(child.tag === selector ? [child] : []), ...child.querySelectorAll(selector)]);
      }
    };
  }
  const ids = ['la-staff-overview', 'la-staff-overview-status', 'la-staff-overview-cards',
    'la-staff-overview-retry', 'la-checklist-panel', 'la-checklist-heading', 'la-checklist-status',
    'la-checklist-items', 'la-checklist-close', 'la-checklist-refresh', 'la-checklist-trello'];
  const elements = Object.fromEntries(ids.map(id => [id, node()]));
  elements['la-staff-overview'].dataset.api = '/api/staff-overview';
  const card = { id: '1'.repeat(24), title: 'RS', url: 'https://trello.com/c/card123/rs' };
  const lists = [{ id: '2'.repeat(24), name: '<Tasks>', checkItems: [
    { id: '3'.repeat(24), name: '<Review unit>', state: 'incomplete' }
  ] }];
  const requests = [];
  let rejectSave = false;
  const document = { getElementById: id => elements[id] || null, querySelectorAll: () => [], createElement: node };
  vm.runInNewContext(fs.readFileSync(require.resolve('./public/learning-area-manager.js'), 'utf8'), {
    document, URL, fetch: async (url, options) => {
      requests.push({ url, options });
      if (options.method === 'PUT') {
        if (rejectSave) return { ok: false, json: async () => ({ error: 'Changed in Trello.' }) };
        lists[0].checkItems[0].state = JSON.parse(options.body).state;
      }
      return { ok: true, json: async () => structuredClone(url === '/api/staff-overview'
        ? { cards: [card] } : { checklists: lists, csrf: 'session-token' }) };
    }
  });
  await new Promise(resolve => setImmediate(resolve));
  const button = elements['la-staff-overview-cards'].children[0];
  await button.listeners.click();
  assert.equal(elements['la-checklist-panel'].hidden, false);
  assert.ok(classes.has('la-checklist-open'));
  assert.equal(elements['la-checklist-heading'].textContent, 'RS checklist');
  assert.equal(elements['la-checklist-trello'].href, card.url);
  assert.equal(elements['la-checklist-status'].textContent, '0 of 1 complete');
  let input = elements['la-checklist-items'].querySelectorAll('input')[0];
  input.checked = true;
  await input.listeners.change();
  assert.equal(elements['la-checklist-status'].textContent, '1 of 1 complete');
  const write = requests.find(request => request.options.method === 'PUT');
  assert.equal(write.options.headers['x-staff-overview-csrf'], 'session-token');
  assert.deepEqual(JSON.parse(write.options.body), { state: 'complete', expectedState: 'incomplete' });
  rejectSave = true;
  input = elements['la-checklist-items'].querySelectorAll('input')[0];
  input.checked = false;
  await input.listeners.change();
  assert.equal(input.checked, true);
  assert.equal(input.disabled, true);
  assert.match(elements['la-checklist-status'].textContent, /Changed in Trello.*Refresh/);
  await elements['la-checklist-refresh'].listeners.click();
  assert.equal(elements['la-checklist-items'].querySelectorAll('input')[0].disabled, false);
  elements['la-checklist-close'].listeners.click();
  assert.equal(elements['la-checklist-panel'].hidden, true);
  assert.equal(classes.has('la-checklist-open'), false);
  assert.equal(button.focused, true);
});

test('Staff Overview is visible and retrievable only for its mapped HoLA department', async t => {
  let user = { roles: ['Teacher'], module_roles: ['lead-teacher'] };
  let department = 'Technology';
  let adminDepartments = [], leadershipUnavailable = false;
  const calls = [];
  const env = {
    TEACHER_PLANNER_TRELLO_API_KEY: 'a'.repeat(32),
    TEACHER_PLANNER_TRELLO_TOKEN: 't'.repeat(32),
    TEACHER_PLANNER_TRELLO_WRITE_TOKEN: 'w'.repeat(32)
  };
  const session = {};
  const checklists = [{ id: '2'.repeat(24), idCard: '1'.repeat(24), name: 'Tasks',
    checkItems: [{ id: '3'.repeat(24), name: 'Review unit', state: 'incomplete' }] }];
  const app = express();
  app.use((req, res, next) => { req.user = user; req.session = session; next(); });
  app.use('/module/', createModuleRouter({
    trelloEnv: env,
    loadTeam: async () => ({
      access: { all: user.roles.includes('ADMIN'), departments: user.roles.includes('ADMIN') ? [] : [department] }, departments: [department],
      myId: null, unmatched: false, people: []
    }),
    loadLeadershipDepartments: async () => {
      if (leadershipUnavailable) throw new Error('Directory unavailable');
      return adminDepartments;
    },
    trelloFetch: async (input, options) => {
      const url = new URL(input);
      calls.push({ url, options });
      let body;
      if (url.pathname === '/1/boards/6b020b3780a1adbed48fd7a8') {
        body = { id: '6b020b3780a1adbed48fd7a8', name: 'School Email ToDo', shortLink: 'QsFC8J3m', closed: false };
      } else if (url.pathname === '/1/tokens/' + env.TEACHER_PLANNER_TRELLO_TOKEN) {
        body = { permissions: [{ modelType: 'board', idModel: '6b020b3780a1adbed48fd7a8', read: true, write: false }] };
      } else if (url.pathname === '/1/tokens/' + env.TEACHER_PLANNER_TRELLO_WRITE_TOKEN) {
        body = { permissions: [{ modelType: 'board', idModel: '6b020b3780a1adbed48fd7a8', read: true, write: true }], dateExpires: null };
      } else if (url.pathname === '/1/lists/6b1140cbf127a27aa438d58e') {
        body = { id: '6b1140cbf127a27aa438d58e', idBoard: '6b020b3780a1adbed48fd7a8', name: 'Staff Overview', closed: false };
      } else if (url.pathname === '/1/lists/6b1140cbf127a27aa438d58e/cards') {
        body = [{
          id: '1'.repeat(24), idBoard: '6b020b3780a1adbed48fd7a8',
          idList: '6b1140cbf127a27aa438d58e', name: 'Staff checklist',
          url: 'https://trello.com/c/card123/staff-checklist', closed: false, pos: 1024
        }];
      } else if (url.pathname === '/1/cards/' + '1'.repeat(24)) {
        body = { id: '1'.repeat(24), idBoard: '6b020b3780a1adbed48fd7a8',
          idList: '6b1140cbf127a27aa438d58e', closed: false };
      } else if (url.pathname === '/1/cards/' + '1'.repeat(24) + '/checklists') {
        body = checklists;
      } else if (url.pathname.endsWith('/checkItem/' + '3'.repeat(24)) && options.method === 'PUT') {
        checklists[0].checkItems[0].state = JSON.parse(options.body).state;
        body = checklists[0].checkItems[0];
      } else {
        throw new Error('Unexpected Trello request: ' + url.pathname);
      }
      return { ok: true, json: async () => body };
    }
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/module/`;

  let response = await fetch(url);
  let html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /id="la-staff-overview"[^>]+data-api="\/module\/api\/staff-overview"/);
  assert.match(html, /<h4 id="la-staff-overview-heading">Staff Overview<\/h4>/);
  assert.match(html, /id="overview-disciplines-heading">Disciplines\/Strands<\/h3>/);

  response = await fetch(url + 'api/staff-overview');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), {
    cards: [{ id: '1'.repeat(24), title: 'Staff checklist', url: 'https://trello.com/c/card123/staff-checklist' }]
  });
  assert.ok(calls.every(({ options }) => options.method === 'GET'));
  assert.equal(calls.filter(({ url: requestUrl }) => requestUrl.pathname.endsWith('/cards')).length, 1);
  assert.equal(calls.filter(({ url: requestUrl }) => requestUrl.pathname.includes('/lists/')).length, 2);
  const detailsUrl = url + 'api/staff-overview/cards/' + '1'.repeat(24) + '/checklists';
  const itemUrl = detailsUrl + '/' + '2'.repeat(24) + '/items/' + '3'.repeat(24);
  const details = await (await fetch(detailsUrl)).json();
  assert.equal(details.checklists[0].checkItems[0].state, 'incomplete');
  const put = csrf => fetch(itemUrl, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', 'x-staff-overview-csrf': csrf },
    body: JSON.stringify({ state: 'complete', expectedState: 'incomplete' })
  });
  const beforeCsrf = calls.length;
  assert.equal((await put('wrong')).status, 403);
  assert.equal(calls.length, beforeCsrf);
  assert.equal((await put(details.csrf)).status, 200);
  assert.equal(checklists[0].checkItems[0].state, 'complete');
  assert.equal((await put(details.csrf)).status, 409);

  department = 'Science';
  html = await (await fetch(url)).text();
  assert.doesNotMatch(html, /id="la-staff-overview"/);
  const callsBeforeDeniedRequest = calls.length;
  assert.equal((await fetch(url + 'api/staff-overview')).status, 403);
  assert.equal((await fetch(detailsUrl)).status, 403);
  assert.equal((await put(details.csrf)).status, 403);
  assert.equal(calls.length, callsBeforeDeniedRequest, 'other departments never trigger a Trello read');

  department = '';
  user = { roles: ['ADMIN'] };
  assert.doesNotMatch(await (await fetch(url)).text(), /id="la-staff-overview"/);
  assert.equal((await fetch(url + 'api/staff-overview')).status, 403, 'global admins without the mapped HoLA grant are excluded');
  adminDepartments = ['Technology'];
  assert.match(await (await fetch(url)).text(), /id="la-staff-overview"/);
  assert.equal((await fetch(url + 'api/staff-overview')).status, 200, 'a verified Technology HoLA retains access as administrator');
  adminDepartments = [];
  assert.equal((await fetch(url + 'api/staff-overview')).status, 403, 'leadership is rechecked on every request');
  leadershipUnavailable = true;
  assert.equal((await fetch(url)).status, 503);
  assert.equal((await fetch(url + 'api/staff-overview')).status, 503);
  assert.equal((await fetch(url + 'course-development')).status, 200, 'Disciplines & Strands remains available');
});

test('Technology Publications provides the audit and separate staff portal behind module teacher access', async t => {
  let user;
  const app = express();
  app.use((req, _res, next) => { req.user = user; next(); });
  app.use('/module', createModuleRouter());
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/module/technology-publications`;
  assert.equal((await fetch(url)).status, 401);
  user = { roles: ['Student'] };
  assert.equal((await fetch(url)).status, 403);
  for (const role of ['Teacher', 'ADMIN']) {
    user = { roles: [role] };
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/html/);
    const html = await response.text();
    assert.match(html, /<h1>Technology Publications<\/h1>/);
    assert.deepEqual([...html.matchAll(/<h2 id="publications-[^"]+">([^<]+)<\/h2>/g)].map(match => match[1]),
      ['Newsletters', 'School Magazine']);
    assert.match(html, /href="\/module\/">&larr; Learning Area Manager<\/a>/);
    assert.match(html, /href="\/module\/\?view=department">Department Overview<\/a>/);
    const banner = html.indexOf('<section class="la-team-hero">');
    assert.ok(banner > html.indexOf('class="la-back-link"'));
    assert.ok(banner < html.indexOf('aria-labelledby="publications-newsletters-heading"'));
    assert.doesNotMatch(html, /href="#"/, 'no placeholder file links');
    assert.match(html, /Open Staff Submission Portal/);
    assert.match(html, /Publication Audit/);
    assert.match(html, /Source Links/);
    assert.match(html, /framework\/publications.js/);
  }
});

test('department cards link through Global Control for embedded and standalone hosting', () => {
  const paths = [
    ['whs-unit-library', 'Unit &amp; Lesson Planning', 'Open WHS Unit Library'],
    ['whs-assessment-manager', 'Assessment and moderation', 'Open Assessment Manager'],
    ['whs-techstudent-tracker', 'Reporting and awards', 'Open Student Tracker / Awards']
  ];
  for (const [standalone, coreUrl] of [[false, ''], [true, 'https://core.example.test']]) {
    const html = renderShell({ baseUrl: '/module/', coreUrl, standalone, activeView: 'my-work' });
    const team = { people: [], myId: null, access: { all: false, departments: [] }, departments: [], unmatched: false };
    const dashboard = renderPgc({ baseUrl: '/module/', coreUrl, standalone, team, canViewDepartment: false, activeView: 'my-work' });
    const course = renderCourseDevelopment({ baseUrl: '/module/', coreUrl, standalone });
    const publications = renderTechnologyPublications({ baseUrl: '/module/', coreUrl, standalone });
    assert.match(course, /href="\/module\/framework\/learning-area-manager.css"/);
    if (standalone) assert.match(course, /href="https:\/\/core.example.test\/contact"/);
    for (const [key, heading, label] of paths) {
      assert.ok(html.includes(`href="${coreUrl}/launchpad/apps/${key}"><h3>${heading}</h3>`));
      assert.ok(html.includes(`<span>${label}</span>`));
      assert.ok(html.includes(`href="${coreUrl}/launchpad/apps/${key}">${heading}</a>`));
      assert.ok(dashboard.includes(`href="${coreUrl}/launchpad/apps/${key}">${heading}</a>`));
      assert.ok(publications.includes(`href="${coreUrl}/launchpad/apps/${key}">${heading}</a>`));
    }
    assert.match(html, /aria-label="Department task shortcuts"/);
    assert.match(html, /href="\/module\/staff-development">Staff development and PGC<\/a>/);
    assert.match(dashboard, /aria-label="Department task shortcuts"/);
    assert.match(dashboard, /href="\/module\/staff-development">Staff development and PGC<\/a>/);
    assert.match(dashboard, /href="\/module\/course-development">Disciplines &amp; Strands<\/a>/);
    assert.match(dashboard, /href="\/module\/budget-resources">Budget &amp; Resources<\/a>/);
    for (const banner of [html, dashboard, publications]) {
      assert.match(banner, /href="\/module\/technology-publications">Tech Publications<\/a>/);
    }
    assert.doesNotMatch(dashboard, /Department operations/);
    assert.match(html, /These are examples, not assigned tasks\./);
  }
});

test('team dashboard and profiles enforce current scope and fail closed', async t => {
  let user = { roles: ['Teacher'], module_roles: ['lead-teacher'] };
  let team = {
    access: { all: false, departments: [] }, departments: [], myId: '1', unmatched: false,
    people: [
      { id: '1', name: 'Synthetic <Teacher>', code: 'TST', departments: ['Technology'], own: true },
      { id: '2', name: 'Another Person', code: 'OTH', departments: ['Technology', 'Science'], own: false },
      { id: '3', name: 'Science Person', code: 'SCI', departments: ['Science'], own: false },
      { id: '4', name: 'Admin Person', code: 'ADM', departments: ['Administration'], own: false }
    ]
  };
  let failed = false, timetableFailed = false, timetableCalls = 0;
  const app = express();
  app.use((req, res, next) => { req.user = user; next(); });
  app.use('/module/', createModuleRouter({
    loadTeam: async () => {
      if (failed) throw new Error('Directory unavailable');
      return structuredClone(team);
    },
    loadTimetable: async (req, id) => {
      timetableCalls++;
      if (timetableFailed) throw Object.assign(new Error('No current timetable found.'), { code: 'timetable_not_found' });
      return { year: 2026, term: 'Term 4', uploadedOn: '2026-10-12', periods: [
        { label: 'Period 1', cells: [id + ' <Class>; Room 1', '', '', '', ''] }
      ] };
    }
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/module/staff-development`;

  let response = await fetch(url);
  let html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /My profile/);
  assert.doesNotMatch(html, /Department Overview<\/a>/);
  assert.match(html, /Synthetic &lt;Teacher&gt;/);
  assert.match(html, /aria-label="Staff code TST">TST<\/span>/);
  assert.doesNotMatch(html, /Another Person|Science Person/);
  assert.equal((await fetch(url + '?view=department')).status, 403, 'module Lead Teacher alone is not HOLA');
  assert.equal((await fetch(url + '/profile/2')).status, 404);
  assert.equal(timetableCalls, 0, 'unauthorised profiles never request a timetable');
  response = await fetch(url + '/profile/1');
  html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /Synthetic &lt;Teacher&gt;/);
  assert.match(html, /class="la-avatar la-avatar-large" role="img" aria-label="Staff code TST">TST<\/span>/);
  for (const section of ['PGC check-ins', 'Lesson observation', 'Observation feedback', 'Next steps']) assert.ok(html.includes(section));
  assert.match(html, /Feedback is a separate step/);
  assert.match(html, /aria-label="PGC document sections"/);
  assert.match(html, /document=pgc" class="is-active" aria-current="page" data-document-tab="pgc">PGC form/);
  assert.match(html, /Document import is not available in this workspace/);
  const observationHtml = await (await fetch(url + '/profile/1?document=observation')).text();
  assert.match(observationHtml, /document=observation" class="is-active" aria-current="page" data-document-tab="observation">Lesson observation/);
  assert.match(html, /Not connected/);
  assert.match(html, /<h2 id="timetable-heading">Timetable<\/h2>/);
  assert.match(html, /1 &lt;Class&gt;<br>Room 1/);
  assert.match(html, /2026 &middot; Term 4 &middot; uploaded 2026-10-12/);
  team.people[0].code = '';
  html = await (await fetch(url)).text();
  assert.match(html, /aria-label="Staff code unavailable">&mdash;<\/span>/);
  team.people[0].code = 'TST';
  timetableFailed = true;
  html = await (await fetch(url + '/profile/1')).text();
  assert.match(html, /No current timetable found/);
  timetableFailed = false;

  team.access = { all: false, departments: ['Technology'] };
  team.departments = ['Technology'];
  response = await fetch(url);
  html = await response.text();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.match(html, /Department Overview/);
  assert.match(html, /<option value="dept:Technology" selected>Technology<\/option>/);
  assert.doesNotMatch(html, /<option value="dept:Science">/);
  assert.match(html, /Synthetic &lt;Teacher&gt;/);
  assert.match(html, /Another Person/);
  assert.match(html, /Technology \/ Science/);
  assert.doesNotMatch(html, /Science Person/);
  assert.match(html, /href="\/module\/staff-development\/profile\/2\?department=dept%3ATechnology"/);
  assert.equal((await fetch(url + '/profile/2')).status, 200);
  html = await (await fetch(url + '/profile/2?department=dept%3ATechnology')).text();
  assert.match(html, /href="\/module\/staff-development\?view=department&amp;department=dept%3ATechnology"/);
  assert.equal((await fetch(url + '/profile/3')).status, 404);
  team.unmatched = true;
  assert.match(await (await fetch(url)).text(), /could not be matched uniquely/);
  user = { roles: ['ADMIN'] }; team.access = { all: true, departments: [] };
  team.departments = ['Administration', 'Science', 'Technology'];
  html = await (await fetch(url + '?view=department')).text();
  assert.match(html, /Science Person/);
  assert.match(html, /data-name="science person"[^>]* hidden>/);
  assert.match(html, /<option value="dept:Technology" selected>/);
  assert.equal((await fetch(url + '/profile/3')).status, 200);
  team.people[0].departments = ['Technology', 'Science'];
  html = await (await fetch(url)).text();
  assert.match(html, /<option value="" selected>Choose a department<\/option>/);
  assert.match(html, /<option value="mine">All my departments<\/option>/);
  assert.match(html, /data-name="synthetic &lt;teacher&gt;"[^>]* hidden>/);
  html = await (await fetch(url + '?department=mine')).text();
  assert.match(html, /<option value="mine" selected>/);
  assert.match(html, />3 team members<\/p>/);
  assert.match(html, /data-name="admin person"[^>]* hidden>/);
  html = await (await fetch(url + '?department=all')).text();
  assert.match(html, />4 team members<\/p>/);
  html = await (await fetch(url + '?department=dept%3AScience')).text();
  assert.match(html, /<option value="dept:Science" selected>/);
  assert.match(html, />3 team members<\/p>/);
  team.people[0].own = false; team.myId = null;
  html = await (await fetch(url)).text();
  assert.match(html, /Your department could not be verified/);
  assert.match(html, /<option value="" selected>/);
  failed = true;
  assert.equal((await fetch(url)).status, 503);
  assert.equal((await fetch(url + '/profile/1')).status, 503);
  failed = false; team.access = { all: true, departments: 'invalid' };
  assert.equal((await fetch(url)).status, 503, 'malformed authority must fail closed');
  user = null;
  assert.equal((await fetch(url)).status, 401);
});
