'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseSources, parseUnitCatalogue, attachUnitCatalogue, parseResourceRegister, attachDriveResources } = require('./unitDetails');
const { createAutomaticSpreadsheet, parseActivityIndex, topicSpreadsheetLinks, topicGuideIndex, subtopicGuideIndex, linkedUnitPlanIndex, topicGuideSections, seal, unseal } = require('./automaticSpreadsheet');
const { ID: THEME_ID, parseThemeGuides, parseThemeWorksheet, parseBoardGameGuide } = require('./themeGuides');

function fixture() {
  return {
    index: [
      ['Topic ID', 'Years', 'Topics', 'Role in 2027', 'Pathway', 'Topic plan status', 'Resource evidence', 'HUB status (audit snapshot)', 'Topic gap rows', 'Next action', 'Sub-topic'],
      ['J01', '7–8', 'Binary & Data', 'Core', 'Digital Systems', 'Draft', 'Slides', 'Working draft', '2', 'Review'],
      ['M01', '9–10', 'Other unit', 'Core', 'Digital Systems', '', '', '', 'Not audited', '']
    ],
    gaps: [
      ['Year', 'Pathway', 'Topic', 'Type', 'Curriculum statement / note', 'Page', 'Curriculum PDF', 'Existing resource names (prior audit)', 'Direct file URL', 'Evidence status', 'Development action', 'Prior audit source', 'Trello'],
      ['8', 'Digital Systems', 'Binary & Data', 'Practices', 'Use data', '24', 'PDF', 'Binary slides', '', 'Partial', 'Create exercise', '', '']
    ],
    hub: [
      ['Course', 'Type', 'Title', 'Topic / kit ID', 'Sequence', 'Page status', 'Direct link', 'Topic plan link', 'Development / adaptation'],
      ['Junior', 'unit', 'Binary & Data', 'binary-and-data', '', 'Linked', 'https://example.test/binary.html'],
      ['Junior', 'lesson', 'Binary Piano', 'binary-and-data', '1', 'Linked', 'https://example.test/lesson-binary-piano.html'],
      ['Junior', 'Lesson activity', 'Build piano', 'lesson-binary-piano', '1', 'Linked', 'https://example.test/activity.html'],
      ['Junior', 'lesson', 'Unrelated', 'other-id', '1', 'Linked', 'https://example.test/other.html']
    ],
    kits: [['Course', 'Type', 'Title', 'Topic / kit ID', 'Sequence', 'Page status', 'Direct link', 'Topic plan link']],
    drive: [
      ['Topic', 'Resource', 'Direct source', 'Observed teaching content (text review)', 'Development / verification action', 'Evidence level'],
      ['Binary & Data', 'Binary slides', 'https://example.test/slides', 'An example', 'Check', 'Partial'],
      ['Other', 'Unrelated', '', '', '', '']
    ],
    audit: [
      ['Area', 'Evidence', 'Operational URL', 'Limitations'],
      ['J01 Binary & Data', 'Observed unit', 'https://example.test/unit', 'Partial audit'],
      ['Binary Lesson 1: Binary Piano', 'Observed lesson', 'https://example.test/piano', 'Not tested']
    ]
  };
}
const overview = [['Content / type', 'Year 7'], ['Knowledge', 'Source content']];
const activityIndex = () => [
  ['Activity Index'],
  ['Activity ID', 'Activity name', 'Year levels', 'Unit Topics', 'Activity type',
    'Delivery method', 'Priority', 'Status', 'Theme / context'],
  ['LA001', 'Investigate games', 'Years 9–10', 'Digital Media', 'Practical', 'Guided', 'Essential', 'Draft intent', 'Board Game'],
  ['LA002', 'Imagine a game', 'Years 9–10', 'Algorithms', 'Explicit', 'Collaborative', 'Essential', 'Intent developed', '']
];

test('Activity Index preserves its records and rejects malformed or duplicate rows', () => {
  const rows = activityIndex();
  const activities = parseActivityIndex(rows);
  assert.equal(activities.length, 2);
  assert.equal(activities[0].name, 'Investigate games');
  assert.equal(activities[0].context, 'Board Game');
  assert.equal(activities[1].status, 'Intent developed');
  assert.throws(() => parseActivityIndex([['Wrong headings']]), /headings/);
  assert.throws(() => parseActivityIndex([...rows, ['la001', 'Duplicate']]), /duplicate/);
  assert.throws(() => parseActivityIndex([...rows, ['', 'Missing ID']]), /invalid/);
});
const cell = (formattedValue, hyperlink) => ({ formattedValue, ...(hyperlink ? { hyperlink } : {}) });
const grid = rows => ({ sheets: [{ properties: { title: 'Unit Index' },
  data: [{ rowData: rows.map(values => ({ values })) }] }] });
