const parsePdf = require('pdf-parse/lib/pdf-parse');
const { createDocumentDrive, FILE_ID } = require('./documentDrive');

const PARENT_FOLDER = '1M2A2nsd-IZtApEnu2GDbKXkXEFKU0cWj';
const FOLDER = 'application/vnd.google-apps.folder';
const PDF = 'application/pdf';
const HEADERS = ['Account', 'Net This Month', 'Actual YTD', 'Annual Budget', 'Ann Bgt Variance', '% Ann Bgt'];
const DEPARTMENTS = {
  dtech: '310 Digital Technology', text: '400 Textiles', food: '330 Food', wood: '335 Graphics'
};
const FIELDS = 'id,name,mimeType,parents,modifiedTime,version,trashed,capabilities(canDownload)';

function dateFromName(name) {
  const match = /^MONTY Budget Holder Report - received (20\d{2}-\d{2}-\d{2})\.pdf$/i.exec(name);
  const date = match && new Date(match[1] + 'T00:00:00Z');
  if (!date || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== match[1]) {
    throw new Error('A MONTY PDF filename has no valid received date. Use MONTY Budget Holder Report - received YYYY-MM-DD.pdf.');
  }
  return match[1];
}

function money(value) {
  if (!/^(?:-?(?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2}|\((?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2}\))$/.test(value)) {
    throw new Error('The MONTY summary contains an unrecognised amount.');
  }
  const negative = value.startsWith('(') || value.startsWith('-');
  const cents = Number(value.replace(/[(),.\-]/g, ''));
  if (!Number.isSafeInteger(cents)) throw new Error('A MONTY amount exceeds the supported range.');
  return negative ? -cents : cents;
}

function summarySections(items) {
  const lines = [];
  for (const item of items.filter(item => item.str.trim()).sort((a, b) => b.transform[5] - a.transform[5])) {
    let line = lines.find(row => Math.abs(row.y - item.transform[5]) < 0.8);
    if (!line) { line = { y: item.transform[5], items: [] }; lines.push(line); }
    line.items.push(item);
  }
  for (const line of lines) line.items.sort((a, b) => a.transform[4] - b.transform[4]);
  const text = line => line.items.map(item => item.str.trim()).join(' ');
  const sections = [];
  for (let index = 0; index < lines.length; index++) {
    const header = lines[index].items;
    if (!header.some(item => item.str.trim() === 'Account') ||
        !header.some(item => item.str.trim() === 'Actual YTD')) continue;
    if (header.length !== HEADERS.length || header.some((item, column) => item.str.trim() !== HEADERS[column])) {
      throw new Error('The MONTY summary column layout has changed.');
    }
    const heading = index > 0 ? text(lines[index - 1]) : '';
    const discipline = Object.keys(DEPARTMENTS).find(key => DEPARTMENTS[key] === heading);
    if (!discipline) throw new Error('A MONTY department heading could not be matched safely.');
    const rows = [];
    let totals;
    for (let rowIndex = index + 1; rowIndex < lines.length; rowIndex++) {
      const line = lines[rowIndex];
      if (text(line) === 'Transactions') break;
      const cells = Array.from({ length: 6 }, () => []);
      for (const item of line.items) {
        const column = item.transform[4] < header[1].transform[4] ? 0
          : header.findIndex((columnHeader, position) => position > 0 &&
            Math.abs(item.transform[4] + item.width - columnHeader.transform[4] - columnHeader.width) < 3);
        if (column < 0) throw new Error('A MONTY summary value could not be assigned to a column.');
        cells[column].push(item.str.trim());
      }
      if (cells.slice(1).some(cell => cell.length > 1) || !cells[0].length) {
        throw new Error('The MONTY summary rows could not be read safely.');
      }
      const values = cells.map(cell => cell.join(' '));
      for (const amount of values.slice(1, 5)) money(amount);
      if (values[5] ? !/^-?\d+(?:\.\d{1,2})?$/.test(values[5]) : money(values[3]) !== 0) {
        throw new Error('The MONTY budget percentage could not be read safely.');
      }
      if (values[0] === 'Totals') { totals = values; break; }
      rows.push(values);
    }
    if (!rows.length || !totals || [1, 2, 3, 4].some(column =>
      rows.reduce((sum, row) => sum + money(row[column]), 0) !== money(totals[column]))) {
      throw new Error('The MONTY account rows and totals could not be verified.');
    }
    sections.push({ discipline, heading, rows, totals });
  }
  return sections;
}

