'use strict';

const expected = {
  index: ['Topic ID', 'Years', 'Topics', 'Role in 2027', 'Pathway', 'Topic plan status', 'Resource evidence', 'HUB status (audit snapshot)', 'Topic gap rows', 'Next action'],
  gaps: ['Year', 'Pathway', 'Topic', 'Type', 'Curriculum statement / note', 'Page', 'Curriculum PDF', 'Existing resource names (prior audit)', 'Direct file URL', 'Evidence status', 'Development action', 'Prior audit source', 'Trello'],
  hub: ['Course', 'Type', 'Title', 'Topic / kit ID', 'Sequence', 'Page status', 'Direct link', 'Topic plan link', 'Development / adaptation'],
  kits: ['Course', 'Type', 'Title', 'Topic / kit ID', 'Sequence', 'Page status', 'Direct link', 'Topic plan link'],
  drive: ['Topic', 'Resource', 'Direct source', 'Observed teaching content (text review)', 'Development / verification action', 'Evidence level'],
  audit: ['Area', 'Evidence', 'Operational URL', 'Limitations']
};
const text = value => String(value ?? '').trim();
const key = value => text(value).toLocaleLowerCase();

function parseUnitCatalogue(response) {
  const sheets = response?.sheets;
  if (!Array.isArray(sheets) || sheets.length !== 1 || sheets[0]?.properties?.title !== 'Unit Index' ||
      !Array.isArray(sheets[0]?.data) || sheets[0].data.length !== 1 ||
      !Array.isArray(sheets[0].data[0]?.rowData)) {
    throw new Error('Unit Index could not be read.');
  }
  const rows = sheets[0].data[0].rowData;
  const headings = ['Pathway', 'Topic', 'Unit Plan', 'Lessons', 'Activities', 'HUB2 link evidence'];
  if (!rows.length || rows.length > 5001 || headings.some((name, i) => key(rows[0]?.values?.[i]?.formattedValue) !== key(name))) {
    throw new Error('Unit Index has missing or changed headers, or too many rows.');
  }
  const cell = value => {
    const title = text(value?.formattedValue), url = text(value?.hyperlink);
    if (title.length > 10000 || url.length > 10000 || (url && !title)) throw new Error('Unit Index contains invalid data.');
    if (url) {
      let parsed;
      try { parsed = new URL(url); } catch { throw new Error('Unit Index contains an invalid link.'); }
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error('Unit Index contains an unsafe link.');
    }
    return { title, url };
  };
  return rows.slice(1).flatMap(row => {
    if (!Array.isArray(row.values)) {
      if (row.values === undefined) return [];
      throw new Error('Unit Index contains an invalid row.');
    }
    const values = Array.from({ length: 6 }, (_, i) => cell(row.values[i]));
    if (values.every(value => !value.title && !value.url)) return [];
    if (!values[0].title || !values[1].title || !values[2].title) {
      throw new Error('Unit Index rows need a pathway, topic and unit plan.');
    }
    return [{ pathway: values[0].title, topic: values[1].title, unit: values[2],
      lesson: values[3], activity: values[4], evidence: values[5].title }];
  });
}

function attachUnitCatalogue(details, catalogue) {
  const pathwayName = name => key(name) === 'dmi' ? 'design, make, and innovate' : key(name);
  const owners = new Map();
  for (const item of details) {
    for (const name of new Set([key(item.unit), key(item.subtopic)].filter(Boolean))) {
      if (!owners.has(name)) owners.set(name, new Set());
      owners.get(name).add(item);
    }
  }
  return details.map(item => ({ ...item, unitPlans: catalogue.filter(row =>
    (key(row.topic) === key(item.unit) &&
      item.pathway.split(';').some(part => pathwayName(part) === pathwayName(row.pathway))) ||
    (item.subtopic && key(row.topic) === key(item.subtopic) && owners.get(key(item.subtopic))?.size === 1)) }));
}

function parseResourceRegister(response) {
  const sheet = response?.sheets?.find(item => item.properties?.title === 'Drive Resource Register');
  const rows = sheet?.data?.[0]?.rowData;
  if (!Array.isArray(rows) || !rows.length || rows.length > 5001) throw new Error('Drive Resource Register could not be read.');
  const headings = rows[0].values || [];
  const columns = ['Topic', 'Resource', 'Type', 'Direct Google Drive link', 'Audit action', 'Evidence status', 'Sub-topic']
    .map(name => {
      const matches = headings.flatMap((cell, i) => key(cell?.formattedValue) === key(name) ? [i] : []);
      if (matches.length !== 1) throw new Error(`Drive Resource Register needs one ${name} header.`);
      return matches[0];
    });
  return rows.slice(1).flatMap(row => {
    const cells = row.values || [];
    const values = columns.map(i => text(cells[i]?.formattedValue));
    const url = text(cells[columns[3]]?.hyperlink) || (/^[a-z][a-z0-9+.-]*:/i.test(values[3]) ? values[3] : '');
    if (values.some(value => value.length > 10000) || url.length > 10000) throw new Error('Drive Resource Register contains oversized data.');
    if (!values.some(Boolean) && !url) return [];
    if (!values[0] || !values[1]) throw new Error('Drive Resource Register needs a topic and resource name.');
    return [{ topic: values[0], title: values[1], type: values[2], url,
      registerAction: values[4], registerStatus: values[5], subtopic: values[6] }];
  });
}

