'use strict';

const ID = '1vrFnt-bfCrQ78kMmm_DedRuFKZLeR8XS6eXfQH3Nx50';
const SOURCE = `https://docs.google.com/spreadsheets/d/${ID}/edit`;
const text = value => String(value || '').trim();

function parseThemeGuides(grid, relationships, topicPlans, worksheets = []) {
  const sheet = grid?.sheets?.find(item => item.properties?.title === 'Theme Guide Index');
  const rows = sheet?.data?.[0]?.rowData;
  if (!Array.isArray(rows) || rows.length > 1000 ||
      !Array.isArray(relationships) || relationships.length > 1000 ||
      relationships.some(row => !Array.isArray(row))) throw new Error('Theme Guide spreadsheet is invalid.');
  const cell = (row, column) => text(row?.values?.[column]?.formattedValue);
  const header = rows.findIndex(row => cell(row, 1) === 'Document ID' &&
    cell(row, 2) === 'Document type' && cell(row, 3) === 'Title' &&
    cell(row, 4) === 'Year group' && cell(row, 5) === 'Worksheet / source' && cell(row, 6) === 'Status');
  if (header < 0) throw new Error('Theme Guide Index headings are missing.');
  const headers = relationships.flatMap((row, i) =>
    (row[0] === 'Parent ID' && row[1] === 'Child ID') ||
    (row[0] === 'Parent document ID' && row[1] === 'Child document ID') ? [i] : []);
  if (headers.length !== 1) throw new Error('Theme Guide relationship headings are missing or ambiguous.');
  const guides = [], seen = new Set();
  for (const row of rows.slice(header + 1)) {
    if (cell(row, 2) !== 'Theme Guide') continue;
    const id = cell(row, 1), title = cell(row, 3), years = cell(row, 4);
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(id) || seen.has(id) || !title || !years ||
        [title, years, cell(row, 6)].some(value => value.length > 300)) {
      throw new Error('Theme Guide Index contains invalid or duplicate records.');
    }
    seen.add(id);
    const worksheet = cell(row, 5);
    const link = row.values?.[5]?.hyperlink;
    const matchingSheets = worksheets.filter(item => item.properties?.title === worksheet);
    let url = SOURCE;
    if (matchingSheets.length) {
      if (matchingSheets.length !== 1 || !Number.isInteger(matchingSheets[0].properties?.sheetId)) {
        throw new Error('Theme Guide worksheet ID is missing or ambiguous.');
      }
      url = `${SOURCE}#gid=${matchingSheets[0].properties.sheetId}`;
    } else if (link) {
      const parsed = new URL(link);
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error('Theme Guide source link is unsafe.');
      url = parsed.href;
    }
    const plans = [], linked = new Set();
    for (const relation of relationships.slice(headers[0] + 1)) {
      if (text(relation[1]) !== id) continue;
      const planId = text(relation[0]), notes = text(relation[3]);
      if (!/^[A-Za-z0-9_-]{1,100}$/.test(planId) || linked.has(planId) || notes.length > 10000) {
        throw new Error('Theme Guide Unit Plan relationships are invalid or duplicated.');
      }
      linked.add(planId);
      const candidates = topicPlans.filter(plan => plan.id === planId);
      const plan = candidates.length === 1 ? candidates[0] : null;
      plans.push({ id: planId, topic: plan?.topic || '', title: plan?.title || '', years: plan?.years || '',
        available: Boolean(plan && !plan.issue && Array.isArray(plan.sections)), notes,
        issue: candidates.length > 1 ? 'Ambiguous Unit Plan; no plan linked.' :
          !plan ? 'Unit Plan details could not be matched to a topic spreadsheet.' :
            plan.issue || (!Array.isArray(plan.sections) ? 'Unit Plan content is unavailable.' : '') });
    }
    guides.push({ id, title, years, status: cell(row, 6), url, worksheet, plans });
  }
  if (!guides.length) throw new Error('Theme Guide Index has no guides.');
  return guides;
}