async function readMontyPdf(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length > 8 * 1024 * 1024 || buffer.subarray(0, 5).toString() !== '%PDF-') {
    throw new Error('Choose an original MONTY PDF no larger than 8 MB.');
  }
  const summaries = {};
  let pages = 0, period, pageError, validReport = false;
  const result = await parsePdf(Uint8Array.from(buffer), { max: 61, pagerender: async page => {
    pages++;
    try {
      if (pages > 60) throw new Error('MONTY reports must contain no more than 60 pages.');
      const { items } = await page.getTextContent({ normalizeWhitespace: true });
      if (pages === 1) {
        validReport = items.some(item => item.str.trim() === 'Westland High School') &&
          items.some(item => item.str.trim() === 'Departmental Budget Holder Report');
        period = items.map(item => item.str.trim()).find(value => /^For the (?:period|year) ending: \d{1,2}-[A-Za-z]+-20\d{2}$/.test(value));
      }
      for (const section of summarySections(items)) {
        if (summaries[section.discipline]) throw new Error('The MONTY report contains duplicate discipline summaries.');
        summaries[section.discipline] = section;
      }
    } catch (error) {
      // pdf-parse suppresses pagerender errors; report them after it releases the PDF.
      pageError ||= error;
    }
    return '';
  } });
  if (pageError) throw pageError;
  if (!validReport || !period || !result.numpages || result.numpages > 60 ||
      result.numpages !== pages || !Object.keys(summaries).length) {
    throw new Error('The original MONTY summary could not be verified. Scanned or changed layouts are not supported.');
  }
  return { period, summaries };
}