function attachDriveResources(details, auditValues, register) {
  const audit = checked(auditValues, expected.drive, 'Drive Content Audit');
  const subtopicColumns = audit[0].flatMap((name, i) => key(name) === 'sub-topic' ? [i] : []);
  if (subtopicColumns.length > 1) throw new Error('Drive Content Audit has ambiguous Sub-topic headers.');
  const scopes = new Map(), aliases = new Map();
  const scopeId = (topic, subtopic) => JSON.stringify([key(topic), key(subtopic)]);
  const addAlias = (name, id) => {
    if (!name) return;
    if (!aliases.has(name)) aliases.set(name, new Set());
    aliases.get(name).add(id);
  };
  for (const item of details) {
    const topicId = scopeId(item.unit, '');
    const subtopicId = item.subtopic ? scopeId(item.unit, item.subtopic) : topicId;
    scopes.set(topicId, true);
    if (item.subtopic) scopes.set(subtopicId, true);
    addAlias(key(item.subtopic), subtopicId);
    for (const gap of item.gaps) addAlias(key(gap.unit), subtopicId);
  }
  const rows = audit.slice(1).filter(row => row.some(Boolean)).map(row => {
    if (!row[0] || !row[1]) throw new Error('Drive Content Audit needs a topic and resource name.');
    return { topic: row[0], title: row[1], url: row[2], description: row[3], action: row[4], status: row[5],
      subtopic: subtopicColumns.length ? row[subtopicColumns[0]] || '' : '' };
  }).concat(register);
  const groups = new Map(), unassigned = new Map();
  for (const row of rows) {
    const exact = scopeId(row.topic, row.subtopic);
    let target = scopes.has(exact) ? exact : '';
    if (!target && !row.subtopic) {
      const possible = aliases.get(key(row.topic));
      if (possible?.size === 1) target = [...possible][0];
    }
    const list = target ? groups : unassigned;
    if (target && !list.has(target)) list.set(target, new Map());
    const records = target ? list.get(target) : list;
    const identity = row.url ? JSON.stringify([key(row.topic), key(row.subtopic), key(row.title), row.url]) :
      JSON.stringify([key(row.topic), key(row.subtopic), key(row.title), row.type ? 'register' : 'audit']);
    const existing = records.get(identity);
    if (existing) {
      for (const field of ['description', 'action', 'status', 'type', 'registerAction', 'registerStatus']) {
        if (row[field]) existing[field] = row[field];
      }
    } else records.set(identity, { ...row });
  }
  return details.map(item => ({ ...item,
    topicResources: [...(groups.get(scopeId(item.unit, ''))?.values() || [])],
    subtopicResources: item.subtopic ? [...(groups.get(scopeId(item.unit, item.subtopic))?.values() || [])] : [],
    unassignedResources: [...unassigned.values()]
  }));
}

function checked(values, headers, name) {
  if (!Array.isArray(values) || !Array.isArray(values[0]) ||
      headers.some((header, i) => key(values[0][i]) !== key(header)) || values.length > 5001) {
    throw new Error(`${name} has missing or changed headers, or too many rows.`);
  }
  return values.map(row => {
    if (!Array.isArray(row) || row.some(cell => String(cell).length > 10000)) {
      throw new Error(`${name} contains invalid or oversized data.`);
    }
    return row.map(text);
  });
}

