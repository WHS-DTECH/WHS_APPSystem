const test = require('node:test');
const assert = require('node:assert/strict');
const { createMontyFinance, readMontyPdf, summarySections, PARENT_FOLDER } = require('./montyFinance');

const user = { email: 'teacher@example.invalid' };
const token = 'synthetic-drive-access-token';
const headers = ['Account', 'Net This Month', 'Actual YTD', 'Annual Budget', 'Ann Bgt Variance', '% Ann Bgt'];
const positions = [40, 250, 375, 495, 637, 768];
const item = (str, x, y) => ({ str, transform: [9, 0, 0, 9, x, y], width: str.length * 5.4 });
function fixture(heading = '310 Digital Technology', values = ['Materials', '10.00', '40.00', '100.00', '60.00', '40']) {
  const columns = headers.map((str, index) => item(str, positions[index], 450));
  const accountRow = (cells, y) => cells.flatMap((str, index) => str === '' ? [] :
    [item(str, index === 0 ? 40 : positions[index] + columns[index].width - str.length * 5.4, y)]);
  return [
    item('Westland High School', 40, 540), item('Departmental Budget Holder Report', 40, 520),
    item('For the year ending: 31-December-2026', 40, 495),
    item(heading, 40, 470), ...columns, ...accountRow(values, 430),
    ...accountRow(['Totals', ...values.slice(1)], 410),
    item('Transactions', 40, 390), ...accountRow(['Private transaction', '999.00', '998.00', '997.00', '996.00', '995'], 360)
  ];
}
function pdfBuffer(items) {
  const stream = items.map(value => `BT /F1 9 Tf ${value.transform[4]} ${value.transform[5]} Td (${value.str.replace(/[\\()]/g, '\\$&')}) Tj ET`).join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 842 595] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`
  ];
  let text = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((value, index) => { offsets.push(Buffer.byteLength(text)); text += `${index + 1} 0 obj\n${value}\nendobj\n`; });
  const xref = Buffer.byteLength(text);
  text += 'xref\n0 6\n0000000000 65535 f \n' + offsets.map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('');
  return Buffer.from(text + `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

test('original PDF summaries keep reported columns and totals and never include transactions', async () => {
  const parsed = await readMontyPdf(pdfBuffer(fixture()));
  assert.equal(parsed.period, 'For the year ending: 31-December-2026');
  assert.deepEqual(parsed.summaries.dtech.rows, [['Materials', '10.00', '40.00', '100.00', '60.00', '40']]);
  assert.deepEqual(parsed.summaries.dtech.totals, ['Totals', '10.00', '40.00', '100.00', '60.00', '40']);
  assert.doesNotMatch(JSON.stringify(parsed), /Private transaction|999\.00/);
  for (const [discipline, heading] of [['text', '400 Textiles'], ['food', '330 Food'], ['wood', '335 Graphics']]) {
    assert.equal(summarySections(fixture(heading))[0].discipline, discipline);
  }
  const zeros = summarySections(fixture('400 Textiles', ['Recoveries', '0.00', '0.00', '0.00', '0.00', '']))[0];
  assert.equal(zeros.rows[0][5], '', 'zero-budget blank percentage is preserved, not invented');
  const negative = summarySections(fixture('330 Food', ['Materials', '(1.00)', '110.00', '100.00', '(10.00)', '110']))[0];
  assert.equal(negative.totals[4], '(10.00)');
});

test('ambiguous headings, changed columns, invalid amounts and missing totals fail explicitly', async () => {
  for (const mutate of [
    items => { items.find(value => value.str === '310 Digital Technology').str = '310 Other department'; },
    items => { items.find(value => value.str === 'Annual Budget').str = 'Other column'; },
    items => { items.find(value => value.str === '40.00').str = 'unknown'; },
    items => { items.find(value => value.str === 'Totals').str = 'Missing totals'; },
    items => { items.find(value => value.str === '60.00').str = '61.00'; },
    items => { items.find(value => value.str === '10.00').transform[4] += 15; }
  ]) {
    const items = fixture(); mutate(items);
    assert.throws(() => summarySections(items), /MONTY/);
  }
  const changed = fixture();
  changed.find(value => value.str === 'Annual Budget').str = 'Other column';
  await assert.rejects(readMontyPdf(pdfBuffer(changed)), /column layout/, 'pagerender failures are not swallowed');
  await assert.rejects(readMontyPdf(Buffer.from('not PDF')), /original MONTY PDF/);
});