const catalogue = () => grid([
  ['Pathway', 'Topic', 'Unit Plan', 'Lessons', 'Activities', 'HUB2 link evidence'].map(value => cell(value)),
  [cell('Digital Systems'), cell('Binary & Data'), cell('Binary & Data', 'https://hub.example.test/unit'),
    cell('1. Binary Piano', 'https://hub.example.test/lesson'), cell('Number-system activity'), cell('Direct activity URL pending.')],
  [cell('Digital Systems'), cell('Binary & Data'), cell('Binary & Data', 'https://hub.example.test/unit'),
    cell('1. Binary Piano', 'https://hub.example.test/lesson'), cell('Build piano'), cell('Direct activity URL pending.')]
]);
const themeGrid = () => ({ sheets: [{ properties: { title: 'Theme Guide Index' }, data: [{ rowData: [
  { values: ['', 'Document ID', 'Document type', 'Title', 'Year group', 'Worksheet / source', 'Status'].map(value => cell(value)) },
  { values: [cell(''), cell('TH-BOARD'), cell('Theme Guide'), cell('Board Game'), cell('9–10'),
    cell('TH - Board Game', `https://docs.google.com/spreadsheets/d/${THEME_ID}/edit#gid=1`), cell('Draft')] },
  { values: [cell(''), cell('TH-SPACE'), cell('Theme Guide'), cell('Space'), cell('7–8'),
    cell('Open', 'https://docs.google.com/document/d/space/edit'), cell('Existing reference')] }
] }] }] });
const themeWorksheet = () => [
  ['Title'], ['Section / field', 'Content', 'Planning / completion notes'],
  ['Document ID', 'TH-BOARD', 'Draft'], ['Teaching purpose', 'Learn through games', 'Differentiated'],
  ['Quick-reference curriculum checklist'], ['Key: planned and partial coverage'], ['Area', 'Year 9', 'Year 10'],
  ['Programming', 'Sequence', 'Functions'], ['Year 9–10 Digital Technologies curriculum coverage'],
  ['Covered', 'Year', 'Curriculum area', 'Type', 'Curriculum requirement', 'Covered by Theme Guide stage / lesson'],
  ['TRUE', '9', 'Programming', 'Practice', 'Create programs', 'Stage 1'],
  ['Scope and resource gaps', 'Planned coverage', 'Not evidence of delivery'],
  ['Stage / puzzle piece', 'Year 9 — Semester One', 'Year 10 — Semester Two', 'Development / resource notes'],
  ['1. Problem definition', 'Identify purpose', 'Justify purpose', 'Use a record'], [],
  ['2. Digital media', 'Explore', 'Compare', 'Use examples']
];
const boardGuideWorksheet = () => [
  ['DTECH – Theme Guide'], ['WHS Board Game', 'Years 9–10', 'Year 9 • Semester One 2027'],
  ['A shared theme'], ['Subject Board INFO'], ['Digital Technology', 'Planning sheet', 'TH-DTECH-WHS-BOARD-GAME', 'Draft'],
  ['AIM(S) OF Theme'], ['Computer Science', 'Trace rules'],
  ['Context and Rationale'], ['Scope', 'Use sample data'],
  ['Unit Weave'], ['Binary & Data', 'Python'], ['Computer Science', 'Programming'], ['Focus: data', 'Focus: code'],
  ['Theme Phases'], ['First term', '', 'Second term'], ['Phase 1', 'Phase 2'], ['Aim: design', 'Aim: build'],
  ['Context for Learning'], ['Local Curriculum', 'School context']
];

test('Board Game guide reads the separate teaching worksheet and checks its identity', () => {
  const result = parseBoardGameGuide(boardGuideWorksheet(), 'TH-DTECH-WHS-BOARD-GAME');
  assert.equal(result.introduction, 'A shared theme');
  assert.deepEqual(result.sections.find(section => section.title === 'Unit Weave').rows[2], ['Focus: data', 'Focus: code']);
  assert.throws(() => parseBoardGameGuide(boardGuideWorksheet(), 'TH-OTHER'), /document ID/);
  const invalid = boardGuideWorksheet();
  invalid[9][0] = 'Changed section';
  assert.throws(() => parseBoardGameGuide(invalid, 'TH-DTECH-WHS-BOARD-GAME'), /headings/);
});

test('Theme Guide worksheets retain overview, curriculum and differentiated teaching stages', () => {
  const result = parseThemeWorksheet(themeWorksheet(), 'TH-BOARD');
  assert.equal(result.overview[1].notes, 'Differentiated');
  assert.equal(result.checklist.legend, 'Key: planned and partial coverage');
  assert.deepEqual(result.checklist.rows[0], ['Programming', 'Sequence', 'Functions']);
  assert.deepEqual(result.coverage.rows[0], ['TRUE', '9', 'Programming', 'Practice', 'Create programs', 'Stage 1']);
  assert.equal(result.scope.notes, 'Not evidence of delivery');
  assert.deepEqual(result.stages.rows[0], ['1. Problem definition', 'Identify purpose', 'Justify purpose', 'Use a record']);
  assert.equal(result.stages.rows[1][0], '2. Digital media');
  assert.throws(() => parseThemeWorksheet(themeWorksheet(), 'TH-OTHER'), /document ID/);
  const bad = themeWorksheet(); bad[6][1] = '';
  assert.throws(() => parseThemeWorksheet(bad, 'TH-BOARD'), /headings/);
});

test('Theme Guide plan distinguishes teaching stages from later checklists and lesson tables', () => {
  const rows = themeWorksheet();
  const stageIndex = rows.findIndex(row => row[0] === 'Stage / puzzle piece');
  const stages = rows.splice(stageIndex);
  stages.splice(1, 0, ['Computer Science — Algorithms']);
  stages.push(['Digital Media'], ['3. Build', 'Design', 'Develop', 'Resources']);
  rows.splice(rows.findIndex(row => row[0] === 'Year 9–10 Digital Technologies curriculum coverage'), 0, ...stages);
  rows.push(['Phase 1 — Lesson Intents'], ['Session', 'Learning intent'], ['Monday', 'Explore']);
  rows.push(['Stage / puzzle piece', 'Phase(s)', 'Year 9 — coverage focus', 'Year 10 — coverage focus']);
  rows.push(['1. Checklist', 'Phase 1', 'Explore', 'Evaluate']);
  const result = parseThemeWorksheet(rows, 'TH-BOARD');
  assert.deepEqual(result.stages.rows.map(row => row[0]), ['1. Problem definition', '2. Digital media', '3. Build']);
  assert.equal(result.coverage.rows.length, 1);
  assert.equal(result.coverage.rows[0][0], 'TRUE');
  rows.push(['Stage / puzzle piece', 'Year 9 — Semester One', 'Year 10 — Semester Two', 'Notes']);
  assert.throws(() => parseThemeWorksheet(rows, 'TH-BOARD'), /headings/);
});