function createMontyFinance({ fetchImpl = fetch, parse = readMontyPdf, query } = {}) {
  const drive = createDocumentDrive(fetchImpl);
  const pendingTotals = new Map();
  let ready;
  async function storageQuery(sql, values) {
    try { return await query(sql, values); }
    catch (error) {
      console.error('MONTY budget total storage failed:', error.name);
      throw new Error('Stored MONTY budget totals could not be read or saved. Check the Learning Area Manager database and retry.');
    }
  }
  async function storedTotals(user) {
    if (!query) throw new Error('MONTY budget totals need the Learning Area Manager database. No other database is used.');
    if (typeof user.id !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(user.id)) {
      throw new Error('A verified school account is required to store MONTY budget totals.');
    }
    if (!ready) ready = storageQuery(`CREATE TABLE IF NOT EXISTS la_monty_budget_totals (
      owner_id uuid PRIMARY KEY, source_key text NOT NULL, percentages jsonb NOT NULL,
      period text NOT NULL, source jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())`)
      .catch(error => { ready = null; throw error; });
    await ready;
    return (await storageQuery('SELECT source_key,percentages,period FROM la_monty_budget_totals WHERE owner_id=$1', [user.id])).rows[0];
  }
  function verifyPercentages(percentages) {
    if (!percentages || typeof percentages !== 'object' || Array.isArray(percentages) ||
        !Object.keys(percentages).length || Object.entries(percentages).some(([key, value]) =>
          !Object.hasOwn(DEPARTMENTS, key) || typeof value !== 'string' ||
          (value !== '' && !/^-?\d+(?:\.\d{1,2})?$/.test(value)))) {
      throw new Error('The saved MONTY budget percentages could not be verified.');
    }
  }
  async function saveTotals(user, previous, sourceKey, result) {
    if (!query || previous?.source_key === sourceKey) return;
    const saved = await storageQuery(`INSERT INTO la_monty_budget_totals(owner_id,source_key,percentages,period,source)
      VALUES ($1,$2,$3::jsonb,$4,$5::jsonb) ON CONFLICT(owner_id) DO UPDATE SET
      source_key=EXCLUDED.source_key,percentages=EXCLUDED.percentages,period=EXCLUDED.period,
      source=EXCLUDED.source,updated_at=now()
      WHERE la_monty_budget_totals.source_key=$6 RETURNING source_key`,
    [user.id, sourceKey, JSON.stringify(result.percentages), result.period, JSON.stringify(result.source), previous?.source_key ?? null]);
    if (!saved.rows.length && (await storedTotals(user))?.source_key !== sourceKey) {
      throw new Error('Stored MONTY totals changed during syncing. Retry to read the latest report.');
    }
  }
  async function request(url, token) {
    const response = await fetchImpl(url, {
      headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(30000)
    });
    if (!response.ok) throw new Error('Google Drive could not read MONTY reports (HTTP ' + response.status + '). Connect your school account and retry.');
    return response.json();
  }
  async function children(parent, mimeType, token) {
    if (!FILE_ID.test(parent)) throw new Error('Google Drive returned an invalid folder identifier.');
    const files = [];
    let pageToken;
    const seen = new Set();
    do {
      const url = new URL('https://www.googleapis.com/drive/v3/files');
      url.search = new URLSearchParams({
        q: `'${parent}' in parents and trashed=false and mimeType='${mimeType}'`,
        fields: `nextPageToken,files(${FIELDS})`, pageSize: '100',
        supportsAllDrives: 'true', includeItemsFromAllDrives: 'true',
        ...(pageToken ? { pageToken } : {})
      }).toString();
      const result = await request(url.href, token);
      if (!Array.isArray(result.files) || result.files.some(file => !FILE_ID.test(file.id) ||
          typeof file.name !== 'string' || file.mimeType !== mimeType || file.trashed ||
          !file.parents?.includes(parent))) throw new Error('Google Drive returned an invalid MONTY folder listing.');
      files.push(...result.files);
      pageToken = result.nextPageToken;
      if (pageToken && (typeof pageToken !== 'string' || seen.has(pageToken) || seen.size >= 19)) {
        throw new Error('The MONTY folder listing could not be completed.');
      }
      if (pageToken) seen.add(pageToken);
    } while (pageToken);
    return files;
  }
  async function verifySource(token, selected) {
    const checked = await request('https://www.googleapis.com/drive/v3/files/' + selected.id +
      '?supportsAllDrives=true&fields=' + FIELDS, token);
    if (checked.id !== selected.id || checked.name !== selected.name || checked.mimeType !== PDF ||
        checked.trashed || !checked.capabilities?.canDownload || checked.version !== selected.version ||
        checked.modifiedTime !== selected.modifiedTime || !checked.parents?.includes(selected.folderId)) {
      throw new Error('The latest MONTY report changed or access was removed while reading it. Refresh and retry.');
    }
  }
  async function readReport(token, user, discipline, percentagesOnly) {
    if (!Object.hasOwn(DEPARTMENTS, discipline)) throw new Error('Choose a supported budget discipline.');
    await drive.identity(token, user);
    const folders = (await children(PARENT_FOLDER, FOLDER, token)).filter(file => /^20\d{2}$/.test(file.name));
    const years = [...new Set(folders.map(file => file.name))].sort().reverse();
    let selected;
    for (const year of years) {
      const reports = [];
      for (const folder of folders.filter(file => file.name === year)) {
        for (const file of await children(folder.id, PDF, token)) {
          if (!/\bMONTY\b/i.test(file.name)) continue;
          if (!Number.isFinite(Date.parse(file.modifiedTime)) || typeof file.version !== 'string') {
            throw new Error('The latest MONTY version could not be verified.');
          }
          reports.push({ ...file, receivedDate: dateFromName(file.name), year, folderId: folder.id });
        }
      }
      reports.sort((a, b) => b.receivedDate.localeCompare(a.receivedDate) ||
        Date.parse(b.modifiedTime) - Date.parse(a.modifiedTime) || a.id.localeCompare(b.id));
      if (reports.length) { selected = reports[0]; break; }
    }
    if (!selected) throw new Error('No MONTY PDFs were found in the budget year folders accessible to your Google account.');
    if (!selected.capabilities?.canDownload) throw new Error('Your Google account cannot read the latest MONTY PDF.');
    const previous = query || percentagesOnly ? await storedTotals(user) : undefined;
    const sourceKey = JSON.stringify([selected.id, selected.version, selected.modifiedTime, selected.name, selected.year, selected.folderId]);
    const source = { id: selected.id, title: selected.name, year: selected.year, receivedDate: selected.receivedDate,
      url: 'https://drive.google.com/file/d/' + selected.id + '/view' };
    if (percentagesOnly && previous?.source_key === sourceKey) {
      await verifySource(token, selected);
      verifyPercentages(previous.percentages);
      if (typeof previous.period !== 'string' || !previous.period || !Object.hasOwn(previous.percentages, discipline)) {
        throw new Error('The saved MONTY budget summary could not be verified.');
      }
      return { percentages: previous.percentages, period: previous.period, source };
    }
    const parsed = await parse(await drive.download(token, selected));
    await verifySource(token, selected);
    const summary = parsed.summaries[discipline];
    if (!summary) throw new Error('The latest MONTY PDF has no verified summary for this discipline. No older figures have been substituted.');
    const percentages = Object.fromEntries(Object.entries(parsed.summaries).map(([key, value]) => [key, value.totals[5]]));
    verifyPercentages(percentages);
    const result = { percentages, period: parsed.period, source };
    await saveTotals(user, previous, sourceKey, result);
    return percentagesOnly ? result : { headers: HEADERS, ...summary, ...result };
  }
  async function read(token, user, discipline, { percentagesOnly = false } = {}) {
    if (!percentagesOnly) return readReport(token, user, discipline, false);
    const key = JSON.stringify([user.id, user.email, token, discipline]);
    if (pendingTotals.has(key)) return pendingTotals.get(key);
    const operation = readReport(token, user, discipline, true);
    pendingTotals.set(key, operation);
    try { return await operation; }
    finally { pendingTotals.delete(key); }
  }
  return { read };
}

module.exports = { createMontyFinance, readMontyPdf, summarySections, dateFromName, DEPARTMENTS, PARENT_FOLDER };