function driveFixture() {
  const folderId = 'synthetic_2026_folder';
  const file = (id, date, modified = '2026-12-05T00:00:00Z') => ({
    id, name: `MONTY Budget Holder Report - received ${date}.pdf`, mimeType: 'application/pdf',
    parents: [folderId], modifiedTime: modified, version: '1', capabilities: { canDownload: true }
  });
  const state = {
    reports: [
      file('synthetic_older_report', '2026-09-10'),
      file('synthetic_duplicate_old', '2026-10-05', '2026-12-04T00:00:00Z'),
      file('synthetic_latest_report', '2026-10-05')
    ],
    nextYearReports: [], downloads: [], queries: [], revoked: false, changed: false, wrongIdentity: false, pages: 0,
    items: fixture()
  };
  state.fetchImpl = async (input, options) => {
    const url = new URL(input);
    assert.equal(options.headers.Authorization, 'Bearer ' + token);
    assert.ok(!url.href.includes(token));
    if (url.pathname === '/oauth2/v3/userinfo') {
      return Response.json({ email_verified: true, email: state.wrongIdentity ? 'other@example.invalid' : user.email });
    }
    if (url.pathname === '/drive/v3/files') {
      const q = url.searchParams.get('q');
      state.queries.push(q);
      assert.match(q, /trashed=false/);
      if (q.includes(PARENT_FOLDER)) {
        state.pages++;
        if (!url.searchParams.has('pageToken')) return Response.json({
          nextPageToken: 'second', files: [{ id: 'synthetic_2027_folder', name: '2027',
            mimeType: 'application/vnd.google-apps.folder', parents: [PARENT_FOLDER] }]
        });
        return Response.json({ files: [{ id: folderId, name: '2026',
          mimeType: 'application/vnd.google-apps.folder', parents: [PARENT_FOLDER] }] });
      }
      if (q.includes('synthetic_2027_folder')) return Response.json({ files: state.nextYearReports });
      assert.ok(q.includes(folderId), 'only verified year folders are queried');
      return Response.json({ files: state.reports });
    }
    const id = url.pathname.split('/').at(-1);
    const selected = [...state.reports, ...state.nextYearReports].find(file => file.id === id);
    assert.ok(selected);
    if (url.searchParams.get('alt') === 'media') {
      state.downloads.push(id);
      return new Response(pdfBuffer(state.items));
    }
    return Response.json({ ...selected, version: state.changed ? 'changed-version' : selected.version,
      capabilities: { canDownload: !state.revoked } });
  };
  return state;
}

test('live reader discovers year folders with pagination and selects latest received date then modified duplicate', async () => {
  const state = driveFixture();
  const finance = createMontyFinance({ fetchImpl: state.fetchImpl });
  const result = await finance.read(token, user, 'dtech');
  assert.equal(result.source.id, 'synthetic_latest_report');
  assert.equal(result.source.receivedDate, '2026-10-05');
  assert.equal(result.source.year, '2026');
  assert.deepEqual(result.headers, headers);
  assert.deepEqual(result.percentages, { dtech: '40' });
  assert.deepEqual(state.downloads, ['synthetic_latest_report']);
  assert.equal(state.pages, 2);
  assert.doesNotMatch(JSON.stringify(result), /Transactions|Private transaction/);
  state.reports.push({ ...state.reports[2], id: 'synthetic_new_report',
    name: 'MONTY Budget Holder Report - received 2026-11-06.pdf' });
  assert.equal((await finance.read(token, user, 'dtech')).source.id, 'synthetic_new_report',
    'newly added PDFs are discovered on refresh without a saved snapshot');
  state.nextYearReports.push({ ...state.reports[2], id: 'synthetic_next_year_report',
    parents: ['synthetic_2027_folder'], name: 'MONTY Budget Holder Report - received 2027-02-05.pdf' });
  assert.equal((await finance.read(token, user, 'dtech')).source.year, '2027',
    'a newer year folder is used automatically once it contains MONTY reports');
});