test('Theme Guides use explicit Unit Plan IDs and preserve unresolved relationships', () => {
  const relationships = [['Parent ID', 'Child ID'], ['UP-PYTHON', 'TH-BOARD', '1', 'Programming'],
    ['UP-MISSING', 'TH-BOARD', '2', 'Not mapped']];
  const plans = [{ id: 'UP-PYTHON', topic: 'Programming', title: 'Python', years: '9–10', sections: [] }];
  const guides = parseThemeGuides(themeGrid(), relationships, plans);
  assert.equal(guides[0].plans[0].available, true);
  assert.equal(guides[0].plans[0].topic, 'Programming');
  assert.equal(guides[0].plans[0].years, '9–10');
  assert.match(guides[0].plans[1].issue, /could not be matched/);
  assert.deepEqual(guides[1].plans, []);
  assert.equal(guides[1].url, 'https://docs.google.com/document/d/space/edit');
  const ambiguous = parseThemeGuides(themeGrid(), relationships, [...plans, ...plans]);
  assert.equal(ambiguous[0].plans[0].available, false);
  assert.match(ambiguous[0].plans[0].issue, /Ambiguous/);
  assert.throws(() => parseThemeGuides(themeGrid(), [...relationships, relationships[1]], plans), /duplicated/);
  assert.throws(() => parseThemeGuides(themeGrid(), [['wrong', 'headings']], plans), /headings/);
  const unsafe = themeGrid();
  unsafe.sheets[0].data[0].rowData[1].values[5].hyperlink = 'javascript:alert(1)';
  assert.throws(() => parseThemeGuides(unsafe, relationships, plans), /unsafe/);
  const internal = themeGrid();
  internal.sheets[0].data[0].rowData[1].values[5].hyperlink = '#gid=1';
  const worksheets = [{ properties: { title: 'TH - Board Game', sheetId: 1 } }];
  assert.equal(parseThemeGuides(internal, relationships, plans, worksheets)[0].url,
    `https://docs.google.com/spreadsheets/d/${THEME_ID}/edit#gid=1`);
  assert.throws(() => parseThemeGuides(internal, relationships, plans,
    [{ properties: { title: 'TH - Board Game' } }]), /worksheet ID/);
});

test('unit index reads cell hyperlinks and associates rows only with matching topic and pathway', () => {
  const rows = parseUnitCatalogue(catalogue());
  assert.equal(rows.length, 2);
  assert.equal(rows[0].unit.url, 'https://hub.example.test/unit');
  assert.equal(rows[0].lesson.url, 'https://hub.example.test/lesson');
  assert.equal(rows[0].activity.url, '');
  const items = attachUnitCatalogue([
    { unit: 'Binary & Data', pathway: 'Digital Systems; DMI' },
    { unit: 'Binary & Data', pathway: 'Digital Media' },
    { unit: 'Other', pathway: 'Digital Systems' }
  ], rows);
  assert.equal(items[0].unitPlans.length, 2);
  assert.equal(items[1].unitPlans.length, 0);
  assert.equal(items[2].unitPlans.length, 0);
  const moved = { id: 'J02', unit: 'Programming', subtopic: 'Binary & Data', pathway: 'Programming & Algorithms' };
  assert.equal(attachUnitCatalogue([moved], rows)[0].unitPlans.length, 2);
  const ambiguous = attachUnitCatalogue([moved, { ...moved, id: 'J03', unit: 'Other' }], rows);
  assert.equal(ambiguous[0].unitPlans.length, 0);
  assert.equal(ambiguous[1].unitPlans.length, 0);
  const invalid = catalogue();
  invalid.sheets[0].data[0].rowData[1].values[3].hyperlink = 'javascript:alert(1)';
  assert.throws(() => parseUnitCatalogue(invalid), /unsafe link/);
  invalid.sheets[0].data[0].rowData[0].values[0].formattedValue = 'Changed';
  assert.throws(() => parseUnitCatalogue(invalid), /headers/);
});

test('unit details use explicit gap rows and unambiguous source relationships', () => {
  const data = fixture();
  const details = parseSources(data);
  const binary = details[0];
  assert.equal(binary.gaps[0].action, 'Create exercise');
  assert.deepEqual(binary.hub.map(row => row.title), ['Binary & Data', 'Binary Piano', 'Build piano']);
  assert.equal(binary.drive[0].title, 'Binary slides');
  assert.equal(binary.audit[0].limitations, 'Partial audit');
  assert.equal(details[1].summary.gapReference, 'Not audited');
  assert.equal(details[1].gaps.length, 0);
  data.gaps[1][9] = 'Completed';
  data.gaps[1][10] = 'Done';
  assert.equal(parseSources(data)[0].gaps[0].status, 'Completed');
  data.index[1][8] = '12';
  assert.throws(() => parseSources(data), /invalid gap row/);
});