function parseThemeWorksheet(values, id) {
  if (!Array.isArray(values) || values.length > 1000 || values.some(row => !Array.isArray(row) ||
      row.some(value => String(value).length > 10000))) throw new Error('Theme Guide worksheet is invalid or too large.');
  const rows = values.map(row => row.map(text));
  const header = rows.findIndex(row => row[0] === 'Section / field' && row[1] === 'Content');
  if (header < 0) throw new Error('Theme Guide worksheet headings are missing.');
  const overview = [];
  let end = header + 1;
  for (; end < rows.length; end++) {
    const [title, content, notes] = rows[end];
    if (title && !content && !notes) break;
    if (!title && (content || notes)) throw new Error('Theme Guide content has no heading.');
    if (title) overview.push({ title, content: content || '', notes: notes || '' });
  }
  const documentId = overview.filter(section => section.title === 'Document ID');
  if (documentId.length !== 1 || documentId[0].content !== id) {
    throw new Error('Theme Guide worksheet document ID does not match the index.');
  }
  function table(firstHeading, required, stop, matchesHeader = () => true, include = () => true) {
    const matches = rows.flatMap((row, i) => row[0] === firstHeading && matchesHeader(row) ? [i] : []);
    if (!matches.length) return null;
    if (matches.length !== 1 || required.some((value, i) =>
      !rows[matches[0]][i] || (value && rows[matches[0]][i] !== value))) {
      throw new Error(`Theme Guide ${firstHeading} table headings are invalid.`);
    }
    const headings = rows[matches[0]].slice(0, required.length);
    const entries = [];
    for (const row of rows.slice(matches[0] + 1)) {
      if (stop(row)) break;
      if (row.slice(0, required.length).some(Boolean) && include(row)) entries.push(headings.map((_, i) => row[i] || ''));
    }
    return { headings, rows: entries };
  }
  const checklist = table('Area', ['Area', null, null],
    row => Boolean(row[0] && !row.slice(1).some(Boolean)) || row[0] === 'Covered');
  if (checklist) {
    const legend = rows.slice(end, rows.findIndex(row => row[0] === 'Area'))
      .find(row => (row[0] || '').startsWith('Key:'));
    if (legend) checklist.legend = legend[0];
  }
  const coverage = table('Covered', ['Covered', 'Year', 'Curriculum area', 'Type', 'Curriculum requirement', 'Covered by Theme Guide stage / lesson'],
    row => row[0] === 'Scope and resource gaps' || row[0] === 'Stage / puzzle piece' ||
      Boolean(row[0] && !row.slice(1).some(Boolean)));
  const scope = rows.find(row => row[0] === 'Scope and resource gaps');
  const stages = table('Stage / puzzle piece', ['Stage / puzzle piece', null, null, null],
    row => row[0] === 'Year 9–10 Digital Technologies curriculum coverage' || row[0] === 'Covered',
    row => /^Year 9\b/.test(row[1] || '') && /^Year 10\b/.test(row[2] || ''),
    row => Boolean(row.slice(1, 4).some(Boolean)));
  return { overview, checklist, coverage, scope: scope ? { content: scope[1] || '', notes: scope[2] || '' } : null, stages };
}

function parseBoardGameGuide(values, id) {
  if (!Array.isArray(values) || values.length > 1000 || values.some(row => !Array.isArray(row) ||
      row.some(value => String(value).length > 10000))) throw new Error('Theme Guide worksheet is invalid or too large.');
  const rows = values.map(row => row.map(text));
  if (!rows[1]?.[0] || !rows[2]?.[0] ||
      rows.filter(row => row.includes(id)).length !== 1) {
    throw new Error('Theme Guide worksheet title, introduction or document ID is invalid.');
  }
  const headings = ['Subject Board INFO', 'AIM(S) OF Theme', 'Context and Rationale',
    'Unit Weave', 'Theme Phases', 'Context for Learning'];
  const starts = headings.map(title => rows.flatMap((row, i) => row[0] === title ? [i] : []));
  if (starts.some(indices => indices.length !== 1) ||
      starts.some((indices, i) => i && indices[0] <= starts[i - 1][0])) {
    throw new Error('Theme Guide worksheet section headings are missing or ambiguous.');
  }
  const sections = headings.map((title, i) => ({
    title,
    rows: rows.slice(starts[i][0] + 1, i + 1 < starts.length ? starts[i + 1][0] : undefined)
      .filter(row => row.some(Boolean))
  }));
  return { title: rows[1][0], metadata: rows[1].slice(1).filter(Boolean),
    introduction: rows[2][0], sections };
}

module.exports = { ID, parseThemeGuides, parseThemeWorksheet, parseBoardGameGuide };