test('one latest-report read returns each discipline total percentage, not its first account percentage', async () => {
  const state = driveFixture();
  const summaries = Object.fromEntries(Object.entries({ dtech: '90', text: '30', food: '97', wood: '52' })
    .map(([discipline, percentage]) => [discipline, {
      discipline, heading: discipline, rows: [['Example account', '1.00', '2.00', '10.00', '8.00', '20']],
      totals: ['Totals', '1.00', '2.00', '10.00', '8.00', percentage]
    }]));
  const finance = createMontyFinance({ fetchImpl: state.fetchImpl,
    parse: async () => ({ period: 'Synthetic period', summaries }) });
  const result = await finance.read(token, user, 'dtech');
  assert.deepEqual(result.percentages, { dtech: '90', text: '30', food: '97', wood: '52' });
  assert.deepEqual(result.rows, summaries.dtech.rows);
  assert.equal(state.downloads.length, 1, 'one source supplies all four tab percentages');
  summaries.text.totals[5] = '';
  summaries.food.totals[5] = '105';
  const refreshed = await finance.read(token, user, 'food');
  assert.equal(refreshed.percentages.text, '', 'blank totals are not replaced with account percentages or zero');
  assert.equal(refreshed.percentages.food, '105');
});

test('reader enforces account identity, current source access and valid latest report; never falls back to older figures', async () => {
  for (const [property, pattern] of [['wrongIdentity', /same school Google account/],
    ['revoked', /access was removed/], ['changed', /report changed/]]) {
    const state = driveFixture(); state[property] = true;
    await assert.rejects(createMontyFinance({ fetchImpl: state.fetchImpl }).read(token, user, 'dtech'), pattern);
    if (property === 'wrongIdentity') assert.equal(state.downloads.length, 0);
  }
  const state = driveFixture();
  const finance = createMontyFinance({ fetchImpl: state.fetchImpl });
  await assert.rejects(finance.read(token, user, 'text'), /no verified summary.*No older figures/);
  state.reports.at(-1).name = 'MONTY Budget Holder Report - received 2026-02-30.pdf';
  await assert.rejects(finance.read(token, user, 'dtech'), /no valid received date/);
  state.reports = [];
  await assert.rejects(finance.read(token, user, 'dtech'), /No MONTY PDFs/);
  await assert.rejects(finance.read('', user, 'dtech'), /Connect your school Google account/);
});

const owner = { ...user, id: '11111111-1111-4111-8111-111111111111' };
const totals = (finance, current = owner) => finance.read(token, current, 'dtech', { percentagesOnly: true });

function totalsDatabase() {
  const state = { rows: new Map(), writes: 0, unavailable: false, beforeSave: null };
  state.query = async (sql, values) => {
    if (state.unavailable) throw new Error('Synthetic database unavailable');
    if (/CREATE TABLE/.test(sql)) return { rows: [] };
    if (/^SELECT/.test(sql)) return { rows: state.rows.has(values[0]) ? [structuredClone(state.rows.get(values[0]))] : [] };
    assert.match(sql, /^INSERT INTO la_monty_budget_totals/);
    if (state.beforeSave) state.beforeSave();
    const previous = state.rows.get(values[0]);
    if (previous && previous.source_key !== values[5]) return { rows: [] };
    state.rows.set(values[0], { source_key: values[1], percentages: JSON.parse(values[2]), period: values[3],
      source: JSON.parse(values[4]) });
    state.writes++;
    return { rows: [{ source_key: values[1] }] };
  };
  return state;
}

test('database totals survive reader restarts, coalesce concurrent syncs and never download unchanged PDFs', async () => {
  const drive = driveFixture(), db = totalsDatabase();
  const create = () => createMontyFinance({ fetchImpl: drive.fetchImpl, query: db.query });
  let finance = create();
  const results = await Promise.all(Array.from({ length: 5 }, () => totals(finance)));
  assert.deepEqual(results[0].percentages, { dtech: '40' });
  assert.deepEqual(Object.keys(results[0]).sort(), ['percentages', 'period', 'source']);
  assert.equal(drive.downloads.length, 1, 'overlapping checks share one verified PDF read');
  assert.equal(db.writes, 1);
  finance = create();
  for (let check = 0; check < 3; check++) assert.deepEqual(await totals(finance), results[0]);
  assert.equal(drive.downloads.length, 1, 'saved totals are reused after restarts');
  assert.equal(db.writes, 1, 'unchanged sources do not rewrite totals or their update timestamp');
  assert.doesNotMatch(JSON.stringify([...db.rows.values()]), /Materials|Private transaction|40\.00|Bearer|access-token/);
  await totals(finance, { ...owner, id: '22222222-2222-4222-8222-222222222222' });
  assert.equal(db.rows.size, 2, 'one account cannot reuse another account snapshot');
  assert.equal(drive.downloads.length, 2);
  const summary = await finance.read(token, owner, 'dtech');
  assert.deepEqual(summary.headers, headers);
  assert.equal(summary.rows[0][0], 'Materials', 'explicit budget reports still return their complete verified summary');
  assert.equal(db.writes, 2, 'opening the full report does not rewrite unchanged totals');
});