test('automatic source details preserve sub-topics by topic ID and validate the header', () => {
  const data = fixture();
  data.index[1][10] = 'Python';
  data.index[2][2] = 'Binary & Data';
  data.index[2][10] = 'JavaScript';
  const details = parseSources(data);
  assert.deepEqual(details.map(item => [item.id, item.subtopic]), [['J01', 'Python'], ['M01', 'JavaScript']]);
  data.index[1][10] = 'Revised';
  assert.equal(parseSources(data)[0].subtopic, 'Revised');
  for (const row of data.index) row.splice(3, 0, row.splice(10, 1)[0]);
  data.index[0].push('Resource evidence');
  data.index[1].push('Drive audit');
  assert.equal(parseSources(data)[0].subtopic, 'Revised');
  assert.equal(parseSources(data)[0].pathway, 'Digital Systems');
  assert.equal(parseSources(data)[0].summary.resources, 'Slides');
  data.index[0][3] = 'Changed';
  assert.throws(() => parseSources(data), /Sub-topic header/);
  data.index[0].push('Sub-topic', 'Sub-topic');
  assert.throws(() => parseSources(data), /Sub-topic header/);
});

test('matches explicitly identified operational lessons and related unit evidence without guessing', () => {
  const data = fixture();
  data.index[1][0] = 'J02';
  data.audit.push(['M01 Other unit', 'Project Management unit page linked', 'https://live.test/learning-pathways/project-management.html', 'Related only']);
  data.hub.push(['Middle', 'Unit', 'Project Management', 'project-management', '', 'Ready', 'https://old.test/dtech-hub/learning-pathways/project-management.html']);
  data.hub.push(['Middle', 'Lesson', 'Trello', 'project-management', '1', 'Ready', '']);
  const details = parseSources(data);
  assert.ok(details[0].audit.some(row => row.title === 'Binary Lesson 1: Binary Piano'));
  assert.deepEqual(details[1].hub.map(row => row.title), ['Project Management', 'Trello']);
  data.audit[data.audit.length - 1][1] = 'Only a general pathway was seen';
  assert.deepEqual(parseSources(data)[1].hub, []);
});

test('renamed topic retains uniquely identified sub-topic audit evidence', () => {
  const data = fixture();
  data.index[1][0] = 'J02';
  data.index[1][2] = 'Programming';
  data.index[1][10] = 'Binary & Data';
  const details = parseSources(data);
  assert.deepEqual(details[0].hub.map(row => row.title), ['Binary & Data', 'Binary Piano', 'Build piano']);
  assert.ok(details[0].audit.some(row => row.title === 'Binary Lesson 1: Binary Piano'));
  data.index[1][2] = 'Another topic';
  data.index[2][10] = 'Binary & Data';
  assert.deepEqual(parseSources(data)[0].hub, []);
});

test('resources respect topic and sub-topic scopes, preserve evidence and leave unknown topics unassigned', () => {
  const data = fixture();
  const headings = ['Topic', 'Resource', 'Type', 'Direct Google Drive link', 'Audit action', 'Evidence status', 'Sub-topic'];
  const register = { sheets: [{ properties: { title: 'Drive Resource Register' }, data: [{ rowData: [
    { values: headings.map(value => cell(value)) },
    { values: [cell('Programming'), cell('Python slides'), cell('presentation'),
      cell('Open resource', 'https://example.test/python'), cell('Check functions'), cell('Reviewed'), cell('Python')] },
    { values: [cell('Programming'), cell('Another resource'), cell('file'),
      cell('Open resource', 'https://example.test/python'), cell(''), cell(''), cell('Python')] },
    { values: [cell('Programming'), cell('Unsafe resource'), cell('file'), cell('http://example.test/file')] },
    { values: [cell('Unknown'), cell('Other resource'), cell('file'), cell('Open resource', 'https://example.test/other')] }
  ] }] }] };
  const audit = [data.drive[0].concat('Sub-topic'),
    ['Programming', 'Python slides', 'https://example.test/python', 'Python code', 'Verify', 'Text inspected', 'Python'],
    ['Programming', 'Shared programming', 'https://example.test/shared', '', '', '', ''],
    ['Binary & Data', 'Binary slides', 'https://example.test/binary', '', '', '', ''],
    ['Programming', 'Mislabelled', 'https://example.test/mislabelled', '', '', '', 'Missing']];
  const details = [
    { id: 'M02', unit: 'Programming', subtopic: 'Python', gaps: [] },
    { id: 'M12', unit: 'Programming', subtopic: 'JavaScript', gaps: [] },
    { id: 'M13', unit: 'Programming', subtopic: 'Python', gaps: [] },
    { id: 'J02', unit: 'Programming', subtopic: 'Binary & Data', gaps: [] }
  ];
  const entries = attachDriveResources(details, audit, parseResourceRegister(register));
  assert.equal(entries[0].subtopicResources.length, 2);
  assert.equal(entries[0].subtopicResources[0].url, 'https://example.test/python');
  assert.equal(entries[0].subtopicResources[0].description, 'Python code');
  assert.equal(entries[0].subtopicResources[0].registerAction, 'Check functions');
  assert.equal(entries[2].subtopicResources.length, 2);
  assert.equal(entries[1].subtopicResources.length, 0);
  assert.equal(entries[0].topicResources[0].title, 'Shared programming');
  assert.equal(entries[0].topicResources[1].url, 'http://example.test/file');
  assert.equal(entries[3].subtopicResources[0].title, 'Binary slides');
  assert.deepEqual(entries[0].unassignedResources.map(row => row.title), ['Mislabelled', 'Other resource']);
});