function parseSources(ranges) {
  if (!Array.isArray(ranges.index) || !Array.isArray(ranges.index[0])) throw new Error('Topic Index is missing.');
  const headings = [...expected.index, 'Sub-topic'];
  const columns = headings.map(name => {
    const matches = ranges.index[0].flatMap((heading, i) => key(heading) === key(name) ? [i] : []);
    if (!matches.length || matches.length > (key(name) === 'resource evidence' ? 2 : 1)) {
      throw new Error(`Topic Index needs an unambiguous ${name} header.`);
    }
    return matches[0];
  });
  if (ranges.index.length > 5001 || ranges.index.some(row => !Array.isArray(row) ||
      row.some(cell => String(cell).length > 10000))) throw new Error('Topic Index contains invalid or oversized data.');
  const index = ranges.index.map(row => columns.map(i => text(row[i])));
  const gaps = checked(ranges.gaps, expected.gaps, 'Topic Gaps');
  const hub = checked(ranges.hub, expected.hub, 'HUB Topics & Lessons');
  const kits = checked(ranges.kits, expected.kits, 'HUB Kit Activities');
  const drive = checked(ranges.drive, expected.drive, 'Drive Content Audit');
  const audit = checked(ranges.audit, expected.audit, 'Operational HUB Audit');
  const subtopicColumn = headings.length - 1;
  const units = index.slice(1).filter(row => row.some(Boolean));
  const ids = new Set();
  for (const row of units) {
    if (!/^[A-Za-z0-9_-]{1,60}$/.test(row[0]) || ids.has(row[0].toUpperCase()) ||
        !row[1] || !row[2] || !row[4]) throw new Error('Topic Index contains an invalid or duplicate topic.');
    ids.add(row[0].toUpperCase());
  }
  if (!units.length || units.length > 1000) throw new Error('Topic Index must contain between 1 and 1000 topics.');
  const gapNames = new Map();
  const details = units.map(row => {
    const ref = row[8] || '';
    let selected = [];
    if (/^\d+(?:\s*,\s*\d+)*$/.test(ref)) {
      const numbers = ref.split(',').map(Number);
      if (new Set(numbers).size !== numbers.length || numbers.some(n => n < 2 || n > gaps.length || !gaps[n - 1]?.[2])) {
        throw new Error(`Unit ${row[0]} has invalid gap row references.`);
      }
      selected = numbers.map(n => gaps[n - 1]);
    } else if (/\d|#(?:REF|ERROR|N\/A)/i.test(ref)) {
      throw new Error(`Unit ${row[0]} has invalid gap row references.`);
    }
    const names = new Set([key(row[2]), key(row[subtopicColumn]), ...selected.map(gap => key(gap[2]))].filter(Boolean));
    for (const name of names) {
      if (!gapNames.has(name)) gapNames.set(name, []);
      gapNames.get(name).push(row[0].toUpperCase());
    }
    return { id: row[0].toUpperCase(), years: row[1], unit: row[2], pathway: row[4],
      subtopic: row[subtopicColumn] || '',
      summary: { role: row[3], plan: row[5], resources: row[6], hub: row[7], gapReference: ref, nextAction: row[9] },
      gaps: selected.map(gap => ({ year: gap[0], pathway: gap[1], unit: gap[2], type: gap[3],
        statement: gap[4], page: gap[5], source: gap[6], resources: gap[7], status: gap[9], action: gap[10] })),
      drive: [], hub: [], audit: [] };
  });
  const sourceNames = new Map();
  for (const item of details) {
    for (const name of new Set([key(item.unit), key(item.subtopic)].filter(Boolean))) {
      if (!sourceNames.has(name)) sourceNames.set(name, []);
      sourceNames.get(name).push(item.id);
    }
  }
  for (const item of details) {
    const sourceName = key(item.subtopic || item.unit);
    item.drive = drive.slice(1).filter(row => {
      const owners = gapNames.get(key(row[0])) || [];
      return owners.length === 1 && owners[0] === item.id;
    }).map(row => ({ title: row[1], url: row[2], description: row[3], action: row[4], status: row[5] }));
    item.audit = audit.slice(1).filter(row => row[0].startsWith(item.id + ' ') ||
      (item.id === 'J02' && sourceName === 'binary & data' && /^Binary (?:Lesson \d+:|additional lesson cards)/.test(row[0])) ||
      (item.id === 'X02' && key(item.unit) === 'licence kits' && row[0] === 'Search Kit activity sample'))
      .map(row => ({ title: row[0], description: row[1], url: row[2], limitations: row[3] }));
    const unitRows = hub.slice(1).filter(row => key(row[1]) === 'unit');
    let matches = unitRows.filter(row => key(row[2]) === sourceName);
    if (!matches.length) {
      const related = unitRows.filter(row => row[2] && item.audit.some(entry => {
        try {
          const sourcePath = new URL(row[6]).pathname.split('/').pop();
          const auditPath = new URL(entry.url).pathname.split('/').pop();
          return sourcePath && sourcePath === auditPath && key(entry.description).includes(key(row[2]) + ' unit');
        } catch { return false; }
      }));
      if (related.length === 1) matches = related;
    }
    const owners = sourceNames.get(sourceName) || [];
    if (matches.length === 1 && owners.length === 1 && matches[0][3]) {
      const hubId = matches[0][3];
      const rows = hub.slice(1).filter(row => row[3] === hubId);
      const lessonIds = new Set(rows.filter(row => key(row[1]) === 'lesson').map(row => {
        try { return new URL(row[6]).pathname.split('/').pop().replace(/\.html$/i, ''); }
        catch { return ''; }
      }).filter(Boolean));
      item.hub = hub.slice(1).filter(row => row[3] === hubId ||
        (key(row[1]) === 'lesson activity' && lessonIds.has(row[3])))
        .map(row => ({ type: row[1], title: row[2], sequence: row[4], status: row[5], url: row[6], notes: row[8] || '' }));
    }
    if (item.unit === 'Licence Kits') {
      item.hub.push(...kits.slice(1).filter(row => row[1] && row[2]).map(row => ({
        type: row[1], title: row[2], sequence: row[4], status: row[5], url: row[6], notes: ''
      })));
    }
  }
  return details;
}

module.exports = { parseSources, parseUnitCatalogue, attachUnitCatalogue, parseResourceRegister, attachDriveResources };
