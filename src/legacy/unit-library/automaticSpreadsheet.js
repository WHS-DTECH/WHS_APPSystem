'use strict';

const crypto = require('node:crypto');
const { parseSources, parseUnitCatalogue, attachUnitCatalogue, parseResourceRegister, attachDriveResources } = require('./unitDetails');
const { ID: THEME_ID, parseThemeGuides, parseThemeWorksheet, parseBoardGameGuide } = require('./themeGuides');

const ID = '1vN6Z-dmAuIJeLSOaikIHuysiV4eczGwcEQHFITqrVwY';
const ACTIVITY_ID = '1ImHlV08wJ8olACNWlZm17aKd4GTkVhs5sLwHWiILD5Q';
const SCOPE = 'https://www.googleapis.com/auth/spreadsheets.readonly';
const quote = value => "'" + value.replace(/'/g, "''") + "'";
const pathwayName = name => name === 'DMI' ? 'Design, Make, and Innovate' : name;

function seal(value, secret) {
  const key = crypto.hkdfSync('sha256', Buffer.from(secret), Buffer.from('whs-unit-library'), Buffer.from('spreadsheet-oauth-v1'), 32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from('unit-library-spreadsheet'));
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
}
function unseal(value, secret) {
  const key = crypto.hkdfSync('sha256', Buffer.from(secret), Buffer.from('whs-unit-library'), Buffer.from('spreadsheet-oauth-v1'), 32);
  const bytes = Buffer.from(value, 'base64');
  const cipher = crypto.createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  cipher.setAAD(Buffer.from('unit-library-spreadsheet'));
  cipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8');
}
function parseOverview(name, values) {
  if (!Array.isArray(values) || values.length < 2 || values.length > 1001 ||
      !Array.isArray(values[0]) || values[0].length < 2 || values[0].length > 20 ||
      values[0].some(cell => !String(cell).trim())) throw new Error('A pathway sheet has invalid headings or dimensions.');
  const headings = values[0].map(String);
  const rows = values.slice(1).filter(row => row.some(cell => String(cell).trim())).map(row => {
    if (row.length > headings.length) throw new Error('A pathway sheet contains data without a heading.');
    return headings.map((_, i) => String(row[i] ?? ''));
  });
  if (!rows.length) throw new Error('A pathway sheet is empty.');
  return { name, headings, rows };
}
function parseActivityIndex(values) {
  const headings = ['Activity ID', 'Activity name', 'Year levels', 'Unit Topics', 'Activity type',
    'Delivery method', 'Priority', 'Status', 'Theme / context'];
  const fields = ['id', 'name', 'years', 'topics', 'type', 'delivery', 'priority', 'status', 'context'];
  if (!Array.isArray(values) || values.length > 1000 || values.some(row => !Array.isArray(row))) {
    throw new Error('Activity Index is invalid or too large.');
  }
  const rows = values.map(row => row.map(value => String(value ?? '').trim()));
  const matches = rows.flatMap((row, i) => headings.every((heading, j) => row[j] === heading) ? [i] : []);
  if (matches.length !== 1) throw new Error('Activity Index headings are missing or ambiguous.');
  const seen = new Set(), activities = [];
  for (const row of rows.slice(matches[0] + 1)) {
    if (!row.some(Boolean)) continue;
    if (row.length > fields.length || row.some(value => value.length > 10000) ||
        !/^[A-Za-z0-9_-]{1,60}$/.test(row[0] || '') || !row[1] || seen.has(row[0].toUpperCase())) {
      throw new Error('Activity Index contains an invalid or duplicate activity.');
    }
    seen.add(row[0].toUpperCase());
    activities.push(Object.fromEntries(fields.map((field, i) => [field, row[i] || ''])));
  }
  return activities;
}
function namesFromIndex(values) {
  if (!Array.isArray(values) || !Array.isArray(values[0])) {
    throw new Error('The Topic Index pathway header is missing.');
  }
  const columns = values[0].flatMap((cell, i) => String(cell).trim().toLowerCase() === 'pathway' ? [i] : []);
  if (columns.length !== 1) throw new Error('The Topic Index needs exactly one pathway header.');
  const column = columns[0];
  const names = [...new Set(values.slice(1).filter(row => row.some(cell => String(cell).trim()))
    .flatMap(row => String(row[column] || '').split(';').map(part => pathwayName(part.trim()))))];
  if (!names.length || names.length > 50 || names.some(name => !name)) throw new Error('The Topic Index has invalid pathways.');
  return names;
}

function topicSpreadsheetLinks(grid, details) {
  const sheet = grid?.sheets?.find(item => item.properties?.title === 'Topic Index');
  const rows = sheet?.data?.[0]?.rowData;
  if (!Array.isArray(rows) || !rows.length || rows.length > 1001) throw new Error('Topic Index links could not be read.');
  const headings = rows[0].values || [];
  const columns = ['Topic ID', 'Topics', 'Topic Spreadsheet'].map(name => {
    const matches = headings.flatMap((cell, i) => String(cell?.formattedValue || '').trim().toLowerCase() === name.toLowerCase() ? [i] : []);
    if (matches.length !== 1) throw new Error(`Topic Index needs one ${name} header.`);
    return matches[0];
  });
  const byId = new Map(details.map(item => [item.id, item]));
  const links = new Map(), seen = new Set();
  for (const row of rows.slice(1)) {
    const cells = row.values || [];
    const id = String(cells[columns[0]]?.formattedValue || '').trim().toUpperCase();
    if (!id) continue;
    const item = byId.get(id);
    if (!item || seen.has(id) || String(cells[columns[1]]?.formattedValue || '').trim() !== item.unit) {
      throw new Error('Topic Index changed while reading spreadsheet links. Retry.');
    }
    seen.add(id);
    const cell = cells[columns[2]] || {};
    if (!cell.formattedValue && !cell.hyperlink) continue;
    let url;
    try { url = new URL(cell.hyperlink); } catch { throw new Error(`Topic ${id} has an invalid spreadsheet link.`); }
    const match = url.pathname.match(/^\/spreadsheets\/d\/([a-zA-Z0-9_-]+)(?:\/|$)/);
    if (url.protocol !== 'https:' || url.host !== 'docs.google.com' || url.username || url.password || !match) {
      throw new Error(`Topic ${id} has an invalid spreadsheet link.`);
    }
    if (links.has(item.unit) && links.get(item.unit) !== match[1]) {
      throw new Error(`Topic ${item.unit} has conflicting spreadsheet links.`);
    }
    links.set(item.unit, match[1]);
  }
  if (seen.size !== details.length) throw new Error('Topic Index changed while reading spreadsheet links. Retry.');
  return links;
}

function topicGuideIndex(values, topic) {
  if (!Array.isArray(values) || values.length > 1000 || values.some(row => !Array.isArray(row))) {
    throw new Error('Topic spreadsheet Index is invalid.');
  }
  const row = values.find(item => String(item[1] || '').trim() === 'Topic');
  if (!row || String(row[3] || '').trim().toLowerCase() !== topic.trim().toLowerCase()) {
    throw new Error('Topic spreadsheet Index does not match the topic.');
  }
  const header = values.findIndex(item => item[1] === 'Document ID' && item[2] === 'Document type' &&
    item[3] === 'Title' && item[5] === 'Worksheet name');
  if (header < 0) throw new Error('Topic spreadsheet Index headings are missing.');
  const guides = values.slice(header + 1).filter(item => ['Topic Guide', 'Topic Overview'].includes(item[2]));
  if (guides.length !== 1 || String(guides[0][3] || '').trim().toLowerCase() !== topic.trim().toLowerCase() ||
      typeof guides[0][1] !== 'string' || !guides[0][1].trim() ||
      typeof guides[0][5] !== 'string' || !guides[0][5].trim()) {
    throw new Error('Topic spreadsheet needs one matching Topic Overview.');
  }
  return { id: guides[0][1].trim(), sheet: guides[0][5].trim(), status: String(guides[0][6] || '').trim(),
    subtopics: values.slice(header + 1).filter(item => item[2] === 'Sub-topic Overview').map(item => ({
      id: String(item[1] || '').trim(), title: String(item[3] || '').trim(),
      sheet: String(item[5] || '').trim(), status: String(item[6] || '').trim()
    })),
    units: values.slice(header + 1).filter(item => item[2] === 'Unit Plan').map(item => ({
      id: String(item[1] || '').trim(), title: String(item[3] || '').trim(),
      years: String(item[4] || '').trim(), sheet: String(item[5] || '').trim(), status: String(item[6] || '').trim()
    })) };
}

function relationshipRows(relationships) {
  if (!Array.isArray(relationships) || relationships.length > 1000 ||
      relationships.some(row => !Array.isArray(row))) throw new Error('Topic relationships are invalid.');
  const headers = relationships.flatMap((row, i) =>
    (row[0] === 'Parent document ID' && row[1] === 'Child document ID') ||
    (row[0] === 'Parent ID' && row[1] === 'Child ID') ? [i] : []);
  if (headers.length !== 1) throw new Error('Topic relationship headings are missing or ambiguous.');
  return relationships.slice(headers[0] + 1);
}

function subtopicGuideIndex(guide, relationships, name) {
  const rows = relationshipRows(relationships);
  const candidates = guide.subtopics.filter(item => item.title.toLowerCase() === name.trim().toLowerCase());
  if (!candidates.length) return null;
  if (candidates.length !== 1 || !candidates[0].id ||
      guide.subtopics.filter(item => item.id === candidates[0].id).length !== 1 ||
      rows.filter(row => row[0] === guide.id && row[1] === candidates[0].id).length !== 1) {
    throw new Error('Sub-topic Overview is ambiguous or not linked to the Topic Overview.');
  }
  if (!candidates[0].sheet && candidates[0].status.toLowerCase() !== 'planned') {
    throw new Error('Sub-topic Overview has no worksheet.');
  }
  return candidates[0];
}

function linkedUnitPlanIndex(guide, relationships, parent, years) {
  const normaliseYears = value => {
    const match = String(value).trim().replace(/^years?\s*/i, '').replace(/[–—]/g, '-')
      .match(/^(\d{1,2})(?:\s*-\s*(\d{1,2}))?$/);
    if (!match) return '';
    const first = Number(match[1]), last = Number(match[2] || match[1]);
    return first >= 1 && last <= 13 && first <= last ? `${first}-${last}` : '';
  };
  const rows = relationshipRows(relationships);
  const yearKey = normaliseYears(years);
  if (!yearKey) throw new Error('Unit Plan year group is invalid.');
  const candidates = guide.units.filter(item => normaliseYears(item.years) === yearKey &&
    rows.some(row => row[0] === parent.id && row[1] === item.id));
  if (!candidates.length) return null;
  if (candidates.length !== 1 || !candidates[0].id || !candidates[0].sheet ||
      guide.units.filter(item => item.id === candidates[0].id).length !== 1 ||
      rows.filter(row => row[0] === parent.id && row[1] === candidates[0].id).length !== 1) {
    throw new Error('Unit Plan is ambiguous or has an invalid relationship.');
  }
  return candidates[0];
}

function topicGuideSections(values, includeGuidance = false) {
  if (!Array.isArray(values) || values.length > 1000 || values.some(row => !Array.isArray(row) ||
      row.some(cell => String(cell).length > 10000))) throw new Error('Topic Guide is invalid or too large.');
  const header = values.findIndex(row => row[0] === 'Section / field' && row[1] === 'Content');
  if (header < 0) throw new Error('Topic Guide headings are missing.');
  const sections = values.slice(header + 1).flatMap(row => {
    const title = String(row[0] || '').trim(), content = String(row[1] || '').trim();
    if (content && !title) throw new Error('Topic Guide content has no section heading.');
    const guidance = String(row[2] || '').trim();
    return title && content ? [{ title, content, ...(includeGuidance && guidance ? { guidance } : {}) }] : [];
  });
  if (!sections.length) throw new Error('Topic Guide has no content.');
  return sections;
}

function createAutomaticSpreadsheet({ pool, store, clientId, clientSecret, sessionSecret, baseUrl, basePath = '', fetchImpl = fetch }) {
  const configured = Boolean(clientId && clientSecret && sessionSecret && baseUrl);
  const callback = configured ? new URL(basePath + '/api/unit-index/automatic/callback', baseUrl).href : null;
  let running = false;
  async function google(url, options = {}) {
    const response = await fetchImpl(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new Error(`Google request failed (HTTP ${response.status}).`);
    return response.json();
  }
  async function token(values) {
    return google('https://oauth2.googleapis.com/token', { method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...values }).toString() });
  }
  async function batch(accessToken, ranges, spreadsheetId = ID) {
    const query = new URLSearchParams();
    ranges.forEach(range => query.append('ranges', range));
    const response = await google(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values:batchGet?${query}`, {
      headers: { Authorization: 'Bearer ' + accessToken }
    });
    if (!Array.isArray(response.valueRanges) || response.valueRanges.length !== ranges.length) {
      throw new Error('Google returned an incomplete spreadsheet.');
    }
    return response.valueRanges.map(range => range.values);
  }
  async function collectTopicPlans(accessToken, spreadsheetId, topic, guide, relationships) {
    const rows = relationshipRows(relationships);
    const url = `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;
    const plans = [];
    for (const entry of guide.units) {
      const plan = { id: entry.id, title: entry.title, years: entry.years, status: entry.status,
        topic, subtopic: null, url };
      try {
        if (!/^[A-Za-z0-9_-]{1,100}$/.test(entry.id) || !entry.title || !entry.years || !entry.sheet ||
            guide.units.filter(item => item.id === entry.id).length !== 1) {
          throw new Error('Unit Plan index entry is invalid or duplicated.');
        }
        const parents = [guide, ...guide.subtopics].filter(parent =>
          rows.some(row => row[0] === parent.id && row[1] === entry.id));
        if (parents.length !== 1 || rows.filter(row => row[0] === parents[0].id && row[1] === entry.id).length !== 1) {
          throw new Error('Unit Plan parent relationship is missing or ambiguous.');
        }
        if (parents[0] !== guide) {
          const subtopic = subtopicGuideIndex(guide, relationships, parents[0].title);
          if (!subtopic || subtopic.id !== parents[0].id) throw new Error('Unit Plan sub-topic relationship is invalid.');
          plan.subtopic = subtopic.title;
        } else plan.subtopic = '';
        const [values] = await batch(accessToken, [`${quote(entry.sheet)}!B1:D1000`], spreadsheetId);
        plan.sections = topicGuideSections(values, true);
      } catch (error) {
        console.error(`Unit Plan sync failed for ${topic} / ${entry.id || '(missing ID)'}.`, error.message);
        plan.issue = 'Unable to load or identify this Unit Plan. Check the topic spreadsheet index and relationships.';
      }
      plans.push(plan);
    }
    return plans;
  }
  async function snapshot(accessToken) {
    const [index] = await batch(accessToken, [quote('Topic Index')]);
    const names = namesFromIndex(index);
    const ranges = ['Topic Index', 'Topic Gaps', 'HUB Topics & Lessons', 'HUB Kit Activities',
      'Drive Content Audit', 'Operational HUB Audit', ...names].map(quote);
    const values = await batch(accessToken, ranges);
    const confirmedNames = namesFromIndex(values[0]);
    if (JSON.stringify(names) !== JSON.stringify(confirmedNames)) throw new Error('Pathways changed during the sync. Retry.');
    const gridQuery = new URLSearchParams({
      fields: 'sheets(properties(title),data(rowData(values(formattedValue,hyperlink))))'
    });
    gridQuery.append('ranges', "'Unit Index'!A1:F5002");
    gridQuery.append('ranges', "'Topic Index'!A1:ZZ1001");
    gridQuery.append('ranges', "'Drive Resource Register'!A1:ZZ5002");
    const grid = await google(`https://sheets.googleapis.com/v4/spreadsheets/${ID}?${gridQuery}`, {
      headers: { Authorization: 'Bearer ' + accessToken }
    });
    const catalogue = parseUnitCatalogue({ sheets: grid.sheets?.filter(sheet => sheet.properties?.title === 'Unit Index') });
    const details = attachDriveResources(attachUnitCatalogue(parseSources({ index: values[0], gaps: values[1],
      hub: values[2], kits: values[3], drive: values[4], audit: values[5] }), catalogue),
    values[4], parseResourceRegister(grid));
    const links = topicSpreadsheetLinks(grid, details);
    const guides = new Map(), subtopicGuides = new Map(), unitPlans = new Map(), checkedTopicPlans = new Set();
    const catalog = new Map([...new Set(details.map(item => item.unit))].map(topic =>
      [topic, { topic, plans: [], error: 'No topic spreadsheet is linked in the Topic Index.' }]));
    function savedPlan(topic, plan) {
      const entries = catalog.get(topic).plans.filter(item => item.id === plan.id);
      if (entries.length !== 1 || entries[0].issue || !Array.isArray(entries[0].sections)) {
        throw new Error('Unit Plan content could not be verified.');
      }
      return { url: entries[0].url, documentId: plan.id, status: plan.status, sections: entries[0].sections };
    }
    for (const [topic, id] of links) {
      const url = `https://docs.google.com/spreadsheets/d/${id}/edit`;
      try {
        const [indexValues] = await batch(accessToken, ["'Index'!A1:H1000"], id);
        const guide = topicGuideIndex(indexValues, topic);
        try {
          const [guideValues] = await batch(accessToken, [`${quote(guide.sheet)}!B1:C1000`], id);
          guides.set(topic, { url, status: guide.status, sections: topicGuideSections(guideValues) });
        } catch (error) {
          console.error(`Topic Overview sync failed for ${topic}.`, error.message);
          guides.set(topic, { url, error: 'Unable to load the Topic Overview. Check spreadsheet access and format.' });
        }
        catalog.set(topic, { topic, plans: [] });
        const subtopics = [...new Set(details.filter(item => item.unit === topic && item.subtopic).map(item => item.subtopic))];
        const topicItems = details.filter(item => item.unit === topic && !item.subtopic);
        if (guide.units.length || (guide.subtopics.length && subtopics.length) || topicItems.length) {
          let relationships;
          try {
            [relationships] = await batch(accessToken, ["'Relationships'!B1:E1000"], id);
          } catch (error) {
            console.error(`Topic relationships sync failed for ${topic}.`, error.message);
          }
          try {
            catalog.set(topic, { topic, plans: await collectTopicPlans(accessToken, id, topic, guide, relationships) });
          } catch (error) {
            console.error(`Topic Unit Plan index sync failed for ${topic}.`, error.message);
            catalog.set(topic, { topic, plans: [], error: 'Unable to read Unit Plan relationships from the topic spreadsheet.' });
          }
          for (const item of topicItems) {
            try {
              const plan = linkedUnitPlanIndex(guide, relationships, guide, item.years);
              if (plan) unitPlans.set(item.id, savedPlan(topic, plan));
              checkedTopicPlans.add(item.id);
            } catch (error) {
              console.error(`Unit Plan sync failed for ${topic} / ${item.years}.`, error.message);
              unitPlans.set(item.id, { url, error: 'Unable to load the Unit Plan. Check spreadsheet access, index and relationships.' });
            }
          }
          for (const name of subtopics) {
            try {
              const entry = subtopicGuideIndex(guide, relationships, name);
              if (!entry) continue;
              if (!entry.sheet) {
                subtopicGuides.set(JSON.stringify([topic, name]), { url, status: entry.status, planned: true });
                continue;
              }
              const [subtopicValues] = await batch(accessToken, [`${quote(entry.sheet)}!B1:C1000`], id);
              subtopicGuides.set(JSON.stringify([topic, name]), { url, status: entry.status, sections: topicGuideSections(subtopicValues) });
              for (const item of details.filter(row => row.unit === topic && row.subtopic === name)) {
                try {
                  const plan = linkedUnitPlanIndex(guide, relationships, entry, item.years);
                  if (!plan) continue;
                  unitPlans.set(item.id, savedPlan(topic, plan));
                } catch (error) {
                  console.error(`Unit Plan sync failed for ${topic} / ${name} / ${item.years}.`, error.message);
                  unitPlans.set(item.id, { url, error: 'Unable to load the Unit Plan. Check spreadsheet access, index and relationships.' });
                }
              }
            } catch (error) {
              console.error(`Sub-topic Overview sync failed for ${topic} / ${name}.`, error.message);
              subtopicGuides.set(JSON.stringify([topic, name]), { url, error: 'Unable to load the Sub-topic Overview. Check spreadsheet access, index and relationships.' });
              for (const item of details.filter(row => row.unit === topic && row.subtopic === name)) {
                unitPlans.set(item.id, { url, error: 'Unable to load the Unit Plan. Check spreadsheet access, index and relationships.' });
              }
            }
          }
        }
      } catch (error) {
        console.error(`Topic Overview sync failed for ${topic}. Check spreadsheet access and format.`, error.message);
        catalog.set(topic, { topic, plans: [], error: 'Unable to read Unit Plans from the topic spreadsheet.' });
        guides.set(topic, { url, error: 'Unable to load the Topic Overview. Check spreadsheet access and format.' });
        for (const item of details.filter(item => item.unit === topic)) {
          if (item.subtopic) subtopicGuides.set(JSON.stringify([topic, item.subtopic]), { url, error: 'Unable to load the Sub-topic Overview. Check spreadsheet access and format.' });
          unitPlans.set(item.id, { url, error: 'Unable to load the Unit Plan. Check spreadsheet access and format.' });
        }
      }
    }
    for (const item of details) {
      item.topicGuide = guides.get(item.unit) || null;
      item.subtopicGuide = subtopicGuides.get(JSON.stringify([item.unit, item.subtopic])) || null;
      item.spreadsheetUnitPlan = unitPlans.get(item.id) || null;
      item.topicPlanChecked = checkedTopicPlans.has(item.id);
    }
    const topicUnitPlans = [...catalog.values()];
    const topicPlans = topicUnitPlans.flatMap(item => item.plans);
    return { rows: details.map(({ id, years, unit, pathway, subtopic }) => ({ id, years, unit, pathway, subtopic })),
      details, topicUnitPlans, topicPlans, overviews: names.map((name, i) => parseOverview(name, values[i + 6])) };
  }
  async function themeSnapshot(accessToken, data) {
    const [relationships] = await batch(accessToken, ["'Relationships'!B1:E1000"], THEME_ID);
    const query = new URLSearchParams({
      fields: 'sheets(properties(title),data(rowData(values(formattedValue,hyperlink))))'
    });
    query.append('ranges', "'Theme Guide Index'!A1:H1000");
    const grid = await google(`https://sheets.googleapis.com/v4/spreadsheets/${THEME_ID}?${query}`, {
      headers: { Authorization: 'Bearer ' + accessToken }
    });
    const metadata = await google(`https://sheets.googleapis.com/v4/spreadsheets/${THEME_ID}?fields=sheets(properties(title,sheetId))`, {
      headers: { Authorization: 'Bearer ' + accessToken }
    });
    if (!Array.isArray(metadata.sheets)) throw new Error('Theme Guide worksheet names could not be read.');
    const guides = parseThemeGuides(grid, relationships, data.topicPlans, metadata.sheets);
    const names = new Set(metadata.sheets.map(sheet => sheet.properties?.title).filter(Boolean));
    const worksheets = guides.filter(guide => {
      if (guide.id === 'TH-STREAM-SPACE-ASTRONOMY' && guide.worksheet === 'TH - STREAM Space-Astronomy') {
        return false;
      }
      if (names.has(guide.worksheet)) return true;
      if (guide.url.startsWith(`https://docs.google.com/spreadsheets/d/${THEME_ID}/`)) {
        throw new Error(`Theme Guide worksheet is missing: ${guide.id}.`);
      }
      return false;
    });
    if (worksheets.length) {
      const boardGame = worksheets.find(guide => guide.id === 'TH-DTECH-WHS-BOARD-GAME' &&
        guide.worksheet === 'TH - WHS Board Game');
      const requests = worksheets.map(guide => ({ guide, type: guide === boardGame ? 'guide' : 'plan', name: guide.worksheet }));
      const sheets = await batch(accessToken, requests.map(request =>
        `${quote(request.name)}!${request.type === 'guide' ? 'A1:E1000' : 'B1:H1000'}`), THEME_ID);
      requests.forEach((request, i) => {
        if (request.type === 'guide') {
          const sheet = metadata.sheets.find(entry => entry.properties?.title === request.name);
          if (!Number.isInteger(sheet?.properties?.sheetId)) throw new Error('WHS Board Game guide worksheet ID is missing.');
          request.guide.guideDetails = parseBoardGameGuide(sheets[i], request.guide.id);
          request.guide.guideUrl = `https://docs.google.com/spreadsheets/d/${THEME_ID}/edit#gid=${sheet.properties.sheetId}`;
        } else request.guide.details = parseThemeWorksheet(sheets[i], request.guide.id);
      });
    }
    return guides;
  }
  async function run() {
    if (!configured || running) return;
    running = true;
    let client;
    let connection;
    try {
      client = await pool.connect();
      const lock = await client.query('SELECT pg_try_advisory_lock(1377474882) AS locked');
      if (!lock.rows[0].locked) return;
      connection = (await client.query('SELECT owner_id, connection_id, encrypted_token FROM library_spreadsheet_connection WHERE singleton = TRUE')).rows[0];
      if (!connection) return;
      await client.query('UPDATE library_spreadsheet_connection SET last_attempt = NOW() WHERE singleton = TRUE AND connection_id = $1', [connection.connection_id]);
      const current = await store.read();
      const refresh = unseal(connection.encrypted_token, sessionSecret);
      const result = await token({ grant_type: 'refresh_token', refresh_token: refresh });
      if (typeof result.access_token !== 'string' || !result.access_token) throw new Error('Google did not renew spreadsheet access.');
      const data = await snapshot(result.access_token);
      await store.apply(data.rows, current.revision, connection.owner_id, data.overviews, data.details,
        connection.connection_id, data.topicUnitPlans);
      try {
        await store.saveThemeGuides(await themeSnapshot(result.access_token, data), connection.connection_id);
      } catch (error) {
        console.error('Theme Guide sync failed. Check spreadsheet access and format.', error.message);
        await store.failThemeGuides(connection.connection_id);
      }
      try {
        const [values] = await batch(result.access_token, ["'Activity Index'!B1:J1000"], ACTIVITY_ID);
        await store.saveLessonActivities(parseActivityIndex(values), connection.connection_id);
      } catch (error) {
        console.error('Lesson Activity sync failed. Check spreadsheet access and format.', error.message);
        await store.failLessonActivities(connection.connection_id);
      }
    } catch (error) {
      console.error('Automatic spreadsheet sync failed. Check Google access, spreadsheet headers and server configuration.');
      if (connection) {
        try { await store.failThemeGuides(connection.connection_id); }
        catch (themeError) { console.error('Theme Guide sync error could not be saved.', themeError.message); }
        try { await store.failLessonActivities(connection.connection_id); }
        catch (activityError) { console.error('Lesson Activity sync error could not be saved.', activityError.message); }
        await pool.query(`UPDATE library_spreadsheet_connection SET last_error = $2
          WHERE singleton = TRUE AND connection_id = $1`, [connection.connection_id,
          'Automatic spreadsheet sync failed. Check Google access and spreadsheet headers, then reconnect if needed.']);
      }
    } finally {
      if (client) {
        try { await client.query('SELECT pg_advisory_unlock(1377474882)'); }
        catch { console.error('Spreadsheet sync lock could not be released; discarding database connection.'); client.release(true); client = null; }
        if (client) client.release();
      }
      running = false;
    }
  }
  function start(req) {
    if (!configured) throw Object.assign(new Error('Automatic spreadsheet sync is not configured.'), { status: 503 });
    const state = crypto.randomBytes(32).toString('base64url');
    const verifier = crypto.randomBytes(32).toString('base64url');
    req.session.spreadsheetAuth = { state, verifier, owner: req.user.id, started: Date.now() };
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    const values = { client_id: clientId, redirect_uri: callback, response_type: 'code', scope: SCOPE,
      access_type: 'offline', prompt: 'consent', state,
      code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' };
    Object.entries(values).forEach(([name, value]) => url.searchParams.set(name, value));
    return url.href;
  }
  async function finish(req) {
    if (!configured) throw Object.assign(new Error('Automatic spreadsheet sync is not configured.'), { status: 503 });
    const pending = req.session.spreadsheetAuth;
    delete req.session.spreadsheetAuth;
    await new Promise((resolve, reject) => req.session.save(error => error ? reject(error) : resolve()));
    if (!pending || pending.owner !== req.user.id || Date.now() - pending.started > 600000 ||
        typeof req.query.state !== 'string' || req.query.state !== pending.state ||
        typeof req.query.code !== 'string' || !req.query.code) {
      throw Object.assign(new Error('Google authorisation expired or was denied. Start again.'), { status: 400 });
    }
    const result = await token({ grant_type: 'authorization_code', code: req.query.code, redirect_uri: callback, code_verifier: pending.verifier });
    if (typeof result.refresh_token !== 'string' || !result.refresh_token ||
        typeof result.access_token !== 'string' || !result.access_token) {
      throw Object.assign(new Error('Google did not grant ongoing access. Retry and approve access.'), { status: 400 });
    }
    await snapshot(result.access_token);
    await pool.query(`INSERT INTO library_spreadsheet_connection (singleton, owner_id, connection_id, encrypted_token)
      VALUES (TRUE, $1, $2, $3) ON CONFLICT (singleton) DO UPDATE SET owner_id = EXCLUDED.owner_id,
      connection_id = EXCLUDED.connection_id, encrypted_token = EXCLUDED.encrypted_token,
      last_attempt = NULL, last_success = NULL, last_error = NULL`,
    [req.user.id, crypto.randomUUID(), seal(result.refresh_token, sessionSecret)]);
    await run();
  }
  async function disconnect() {
    await pool.query('DELETE FROM library_spreadsheet_connection WHERE singleton = TRUE');
  }
  return { configured, start, finish, run, snapshot, disconnect };
}

module.exports = { createAutomaticSpreadsheet, parseOverview, parseActivityIndex, namesFromIndex, topicSpreadsheetLinks, topicGuideIndex, subtopicGuideIndex, linkedUnitPlanIndex, topicGuideSections, seal, unseal };