test('resource aliases require a unique scope and missing links remain visible', () => {
  const headers = fixture().drive[0].concat('Sub-topic');
  const entries = attachDriveResources([
    { unit: 'First', subtopic: '', gaps: [{ unit: 'Old name' }] },
    { unit: 'Second', subtopic: '', gaps: [{ unit: 'Old name' }] },
    { unit: 'Third', subtopic: '', gaps: [{ unit: 'Unique old name' }] }
  ], [headers,
    ['Old name', 'Ambiguous', 'https://example.test/ambiguous'],
    ['Unique old name', 'Renamed', 'https://example.test/renamed'],
    ['Third', 'No link', '']], []);
  assert.deepEqual(entries[0].unassignedResources.map(row => row.title), ['Ambiguous']);
  assert.deepEqual(entries[2].topicResources.map(row => row.title), ['Renamed', 'No link']);
});

test('topic spreadsheet links and guides require unambiguous matching data', () => {
  const topicGrid = { sheets: [{ properties: { title: 'Topic Index' }, data: [{ rowData: [
    { values: ['Topic ID', 'Topics', 'Topic Spreadsheet'].map(value => cell(value)) },
    { values: [cell('J01'), cell('Binary & Data'), cell('Plan', 'https://docs.google.com/spreadsheets/d/topic123456/edit')] }
  ] }] }] };
  const links = topicSpreadsheetLinks(topicGrid, [{ id: 'J01', unit: 'Binary & Data' }]);
  assert.equal(links.get('Binary & Data'), 'topic123456');
  topicGrid.sheets[0].data[0].rowData[1].values[2].hyperlink = 'https://example.test/spreadsheets/d/topic123456/edit';
  assert.throws(() => topicSpreadsheetLinks(topicGrid, [{ id: 'J01', unit: 'Binary & Data' }]), /invalid spreadsheet link/);
  const index = [
    ['', 'Topic', '', 'Binary & Data'],
    ['', 'Document ID', 'Document type', 'Title', 'Year group', 'Worksheet name', 'Status'],
    ['', 'TG-BINARY', 'Topic Overview', 'Binary & Data', 'All', 'TO - Binary', 'Draft'],
    ['', 'SO-PYTHON', 'Sub-topic Overview', 'Python', 'All', 'SO - Python', 'Draft'],
    ['', 'UP-PYTHON', 'Unit Plan', 'Python', '9–10', 'UP - Python', 'Draft'],
    ['', 'UP-OTHER', 'Unit Plan', 'Other', '9–10', 'UP - Other', 'Draft']
  ];
  const guide = topicGuideIndex(index, 'Binary & Data');
  assert.equal(guide.sheet, 'TO - Binary');
  const relationships = [['Parent document ID', 'Child document ID'], ['TG-BINARY', 'SO-PYTHON'],
    ['SO-PYTHON', 'UP-PYTHON'], ['TG-BINARY', 'UP-OTHER']];
  assert.equal(subtopicGuideIndex(guide, relationships, 'Python').sheet, 'SO - Python');
  const subtopic = subtopicGuideIndex(guide, relationships, 'Python');
  const modernRelationships = [['Parent ID', 'Child ID'], ...relationships.slice(1)];
  assert.equal(subtopicGuideIndex(guide, modernRelationships, 'Python').sheet, 'SO - Python');
  assert.throws(() => subtopicGuideIndex(guide, [...relationships, modernRelationships[0]], 'Python'), /ambiguous/);
  const planned = { ...guide, subtopics: [...guide.subtopics,
    { id: 'SO-SCRATCH', title: 'Scratch', sheet: '', status: 'Planned' }] };
  assert.equal(subtopicGuideIndex(planned, [...modernRelationships, ['TG-BINARY', 'SO-SCRATCH']], 'Scratch').status, 'Planned');
  assert.throws(() => subtopicGuideIndex({ ...planned, subtopics: [ { ...planned.subtopics[1], status: 'Draft' } ] },
    [...modernRelationships, ['TG-BINARY', 'SO-SCRATCH']], 'Scratch'), /no worksheet/);
  assert.equal(linkedUnitPlanIndex(guide, relationships, subtopic, 'Years 9-10').sheet, 'UP - Python');
  assert.equal(linkedUnitPlanIndex(guide, relationships, guide, '9–10').sheet, 'UP - Other');
  assert.equal(linkedUnitPlanIndex(guide, relationships, guide, '7–8'), null);
  assert.equal(linkedUnitPlanIndex(guide, relationships, subtopic, '11–13'), null);
  assert.equal(linkedUnitPlanIndex(guide, relationships.slice(0, 2), subtopic, '9–10'), null);
  assert.throws(() => linkedUnitPlanIndex(guide, [...relationships, relationships[2]], subtopic, '9–10'), /ambiguous/);
  assert.throws(() => linkedUnitPlanIndex(guide, [['Invalid', 'headings']], guide, '9–10'), /headings/);
  assert.throws(() => linkedUnitPlanIndex(guide, relationships, guide, 'Unknown'), /year group/);
  assert.equal(subtopicGuideIndex(guide, relationships, 'Scratch'), null);
  assert.throws(() => subtopicGuideIndex(guide, relationships.slice(0, 1), 'Python'), /not linked/);
  assert.throws(() => subtopicGuideIndex({ ...guide, subtopics: [...guide.subtopics, guide.subtopics[0]] },
    relationships, 'Python'), /ambiguous/);
  const old = index.map(row => [...row]);
  old[2][2] = 'Topic Guide';
  assert.equal(topicGuideIndex(old, 'Binary & Data').id, 'TG-BINARY');
  assert.throws(() => topicGuideIndex(index, 'Scratch'), /does not match/);
  index.push([...index[2]]);
  assert.throws(() => topicGuideIndex(index, 'Binary & Data'), /one matching/);
  assert.deepEqual(topicGuideSections([['Section / field', 'Content'], ['Overview', 'First line\nSecond line'], ['Empty', '']]),
    [{ title: 'Overview', content: 'First line\nSecond line' }]);
  assert.deepEqual(topicGuideSections([['Section / field', 'Content', 'Completion guidance'], ['Practice', 'Content', 'Evidence']], true),
    [{ title: 'Practice', content: 'Content', guidance: 'Evidence' }]);
  assert.throws(() => topicGuideSections([['Section / field', 'Content'], ['', 'Unlabelled']]), /no section heading/);
});

