const { FILE_ID } = require('./documentDrive');
const XLSX = require('xlsx');
const { MAX_FILE } = require('./publicationImages');

const SUMMARY_2026 = '1UBkFj1plGpyo6pzVdWzOoEf027rQ0CJunbK0gAo8Cig';
const failure = message => Object.assign(new Error(message), { status: 502 });
const sourceInfo = (year, spreadsheetId) => ({
  year: Number(year), spreadsheetId, tab: 'Top10',
  url: spreadsheetId ? `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit` +
    (spreadsheetId === SUMMARY_2026 ? '#gid=397967496' : '#range=Top10!A1') : ''
});

function top10Events(values, spreadsheetId) {
  if (!Array.isArray(values) || values.length > 1000 || values.some(row => !Array.isArray(row))) {
    throw failure('The Top10 rows could not be read completely. Check the Tech Event Summary.');
  }
  const normalized = value => String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const titleNames = ['candidatehighlight', 'eventtitle', 'title'];
  const headerIndex = values.findIndex(row => row.some(cell => ['id', 'eventid'].includes(normalized(cell))) &&
    row.some(cell => titleNames.includes(normalized(cell))));
  if (headerIndex < 0) throw failure('Top10 needs an ID and Candidate highlight (or Event title) column. Stable IDs keep saved wording attached when rows move.');
  const headers = values[headerIndex].map(normalized);
  const column = names => headers.findIndex(header => names.includes(header));
  const columns = {
    id: column(['id', 'eventid']), title: column(titleNames),
    details: column(['whathappened', 'supportingfiguresordetails', 'details']),
    response: column(['departmentresponse', 'response']),
    date: column(['activitydate', 'actualdate', 'eventdate', 'date']),
    term: column(['term']), missingInformation: column(['missinginformation'])
  };
  const events = [], seen = new Set();
  for (const row of values.slice(headerIndex + 1)) {
    const get = key => String(row[columns[key]] ?? '').trim();
    const id = get('id'), title = get('title');
    if (!id && !title) continue;
    if (!id || !title || id.length > 100 || seen.has(id)) {
      throw failure('Each Top10 event needs a unique, stable ID and a title. Check missing or duplicate IDs before selecting highlights.');
    }
    seen.add(id);
    const event = { id: spreadsheetId + '/' + id, title, details: get('details'), response: get('response'),
      date: get('date'), term: get('term'), missingInformation: get('missingInformation') };
    if (title.length > 2000 || event.details.length > 4000 || event.response.length > 4000 ||
        event.date.length > 200 || event.term.length > 100 || event.missingInformation.length > 4000) {
      throw failure('A Top10 event exceeds the article field limits. Shorten its source wording before loading it.');
    }
    events.push(event);
  }
  return events;
}

async function readTop10(token, spreadsheetId, fetchImpl) {
  if (!FILE_ID.test(spreadsheetId)) throw failure('Invalid Tech Event Summary spreadsheet ID.');
  const response = await fetchImpl('https://www.googleapis.com/drive/v3/files/' + spreadsheetId +
    '/export?mimeType=' + encodeURIComponent('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'), {
    headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(30000)
  });
  if (!response.ok) throw failure('Tech Event Summary Top10 could not be read (HTTP ' + response.status +
    '). Check school Google access, spreadsheet permissions and the Top10 tab; manual highlights remain available.');
  if (Number(response.headers.get('content-length')) > MAX_FILE) {
    await response.body?.cancel();
    throw failure('The Tech Event Summary export exceeds the 8 MB read limit.');
  }
  const reader = response.body?.getReader();
  if (!reader) throw failure('Google returned an empty Tech Event Summary export.');
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_FILE) {
        await reader.cancel();
        throw failure('The Tech Event Summary export exceeds the 8 MB read limit.');
      }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  const workbook = XLSX.read(Buffer.concat(chunks), { type: 'buffer', sheets: 'Top10' });
  const sheet = workbook.Sheets.Top10;
  if (!sheet) throw failure('The Tech Event Summary needs a tab named exactly Top10.');
  if (sheet['!ref'] && XLSX.utils.decode_range(sheet['!ref']).e.r >= 1000) {
    throw failure('Top10 exceeds the 1,000-row read limit. Keep the event summary within that limit.');
  }
  return top10Events(XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: '' }), spreadsheetId);
}

module.exports = { SUMMARY_2026, sourceInfo, top10Events, readTop10 };
