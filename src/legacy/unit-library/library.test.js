const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

class Element {
  constructor(tagName) {
    this.tagName = tagName; this.children = []; this.attributes = {}; this.value = ''; this.disabled = false;
    this.listeners = {}; this.text = ''; this.checked = false; this.hidden = false;
  }
  setAttribute(key, value) { this.attributes[key] = value; if (key === 'value') this.value = value; }
  append(...children) { this.children.push(...children); }
  prepend(...children) { this.children.unshift(...children); }
  replaceChildren(...children) { this.children = children; this.text = ''; }
  set textContent(value) { this.text = value; this.children = []; }
  get textContent() { return this.text + this.children.map(node => node.textContent).join(''); }
  get selectedOptions() { return this.children.filter(node => node.selected); }
  addEventListener(event, callback) { this.listeners[event] = callback; }
  fire(event) { return this.listeners[event]({ preventDefault() {} }); }
}
const settle = () => new Promise(resolve => setImmediate(resolve));
function find(node, text) {
  if (node.tagName === 'details' && node.children[0]?.textContent === text) return node;
  for (const child of node.children) { const result = find(child, text); if (result) return result; }
}
function withClass(node, className) {
  return [...(node.attributes.class === className ? [node] : []),
    ...node.children.flatMap(child => withClass(child, className))];
}
function findTag(node, tagName) {
  if (node.tagName === tagName) return node;
  for (const child of node.children) { const result = findTag(child, tagName); if (result) return result; }
}
function allTags(node, tagName) {
  return [...(node.tagName === tagName ? [node] : []), ...node.children.flatMap(child => allTags(child, tagName))];
}
function libraryNodes() {
  const nodes = Object.fromEntries(['filters', 'year', 'year-group', 'year-group-status', 'department', 'discipline', 'subject', 'status', 'profile', 'sync', 'sync-status', 'sync-cards']
    .map(id => ['library-' + id, new Element('div')]));
  for (const id of ['course', 'prev', 'next', 'selected', 'class', 'allocation', 'instructor', 'room', 'periods', 'status', 'evidence']) nodes['outline-' + id] = new Element('div');
  return nodes;
}
test('library tabs switch panels by click and keyboard', () => {
  const panels = [{ hidden: true }, { hidden: false }];
  const tabs = panels.map((panel, index) => ({
    attributes: { 'aria-controls': String(index), 'aria-selected': String(index === 1) },
    tabIndex: index === 1 ? 0 : -1,
    listeners: {},
    setAttribute(key, value) { this.attributes[key] = value; },
    getAttribute(key) { return this.attributes[key]; },
    addEventListener(event, callback) { this.listeners[event] = callback; },
    focus() { this.focused = true; }
  }));
  vm.runInNewContext(fs.readFileSync(require.resolve('./public/library-tabs.js'), 'utf8'), {
    document: { querySelectorAll: () => tabs, getElementById: id => panels[Number(id)] }
  });
  tabs[0].listeners.click();
  assert.equal(tabs[0].attributes['aria-selected'], 'true');
  assert.equal(tabs[1].tabIndex, -1);
  assert.deepEqual(panels.map(panel => panel.hidden), [false, true]);
  let prevented = false;
  tabs[0].listeners.keydown({ key: 'ArrowRight', preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(tabs[1].attributes['aria-selected'], 'true');
  assert.equal(tabs[1].tabIndex, 0);
  assert.equal(tabs[1].focused, true);
  assert.deepEqual(panels.map(panel => panel.hidden), [true, false]);
});
test('Lessons searches, filters and sorts the Activity Index without changing source order', async () => {
  const nodes = Object.fromEntries(['search', 'status', 'rows', 'count', 'clear'].map(id => ['lesson-index-' + id, new Element('div')]));
  for (const id of ['years', 'topics', 'type', 'delivery', 'priority', 'status']) nodes['lesson-filter-' + id] = new Element('select');
  nodes['lesson-sort-field'] = new Element('select');
  nodes['lesson-sort-order'] = new Element('select');
  nodes['lesson-sort-order'].value = 'asc';
  const activities = [
    { id: 'LA010', name: 'Build interface', years: 'Years 9–10', topics: 'Digital Media; Responsible Practice',
      type: 'Practical', delivery: 'Guided', priority: 'Essential', status: 'Intent developed', context: 'Board Game' },
    { id: 'LA002', name: 'Imagine a game', years: 'Years 9–10', topics: 'Algorithms',
      type: 'Explicit', delivery: 'Collaborative', priority: 'Essential', status: 'Intent developed', context: '' },
    { id: 'LA001', name: 'Investigate games', years: 'Years 9–10', topics: 'Digital Media; Algorithms',
      type: 'Practical', delivery: 'Guided', priority: 'Essential', status: 'Draft intent', context: 'Board Game' }
  ];
  vm.runInNewContext(fs.readFileSync(require.resolve('./public/lesson-activities.js'), 'utf8'), {
    document: { body: { dataset: { libraryApi: '/api/' } }, getElementById: id => nodes[id],
      createElement: tag => new Element(tag) },
    fetch: async url => { assert.equal(url, '/api/lesson-activities'); return { ok: true, json: async () => ({
      activities, syncedAt: '2026-12-24T00:00:00Z', lastError: 'The last saved activities may be out of date.'
    }) }; }
  });
  await settle();
  await settle();
  assert.equal(nodes['lesson-index-status'].attributes.role, 'alert');
  assert.match(nodes['lesson-index-status'].textContent, /out of date/);
  assert.match(nodes['lesson-index-rows'].textContent, /Activity name.*Build interface.*Imagine a game.*Investigate games/s);
  assert.deepEqual(nodes['lesson-filter-topics'].children.map(option => option.value),
    ['Algorithms', 'Digital Media', 'Responsible Practice']);
  nodes['lesson-index-search'].value = 'algorithms';
  nodes['lesson-index-search'].fire('input');
  assert.match(nodes['lesson-index-rows'].textContent, /Imagine a game/);
  assert.match(nodes['lesson-index-rows'].textContent, /Investigate games/);
  assert.doesNotMatch(nodes['lesson-index-rows'].textContent, /Build interface/);
  nodes['lesson-index-search'].value = '';
  nodes['lesson-filter-topics'].value = 'Digital Media';
  nodes['lesson-filter-topics'].fire('change');
  nodes['lesson-filter-status'].value = 'Draft intent';
  nodes['lesson-filter-status'].fire('change');
  assert.match(nodes['lesson-index-rows'].textContent, /Investigate games/);
  assert.doesNotMatch(nodes['lesson-index-rows'].textContent, /Imagine a game|Build interface/);
  assert.equal(nodes['lesson-index-count'].textContent, 'Showing 1 of 3 activities.');
  nodes['lesson-index-search'].value = 'board';
  nodes['lesson-index-search'].fire('input');
  assert.match(nodes['lesson-index-rows'].textContent, /Investigate games/);
  nodes['lesson-index-search'].value = 'no matching activity';
  nodes['lesson-index-search'].fire('input');
  assert.match(nodes['lesson-index-rows'].textContent, /No activities match the search and filters/);
  nodes['lesson-index-clear'].fire('click');
  const ids = () => allTags(nodes['lesson-index-rows'], 'tbody')[0].children.map(row => row.children[0].textContent);
  assert.deepEqual(ids(), ['LA010', 'LA002', 'LA001']);
  assert.equal(nodes['lesson-filter-topics'].value, '');
  nodes['lesson-sort-field'].value = 'id';
  nodes['lesson-sort-field'].fire('change');
  assert.equal(nodes['lesson-sort-order'].disabled, false);
  assert.deepEqual(ids(), ['LA001', 'LA002', 'LA010']);
  nodes['lesson-sort-order'].value = 'desc';
  nodes['lesson-sort-order'].fire('change');
  assert.deepEqual(ids(), ['LA010', 'LA002', 'LA001']);
  nodes['lesson-sort-field'].value = 'context';
  nodes['lesson-sort-field'].fire('change');
  assert.deepEqual(ids(), ['LA010', 'LA001', 'LA002']);
  nodes['lesson-index-clear'].fire('click');
  assert.equal(nodes['lesson-sort-order'].disabled, true);
  assert.deepEqual(ids(), ['LA010', 'LA002', 'LA001']);
});
test('Theme Guide pages show synced details, linked plans and differentiated stages', async () => {
  const nodes = Object.fromEntries(['search', 'status', 'rows'].map(id => ['theme-index-' + id, new Element('div')]));
  nodes['theme-index-list'] = new Element('div');
  nodes['theme-guide-page'] = new Element('article');
  let unitTabSelected = false, themeTabSelected = false;
  nodes['library-tab-units'] = { click() { unitTabSelected = true; } };
  nodes['library-tab-themes'] = { click() { themeTabSelected = true; } };
  const window = { location: { hash: '' }, addEventListener(_name, listener) { this.navigate = listener; } };
  const data = { syncedAt: '2026-12-19T00:00:00Z', lastError: 'The last saved guides may be out of date.', guides: [
    { title: 'Board Game', years: '9–10', id: 'TH-DTECH-WHS-BOARD-GAME', status: 'Draft', url: 'https://example.test/board', plans: [
      { id: 'UP-PYTHON', topic: 'Programming', title: 'Python', years: '9–10', available: true, notes: '', issue: '' },
      { id: 'UP-UNKNOWN', topic: '', title: '', years: '', available: false, notes: 'Digital Media', issue: 'No matching year page.' }
    ], planUrl: 'https://example.test/plan', guideUrl: 'https://example.test/guide',
    guideDetails: { introduction: 'A shared theme', metadata: ['Years 9–10'], sections: [
      { title: 'Unit Weave', rows: [['Binary', 'Python'], ['Data', 'Programming'], ['Focus: data', 'Focus: code']] },
      { title: 'Theme Phases', rows: [['First term', '', 'Second term'],
        ['Phase 1 — Design Prototype', 'Phase 2 — Front-end Coded Prototype',
          'Phase 3 — Back-end Programmed Prototype', 'Phase 4 — Assessment', 'New phase'],
        ['Aim: design', 'Aim: build', 'Aim: program', 'Aim: review', 'Aim: explore']] },
      { title: 'Context for Learning', rows: [['Local Curriculum', 'School context']] }
    ] }, details: { overview: [{ title: 'Linked Unit Plans', content: 'Duplicated plan list', notes: '' },
      { title: 'Delivery order', content: 'Order', notes: '' },
      { title: 'Teaching purpose', content: 'Learn through games', notes: 'Differentiated' },
      { title: 'Development approach', content: 'Approach', notes: '' },
      { title: 'Year 9 focus', content: 'Year 9', notes: '' },
      { title: 'Year 10 focus', content: 'Year 10', notes: '' },
      { title: 'Context safeguards', content: 'Safeguards', notes: '' },
      { title: 'Scope and development boundaries', content: 'Scope', notes: '' }],
      stages: { headings: ['Stage', 'Year 9', 'Year 10', 'Notes'], rows: [['One', 'Explore', 'Evaluate', 'Resources']] },
      checklist: { headings: ['Area', 'Year 9'], rows: [['Programming', 'Sequence']] },
      coverage: null, scope: { content: 'Planned', notes: 'Not evidence of delivery' } } },
    { title: 'Space', years: '7–8', id: 'TH-SPACE', status: 'Reference', url: 'https://example.test/space', plans: [] }
  ] };
  vm.runInNewContext(fs.readFileSync(require.resolve('./public/theme-guides.js'), 'utf8'), {
    document: { body: { dataset: { libraryApi: '/api/' } }, getElementById: id => nodes[id],
      createElement: tag => new Element(tag) },
    window, URLSearchParams,
    fetch: async url => { assert.equal(url, '/api/theme-guides'); return { ok: true, json: async () => data }; }
  });
  await settle();
  await settle();
  assert.equal(nodes['theme-index-status'].attributes.role, 'alert');
  const links = allTags(nodes['theme-index-rows'], 'a');
  assert.equal(links.length, 2);
  assert.equal(links[0].href, '#theme=TH-DTECH-WHS-BOARD-GAME');
  assert.equal(links[0].textContent, 'Board Game');
  window.location.hash = links[0].href;
  window.navigate();
  assert.equal(themeTabSelected, true);
  assert.equal(nodes['theme-index-list'].hidden, true);
  assert.equal(nodes['theme-guide-page'].hidden, false);
  assert.match(nodes['theme-guide-page'].textContent, /last saved guides may be out of date/);
  assert.doesNotMatch(nodes['theme-guide-page'].textContent, /THEME GUIDE PLAN|Learn through games|Duplicated plan list/);
  assert.match(nodes['theme-guide-page'].textContent, /A shared theme.*Unit Weave.*Binary.*Focus: data.*Python.*Focus: code/s);
  assert.match(nodes['theme-guide-page'].textContent, /Theme Phases.*First term.*Second term.*Phase 1.*Aim: design/s);
  const phases = nodes['theme-guide-page'].children.find(child => child.children[0]?.textContent === 'Theme Phases');
  const cards = phases.children[2].children;
  assert.deepEqual(cards.map(card => allTags(card, 'img').map(image => image.src)), [
    ['https://lh3.googleusercontent.com/d/1mhS50AAD1_iw5EkB4zMrbg058cI57YTD=w1200'],
    ['https://lh3.googleusercontent.com/d/1lPNxycy4waZm5cM28I8_aWQ9EVKfGU9r=w1200'],
    ['https://lh3.googleusercontent.com/d/1sbY4plwDxBzku5F7rVmm7lcoskQAtFdf=w1200'],
    ['https://lh3.googleusercontent.com/d/1U57KlsczkwRyQx0G68rlW6IoOB2mI2YR=w1200'], []
  ]);
  const firstImage = allTags(cards[0], 'img')[0];
  assert.equal(firstImage.alt, '');
  firstImage.fire('error');
  assert.equal(firstImage.hidden, true);
  assert.match(cards[0].textContent, /Image unavailable/);
  assert.equal(allTags(cards[0], 'a')[0].href, 'https://drive.google.com/file/d/1mhS50AAD1_iw5EkB4zMrbg058cI57YTD/view');
  assert.match(nodes['theme-guide-page'].textContent, /Context for Learning.*School context/);
  assert.doesNotMatch(nodes['theme-guide-page'].textContent, /Theme Overview Plan/);
  assert.ok(allTags(nodes['theme-guide-page'], 'a').some(link => link.href === 'https://example.test/guide'));
  window.location.hash = links[0].href + '&view=guide'; window.navigate();
  assert.match(nodes['theme-guide-page'].textContent, /A shared theme.*Unit Weave/s);
  data.guides[0].guideDetails = null;
  window.navigate();
  assert.match(nodes['theme-guide-page'].textContent, /Theme Guide has not yet synced/);
  assert.doesNotMatch(nodes['theme-guide-page'].textContent, /Theme Overview Plan/);
  data.guides[0].guideDetails = { introduction: 'A shared theme', metadata: [], sections: [] };
  window.location.hash = '#theme=TH-SPACE'; window.navigate();
  assert.match(nodes['theme-guide-page'].textContent, /No linked Unit Plans/);
  assert.match(nodes['theme-guide-page'].textContent, /Open the source/);
  data.guides[1].details = data.guides[0].details;
  data.guides[1].plans = data.guides[0].plans;
  window.navigate();
  assert.match(nodes['theme-guide-page'].textContent, /Theme overview/);
  assert.match(nodes['theme-guide-page'].textContent, /Linked Unit Plans.*Duplicated plan list/);
  assert.match(nodes['theme-guide-page'].textContent, /Year 9ExploreYear 10Evaluate/);
  const planLink = allTags(nodes['theme-guide-page'], 'a').find(link => link.href === '#plan=UP-PYTHON&topic=Programming');
  assert.ok(planLink);
  planLink.fire('click');
  assert.equal(unitTabSelected, true);
  data.guides[1].plans = [];
  window.location.hash = '#theme-guides'; window.navigate();
  assert.equal(nodes['theme-index-list'].hidden, false);
  assert.equal(nodes['theme-guide-page'].hidden, true);
  nodes['theme-index-search'].value = 'python';
  nodes['theme-index-search'].fire('input');
  assert.equal(allTags(nodes['theme-index-rows'], 'a').length, 1);
  assert.match(nodes['theme-index-rows'].textContent, /Board Game/);
  nodes['theme-index-search'].value = 'nothing';
  nodes['theme-index-search'].fire('input');
  assert.match(nodes['theme-index-rows'].textContent, /No Theme Guides match/);
});
test('course evidence follows navigation and ignores late responses from the previous course', async () => {
    const nodes = libraryNodes();
    nodes['library-year'].value = '2026';
    const courses = [
      { course: '11DTECH', classCode: '11DTECH', subject: 'DTECH' },
      { course: 'JDTECH', classCode: 'JPI-PIDTECH', subject: 'DTECH' }
    ].map(item => ({ ...item, disciplineId: 'digital', discipline: 'Digital', teacher: 'Example Teacher',
      staffCode: 'ET', learningSiteCodes: [], sources: [1] }));
    const profile = { year: 2026, notice: 'Confirmed links.', learningSites: [], departments: [
      { id: 'technology', name: 'Technology', leader: null, warnings: [], classes: courses,
        teachers: [{ name: 'Example Teacher', staffCode: 'ET' }] }
    ] };
    const yearData = { year: 2026, timetableTerms: [1], departments: [{ id: 'technology',
      classes: courses.map(item => ({ staffCode: 'ET', classCode: item.classCode,
        yearLevels: [item.course === 'JDTECH' ? 7 : 11],
        termYearLevels: [{ term: 1, yearLevels: [item.course === 'JDTECH' ? 7 : 11] }] })) }] };
    let releaseSenior;
    const pending = new Promise(resolve => { releaseSenior = resolve; });
    const calls = [];
    const slo = { kind: 'slos', available: true, syncedAt: '2026-11-23T00:00:00.000Z',
      warnings: ['Saved reporting PDF columns are evidence only, not a confirmed course delivery list. Changes after the audit sync are not checked.',
        'The saved audit has missing or conflicting timetable evidence. Review and refresh the source audit.'],
      groups: [{ teacher: 'Example Teacher', staffCode: 'ET', terms: [1],
        fields: [{ key: 'G.JDTECH01.26', label: 'G.JDTECH01.26 - Design' }] }] };
    vm.runInNewContext(fs.readFileSync(require.resolve('./public/library.js'), 'utf8'), {
      URL, document: { body: { dataset: { libraryApi: '/api/' } }, getElementById: id => nodes[id], createElement: tag => new Element(tag) },
      fetch: async (url, options) => {
        if (url.includes('sync/access')) return { ok: true, json: async () => ({ canSync: false }) };
        if (url.includes('year-groups?')) return { ok: true, json: async () => yearData };
        if (url.endsWith('course-evidence')) {
          const request = JSON.parse(options.body); calls.push(request);
          if (request.band === 'senior') return pending;
          return { ok: true, json: async () => slo };
        }
        return { ok: true, json: async () => profile };
      }
    });
    await settle();
    nodes['outline-next'].fire('click');
    await settle();
    assert.doesNotMatch(nodes['outline-evidence'].textContent, /SLOs · Student Tracker|Saved audit synced|Saved reporting PDF columns/);
    const notices = find(nodes['outline-evidence'], 'Reporting evidence needs review');
    assert.ok(notices);
    assert.match(notices.textContent, /missing or conflicting timetable evidence/);
    assert.match(nodes['outline-evidence'].textContent, /G\.JDTECH01\.26 - Design/);
    assert.deepEqual(calls.at(-1), { year: 2026, area: 'technology', course: 'JDTECH',
      classCode: 'JPI-PIDTECH', terms: [1], band: 'junior' });
    const senior = { kind: 'standards', available: true, syncedAt: '2026-11-23T00:00:00.000Z',
      warnings: ['Some assessment types have not been verified; refresh the source audit.'],
      standards: [{ number: '91901', version: '2', kind: 'achievement', external: true },
        { number: '91902', version: '1', kind: 'achievement', external: false },
        { number: '29769', version: '2', kind: 'unit', external: null }] };
    releaseSenior({ ok: true, json: async () => senior });
    await settle();
    assert.doesNotMatch(nodes['outline-evidence'].textContent, /91901/);
    nodes['outline-prev'].fire('click'); await settle();
    const sections = nodes['outline-evidence'].children;
    const internals = sections.findIndex(node => node.tagName === 'h5' && node.textContent === 'Internals');
    const externals = sections.findIndex(node => node.tagName === 'h5' && node.textContent === 'Externals');
    assert.ok(internals >= 0 && externals > internals);
    assert.match(sections[internals + 1].textContent, /Achievement Standard 91902 v1/);
    assert.match(sections[internals + 1].textContent, /Unit Standard 29769 v2/);
    assert.match(sections[externals + 1].textContent, /Achievement Standard 91901 v2/);
    assert.doesNotMatch(nodes['outline-evidence'].textContent, /Not marked external|Saved audit synced|Senior standards · Assessment Manager/);
    assert.match(nodes['outline-evidence'].textContent, /Some assessment types have not been verified/);
    assert.match(nodes['outline-evidence'].textContent, /Credit points and grade breakdown are not linked yet/);
    senior.standards = [];
    senior.warnings = [];
    nodes['outline-next'].fire('click'); nodes['outline-prev'].fire('click'); await settle();
    assert.equal(nodes['outline-evidence'].textContent.match(/None listed in the saved evidence/g).length, 2);
    senior.available = false;
    senior.warnings = ['No Enrolment Summary has been synced for this department and year.'];
    nodes['outline-next'].fire('click'); nodes['outline-prev'].fire('click'); await settle();
    assert.match(nodes['outline-evidence'].textContent, /No Enrolment Summary has been synced/);
    assert.doesNotMatch(nodes['outline-evidence'].textContent, /None listed in the saved evidence/);
    slo.available = false;
    slo.groups = [];
    slo.warnings = ['No shared reporting audit snapshot is available. Refresh the Department Awards Audit.'];
    nodes['outline-next'].fire('click'); await settle();
    assert.match(nodes['outline-evidence'].textContent, /No SLOs can be confirmed/);
    assert.match(nodes['outline-evidence'].textContent, /No shared reporting audit snapshot/);
});
test('course overview follows shared filters, browses distinct courses and clears unavailable data', async () => {
  const nodes = libraryNodes();
  nodes['library-year'].value = '2026';
  const course = (code, subject, disciplineId = 'digital') => ({
    disciplineId, discipline: disciplineId === 'digital' ? 'Digital' : 'Food', subject, course: code,
    classCode: '1-' + code, teacher: 'Example Teacher', staffCode: 'ET', learningSiteCodes: [], sources: [null]
  });
  let failed = false, yearGroupsFailed = false;
  const response = { year: 2026, notice: 'Confirmed links.', learningSites: [], departments: [
    { id: 'technology', name: 'Technology', leader: null, warnings: [],
      teachers: [{ name: 'Example Teacher', staffCode: 'ET' }],
      classes: [course('11DTECH', 'DTECH'), course('11DTECH', 'DTECH'), course('12DTECH', 'DTECH'),
        course('11DTECH', 'COMP'), course('MFOOD', 'FOOD', 'food')] },
    { id: 'science', name: 'Science', leader: null, warnings: [], teachers: [], classes: [] }
  ] };
  vm.runInNewContext(fs.readFileSync(require.resolve('./public/library.js'), 'utf8'), {
    URL, document: { body: { dataset: { libraryApi: '/api/' } }, getElementById: id => nodes[id], createElement: tag => new Element(tag) },
    fetch: async url => url.includes('sync/access')
      ? { ok: true, json: async () => ({ canSync: false }) }
      : url.includes('year-groups?')
        ? { ok: !yearGroupsFailed, json: async () => yearGroupsFailed ? { error: 'Timetable unavailable.' } : ({ year: 2026, timetableTerm: null, timetableTerms: [null, 1, 2, 3, 4], departments: [
          { id: 'technology', classes: [
            { staffCode: 'ET', classCode: '1-11DTECH', yearLevels: [11, 12], termYearLevels: [{ term: null, yearLevels: [11, 12] }] },
            { staffCode: 'ET', classCode: '1-12DTECH', yearLevels: [12], termYearLevels: [{ term: null, yearLevels: [12] }] },
            { staffCode: 'ET', classCode: '1-MFOOD', yearLevels: [], termYearLevels: [] }
          ] }, { id: 'science', classes: [] }
        ] }) }
        : { ok: !failed, json: async () => failed ? { error: 'Directory unavailable.' } : response }
  });
  await settle();
  assert.equal(nodes['outline-course'].children.length, 4);
  assert.equal(nodes['outline-instructor'].textContent, 'Example Teacher (ET)');
  assert.equal(nodes['library-year-group'].disabled, false);
  assert.match(nodes['library-year-group-status'].textContent, /current timetable and preserved Terms 1, 2, 3, 4/);
  assert.doesNotMatch(nodes['library-year-group-status'].textContent, /No preserved timetable/);
  nodes['library-year-group'].value = '11'; nodes['library-year-group'].fire('change');
  assert.equal(nodes['outline-course'].children.length, 2);
  assert.match(nodes['library-year-group-status'].textContent, /not proof of enrolment/);
  nodes['library-year-group'].value = 'junior'; nodes['library-year-group'].fire('change');
  assert.equal(nodes['outline-course'].disabled, true);
  nodes['library-year-group'].value = 'senior'; nodes['library-year-group'].fire('change');
  assert.equal(nodes['outline-course'].children.length, 3);
  nodes['library-year-group'].value = ''; nodes['library-year-group'].fire('change');
  assert.equal(nodes['outline-course'].children.length, 4);
  assert.equal(nodes['outline-selected'].textContent, '11DTECH');
  assert.equal(nodes['outline-prev'].disabled, true);
  nodes['outline-next'].fire('click');
  assert.match(nodes['outline-status'].textContent, /Course 2 of 4/);
  nodes['outline-prev'].fire('click');
  assert.match(nodes['outline-status'].textContent, /Course 1 of 4/);
  nodes['library-discipline'].value = 'digital'; nodes['library-discipline'].fire('change');
  nodes['library-subject'].value = 'DTECH'; nodes['library-subject'].fire('change');
  assert.equal(nodes['outline-course'].children.length, 2);
  nodes['outline-next'].fire('click');
  assert.equal(nodes['outline-selected'].textContent, '12DTECH');
  assert.equal(nodes['outline-next'].disabled, true);
  nodes['outline-course'].value = nodes['outline-course'].children[0].value;
  nodes['outline-course'].fire('change');
  assert.equal(nodes['outline-selected'].textContent, '11DTECH');
  nodes['library-department'].value = 'science'; nodes['library-department'].fire('change');
  assert.equal(nodes['outline-course'].disabled, true);
  assert.match(nodes['outline-status'].textContent, /No confirmed courses/);
  assert.equal(nodes['outline-selected'].textContent, 'No course selected');
  assert.equal(nodes['outline-instructor'].textContent, 'Not confirmed');
  yearGroupsFailed = true; nodes['library-filters'].fire('submit'); await settle();
  assert.equal(nodes['library-year-group'].disabled, true);
  assert.match(nodes['library-year-group-status'].textContent, /Timetable unavailable/);
  assert.match(nodes['library-profile'].textContent, /Science · Learning Area Profile/);
  failed = true; nodes['library-filters'].fire('submit'); await settle();
  assert.match(nodes['outline-status'].textContent, /Courses unavailable/);
  assert.equal(nodes['outline-course'].disabled, true);
});
test('Technology time allocation uses the complete course year evidence, not the selected year filter', async () => {
  const nodes = libraryNodes();
  nodes['library-year'].value = '2026';
  const course = (code, staffCode = 'ET', disciplineId = 'digital') => ({
    disciplineId, discipline: disciplineId === 'digital' ? 'Digital' : 'Science', subject: disciplineId === 'digital' ? 'DTECH' : 'SCI',
    course: code, classCode: '1-' + code, teacher: staffCode === 'ET' ? 'Example Teacher' : 'Other Teacher',
    staffCode, learningSiteCodes: [], sources: [null]
  });
  const techClasses = ['A-JUNIOR', 'B-MIDDLE', 'C-SENIOR', 'D-MIXED', 'E-UNKNOWN'].map(code => course(code));
  techClasses.push(course('A-JUNIOR', 'OT'));
  const scienceClass = course('Z-SCIENCE', 'ET', 'science');
  const profile = { year: 2026, notice: 'Confirmed links.', learningSites: [], departments: [
    { id: 'technology', name: 'Technology', leader: null, warnings: [], classes: techClasses,
      teachers: [{ name: 'Example Teacher', staffCode: 'ET' }, { name: 'Other Teacher', staffCode: 'OT' }] },
    { id: 'science', name: 'Science', leader: null, warnings: [], classes: [scienceClass],
      teachers: [{ name: 'Example Teacher', staffCode: 'ET' }] }
  ] };
  const evidence = { year: 2026, timetableTerm: null, timetableTerms: [null, 1], departments: [
    { id: 'technology', classes: [
      { staffCode: 'ET', classCode: '1-A-JUNIOR', yearLevels: [7, 8] },
      { staffCode: 'OT', classCode: '1-A-JUNIOR', yearLevels: [] },
      { staffCode: 'ET', classCode: '1-B-MIDDLE', yearLevels: [9, 10] },
      { staffCode: 'ET', classCode: '1-C-SENIOR', yearLevels: [11, 12, 13] },
      { staffCode: 'ET', classCode: '1-D-MIXED', yearLevels: [8, 9] },
      { staffCode: 'ET', classCode: '1-E-UNKNOWN', yearLevels: [] }
    ] },
    { id: 'science', classes: [{ staffCode: 'ET', classCode: '1-Z-SCIENCE', yearLevels: [9] }] }
  ] };
  evidence.departments.forEach(area => area.classes.forEach(item => {
    item.termYearLevels = item.yearLevels.length ? [{ term: null, yearLevels: item.yearLevels }] : [];
  }));
  let releaseEvidence;
  const waiting = new Promise(resolve => { releaseEvidence = resolve; });
  vm.runInNewContext(fs.readFileSync(require.resolve('./public/library.js'), 'utf8'), {
    URL, document: { body: { dataset: { libraryApi: '/api/' } }, getElementById: id => nodes[id], createElement: tag => new Element(tag) },
    fetch: async url => url.includes('sync/access')
      ? { ok: true, json: async () => ({ canSync: false }) }
      : url.includes('year-groups?') ? { ok: true, json: async () => waiting }
        : { ok: true, json: async () => profile }
  });
  await settle();
  assert.equal(nodes['outline-allocation'].textContent, 'Not confirmed');
  releaseEvidence(evidence); await settle();
  assert.match(nodes['library-year-group-status'].textContent, /No preserved timetable for Terms 2, 3, 4/);
  assert.equal(nodes['outline-allocation'].textContent, '1 term');
  const selectCourse = code => {
    nodes['outline-course'].value = nodes['outline-course'].children.find(option => option.textContent.startsWith(code + ' ·')).value;
    nodes['outline-course'].fire('change');
  };
  selectCourse('B-MIDDLE');
  assert.equal(nodes['outline-allocation'].textContent, '1 semester (2 terms)');
  selectCourse('C-SENIOR');
  assert.equal(nodes['outline-allocation'].textContent, 'Full year');
  selectCourse('D-MIXED');
  assert.equal(nodes['outline-allocation'].textContent, 'Not confirmed (mixed year groups)');
  nodes['library-year-group'].value = '9'; nodes['library-year-group'].fire('change');
  selectCourse('D-MIXED');
  assert.equal(nodes['outline-allocation'].textContent, 'Not confirmed (mixed year groups)');
  nodes['library-year-group'].value = ''; nodes['library-year-group'].fire('change');
  selectCourse('E-UNKNOWN');
  assert.match(nodes['outline-allocation'].textContent, /evidence incomplete/);
  nodes['library-department'].value = 'science'; nodes['library-department'].fire('change');
  assert.equal(nodes['outline-allocation'].textContent, 'Not linked yet');
});
test('course selector separates classes and confirmed teaching periods across the school year', async () => {
  const nodes = libraryNodes();
  nodes['library-year'].value = '2026';
  const course = (code, subject, sources) => ({
    disciplineId: 'digital', discipline: 'Digital', subject, course: code, classCode: '1-' + code,
    teacher: 'Example Teacher', staffCode: 'ET', learningSiteCodes: [], sources
  });
  const classes = [course('MDTECH', 'DTECH', [null, 1, 2, 3, 4]),
    course('JDTECH', 'DTECH', [null, 1, 2, 3]), course('11COMP', 'COMP', [null])];
  const profile = { year: 2026, notice: 'Confirmed links.', learningSites: [], departments: [
    { id: 'technology', name: 'Technology', leader: null, warnings: [], classes,
      teachers: [{ name: 'Example Teacher', staffCode: 'ET' }] }
  ] };
  const perTerm = (term, ...yearLevels) => ({ term, yearLevels });
  const evidence = { year: 2026, timetableTerms: [null, 1, 2, 3, 4], departments: [
    { id: 'technology', classes: [
      { staffCode: 'ET', classCode: '1-MDTECH', yearLevels: [9, 10],
        termYearLevels: [perTerm(null, 10), perTerm(1, 9), perTerm(2, 9), perTerm(3, 10), perTerm(4, 10)] },
      { staffCode: 'ET', classCode: '1-JDTECH', yearLevels: [7, 8],
        termYearLevels: [perTerm(null, 8), perTerm(1, 7), perTerm(2, 7), perTerm(3, 8)] },
      { staffCode: 'ET', classCode: '1-11COMP', yearLevels: [11], termYearLevels: [perTerm(null, 11)] }
    ] }
  ] };
  vm.runInNewContext(fs.readFileSync(require.resolve('./public/library.js'), 'utf8'), {
    URL, document: { body: { dataset: { libraryApi: '/api/' } }, getElementById: id => nodes[id], createElement: tag => new Element(tag) },
    fetch: async url => ({ ok: true, json: async () => url.includes('sync/access') ? { canSync: false } :
      url.includes('year-groups?') ? evidence : profile })
  });
  await settle();
  nodes['library-year-group'].value = 'middle'; nodes['library-year-group'].fire('change');
  assert.deepEqual(nodes['library-subject'].children.map(option => option.value), ['', 'DTECH']);
  const middle = nodes['outline-course'].children.map(option => option.textContent);
  assert.equal(middle.length, 3);
  assert.ok(middle.some(label => label.includes('Semester 1')));
  assert.ok(middle.some(label => label.includes('Semester 2')));
  assert.ok(middle.some(label => label.includes('Current timetable')));
  nodes['library-year-group'].value = '9'; nodes['library-year-group'].fire('change');
  assert.equal(nodes['outline-course'].children.length, 1);
  assert.match(nodes['outline-course'].children[0].textContent, /Semester 1/);
  nodes['library-year-group'].value = 'junior'; nodes['library-year-group'].fire('change');
  const junior = nodes['outline-course'].children.map(option => option.textContent);
  assert.equal(junior.length, 4);
  for (const term of [1, 2, 3]) assert.ok(junior.some(label => label.includes('Term ' + term)));
  assert.ok(junior.some(label => label.includes('Current timetable')));
});
test('instructors follow the selected class and period, including teachers without separate year evidence', async () => {
  const nodes = libraryNodes();
  nodes['library-year'].value = '2026';
  const link = (course, classCode, teacher, staffCode, sources) => ({
    disciplineId: 'digital', discipline: 'Digital', subject: 'DTECH', course, classCode,
    teacher, staffCode, sources, learningSiteCodes: []
  });
  const classes = [
    link('JDTECH', 'J1', 'Alice Teacher', 'AT', [null, 1, 2]),
    link('JDTECH', 'J1', 'Bob Teacher', 'BT', [1]),
    link('JDTECH', 'J1', 'Carol Teacher', 'CT', [2]),
    link('JDTECH', 'J2', 'Other Teacher', 'OT', [1]),
    link('MDTECH', 'M1', 'Alice Teacher', 'AT', [1]),
    link('MDTECH', 'M1', 'Bob Teacher', 'BT', [2])
  ];
  const profile = { year: 2026, notice: 'Confirmed links.', learningSites: [], departments: [
    { id: 'technology', name: 'Technology', leader: null, warnings: [], classes,
      teachers: ['AT', 'BT', 'CT', 'OT'].map(staffCode => ({ staffCode, name: staffCode })) }
  ] };
  const evidence = { year: 2026, timetableTerms: [null, 1, 2], departments: [
    { id: 'technology', classes: [
      { staffCode: 'AT', classCode: 'J1', yearLevels: [7],
        termYearLevels: [null, 1, 2].map(term => ({ term, yearLevels: [7] })) },
      { staffCode: 'BT', classCode: 'J1', yearLevels: [], termYearLevels: [] },
      { staffCode: 'CT', classCode: 'J1', yearLevels: [], termYearLevels: [] },
      { staffCode: 'OT', classCode: 'J2', yearLevels: [7], termYearLevels: [{ term: 1, yearLevels: [7] }] },
      { staffCode: 'AT', classCode: 'M1', yearLevels: [9], termYearLevels: [{ term: 1, yearLevels: [9] }] },
      { staffCode: 'BT', classCode: 'M1', yearLevels: [9], termYearLevels: [{ term: 2, yearLevels: [9] }] }
    ] }
  ] };
  vm.runInNewContext(fs.readFileSync(require.resolve('./public/library.js'), 'utf8'), {
    URL, document: { body: { dataset: { libraryApi: '/api/' } }, getElementById: id => nodes[id], createElement: tag => new Element(tag) },
    fetch: async url => ({ ok: true, json: async () => url.includes('sync/access') ? { canSync: false } :
      url.includes('year-groups?') ? evidence : profile })
  });
  await settle();
  const choose = (classCode, period) => {
    const option = nodes['outline-course'].children.find(item => item.textContent.includes(' · ' + classCode + ' · ' + period + ' · '));
    assert.ok(option, classCode + ' ' + period);
    nodes['outline-course'].value = option.value;
    nodes['outline-course'].fire('change');
    return nodes['outline-instructor'].textContent;
  };
  nodes['library-year-group'].value = '7'; nodes['library-year-group'].fire('change');
  assert.equal(choose('J1', 'Term 1'), 'Alice Teacher (AT); Bob Teacher (BT)');
  assert.equal(choose('J1', 'Term 2'), 'Alice Teacher (AT); Carol Teacher (CT)');
  assert.equal(choose('J1', 'Current timetable'), 'Alice Teacher (AT)');
  assert.equal(choose('J2', 'Term 1'), 'Other Teacher (OT)');
  nodes['library-year-group'].value = '9'; nodes['library-year-group'].fire('change');
  assert.equal(choose('M1', 'Semester 1'), 'Alice Teacher (AT) — Term 1; Bob Teacher (BT) — Term 2');
});
test('weekly periods show KAMAR days and slots by term without inventing or truncating lessons', async () => {
  const nodes = libraryNodes();
  nodes['library-year'].value = '2026';
  const link = (course, classCode, staffCode, sources, timetableSlots) => ({
    disciplineId: 'digital', discipline: 'Digital', subject: 'DTECH', course, classCode,
    teacher: staffCode === 'AT' ? 'Alice Teacher' : 'Bob Teacher', staffCode, sources, learningSiteCodes: [],
    ...(timetableSlots === undefined ? {} : { timetableSlots })
  });
  const slots = (term, ...values) => values.map(slot => ({ term, slot }));
  const classes = [
    link('JUNIOR', 'J1', 'AT', [1], slots(1, 'mon_p1_1', 'mon_p1_2', 'fri_p3')),
    link('JUNIOR', 'J1', 'BT', [1], slots(1, 'mon_p1_1', 'mon_p1_2')),
    link('MIDDLE', 'M1', 'AT', [1, 2], [...slots(1, 'tue_p2', 'wed_p3', 'fri_p5'),
      ...slots(2, 'mon_p1_2', 'thu_p4')]),
    link('SENIOR', 'S1', 'AT', [null], slots(null, 'mon_p2', 'tue_p3', 'wed_p4', 'thu_p5', 'fri_p2')),
    link('UNKNOWN', 'U1', 'AT', [null], undefined)
  ];
  let profile = { year: 2026, notice: 'Confirmed links.', learningSites: [], departments: [
    { id: 'technology', name: 'Technology', leader: null, warnings: [], classes,
      teachers: [{ staffCode: 'AT', name: 'Alice Teacher' }, { staffCode: 'BT', name: 'Bob Teacher' }] }
  ] };
  const entry = (staffCode, classCode, level, terms) => ({ staffCode, classCode, yearLevels: [level],
    termYearLevels: terms.map(term => ({ term, yearLevels: [level] })) });
  const evidence = { year: 2026, timetableTerms: [null, 1, 2], departments: [
    { id: 'technology', classes: [entry('AT', 'J1', 7, [1]),
      { staffCode: 'BT', classCode: 'J1', yearLevels: [], termYearLevels: [] },
      entry('AT', 'M1', 9, [1, 2]), entry('AT', 'S1', 11, [null]),
      { staffCode: 'AT', classCode: 'U1', yearLevels: [], termYearLevels: [] }] }
  ] };
  vm.runInNewContext(fs.readFileSync(require.resolve('./public/library.js'), 'utf8'), {
    URL, document: { body: { dataset: { libraryApi: '/api/' } }, getElementById: id => nodes[id], createElement: tag => new Element(tag) },
    fetch: async url => ({ ok: true, json: async () => url.includes('sync/access') ? { canSync: false } :
      url.includes('year-groups?') ? evidence : profile })
  });
  await settle();
  const choose = course => {
    const option = nodes['outline-course'].children.find(item => item.textContent.startsWith(course + ' ·'));
    assert.ok(option, course);
    nodes['outline-course'].value = option.value;
    nodes['outline-course'].fire('change');
    return nodes['outline-periods'];
  };
  let periods = choose('JUNIOR');
  assert.match(periods.textContent, /2 periods per week/);
  const dayPeriods = root => allTags(root, 'li').map(item => item.children[0].textContent + item.children[1].textContent);
  assert.deepEqual(dayPeriods(periods), ['MondayPeriod 1', 'FridayPeriod 3']);
  periods = choose('MIDDLE');
  assert.match(periods.textContent, /3 periods per week/);
  const terms = withClass(periods, 'course-period-term');
  assert.deepEqual(terms.map(item => item.children[0].textContent), ['Term 1', 'Term 2']);
  assert.deepEqual(dayPeriods(terms[0]), ['TuesdayPeriod 2', 'WednesdayPeriod 3', 'FridayPeriod 5']);
  assert.deepEqual(dayPeriods(terms[1]), ['MondayPeriod 1 (second slot)', 'ThursdayPeriod 4']);
  periods = choose('SENIOR');
  assert.match(periods.textContent, /4 periods per week/);
  assert.equal(allTags(periods, 'li').length, 5);
  periods = choose('UNKNOWN');
  assert.match(periods.textContent, /KAMAR period details are not available yet/);
  assert.doesNotMatch(periods.textContent, /usual allocation/i);
  profile = { ...profile, departments: [{ ...profile.departments[0],
    classes: [link('BAD', 'B1', 'AT', [1], slots(2, 'mon_p2'))] }] };
  nodes['library-filters'].fire('submit'); await settle();
  assert.match(nodes['library-status'].textContent, /incomplete or invalid/);
  assert.match(nodes['outline-periods'].textContent, /Select a course/);
});
test('rooms follow the selected terms and periods, including conflicting and missing room evidence', async () => {
  const nodes = libraryNodes();
  nodes['library-year'].value = '2026';
  const slot = (term, slot, rooms, roomUnconfirmed = false) => ({ term, slot, rooms, roomUnconfirmed });
  const link = (staffCode, sources, timetableSlots) => ({
    disciplineId: 'digital', discipline: 'Digital', subject: 'DTECH', course: 'MDTECH', classCode: 'M1',
    teacher: staffCode === 'AT' ? 'Alice Teacher' : 'Bob Teacher', staffCode, sources, learningSiteCodes: [], timetableSlots
  });
  const classes = [
    link('AT', [1, 2], [slot(1, 'mon_p1_1', ['CW']), slot(1, 'mon_p1_2', ['F']),
      slot(1, 'tue_p2', ['CW']), slot(2, 'wed_p3', [], true), slot(2, 'thu_p4', ['05'])]),
    link('BT', [1], [slot(1, 'tue_p2', ['LAB'])])
  ];
  let profile = { year: 2026, notice: 'Confirmed links.', learningSites: [], departments: [
    { id: 'technology', name: 'Technology', leader: null, warnings: [], classes,
      teachers: [{ staffCode: 'AT', name: 'Alice Teacher' }, { staffCode: 'BT', name: 'Bob Teacher' }] }
  ] };
  const evidence = { year: 2026, timetableTerms: [1, 2], departments: [
    { id: 'technology', classes: [
      { staffCode: 'AT', classCode: 'M1', yearLevels: [9],
        termYearLevels: [{ term: 1, yearLevels: [9] }, { term: 2, yearLevels: [9] }] },
      { staffCode: 'BT', classCode: 'M1', yearLevels: [], termYearLevels: [] }
    ] }
  ] };
  vm.runInNewContext(fs.readFileSync(require.resolve('./public/library.js'), 'utf8'), {
    URL, document: { body: { dataset: { libraryApi: '/api/' } }, getElementById: id => nodes[id], createElement: tag => new Element(tag) },
    fetch: async url => ({ ok: true, json: async () => url.includes('sync/access') ? { canSync: false } :
      url.includes('year-groups?') ? evidence : profile })
  });
  await settle();
  assert.equal(nodes['outline-room'].textContent, 'Term 1: CW, F, LAB; Term 2: 05 (some rooms not confirmed)');
  const cards = allTags(nodes['outline-periods'], 'li').map(item => item.textContent);
  assert.deepEqual(cards, ['MondayPeriod 1First slot: CWSecond slot: F', 'TuesdayPeriod 2Room: CW, LAB',
    'WednesdayPeriod 3Room: Not confirmed', 'ThursdayPeriod 4Room: 05']);
  profile = { ...profile, departments: [{ ...profile.departments[0],
    classes: [link('AT', [1], [{ term: 1, slot: 'mon_p2' }])] }] };
  nodes['library-filters'].fire('submit'); await settle();
  assert.equal(nodes['outline-room'].textContent, 'Details unavailable');
  assert.match(nodes['outline-periods'].textContent, /Room: Details unavailable/);
  profile = { ...profile, departments: [{ ...profile.departments[0],
    classes: [link('AT', [1], [slot(1, 'mon_p2', ['CW'], 'yes')])] }] };
  nodes['library-filters'].fire('submit'); await settle();
  assert.match(nodes['library-status'].textContent, /incomplete or invalid/);
  assert.equal(nodes['outline-room'].textContent, 'Not confirmed');
});
test('connected filters show real Learning Site units directly under courses without teaching-group branches', async () => {
  const nodes = libraryNodes();
  nodes['library-year'].value = '2026';
  const digital = { disciplineId: 'digital_technologies', discipline: 'Digital Technologies', subject: 'DTECH', course: 'MDTECH',
    classCode: '81D-MDTECH', teacher: 'Example Teacher', staffCode: 'ET', sources: [null, 4], learningSiteCodes: ['MDTECH-S1'] };
  const food = { ...digital, disciplineId: 'food', discipline: 'Food & Hospitality', subject: 'FOOD', course: 'MFOOD',
    classCode: '82D-MFOOD', learningSiteCodes: ['MFOOD-S1'] };
  let response = { year: 2026, notice: 'Current and preserved sources are labelled; they do not prove continuing enrolment.',
    learningSites: [
      { code: 'MDTECH-S1', path: '/DTECH/MDTECH-S1/', status: 'loaded', units: [
        { title: 'Listed database unit', description: 'The exact listed assessment.', url: null },
        { title: 'Listed programming unit', description: '', url: '/DTECH/programming/' }
      ] },
      { code: 'MFOOD-S1', path: '/Food/MFOOD-S1/', status: 'loaded', units: [] }
    ], departments: [
    { id: 'science', name: 'Science', leader: null, teachers: [], classes: [], warnings: ['Department not configured.'] },
    { id: 'technology', name: 'Technology', leader: { name: 'Example Leader (EL)', staffCode: 'EL', acting: true, reviewedOn: '2026-11-01' },
      teachers: [{ name: 'Example Teacher', staffCode: 'ET' }, { name: 'Second Teacher', staffCode: 'ST' },
        { name: 'Unlinked Teacher', staffCode: 'UT' }],
      classes: [digital, { ...digital, sources: [1] }, { ...digital, teacher: 'Second Teacher', staffCode: 'ST', sources: [4] }, food], warnings: [] }
  ] };
  let failed = false;
  const requests = [];
  const document = { body: { dataset: { libraryApi: '/nested/api/', libraryCore: 'https://core.example.test' } },
    getElementById: id => nodes[id], createElement: tag => new Element(tag) };
  vm.runInNewContext(fs.readFileSync(require.resolve('./public/library.js'), 'utf8'), {
    document, URL, fetch: async url => {
      requests.push(url);
      return { ok: !failed, json: async () => failed ? { error: 'Directory unavailable.' } : response };
    }
  });
  await settle();
  const profile = nodes['library-profile'];
  assert.equal(nodes['library-department'].value, 'technology');
  assert.match(profile.textContent, /Acting HoLA: Example Leader/);
  const families = withClass(profile, 'library-class-family');
  assert.deepEqual(families.map(node => node.children[0].textContent), ['Digital Technologies', 'Food & Hospitality']);
  const columns = withClass(families[0], 'library-class-column');
  assert.deepEqual(columns.map(node => node.children[0].textContent), ['SeniorDTECH', 'MiddleDTECH', 'JuniorDTECH']);
  assert.equal(columns[1].children[1].children.length, 1);
  assert.match(columns[1].textContent, /81D-MDTECHSubject: DTECH \| Course: MDTECH/);
  assert.match(columns[1].textContent, /Teachers: Example Teacher \(ET\), Second Teacher \(ST\)/);
  assert.match(columns[0].textContent, /No confirmed classes match/);
  assert.doesNotMatch(families[0].textContent, /MFOOD/);
  assert.equal(withClass(families[1], 'library-class-column').length, 1);
  families.forEach((node, index) => assert.equal(Object.hasOwn(find(node,
    index === 0 ? 'Show strands and classes' : 'Show teachers and classes').attributes, 'open'), false));
  assert.match(profile.textContent, /Unlinked Teacher \(UT\) - No confirmed class links/);
  assert.doesNotMatch(profile.textContent, /Recorded sources|Current upload|Term 4 preserved|preserved sources are labelled/);
  assert.match(profile.textContent, /Classes are confirmed Student Tracker links for 2026/);
  const root = find(profile, 'Curriculum map');
  const discipline = find(root, 'Digital Technologies');
  const subject = find(discipline, 'DTECH');
  const course = find(subject, 'MDTECH');
  for (const node of [root, discipline, subject, course]) {
    assert.ok(node); assert.equal(Object.hasOwn(node.attributes, 'open'), false);
  }
  assert.equal(course.children.filter(node => node.tagName === 'details').length, 0);
  assert.doesNotMatch(root.textContent, /MDTECH-81D|81D-MDTECH|No units linked yet/);
  const units = withClass(course, 'library-units')[0];
  assert.equal(units.children.length, 2);
  assert.match(units.textContent, /Listed database unitThe exact listed assessment.Resource link not loaded/);
  assert.equal(units.children[1].children[0].attributes.href, 'https://core.example.test/DTECH/programming/');
  assert.match(find(root, 'Food & Hospitality').textContent, /No units listed in Learning Sites/);
  nodes['library-discipline'].value = 'digital_technologies';
  nodes['library-discipline'].fire('change');
  assert.deepEqual(nodes['library-subject'].children.map(node => node.value), ['', 'DTECH']);
  assert.doesNotMatch(profile.textContent, /MFOOD/);
  assert.equal(withClass(profile, 'library-class-family').length, 1);
  assert.doesNotMatch(profile.textContent, /Unlinked Teacher/);
  nodes['library-subject'].value = 'DTECH'; nodes['library-subject'].fire('change');
  const emptySite = response.learningSites[1];
  emptySite.status = 'missing'; emptySite.path = null;
  nodes['library-discipline'].value = 'food'; nodes['library-discipline'].fire('change');
  assert.match(profile.textContent, /Learning Site page not found for MFOOD-S1/);
  assert.doesNotMatch(profile.textContent, /No units listed in Learning Sites/);
  food.learningSiteCodes = [];
  nodes['library-discipline'].fire('change');
  assert.match(profile.textContent, /No matching Learning Site course found/);
  nodes['library-department'].value = 'science'; nodes['library-department'].fire('change');
  assert.equal(nodes['library-subject'].value, '');
  assert.match(profile.textContent, /HoLA: Not confirmed/);
  assert.match(profile.textContent, /Class information unavailable/);
  assert.doesNotMatch(profile.textContent, /No units linked yet|MDTECH/);
  nodes['library-year'].value = '2025';
  response = { ...response, year: 2025, departments: [response.departments[0]] };
  nodes['library-year'].fire('change'); await settle();
  assert.ok(requests.some(url => url.endsWith('learning-areas?year=2025')));
  failed = true; nodes['library-filters'].fire('submit'); await settle();
  assert.equal(profile.textContent, '');
  assert.equal(nodes['library-status'].attributes.role, 'alert');
  assert.match(nodes['library-status'].textContent, /Directory unavailable/);
  failed = false;
  response.learningSites[0].units[0].url = 'javascript:alert(1)';
  nodes['library-filters'].fire('submit'); await settle();
  assert.match(nodes['library-status'].textContent, /incomplete or invalid/);
  assert.equal(profile.textContent, '');
  failed = false; response = { year: 2025, departments: [] };
  nodes['library-filters'].fire('submit'); await settle();
  assert.match(nodes['library-status'].textContent, /incomplete or invalid/);
});

test('digital and wood strand columns preserve senior, middle and junior classes without guessing from alias prefixes', async () => {
  const nodes = libraryNodes();
  nodes['library-year'].value = '2026';
  const cases = [
    ['digital_technologies', 'Digital Technologies', [
      ['SeniorDTECH', ['11DTECH', '12DTECH', '13DTECH', '11COMP', '12COMP', '13COMP', 'DTONLINE']],
      ['MiddleDTECH', ['MDTECH', 'MDTECH-S1', 'MPROG']],
      ['JuniorDTECH', ['JDTECH', 'MMDTECH', 'PIDTECH', 'SDTECH', 'SRDTECH', 'VEDTECH']]
    ]],
    ['wood_furniture', 'Wood & Furniture', [
      ['SeniorFURN', ['11FURN', '12FURN', '13FURN']],
      ['MiddleWOOD', ['MWOOD', 'MWOOD-S2']],
      ['JuniorWOOD', ['JWOOD', 'MMWOOD', 'PIWOOD', 'SRWOOD', 'VEWOOD']]
    ]]
  ];
  const classes = cases.flatMap(([disciplineId, discipline, strands]) => strands.flatMap(([, courses]) =>
    courses.map(course => ({ disciplineId, discipline, course, classCode: '1-' + course,
      subject: disciplineId === 'wood_furniture' ? 'WOOD' : course.includes('COMP') ? 'COMP' :
        course === 'DTONLINE' ? 'DTONLINE' : 'DTECH',
      teacher: 'Example Teacher', staffCode: 'ET', sources: [null], learningSiteCodes: [] }))));
  const response = { year: 2026, notice: 'Confirmed linked classes.', learningSites: [], departments: [
    { id: 'technology', name: 'Technology', leader: null, teachers: [{ name: 'Example Teacher', staffCode: 'ET' }], classes, warnings: [] }
  ] };
  vm.runInNewContext(fs.readFileSync(require.resolve('./public/library.js'), 'utf8'), {
    URL, document: { body: { dataset: { libraryApi: '/api/' } }, getElementById: id => nodes[id], createElement: tag => new Element(tag) },
    fetch: async () => ({ ok: true, json: async () => response })
  });
  await settle();
  const families = withClass(nodes['library-profile'], 'library-class-family');
  for (const [, title, strands] of cases) {
    const family = families.find(node => node.children[0].textContent === title);
    const columns = withClass(family, 'library-class-column');
    assert.deepEqual(columns.map(node => node.children[0].textContent), strands.map(([name]) => name));
    strands.forEach(([, courses], index) => {
      assert.deepEqual(columns[index].children[1].children.map(item => item.children[0].textContent).sort(),
        courses.map(course => '1-' + course).sort());
      assert.match(columns[index].textContent, /Teachers: Example Teacher \(ET\)/);
    });
  }
  nodes['library-subject'].value = 'COMP'; nodes['library-subject'].fire('change');
  const filtered = withClass(nodes['library-profile'], 'library-class-column');
  assert.equal(filtered.length, 3);
  assert.equal(filtered[0].children[1].children.length, 3);
  assert.match(filtered[1].textContent, /No confirmed classes match/);
  assert.match(filtered[2].textContent, /No confirmed classes match/);
  assert.doesNotMatch(filtered.map(node => node.textContent).join(''), /1-MDTECH|1-JDTECH|1-11FURN/);
});

test('Learning Sites Sync cards show mapped Junior and Senior courses and My Standards choices', async () => {
  const nodes = libraryNodes();
  nodes['library-year'].value = '2026';
  const course = (code, subject) => ({
    disciplineId: 'digital_technologies', discipline: 'Digital Technologies', subject, course: code,
    classCode: '1-' + code, teacher: 'Example Teacher', staffCode: 'ET', learningSiteCodes: [code], sources: [null]
  });
  const profile = {
    year: 2026, notice: 'Current profile.', learningSites: [
      { code: 'JDTECH', path: '/DTECH/Junior/', status: 'loaded', units: [] },
      { code: '11DTECH', path: '/DTECH/11DTECH/', status: 'loaded', units: [] }
    ],
    departments: [{ id: 'technology', name: 'Technology', leader: null,
      teachers: [{ name: 'Example Teacher', staffCode: 'ET' }],
      classes: [course('JDTECH', 'DTECH'), course('11DTECH', 'DTECH')], warnings: [] }]
  };
  const document = { body: { dataset: { libraryApi: '/api/' } }, getElementById: id => nodes[id], createElement: tag => new Element(tag) };
  const requests = [];
  let savedJunior = [];
  vm.runInNewContext(fs.readFileSync(require.resolve('./public/library.js'), 'utf8'), {
    URL, URLSearchParams, document,
    fetch: async (url, options = {}) => {
      requests.push([url, options]);
      if (url.includes('learning-areas?')) return { ok: true, json: async () => profile };
      if (url.includes('year-groups?')) return { ok: true, json: async () => ({ year: 2026, timetableTerm: null, timetableTerms: [null], departments: [] }) };
      if (url.endsWith('sync/access')) return { ok: true, json: async () => ({ canSync: true }) };
      if (url.includes('sync/standards?')) return { ok: true, json: async () => ({
        standards: [{ number: '91906', title: 'Programming' }]
      }) };
      if (url.includes('sync/source?')) return { ok: true, json: async () => ({ items: savedJunior, updatedAt: null }) };
      if (url.endsWith('sync/source') && options.method === 'PUT') {
        savedJunior = JSON.parse(options.body).items;
        return { ok: true, json: async () => ({ items: savedJunior }) };
      }
      if (url.endsWith('sync/preview')) return { ok: true, json: async () => ({ courses: [{
        courseCode: 'JDTECH', current: [], incoming: savedJunior, added: savedJunior, unchanged: 0
      }] }) };
      if (url.endsWith('sync/apply')) return { ok: true, json: async () => ({ courses: [{
        courseCode: 'JDTECH', added: savedJunior
      }] }) };
      throw new Error('Unexpected request: ' + url);
    }
  });
  for (let index = 0; index < 5; index += 1) await settle();
  assert.equal(nodes['library-sync'].hidden, false);
  assert.match(nodes['library-sync-cards'].textContent, /Junior unit names/);
  assert.match(nodes['library-sync-cards'].textContent, /Senior standards/);
  assert.match(nodes['library-sync-cards'].textContent, /JDTECH/);
  assert.match(nodes['library-sync-cards'].textContent, /11DTECH/);
  assert.match(nodes['library-sync-cards'].textContent, /91906 - Programming/);
  const juniorCard = nodes['library-sync-cards'].children.find(card => card.textContent.includes('Junior unit names'));
  const unitInput = findTag(juniorCard, 'textarea');
  unitInput.value = 'Digital skills\nDesign project';
  await unitInput.fire('input');
  const buttons = allTags(juniorCard, 'button');
  const save = buttons.find(button => button.textContent === 'Save Library source');
  const preview = buttons.find(button => button.textContent === 'Preview changes');
  const sync = buttons.find(button => button.textContent === 'Sync to Learning Sites');
  assert.equal(save.disabled, false);
  await save.fire('click'); await settle();
  assert.deepEqual(savedJunior, ['Digital skills', 'Design project']);
  await preview.fire('click'); await settle();
  const review = findTag(juniorCard, 'input');
  assert.equal(review.checked, false);
  review.checked = true; await review.fire('change');
  assert.equal(sync.disabled, false);
  await sync.fire('click'); await settle();
  assert.match(juniorCard.textContent, /Synced 2 entries/);
  assert.ok(requests.some(([url, options]) => url.endsWith('sync/apply') && JSON.parse(options.body).confirm === true));
});