test('totals sync only for new reports or changed versions and retain zero, blank and over-budget totals', async () => {
  const drive = driveFixture(), db = totalsDatabase();
  const finance = createMontyFinance({ fetchImpl: drive.fetchImpl, query: db.query });
  await totals(finance);
  drive.reports.push({ ...drive.reports.at(-1), id: 'synthetic_november_report',
    name: 'MONTY Budget Holder Report - received 2026-11-06.pdf' });
  drive.items = fixture('310 Digital Technology', ['Materials', '0.00', '0.00', '100.00', '100.00', '0']);
  assert.equal((await totals(finance)).percentages.dtech, '0');
  drive.reports.at(-1).version = '2';
  drive.items = fixture('310 Digital Technology', ['Materials', '0.00', '0.00', '0.00', '0.00', '']);
  assert.equal((await totals(finance)).percentages.dtech, '');
  drive.reports.at(-1).modifiedTime = '2026-12-06T00:00:00Z';
  drive.items = fixture('310 Digital Technology', ['Materials', '5.00', '105.00', '100.00', '(5.00)', '105']);
  assert.equal((await totals(finance)).percentages.dtech, '105');
  assert.equal((await totals(finance)).percentages.dtech, '105');
  assert.equal(drive.downloads.length, 4);
  assert.equal(db.writes, 4);
  assert.equal(db.rows.get(owner.id).source.id, 'synthetic_november_report');
});

test('stored totals never bypass current identity/access, hide invalid latest reports or mask database failures', async () => {
  const drive = driveFixture(), db = totalsDatabase();
  const finance = createMontyFinance({ fetchImpl: drive.fetchImpl, query: db.query });
  await totals(finance);
  for (const [flag, pattern] of [['wrongIdentity', /same school Google account/],
    ['revoked', /access was removed/], ['changed', /report changed/]]) {
    drive[flag] = true;
    await assert.rejects(totals(finance), pattern);
    drive[flag] = false;
  }
  assert.equal(drive.downloads.length, 1, 'access checks never download a cached report');
  db.rows.get(owner.id).percentages.dtech = 40;
  await assert.rejects(totals(finance), /saved MONTY budget percentages could not be verified/);
  db.rows.get(owner.id).percentages.dtech = '40';
  db.unavailable = true;
  await assert.rejects(totals(finance), /Learning Area Manager database/);
  db.unavailable = false;
  drive.reports.push({ ...drive.reports.at(-1), id: 'synthetic_invalid_latest',
    name: 'MONTY Budget Holder Report - received 2026-11-06.pdf' });
  drive.items = fixture('400 Textiles');
  await assert.rejects(totals(finance), /no verified summary.*No older figures/);
  assert.equal(db.writes, 1, 'a failed new report cannot overwrite previously verified totals');
  drive.reports = [];
  await assert.rejects(totals(finance), /No MONTY PDFs/);
  await assert.rejects(totals(createMontyFinance({ fetchImpl: driveFixture().fetchImpl })), /Learning Area Manager database/);
});

test('a concurrent newer sync cannot be overwritten by an older report', async () => {
  const drive = driveFixture(), db = totalsDatabase();
  const finance = createMontyFinance({ fetchImpl: drive.fetchImpl, query: db.query });
  await totals(finance);
  drive.reports.at(-1).version = '2';
  db.beforeSave = () => { db.rows.get(owner.id).source_key = 'concurrently-synced-newer-source'; };
  await assert.rejects(totals(finance), /totals changed during syncing/);
  assert.equal(db.rows.get(owner.id).source_key, 'concurrently-synced-newer-source');
  assert.equal(db.writes, 1);
});