test('automatic sync refreshes the authorised account and atomically submits all sheets', async () => {
  const source = fixture();
  source.index[1][10] = 'Python';
  for (const row of source.index) row.splice(3, 0, row.splice(10, 1)[0]);
  source.index[0].push('Topic Spreadsheet');
  source.index[1].push('DTECH - Binary');
  const parent = [...source.index[1]];
  parent[0] = 'M13';
  parent[1] = '9–10';
  parent[3] = '';
  parent[parent.length - 1] = '';
  source.index.push(parent);
  source.index.push(['M14', '7–8', ...parent.slice(2)]);
  let connection = { owner_id: 'owner', connection_id: 'connection', encrypted_token: seal('refresh-secret', 'session-secret') };
  let applied, lastError, themeSaved, themeError, activitiesSaved, activityError,
    failed = false, guideDenied = false, relationshipsDenied = false, activityDenied = false,
    themeDenied = false, ambiguousPlan = false, overviewDenied = false, missingThemeWorksheet = false, boardGameGuide = false;
  const client = {
    async query(sql) {
      if (sql.startsWith('SELECT pg_try')) return { rows: [{ locked: true }] };
      if (sql.startsWith('SELECT owner_id')) return { rows: connection ? [connection] : [] };
      return { rows: [] };
    },
    release() {}
  };
  const pool = {
    connect: async () => client,
    query: async (sql, params) => { if (sql.startsWith('UPDATE')) lastError = params[1]; return { rows: [] }; }
  };
  const store = { read: async () => ({ revision: 3 }), apply: async (...args) => { applied = args; },
    saveThemeGuides: async (guides, id) => { themeSaved = guides; themeError = null; assert.equal(id, 'connection'); },
    failThemeGuides: async id => { themeError = id; },
    saveLessonActivities: async (activities, id) => { activitiesSaved = activities; activityError = null; assert.equal(id, 'connection'); },
    failLessonActivities: async id => { activityError = id; } };
  const fetchImpl = async (url, options) => {
    if (url.includes('oauth2.googleapis.com')) {
      assert.match(options.body, /grant_type=refresh_token/);
      return { ok: true, json: async () => ({ access_token: 'access' }) };
    }
    if (failed) return { ok: false, status: 403 };
    if (url.includes('/spreadsheets/1ImHlV08wJ8olACNWlZm17aKd4GTkVhs5sLwHWiILD5Q/')) {
      if (activityDenied) return { ok: false, status: 403 };
      assert.deepEqual(new URL(url).searchParams.getAll('ranges'), ["'Activity Index'!B1:J1000"]);
      return { ok: true, json: async () => ({ valueRanges: [{ values: activityIndex() }] }) };
    }
    if (url.includes('/spreadsheets/' + THEME_ID)) {
      if (themeDenied || relationshipsDenied) return { ok: false, status: 403 };
      if (url.includes('/values:batchGet')) {
        const ranges = new URL(url).searchParams.getAll('ranges');
        const mapping = { "'Relationships'!B1:E1000": [['Parent ID', 'Child ID'], ['UP-PYTHON', 'TH-BOARD', '1', 'Programming'],
          ['UP-DIRECT', 'TH-BOARD', '2', 'Topic plan']], "'TH - Board Game'!B1:H1000": themeWorksheet(),
          "'TH - WHS Board Game'!A1:E1000": boardGuideWorksheet() };
        assert.ok(!ranges.includes("'TH Plan - WHS Board Game'!B1:H1000"));
        return { ok: true, json: async () => ({ valueRanges: ranges.map(range => ({ values: mapping[range] })) }) };
      }
      if (!new URL(url).searchParams.has('ranges')) return { ok: true, json: async () => ({
        sheets: missingThemeWorksheet ? [] : boardGameGuide ?
          [{ properties: { title: 'TH - WHS Board Game', sheetId: 160 } },
            { properties: { title: 'TH - STREAM Space-Astronomy', sheetId: 42 } }] :
          [{ properties: { title: 'TH - Board Game', sheetId: 1 } }]
      }) };
      const themeIndex = themeGrid();
      if (boardGameGuide) {
        themeIndex.sheets[0].data[0].rowData[1].values[1] = cell('TH-DTECH-WHS-BOARD-GAME');
        themeIndex.sheets[0].data[0].rowData[1].values[5] = cell('TH - WHS Board Game');
        themeIndex.sheets[0].data[0].rowData[2].values[1] = cell('TH-STREAM-SPACE-ASTRONOMY');
        themeIndex.sheets[0].data[0].rowData[2].values[5] = cell('TH - STREAM Space-Astronomy', '#gid=42');
      }
      return { ok: true, json: async () => themeIndex };
    }
    if (guideDenied && url.includes('/spreadsheets/topic123456/')) return { ok: false, status: 403 };
    if (overviewDenied && new URL(url).searchParams.getAll('ranges').includes("'TO - Binary'!B1:C1000")) {
      return { ok: false, status: 403 };
    }
    if (relationshipsDenied && new URL(url).searchParams.getAll('ranges').includes("'Relationships'!B1:E1000")) {
      return { ok: false, status: 403 };
    }
    if (!url.includes('/values:batchGet')) {
      const request = new URL(url);
      assert.deepEqual(request.searchParams.getAll('ranges'), ["'Unit Index'!A1:F5002", "'Topic Index'!A1:ZZ1001",
        "'Drive Resource Register'!A1:ZZ5002"]);
      assert.match(request.searchParams.get('fields'), /hyperlink/);
      const topicRows = source.index.map(row => ({ values: row.map(value => cell(value)) }));
      topicRows[1].values[source.index[0].length - 1].hyperlink = 'https://docs.google.com/spreadsheets/d/topic123456/edit';
      return { ok: true, json: async () => ({ sheets: [...catalogue().sheets,
        { properties: { title: 'Topic Index' }, data: [{ rowData: topicRows }] },
        { properties: { title: 'Drive Resource Register' }, data: [{ rowData: [
          { values: ['Topic', 'Resource', 'Type', 'Direct Google Drive link', 'Audit action', 'Evidence status', 'Sub-topic'].map(value => cell(value)) },
          { values: [cell('Binary & Data'), cell('Python slides'), cell('presentation'),
            cell('Open resource', 'https://example.test/python'), cell('Check'), cell('Reviewed'), cell('Python')] }
        ] }] }] }) };
    }
    const ranges = new URL(url).searchParams.getAll('ranges');
    if (url.includes('/spreadsheets/topic123456/')) {
      const mapping = {
        "'Index'!A1:H1000": [['', 'Topic', '', 'Binary & Data'],
          ['', 'Document ID', 'Document type', 'Title', 'Year group', 'Worksheet name', 'Status'],
          ['', 'TG-BINARY', 'Topic Overview', 'Binary & Data', 'All', 'TO - Binary', 'Draft'],
          ['', 'SO-PYTHON', 'Sub-topic Overview', 'Python', 'All', 'SO - Python', 'Draft'],
          ['', 'UP-PYTHON', 'Unit Plan', 'Python', '7–8', 'UP - Python', 'Draft'],
          ['', 'UP-BINARY', 'Unit Plan', 'Binary & Data', '9–10', 'UP - Binary', 'Draft'],
          ['', 'UP-DIRECT', 'Unit Plan', 'Binary & Data', '11', 'UP - Direct', 'Draft']],
        "'TO - Binary'!B1:C1000": [['Section / field', 'Content'], ['Topic overview', 'The live overview']],
        "'Relationships'!B1:E1000": [['Parent ID', 'Child ID'], ['TG-BINARY', 'SO-PYTHON'],
          ['SO-PYTHON', 'UP-PYTHON'], ['TG-BINARY', 'UP-BINARY'], ['TG-BINARY', 'UP-DIRECT'],
          ...(ambiguousPlan ? [['TG-BINARY', 'UP-DIRECT']] : [])],
        "'SO - Python'!B1:C1000": [['Section / field', 'Content'], ['Sub-topic overview', 'Python overview']],
        "'UP - Python'!B1:D1000": [['Section / field', 'Content', 'Completion guidance'], ['Teaching sequence', 'Python stages', 'Review timing']],
        "'UP - Binary'!B1:D1000": [['Section / field', 'Content'], ['Overview', 'Standalone plan']],
        "'UP - Direct'!B1:D1000": [['Section / field', 'Content'], ['Overview', 'Plan without a Curriculum Map year row']]
      };
      return { ok: true, json: async () => ({ valueRanges: ranges.map(range => ({ values: mapping[range] })) }) };
    }
    const mapping = { "'Topic Index'": source.index, "'Topic Gaps'": source.gaps,
      "'HUB Topics & Lessons'": source.hub, "'HUB Kit Activities'": source.kits,
      "'Drive Content Audit'": source.drive, "'Operational HUB Audit'": source.audit, "'Digital Systems'": overview };
    return { ok: true, json: async () => ({ valueRanges: ranges.map(range => ({ values: mapping[range] })) }) };
  };
  const service = createAutomaticSpreadsheet({ pool, store, clientId: 'client', clientSecret: 'secret',
    sessionSecret: 'session-secret', baseUrl: 'https://library.example.test', fetchImpl });
  assert.equal(unseal(connection.encrypted_token, 'session-secret'), 'refresh-secret');
  assert.throws(() => unseal(connection.encrypted_token, 'wrong-secret'));
  await service.run();
  assert.equal(applied[0].length, 4);
  assert.equal(applied[0][0].subtopic, 'Python');
  assert.equal(applied[3][0].name, 'Digital Systems');
  assert.equal(applied[4][0].gaps[0].status, 'Partial');
  assert.equal(applied[4][0].subtopic, 'Python');
  assert.equal(applied[4][0].unitPlans[0].lesson.url, 'https://hub.example.test/lesson');
  assert.deepEqual(applied[4][0].topicGuide.sections, [{ title: 'Topic overview', content: 'The live overview' }]);
  assert.equal(applied[4][0].topicGuide.status, 'Draft');
  assert.deepEqual(applied[4][0].subtopicGuide.sections, [{ title: 'Sub-topic overview', content: 'Python overview' }]);
  assert.deepEqual(applied[4][0].spreadsheetUnitPlan.sections,
    [{ title: 'Teaching sequence', content: 'Python stages', guidance: 'Review timing' }]);
  assert.equal(applied[4][1].spreadsheetUnitPlan, null);
  assert.equal(applied[4][0].subtopicResources[0].url, 'https://example.test/python');
  assert.equal(applied[4][1].topicGuide, null);
  assert.equal(applied[4][2].topicPlanChecked, true);
  assert.equal(applied[4][2].spreadsheetUnitPlan.sections[0].content, 'Standalone plan');
  assert.equal(applied[4][3].topicPlanChecked, true);
  assert.equal(applied[4][3].spreadsheetUnitPlan, null);
  assert.equal(applied[5], 'connection');
  assert.equal(themeSaved[0].plans[0].available, true);
  assert.equal(activitiesSaved.length, 2);
  assert.equal(activitiesSaved[0].name, 'Investigate games');
  assert.equal(themeSaved[0].plans[0].title, 'Python');
  assert.equal(themeSaved[0].details.stages.rows[0][1], 'Identify purpose');
  assert.equal(themeSaved[1].details, undefined);
  const previousActivities = activitiesSaved;
  activityDenied = true;
  await service.run();
  assert.equal(activitiesSaved, previousActivities);
  assert.equal(activityError, 'connection');
  assert.equal(themeError, null);
  activityDenied = false;
  const catalog = applied[6].find(topic => topic.topic === 'Binary & Data');
  assert.equal(catalog.plans.find(plan => plan.id === 'UP-PYTHON').subtopic, 'Python');
  assert.equal(catalog.plans.find(plan => plan.id === 'UP-DIRECT').subtopic, '');
  assert.equal(catalog.plans.find(plan => plan.id === 'UP-DIRECT').sections[0].content, 'Plan without a Curriculum Map year row');
  assert.equal(themeSaved[0].plans[1].available, true);
  boardGameGuide = true;
  await service.run();
  assert.equal(themeSaved[0].guideDetails.introduction, 'A shared theme');
  assert.equal(themeSaved[0].details, undefined);
  assert.match(themeSaved[0].guideUrl, /#gid=160$/);
  assert.equal(themeSaved[0].planUrl, undefined);
  assert.match(themeSaved[1].url, /#gid=42$/);
  assert.equal(themeSaved[1].details, undefined);
  boardGameGuide = false;
  await service.run();
  ambiguousPlan = true;
  await service.run();
  assert.match(applied[6].find(topic => topic.topic === 'Binary & Data').plans.find(plan => plan.id === 'UP-DIRECT').issue, /Unable to load/);
  assert.equal(themeSaved[0].plans[1].available, false);
  ambiguousPlan = false;
  await service.run();
  overviewDenied = true;
  await service.run();
  assert.match(applied[4][0].topicGuide.error, /Unable to load/);
  assert.equal(applied[6].find(topic => topic.topic === 'Binary & Data').plans.find(plan => plan.id === 'UP-DIRECT').sections[0].content,
    'Plan without a Curriculum Map year row');
  overviewDenied = false;
  const previousThemes = themeSaved;
  themeDenied = true;
  await service.run();
  assert.equal(themeSaved, previousThemes);
  assert.equal(themeError, 'connection');
  assert.ok(applied);
  themeDenied = false;
  missingThemeWorksheet = true;
  await service.run();
  assert.equal(themeSaved, previousThemes);
  assert.equal(themeError, 'connection');
  missingThemeWorksheet = false;
  relationshipsDenied = true;
  await service.run();
  assert.equal(applied[4][0].topicGuide.sections[0].content, 'The live overview');
  assert.match(applied[4][0].subtopicGuide.error, /Unable to load/);
  assert.match(applied[4][0].spreadsheetUnitPlan.error, /Unable to load/);
  assert.equal(applied[4][2].topicPlanChecked, false);
  assert.match(applied[4][2].spreadsheetUnitPlan.error, /Unable to load/);
  assert.match(applied[6].find(topic => topic.topic === 'Binary & Data').error, /relationships/);
  relationshipsDenied = false;
  guideDenied = true;
  await service.run();
  assert.match(applied[4][0].topicGuide.error, /Unable to load/);
  assert.equal(applied[4][1].topicGuide, null);
  applied = null;
  failed = true;
  await service.run();
  assert.equal(applied, null);
  assert.match(lastError, /sync failed/);
});

test('Google connection uses PKCE and rejects mismatched session state', async () => {
  const service = createAutomaticSpreadsheet({ pool: {}, store: {}, clientId: 'client', clientSecret: 'secret',
    sessionSecret: 'session-secret', baseUrl: 'https://library.example.test', basePath: '/whs-unit-library' });
  const req = { user: { id: 'owner' }, session: { save: callback => callback() }, query: {} };
  const url = new URL(service.start(req));
  assert.equal(url.searchParams.get('access_type'), 'offline');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://library.example.test/whs-unit-library/api/unit-index/automatic/callback');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.match(url.searchParams.get('scope'), /spreadsheets\.readonly$/);
  req.query = { state: 'wrong', code: 'code' };
  await assert.rejects(service.finish(req), /expired or was denied/);
  assert.equal(req.session.spreadsheetAuth, undefined);
});
