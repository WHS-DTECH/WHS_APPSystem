const crypto = require('node:crypto');
const JSZip = require('jszip');
const { createPublicationDrive, ARCHIVE, WORKING_2026, POUNAMU_2026, FOLDER, SHORTCUT, GOOGLE_DOC, DOCX, fileUrl, folderUrl } = require('./publicationDrive');
const { fingerprint, IMAGE_MIME_TYPES } = require('./publicationImages');
const { builderInput, suggestions, buildArticle } = require('./articleBuilder');
const { SUMMARY_2026, sourceInfo } = require('./techEventSummary');
const { FILE_ID } = require('./documentDrive');

const DISCIPLINES = {
  overall: 'Overall Technology', dtech: 'DTECH / COMP',
  hard: 'Hard Materials (WOOD/FURN and DVC)', text: 'TEXT', food: 'FOOD / HOSP'
};
const SUBJECT_DISCIPLINES = ['dtech', 'text', 'food', 'hard'];
const TEACHING_AREAS = { dtech: 'Digital Technology / Computer Science', text: 'Textiles',
  food: 'Food / Hospitality', hard: 'Hard Materials' };
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const escape = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const failure = (message, status = 400) => Object.assign(new Error(message), { status });
const unpack = row => ({ ...row.data, id: row.id, year: row.year, discipline: row.discipline, leadId: row.lead_id, version: row.version });
const seedId = (year, discipline) => digest([year, discipline]).slice(0, 32).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');

function seeds(year) {
  const working = { overall: '14PCl0SiKc9j12LM9wXaQUbq9PnWYYX48', dtech: '1XTbLMk5Y4hd5O-iQbKQDaAHHTZYK-2LM',
    hard: '1oFmlgvPQ4A4g7ldnDyFiTObgwaTINivg', text: '1mAHODqhIOfTnXGx3mkjliqH-QOteDKqu', food: '13QOYIGt6ShQHMxCL1FrmOVOLyGFu0Hlc' };
  const editor = { overall: '13lGk_E3Wg4ASQb7oIBrh7zRAEASprELT-Z4W68VBA7Y', dtech: '1yNXw_m1cZcZLkySsnouY8yhnvBDKy5ryxz_ZowdYS-A',
    hard: '1xlVBflbYmyPU6yr8F-9n8_U1QfwMXqYw', text: '1ErdzQDXSzJTI5qq6XNHjnqAxO6iCwOZjqIPzTT36gpc', food: '1Z9diZZT_p-gzVhEI8yGRjZoT-rsg_gik' };
  const editorFolder = { dtech: '1ir4kwvKI44SWQTzuDOLXrM-Zl8Ssn6t_', hard: '1MCbbst3XTyAa5UIfXkBmkEyq3hm5Z0Qt' };
  const hardPhotos = [
    ['1fQ9hHPj5wNu4aqmMRkyPIeEcEZaIgAWG', '20241209_151140.jpg'], ['1CuujEx62pwyfWN8iOmj2TerNXhgROPdW', '20241210_095052.jpg'],
    ['1u52bYWlWBBfaYtyI7SbOphf7F-v46UDj', '20250509_130205.jpg'], ['1EnF3GSt3iJpNQEN2F8BUZr3Rma0L9HIc', '20250509_130223.jpg'],
    ['1KWXUlibotkX111eJ1isL39aAl7-VEzfL', '20251029_095215.jpg'], ['185KDbeepQ5GFTiWJF0N1HrWocuu0LSnf', '20251029_095232.jpg']
  ];
  return Object.entries(DISCIPLINES).map(([discipline, label]) => ({
    id: seedId(year, discipline), year, discipline, leadId: null, version: 0,
    title: label, text: '', state: year === 2026 ? 'submitted' : 'awaiting', review: 'pending', notes: '',
    internalDue: '', photosRequired: ['dtech', 'hard'].includes(discipline) ? true : null, images: [], decisions: {},
    ...(year === 2026 ? {
      workingFolderId: working[discipline], editorEntryId: editor[discipline],
      articleId: discipline === 'dtech' ? '1-h58E_3qpDD_YMmE7K1OvlPJjoLPmsk3kBV1VtiSAfs' :
        discipline === 'hard' ? '1xYI9OOx9c6LGtbTcVL9_JdcCQ3fbcrW8' : undefined,
      editorPresence: { sent: true, folderId: editorFolder[discipline] || POUNAMU_2026,
        articleId: editor[discipline], initialInventory: true },
      editorCheck: { status: discipline === 'dtech' ? 'Missing image files' : 'Match needs review', missing: null, checks: [],
        countVerified: ['dtech', 'hard'].includes(discipline),
        separate: discipline === 'hard' ? hardPhotos.map(([id, name]) => ({ id, name: 'Copy of ' + name })) : [] },
      initialNote: discipline === 'dtech' ? 'Photos expected Tuesday 8 December 2026.' :
        discipline === 'hard' ? 'Six JPGs present. Check correspondence and captions.' :
          discipline === 'overall' ? 'Photo requirement to confirm.' : 'Separate photos unverified.'
    } : {})
  }));
}

async function articleDocument(title, text) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    [title, ...text.split(/\r?\n/)].map(line => '<w:p><w:r><w:t xml:space="preserve">' + escape(line) + '</w:t></w:r></w:p>').join('') + '<w:sectPr/></w:body></w:document>');
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

function nextAction(row) {
  const sent = row.editorPresence?.sent === true;
  if (!sent && row.state === 'awaiting') return row.leadId ? 'Add a contribution' : 'Assign a lead and add a contribution';
  if (!sent && row.state === 'draft') return 'Submit for review';
  if (!sent && row.review === 'changes') return 'Address HOLA review notes';
  if (row.workingCheck?.status === 'Missing image files' || row.editorCheck?.status === 'Missing image files') return 'Add photos';
  if (row.workingCheck?.status === 'Unable to check' || row.editorCheck?.status === 'Unable to check') return 'Check files manually';
  if (row.workingCheck?.status === 'Match needs review' || row.editorCheck?.status === 'Match needs review') return 'Review image correspondence and captions';
  if (row.images.some(image => image.cleared !== 'yes')) return 'Confirm publication clearance';
  if (row.images.some(image => !image.caption.trim())) return 'Review captions';
  if (!sent && row.review !== 'ready') return 'Awaiting HOLA review';
  return sent ? 'Handoff recorded; check photo completeness' : 'File in Pounamu';
}

function missingFindings(rows) {
  return rows.flatMap(row => ['working', 'editor'].flatMap(location => {
    const check = row[location + 'Check'];
    if (!check || check.status === 'Unable to check' || check.countVerified === false ||
        !Array.isArray(check.checks) || !check.checks.length ||
        !Array.isArray(check.separate) || check.separate.length) return [];
    const folderId = location === 'working' ? row.workingFolderId : row.editorPresence?.folderId;
    if (!folderId || !check.articleId) return [];
    return [{ key: row.id + ':' + location, contribution: DISCIPLINES[row.discipline] || 'Story for later', title: check.articleTitle || row.title,
      missing: check.checks.length, article: fileUrl(check.articleId),
      folder: folderUrl(folderId), location,
      fingerprint: digest([check.articleTitle || row.title, check.articleId, folderId, check.checks.length,
        check.checks.map(item => item.sha).sort()]) }];
  }));
}

function emailPreview(year, findings, test = false) {
  const text = findings.length ? findings.map(item => `${item.contribution} - ${item.title}\n${item.location === 'working' ? 'Technology working folder' : 'Pounamu handoff'}: ${item.missing} embedded image(s), but no separate JPG/PNG/TIF files in this folder.\nPlease follow up for separate image files and an image-free text version for the editor.\nArticle: ${item.article}\nFolder: ${item.folder}`).join('\n\n') :
    'There are no verified articles with embedded images and no separate image files. Uncertain matches and unreadable files remain visible in the Publication Audit.';
  return { subject: `[Technology Publications] ${test ? 'TEST - ' : ''}${year} missing image files`, text, html: '<pre>' + escape(text) + '</pre>' };
}

function createPublications({ query, drive = createPublicationDrive(), connection, sendEmail, staffingHistory, teachingAssignments, holaIdentity,
  scheduledIdentity, baseUrl = '/whs-learning-area-manager/api/publications/google' } = {}) {
  let ready;
  async function initialize() {
    if (!query) throw failure('Publication storage is not configured in the LA Manager database.', 503);
    if (!ready) ready = (async () => {
      await query(`CREATE TABLE IF NOT EXISTS la_publication_years (
        year integer PRIMARY KEY, data jsonb NOT NULL, version integer NOT NULL DEFAULT 0,
        mail_lease uuid, mail_until timestamptz, folder_lease uuid, folder_until timestamptz);
        CREATE TABLE IF NOT EXISTS la_publication_contributions (
        id uuid PRIMARY KEY, year integer NOT NULL, discipline text NOT NULL, lead_id text,
        data jsonb NOT NULL, version integer NOT NULL DEFAULT 0, lease uuid, lease_until timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now());
        CREATE UNIQUE INDEX IF NOT EXISTS la_publication_expected ON la_publication_contributions(year,discipline) WHERE discipline <> 'story'`);
      for (const year of [2026, 2027]) {
        await query('INSERT INTO la_publication_years(year,data) VALUES($1,$2) ON CONFLICT DO NOTHING', [year, {
          deadline: year === 2026 ? '2026-12-03T03:00:00.000Z' : '', editorFolderId: year === 2026 ? POUNAMU_2026 : '',
          recipient: '', testRecipient: '', enabled: false, tested: '', notified: {}
        }]);
        for (const row of seeds(year)) {
          const { id, year: recordYear, discipline, leadId, version, ...data } = row;
          await query('INSERT INTO la_publication_contributions(id,year,discipline,lead_id,data) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
            [id, recordYear, discipline, leadId, data]);
        }
      }
    })().catch(error => { ready = null; throw error; });
    await ready;
  }
  function yearValue(value) {
    const year = Number(value);
    if (![2026, 2027].includes(year)) throw failure('Choose 2026 or 2027.');
    return year;
  }
  async function yearData(year) {
    await initialize();
    const row = (await query('SELECT * FROM la_publication_years WHERE year=$1', [yearValue(year)])).rows[0];
    if (!row) throw failure('Publication year not configured.', 404);
    return { techEventSpreadsheetId: Number(year) === 2026 ? SUMMARY_2026 : '', ...row.data, version: row.version };
  }
  async function list(year) {
    await initialize();
    return (await query('SELECT * FROM la_publication_contributions WHERE year=$1 ORDER BY discipline,id', [yearValue(year)])).rows.map(unpack);
  }
  function authorize(req, row) {
    if (!req.canViewStaffOverview && (row.discipline === 'overall' || !req.team?.myId ||
        (req.team.myId !== row.leadId && !row.contributors?.some(person => person.id === req.team.myId)))) {
      throw failure('Contribution not found or not assigned to you.', 404);
    }
  }
  async function get(req, id) {
    await initialize();
    if (!UUID.test(id)) throw failure('Invalid contribution.', 404);
    const row = (await query('SELECT * FROM la_publication_contributions WHERE id=$1', [id])).rows[0];
    if (!row) throw failure('Contribution not found.', 404);
    const result = unpack(row);
    authorize(req, result);
    return result;
  }
  const requireHola = req => { if (!req.canViewStaffOverview) throw failure('Verified Technology HOLA access required.', 403); };
  async function access(req) {
    const access = await connection.access(req);
    await drive.identity(access.token, req.user);
    return access;
  }
  async function persist(row, lease) {
    const { id, year, discipline, leadId, version, ...data } = row;
    const result = await query(`UPDATE la_publication_contributions SET lead_id=$3,data=$4,version=version+1,updated_at=now()
      WHERE id=$1 AND lease=$2 AND version=$5 RETURNING *`, [id, lease, leadId, data, version]);
    if (!result.rows.length) throw failure('This contribution changed while saving. Refresh before retrying.', 409);
    return unpack(result.rows[0]);
  }
  async function mutate(req, id, version, action) {
    let row = await get(req, id);
    if (!Number.isInteger(version) || row.version !== version) throw failure('This contribution changed. Reload it before saving.', 409);
    const lease = crypto.randomUUID();
    const locked = await query(`UPDATE la_publication_contributions SET lease=$2,lease_until=now()+interval '20 minutes'
      WHERE id=$1 AND version=$3 AND (lease IS NULL OR lease_until<now()) RETURNING id`, [id, lease, version]);
    if (!locked.rows.length) throw failure('This contribution is being updated. Retry shortly.', 409);
    try { return await action(row, async changed => { row = await persist(changed, lease); return row; }); }
    finally { await query('UPDATE la_publication_contributions SET lease=NULL,lease_until=NULL WHERE id=$1 AND lease=$2', [id, lease]); }
  }
  const teamPeople = req => req.team.people.filter(person => person.departments.some(name => name.toLowerCase() === 'technology'))
    .map(({ id, name }) => ({ id, name }));
  const uniquePeople = people => [...new Map(people.map(person => [person.id, { id: person.id, name: person.name }])).values()];
  function selectedCurrentStaff(req, rows) {
    const selected = new Set((rows.find(item => item.discipline === 'overall')?.builder?.team || [])
      .filter(person => person.include && person.staffId).map(person => person.staffId));
    return teamPeople(req).filter(person => selected.has(person.id));
  }
  function subjectLeadChoices(req, rows, row) {
    const teachers = new Set([...(row.contributorEvidence?.suggestions || []), ...(row.confirmedTeachers || [])]
      .map(person => person.id));
    return selectedCurrentStaff(req, rows).filter(person => teachers.has(person.id));
  }
  const assignmentState = row => [
    row.contributors?.map(person => [person.id, person.name]),
    row.contributorEvidence && [row.contributorEvidence.status, row.contributorEvidence.coveredTerms,
      row.contributorEvidence.warnings, row.contributorEvidence.suggestions.map(person => [person.id, person.name, person.terms, person.teachingAreas || []])],
    row.leadId, row.leadSource, row.leadWarning || ''
  ];
  async function verifiedHola() {
    const person = await holaIdentity?.();
    if (!person || typeof person.id !== 'string' || !person.id.trim() ||
        typeof person.name !== 'string' || !person.name.trim()) {
      throw failure('The Technology HOLA could not be verified. Refresh after checking department leadership.', 503);
    }
    return { id: person.id, name: person.name };
  }
  function automaticContributors(row, suggestions, status, leadId = row.leadId, people = []) {
    const saved = row.contributors || [];
    const available = uniquePeople([...(row.confirmedTeachers || []), ...saved, ...people, ...suggestions]);
    const ids = new Set([...(status === 'verified' ? [] : saved.map(person => person.id)),
      ...suggestions.map(person => person.id), ...(row.confirmedTeachers || []).map(person => person.id)]);
    if (leadId && row.leadSource !== 'timetable') ids.add(leadId);
    return [...ids].map(id => available.find(person => person.id === id) || { id, name: 'Staff Profile unavailable' });
  }
  async function syncContributors(req, year) {
    const rows = await list(year);
    let source;
    try {
      if (!teachingAssignments) throw failure('Year-specific KAMAR teaching assignments are not configured.', 503);
      source = await teachingAssignments(yearValue(year));
      if (source.year !== yearValue(year)) throw failure('The teaching assignment year could not be verified.', 503);
    } catch (error) {
      console.error('Publication contributor evidence unavailable:', error.code || error.name);
      source = { year: yearValue(year), status: 'needs-confirmation', coveredTerms: [], people: [], disciplines: {},
        warnings: ['KAMAR teaching assignments could not be verified. Existing saved assignments are retained.'] };
    }
    const people = uniquePeople([...teamPeople(req), ...source.people]);
    let hola, leadWarning = '';
    try { hola = await verifiedHola(); }
    catch (error) {
      console.error('Publication HOLA assignment unavailable:', error.code || error.name);
      leadWarning = 'The Technology HOLA could not be verified. Existing assignment retained; needs HOLA confirmation.';
    }
    for (let index = 0; index < rows.length; index++) {
      const row = rows[index];
      let assignment;
      if (row.discipline === 'overall') {
        assignment = { leadSource: 'department-hola', leadWarning,
          ...(hola ? { leadId: hola.id, contributors: [hola] } : {}) };
      } else {
        if (!SUBJECT_DISCIPLINES.includes(row.discipline)) continue;
        const suggestions = source.disciplines[row.discipline] || [];
        const evidence = { status: source.status, coveredTerms: source.coveredTerms, warnings: source.warnings, suggestions };
        const contributors = row.contributorsOverride
          ? (row.contributors || []).map(person => people.find(item => item.id === person.id) || person)
          : automaticContributors(row, suggestions, source.status, row.leadId, people);
        const leadSource = row.leadSource || (row.leadId ? 'hola' : 'timetable');
        const leadId = leadSource === 'hola' ? row.leadId : null;
        assignment = { contributors, contributorEvidence: evidence, leadId, leadSource };
      }
      if (digest(assignmentState(row)) === digest(assignmentState({ ...row, ...assignment }))) continue;
      const { id, year: recordYear, discipline, version, leadId, ...data } = {
        ...row, ...assignment
      };
      const saved = await query(`UPDATE la_publication_contributions SET data=$2,lead_id=$3,version=version+1,updated_at=now()
        WHERE id=$1 AND version=$4 AND (lease IS NULL OR lease_until<now()) RETURNING *`, [id, data, leadId, version]);
      if (!saved.rows.length) throw failure('A contribution changed while refreshing its contributors. Reload before continuing.', 409);
      rows[index] = unpack(saved.rows[0]);
    }
    return rows;
  }
  async function snapshot(req, year) {
    const settings = await yearData(year);
    const rows = (await syncContributors(req, year)).filter(row => req.canViewStaffOverview ||
      (row.discipline !== 'overall' && req.team.myId &&
        (row.leadId === req.team.myId || row.contributors?.some(person => person.id === req.team.myId))));
    const people = uniquePeople([...teamPeople(req), ...rows.flatMap(row =>
      [...(row.confirmedTeachers || []), ...(row.contributors || []), ...(row.contributorEvidence?.suggestions || [])])]);
    return { year: yearValue(year), deadline: settings.deadline, hola: req.canViewStaffOverview, schoolEmail: req.user.email,
      workingYearId: Number(year) === 2026 ? WORKING_2026 : rows.find(row => row.workingYearId)?.workingYearId,
      settings: req.canViewStaffOverview ? settings : undefined,
      techEventSource: sourceInfo(year, settings.techEventSpreadsheetId),
      people: req.canViewStaffOverview ? people : uniquePeople(rows.flatMap(row => row.contributors || [])),
      rows: rows.map(row => {
        const leadCandidates = req.canViewStaffOverview && SUBJECT_DISCIPLINES.includes(row.discipline)
          ? subjectLeadChoices(req, rows, row) : undefined;
        return { ...row, ...(leadCandidates ? {
          leadCandidates, currentStaffCandidates: selectedCurrentStaff(req, rows),
          leadWarning: row.leadId && !leadCandidates.some(person => person.id === row.leadId)
            ? 'Saved lead retained; needs HOLA confirmation. Check the ticked, saved Current Staff and this year\'s confirmed teaching.'
            : row.leadWarning || ''
        } : {}), canSubmit: req.canViewStaffOverview || row.leadId === req.team.myId, nextAction: nextAction(row) };
      }) };
  }
  async function strandSummary(req, year) {
    requireHola(req);
    const publicationYear = yearValue(year);
    const rows = await list(publicationYear);
    const overall = rows.find(row => row.discipline === 'overall');
    if (!overall) throw failure('The Overall Technology article is not configured for this publication year.', 503);
    const submitted = row => row.editorPresence?.sent === true ? 'Submitted'
      : row.editorPresence?.sent === false ? 'Not Submitted' : 'Not verified';
    const people = uniquePeople([...rows.flatMap(row => row.contributors || []), ...teamPeople(req)]);
    const counts = check => ({
      embedded: check?.articleId && check.status !== 'Unable to check' && Array.isArray(check.checks) ? check.checks.length : null,
      separate: check && check.countVerified !== false && Array.isArray(check.separate) ? check.separate.length : null
    });
    const subjects = {};
    for (const [strand, discipline] of Object.entries({ text: 'text', food: 'food', dtech: 'dtech', wood: 'hard' })) {
      const row = rows.find(item => item.discipline === discipline);
      if (!row) throw failure('The subject article is not configured for this publication year.', 503);
      const check = row.editorCheck;
      const imageStatus = row.photosRequired === false ? 'Not required'
        : !check || check.countVerified === false || check.status === 'Unable to check' || !Array.isArray(check.separate) ? 'Not verified'
          : !check.separate.length ? 'Not Submitted'
            : check.status === 'Matched' ? 'Submitted' : 'Submitted (needs confirmation)';
      const working = counts(row.workingCheck), pounamu = counts(check);
      const expected = [row.workingFolderId ? working : null, row.editorPresence?.sent === true ? pounamu : null].filter(Boolean);
      const textStatus = [working, pounamu].some(copy => copy.embedded > 0) ? 'Embedded images'
        : expected.length && expected.every(copy => copy.embedded !== null) ? 'Image-free' : 'Not verified';
      subjects[strand] = {
        lead: row.leadId ? people.find(person => person.id === row.leadId)?.name || 'Lead not verified' : 'Not nominated',
        articleStatus: submitted(row), imageStatus, textStatus, working, pounamu,
        nextAction: textStatus === 'Embedded images'
          ? imageStatus === 'Not Submitted' ? 'Add separate images and prepare image-free text' : 'Prepare image-free text version'
          : nextAction(row),
        ...(strand === 'dtech' ? { holaStatus: submitted(overall) } : {})
      };
    }
    return { year: publicationYear, subjects };
  }
  async function story(req, year) {
    await initialize();
    if (!req.team.myId) throw failure('Your current staff identity could not be verified.', 403);
    if (yearValue(year) !== 2027) throw failure('New staff stories are open for 2027. The 2026 archive is read-only.');
    const row = { ...seeds(yearValue(year))[0], id: crypto.randomUUID(), discipline: 'story', leadId: req.team.myId, title: 'Story for later', state: 'draft' };
    for (const key of ['articleId', 'workingFolderId', 'editorEntryId', 'editorPresence', 'editorCheck', 'initialNote']) delete row[key];
    const { id, year: recordYear, discipline, leadId, version, ...data } = row;
    await query('INSERT INTO la_publication_contributions(id,year,discipline,lead_id,data) VALUES($1,$2,$3,$4,$5)', [id, recordYear, discipline, leadId, data]);
    return row;
  }
  async function draft(req, id, input, builder) {
    if (typeof input.title !== 'string' || !input.title.trim() || input.title.length > 200 ||
        typeof input.text !== 'string' || input.text.length > 100000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(input.title + input.text)) {
      throw failure('Enter a title (up to 200 characters) and article text (up to 100,000 characters), without control characters.');
    }
    return mutate(req, id, input.version, async (row, save) => {
      if (builder) {
        requireHola(req);
        if (row.discipline !== 'overall') throw failure('Use the Overall Technology contribution for the article builder.');
      }
      if (row.year === 2026 && !builder) throw failure('Original 2026 articles are read-only in the portal. Use the original Drive links for historical review.', 403);
      if (row.review === 'ready') throw failure('Ask the HOLA to request changes before revising an approved article.', 409);
      const { token, connectionId } = await access(req);
      if (builder) {
        if (row.year === 2026 && !row.builder) {
          row.archiveOriginal = { articleId: row.articleId, editorEntryId: row.editorEntryId, title: row.title };
        }
        row.previousArticleIds = [...new Set([...(row.previousArticleIds || []), row.articleId].filter(Boolean))];
        delete row.articleId;
        delete row.articleVersion;
        delete row.workingFolderId;
        delete row.workingYearId;
        delete row.workingDisciplineId;
        row.editorPresence ||= { sent: false };
      }
      if (!row.workingFolderId) {
        const lease = crypto.randomUUID();
        const locked = await query(`UPDATE la_publication_years SET folder_lease=$2,folder_until=now()+interval '20 minutes'
          WHERE year=$1 AND (folder_lease IS NULL OR folder_until<now()) RETURNING year`, [row.year, lease]);
        if (!locked.rows.length) throw failure('Another working folder is being prepared. Retry saving your draft shortly.', 409);
        try {
          const folder = await drive.workingFolder(token, row.year, row.discipline, row.id);
          row.workingFolderId = folder.id;
          row.workingYearId = folder.yearId;
          row.workingDisciplineId = folder.disciplineId;
        } finally { await query('UPDATE la_publication_years SET folder_lease=NULL,folder_until=NULL WHERE year=$1 AND folder_lease=$2', [row.year, lease]); }
      }
      const fileName = input.title.trim() + (builder ? ' - Draft ' + (row.version + 1) : '') + '.docx';
      const file = await drive.upload(token, row.workingFolderId, fileName, DOCX,
        await articleDocument(input.title.trim(), input.text), row.articleId, row.articleVersion);
      try {
        await connection.unchanged(req, connectionId);
        return await save({ ...row, articleId: file.id, articleVersion: file.version, title: input.title.trim(), text: input.text,
          state: 'draft', review: row.review === 'changes' ? 'changes' : 'pending', workingCheck: null,
          ...(builder ? { builder } : {}) });
      } catch (error) {
        console.error('Publication article is in Drive but record save failed:', file.id, error.name);
        throw failure('Article saved to Drive, but its record could not be updated. Keep this recovery link and refresh before retrying: ' + fileUrl(file.id), 503);
      }
    });
  }
  async function builderSnapshot(req, year) {
    requireHola(req);
    if (!staffingHistory) throw failure('Staff Profile history is not configured.', 503);
    const profiles = await staffingHistory.list(req);
    const snapshotData = await snapshot(req, year);
    const people = snapshotData.people.map(person => ({ ...person,
      role: [...new Set(snapshotData.rows.flatMap(row => [
        ...(row.contributorEvidence?.suggestions || []).filter(entry => entry.id === person.id)
          .flatMap(entry => entry.teachingAreas || []),
        ...(row.confirmedTeachers?.some(entry => entry.id === person.id) ? [TEACHING_AREAS[row.discipline]] : [])
      ]))].sort().join(', ')
    }));
    return { row: snapshotData.rows.find(row => row.discipline === 'overall'),
      techEvents: await loadTechEvents(req, year, snapshotData.settings),
      staffingEvidence: profiles.filter(person => person.data.timetableEvidence?.[year]?.firstTerm > 1 &&
        !person.data.events.some(event => event.confirmed && ['technology-start', 'cover'].includes(event.type) &&
          event.year * 4 + event.term <= Number(year) * 4 + person.data.timetableEvidence[year].firstTerm)).map(person => ({
        staffId: person.id, ...person.data.timetableEvidence[year]
      })),
      profileVersions: Object.fromEntries(profiles.map(person => [person.id, person.version])),
      suggestions: suggestions(profiles, yearValue(year)),
      people,
      currentTeam: teamPeople(req).map(person => ({ ...person, role: people.find(entry => entry.id === person.id)?.role || '' })),
      currentTeamWarning: req.team.unmatched ? 'Some Learning Area Team memberships could not be verified. Check the team directory before finalising the article.' : '',
      workingYearId: snapshotData.workingYearId, deadline: snapshotData.deadline };
  }
  async function builderPreview(req, year, input) {
    const current = await builderSnapshot(req, year);
    if (input.version !== current.row.version) throw failure('This article changed. Reload before rebuilding.', 409);
    const builder = builderInput(input.builder?.topHighlights === undefined && current.row.builder?.topHighlights
      ? { ...input.builder, topHighlights: current.row.builder.topHighlights } : input.builder);
    validateTopHighlights(builder, current.row, current.techEvents);
    const text = buildArticle(builder, current.suggestions);
    if (!text) throw failure('Select at least one section or staffing entry for publication.');
    return { text };
  }
  async function saveBuilder(req, year, input) {
    requireHola(req);
    const row = (await list(year)).find(row => row.discipline === 'overall');
    const builder = builderInput(input.builder?.topHighlights === undefined && row.builder?.topHighlights
      ? { ...input.builder, topHighlights: row.builder.topHighlights } : input.builder);
    const hasNewEvents = builder.topHighlights.some(entry => !row.builder?.topHighlights?.some(saved => saved.id === entry.id));
    validateTopHighlights(builder, row, hasNewEvents ? await loadTechEvents(req, year) : { events: [] });
    return draft(req, row.id, input, builder);
  }
  async function loadTechEvents(req, year, settings) {
    requireHola(req);
    settings ||= await yearData(year);
    const source = sourceInfo(year, settings.techEventSpreadsheetId);
    if (!source.spreadsheetId) return { ...source, status: 'not-configured', events: [],
      warning: 'No Tech Event Summary configured for ' + yearValue(year) };
    try {
      const { token, connectionId } = await access(req);
      const events = await drive.top10(token, source.spreadsheetId);
      await connection.unchanged(req, connectionId);
      return { ...source, status: 'available', events, warning: '' };
    } catch (error) {
      console.error('Tech Event Summary read failed:', error.name, error.status || 503);
      return { ...source, status: 'unavailable', events: [], warning: error.status ? error.message :
        'Tech Event Summary could not be read. Check the school Google connection and retry; manual highlights remain available.' };
    }
  }
  function validateTopHighlights(builder, row, source) {
    builder.topHighlights = builder.topHighlights.map(entry => {
      const known = row.builder?.topHighlights?.find(saved => saved.id === entry.id) ||
        source.events.find(event => event.id === entry.id);
      if (!known) throw failure('A selected Top10 event is not available for this publication year. Refresh the source and review your selections; saved prose is unchanged.', 409);
      return { ...entry, title: known.title, date: known.date, term: known.term };
    });
  }
  async function configureTechEvents(req, year, input) {
    requireHola(req);
    const previous = await yearData(year);
    if (!Number.isInteger(input.version) || typeof input.spreadsheetId !== 'string' ||
        (input.spreadsheetId && !FILE_ID.test(input.spreadsheetId))) {
      throw failure("Enter a Tech Event Summary spreadsheet ID, or leave it blank to remove this year's source.");
    }
    if (input.spreadsheetId) {
      const { token, connectionId } = await access(req);
      await drive.top10(token, input.spreadsheetId);
      await connection.unchanged(req, connectionId);
    }
    const settings = { ...previous, techEventSpreadsheetId: input.spreadsheetId };
    delete settings.version;
    const saved = await query('UPDATE la_publication_years SET data=$2,version=version+1 WHERE year=$1 AND version=$3 RETURNING year',
      [yearValue(year), settings, input.version]);
    if (!saved.rows.length) throw failure('Publication source settings changed. Refresh before saving.', 409);
    return sourceInfo(year, input.spreadsheetId);
  }
  async function image(req, id, input, file) {
    if (!file || !IMAGE_MIME_TYPES.includes(file.mimetype)) throw failure('Upload a separate JPG, PNG or TIF file.');
    const signature = await fingerprint(file.buffer);
    const caption = String(input.caption || ''), names = String(input.names || '');
    if (caption.length > 2000 || names.length > 2000 || !['unknown', 'yes', 'no'].includes(input.cleared)) throw failure('Enter a valid caption, names and publication-clearance status.');
    return mutate(req, id, Number(input.version), async (row, save) => {
      if (row.year === 2026 || row.review === 'ready') throw failure('This contribution is read-only. Ask the HOLA for changes if needed.', 409);
      if (row.images.length >= 100) throw failure('A contribution can contain up to 100 uploaded photos.');
      if (!row.articleId || !row.workingFolderId) throw failure('Save the article text first. Photos will be added to that same contribution.');
      const { token, connectionId } = await access(req);
      const name = file.originalname.replace(/[^\w .()-]/g, '_').slice(0, 150);
      const uploaded = await drive.upload(token, row.workingFolderId, name, file.mimetype, file.buffer);
      const images = [...row.images, { id: uploaded.id, name, sha: signature.sha, caption, names, cleared: input.cleared }];
      try { await connection.unchanged(req, connectionId); return await save({ ...row, images, workingCheck: null, state: 'draft' }); }
      catch (error) {
        console.error('Publication image is in Drive but record save failed:', uploaded.id, error.name);
        throw failure('Image saved to Drive, but its record could not be updated. Keep this recovery link: ' + fileUrl(uploaded.id), 503);
      }
    });
  }
  async function scanWorking(token, row) {
    if (!row.workingFolderId) return null;
    let files = [], listed = false;
    try {
      files = await drive.list(token, row.workingFolderId);
      listed = true;
      let article = files.find(file => file.id === row.articleId);
      if (!row.articleId) {
        const articles = files.filter(file => [DOCX, GOOGLE_DOC].includes(file.mimeType) ||
          (file.mimeType === SHORTCUT && [DOCX, GOOGLE_DOC].includes(file.shortcutDetails?.targetMimeType)));
        if (articles.length === 1) article = articles[0];
      }
      if (!article) throw new Error('The saved article is missing or the working folder has ambiguous articles.');
      return await drive.check(token, article, files, row.decisions, row.photosRequired);
    } catch (error) {
      console.warn('Publication working image check failed:', row.id, error.name);
      return { status: 'Unable to check', error: error.message, missing: null, checks: [],
        countVerified: listed,
        separate: files.filter(file => IMAGE_MIME_TYPES.includes(file.mimeType)).map(({ id, name }) => ({ id, name })) };
    }
  }
  async function submit(req, id, version) {
    const result = await mutate(req, id, version, async (row, save) => {
      if (!row.leadId && row.contributors?.length > 1) throw failure('Ask the HOLA to nominate a lead before submitting this shared article.', 409);
      if (!req.canViewStaffOverview && row.leadId !== req.team.myId) throw failure('Only the nominated lead may submit the shared article for review.', 403);
      if ((row.year !== 2027 && !(req.canViewStaffOverview && row.discipline === 'overall' && row.builder)) ||
          !row.articleId || !row.text.trim()) throw failure('Save the article text before submitting. Original 2026 articles remain read-only.');
      if (row.review === 'ready') throw failure('This article is already approved.', 409);
      const { token, connectionId } = await access(req);
      const workingCheck = await scanWorking(token, row);
      await connection.unchanged(req, connectionId);
      return save({ ...row, workingCheck, state: 'submitted', review: 'pending', submittedAt: new Date().toISOString() });
    });
    const settings = await yearData(result.year);
    if (settings.enabled && scheduledIdentity) {
      try {
        const identity = await scheduledIdentity(settings.ownerId);
        if (!identity?.canViewStaffOverview) throw failure('Current HOLA identity could not be verified.', 403);
        await notify(identity, result.year);
      } catch (error) {
        console.error('Publication was submitted but HOLA email failed:', error.name);
        throw failure('Your article is submitted for HOLA review, but its email alert could not be delivered. The finding remains in the audit for retry.', 502);
      }
    }
    return result;
  }
  async function imageDetails(req, id, imageId, input) {
    if (typeof input.caption !== 'string' || input.caption.length > 2000 || typeof input.names !== 'string' ||
        input.names.length > 2000 || !['unknown', 'yes', 'no'].includes(input.cleared)) throw failure('Check the photo caption, names and publication clearance.');
    return mutate(req, id, input.version, async (row, save) => {
      if (row.year !== 2027 || row.review === 'ready') throw failure('This contribution is read-only. Ask the HOLA to request changes.', 409);
      if (!row.images.some(image => image.id === imageId)) throw failure('Photo not found on this contribution.', 404);
      return save({ ...row, images: row.images.map(image => image.id === imageId
        ? { ...image, caption: input.caption, names: input.names, cleared: input.cleared } : image) });
    });
  }
  async function review(req, id, input) {
    requireHola(req);
    return mutate(req, id, input.version, async (row, save) => {
      const hola = row.discipline === 'overall' ? await verifiedHola() : null;
      if (hola && input.leadId !== hola.id) {
        throw failure('Overall Technology is automatically assigned to the verified Technology HOLA. Refresh the audit; its lead cannot be changed manually.');
      }
      const people = uniquePeople([...(row.confirmedTeachers || []), ...teamPeople(req),
        ...(row.contributors || []), ...(row.contributorEvidence?.suggestions || [])]);
      const validLead = input.leadId === null || people.some(person => person.id === input.leadId);
      if (!validLead || !['pending', 'changes', 'ready'].includes(input.review) || ![true, false, null].includes(input.photosRequired) ||
          typeof input.notes !== 'string' || input.notes.length > 10000 ||
          typeof input.internalDue !== 'string' || (input.internalDue && (!/^\d{4}-\d{2}-\d{2}$/.test(input.internalDue) ||
            !Number.isFinite(Date.parse(input.internalDue)) || new Date(input.internalDue).toISOString().slice(0, 10) !== input.internalDue))) {
        throw failure('Check the assigned lead, due date, photo requirement and review notes.');
      }
      if (input.review === 'ready' && row.state !== 'submitted') throw failure('The article must be submitted before it can be ready for the editor.');
      let assignment = hola ? { contributors: [hola], leadSource: 'department-hola', leadWarning: '' } : {};
      if (SUBJECT_DISCIPLINES.includes(row.discipline)) {
        const confirmedIds = input.confirmedTeacherIds ?? (row.confirmedTeachers || []).map(person => person.id);
        if (!Array.isArray(confirmedIds) || confirmedIds.length > 100 || new Set(confirmedIds).size !== confirmedIds.length ||
            confirmedIds.some(id => typeof id !== 'string' || !people.some(person => person.id === id))) {
          throw failure('Choose verified Staff Profiles for HOLA-confirmed subject teaching.');
        }
        const currentStaff = selectedCurrentStaff(req, await list(row.year));
        if (confirmedIds.some(id => !row.confirmedTeachers?.some(person => person.id === id) &&
            !currentStaff.some(person => person.id === id))) {
          throw failure('Confirm subject teaching only for Current Staff ticked and saved for ' + row.year + '.');
        }
        const confirmedTeachers = confirmedIds.map(id => people.find(person => person.id === id));
        if (input.leadId && (input.leadId !== row.leadId || row.leadSource !== 'hola')) {
          let source;
          try {
            source = await teachingAssignments(row.year);
            if (source.year !== row.year || !source.disciplines ||
                (source.disciplines[row.discipline] !== undefined && !Array.isArray(source.disciplines[row.discipline]))) {
              throw failure('The teaching assignments could not be verified.', 503);
            }
          } catch (error) {
            console.error('Publication lead teaching verification failed:', error.code || error.name);
            throw failure('Current lead eligibility could not be verified. Check the KAMAR timetable source and retry.', 503);
          }
          const choices = subjectLeadChoices(req, await list(row.year), {
            ...row, confirmedTeachers, contributorEvidence: { suggestions: source.disciplines[row.discipline] || [] }
          });
          if (!choices.some(person => person.id === input.leadId)) {
            throw failure('Choose a lead from Current Staff ticked and saved for ' + row.year +
              ' with verified teaching in this discipline or explicit HOLA-confirmed subject teaching.');
          }
        }
        const mode = input.contributorMode ?? (row.contributorsOverride ? 'manual' : 'timetable');
        if (!['manual', 'timetable'].includes(mode) || (input.contributorIds !== undefined &&
            (!Array.isArray(input.contributorIds) || input.contributorIds.length > 100 ||
             new Set(input.contributorIds).size !== input.contributorIds.length ||
             input.contributorIds.some(id => typeof id !== 'string' || !people.some(person => person.id === id))))) {
          throw failure('Choose verified Staff Profiles for the shared article contributors.');
        }
        const contributors = mode === 'manual'
          ? (input.contributorIds || (row.contributors || []).map(person => person.id)).map(id => people.find(person => person.id === id))
          : automaticContributors({ ...row, confirmedTeachers, leadSource: 'hola' }, row.contributorEvidence?.suggestions || [],
            row.contributorEvidence?.status, input.leadId, people);
        if (input.leadId && !contributors.some(person => person.id === input.leadId)) throw failure('Choose the lead from this article\'s contributors.');
        assignment = { contributors, contributorsOverride: mode === 'manual', leadSource: 'hola', confirmedTeachers };
      } else if (input.confirmedTeacherIds !== undefined) {
        throw failure('Confirm teaching only on subject articles.');
      }
      return save({ ...row, leadId: input.leadId, review: input.review, notes: input.notes,
        internalDue: input.internalDue, photosRequired: input.photosRequired, ...assignment });
    });
  }
  async function decide(req, id, input) {
    requireHola(req);
    return mutate(req, id, input.version, async (row, save) => {
      const check = row[input.location + 'Check'];
      if (input.confirmSeparate === true && ['working', 'editor'].includes(input.location) &&
          check?.setKey && check.separate?.length && check.separate.every(file => file.sha)) {
        return save({ ...row, decisions: { ...row.decisions, sets: { ...row.decisions.sets, [check.setKey]: true } } });
      }
      if (!['working', 'editor'].includes(input.location) || !check?.checks?.some(item => item.sha === input.sha)) throw failure('Refresh the image check before confirming a match.');
      let decision;
      if (input.exempt === true) decision = { exempt: true };
      else {
        const file = check.separate.find(item => item.id === input.fileId && item.sha);
        if (!file) throw failure('Choose a currently checked separate image.');
        decision = { fileId: file.id, sha: file.sha };
      }
      return save({ ...row, decisions: { ...row.decisions, [input.sha]: decision } });
    });
  }
  async function tree(token, root, depth = 0, visited = new Set()) {
    if (depth > 4 || visited.size >= 50 || visited.has(root)) throw new Error('The Pounamu folder tree is incomplete or too large to verify.');
    visited.add(root);
    const files = await drive.list(token, root);
    const entries = files.map(file => ({ file, folderId: root, siblings: files }));
    for (const file of files.filter(file => file.mimeType === FOLDER)) entries.push(...await tree(token, file.id, depth + 1, visited));
    return entries;
  }
  async function refresh(req, year) {
    requireHola(req);
    const settings = await yearData(year);
    const { token, connectionId } = await access(req);
    let entries, editorError;
    if (settings.editorFolderId) {
      try { await drive.editorFolder(token, settings.editorFolderId); entries = await tree(token, settings.editorFolderId); }
      catch (error) { editorError = error.message; console.warn('Publication editor folder check failed:', error.name); }
    }
    for (const row of await list(year)) {
      const workingCheck = await scanWorking(token, row);
      let editorPresence = { sent: null, error: editorError || 'Pounamu submission folder not configured.' }, editorCheck = null;
      if (entries) {
        const targets = [...new Set([row.editorPresence?.articleId, row.editorEntryId,
          row.archiveOriginal?.editorEntryId, row.archiveOriginal?.articleId,
          row.articleId, workingCheck?.articleId, ...(row.previousArticleIds || [])].filter(Boolean))];
        const articles = entries.filter(({ file }) => [GOOGLE_DOC, DOCX, SHORTCUT].includes(file.mimeType));
        const match = targets.map(id => articles.find(({ file }) =>
          file.id === id || file.shortcutDetails?.targetId === id)).find(Boolean);
        editorPresence = { sent: Boolean(match), checkedAt: new Date().toISOString(),
          ...(match ? { folderId: match.folderId, articleId: match.file.id } : {}) };
        if (match) {
          try { editorCheck = await drive.check(token, match.file, match.siblings, row.decisions, row.photosRequired); }
          catch (error) {
            console.warn('Publication editor image check failed:', row.id, error.name);
            editorCheck = { status: 'Unable to check', error: error.message, missing: null, checks: [],
              separate: match.siblings.filter(file => IMAGE_MIME_TYPES.includes(file.mimeType)).map(({ id, name }) => ({ id, name })) };
          }
        }
      }
      await connection.unchanged(req, connectionId);
      await mutate(req, row.id, row.version, async (current, save) => save({ ...current, workingCheck, editorPresence, editorCheck,
        ...(editorPresence.sent ? { editorEntryId: editorPresence.articleId } : {}) }));
    }
    if (settings.enabled) await notify(req, year);
    return snapshot(req, year);
  }
  const configHash = settings => digest([settings.recipient, settings.testRecipient, settings.editorFolderId, settings.deadline]);
  async function configure(req, year, input) {
    requireHola(req);
    const previous = await yearData(year);
    const email = /^[^\s<>@,;\r\n]+@[^\s<>@,;\r\n]+\.[^\s<>@,;\r\n]+$/;
    if (!Number.isInteger(input.version) || typeof input.recipient !== 'string' || input.recipient.toLowerCase() !== req.user.email.toLowerCase() ||
        !email.test(input.recipient) || !email.test(input.testRecipient || '') ||
        typeof input.deadline !== 'string' || (input.deadline && (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(input.deadline) || !Number.isFinite(Date.parse(input.deadline)))) ||
        typeof input.editorFolderId !== 'string' || (input.editorFolderId && !/^[A-Za-z0-9_-]{10,200}$/.test(input.editorFolderId)) ||
        typeof input.enabled !== 'boolean') throw failure('Use your verified HOLA email, a valid test recipient, deadline and Pounamu folder ID.');
    if (input.editorFolderId) {
      const { token } = await access(req);
      await drive.editorFolder(token, input.editorFolderId);
    }
    const settings = { ...previous, recipient: input.recipient, testRecipient: input.testRecipient,
      deadline: input.deadline || '', editorFolderId: input.editorFolderId, ownerId: req.user.id, enabled: input.enabled };
    if (input.enabled && (!scheduledIdentity || previous.tested !== configHash(settings))) throw failure('Turn off scheduled alerts, save settings and successfully send a test email for these settings before enabling alerts again.');
    if (configHash(settings) !== configHash(previous)) settings.tested = '';
    delete settings.version;
    const saved = await query('UPDATE la_publication_years SET data=$2,version=version+1 WHERE year=$1 AND version=$3 RETURNING year',
      [yearValue(year), settings, input.version]);
    if (!saved.rows.length) throw failure('Publication settings changed. Refresh before saving.', 409);
    return yearData(year);
  }
  async function preview(req, year) {
    requireHola(req);
    return emailPreview(yearValue(year), missingFindings(await list(year)));
  }
  async function testEmail(req, year) {
    requireHola(req);
    const settings = await yearData(year);
    if (!settings.testRecipient || settings.ownerId !== req.user.id || settings.recipient.toLowerCase() !== req.user.email.toLowerCase()) throw failure('Save your HOLA and test-recipient settings first.');
    const message = emailPreview(yearValue(year), missingFindings(await list(year)), true);
    const result = await sendEmail({ ...message, to: settings.testRecipient,
      logText: 'Publication image-check test. Content retained only in LA Manager.', logHtml: '' });
    if (!result?.ok || !result.messageId) throw failure('Test email was not delivered. Check the school email service and retry.', 502);
    const saved = await query(`UPDATE la_publication_years SET data=jsonb_set(data,'{tested}',$2::jsonb),version=version+1 WHERE year=$1 AND version=$3 RETURNING year`,
      [yearValue(year), JSON.stringify(configHash(settings)), settings.version]);
    if (!saved.rows.length) throw failure('The test email was sent, but settings changed. Save and test the current settings before enabling alerts.', 409);
    return { message: 'Test email sent to ' + settings.testRecipient + '. Confirm it arrived before enabling alerts.', messageId: result.messageId };
  }
  async function notify(req, year) {
    requireHola(req);
    const settings = await yearData(year);
    if (!settings.enabled || settings.ownerId !== req.user.id || settings.recipient.toLowerCase() !== req.user.email.toLowerCase() ||
        settings.tested !== configHash(settings)) throw failure('Scheduled publication alerts require current verified HOLA settings and a successful test.', 403);
    const lease = crypto.randomUUID();
    const locked = await query(`UPDATE la_publication_years SET mail_lease=$2,mail_until=now()+interval '10 minutes'
      WHERE year=$1 AND (mail_lease IS NULL OR mail_until<now()) RETURNING year`, [yearValue(year), lease]);
    if (!locked.rows.length) return { busy: true };
    try {
      const current = await yearData(year);
      if (current.version !== settings.version) throw failure('Email settings changed. Retry with current settings.', 409);
      const findings = missingFindings(await list(year));
      const changed = findings.filter(item => current.notified[item.key] !== item.fingerprint);
      if (changed.length) {
        const result = await sendEmail({ ...emailPreview(year, changed), to: settings.recipient,
          logText: 'Publication missing-image notification. Content retained only in LA Manager.', logHtml: '' });
        if (!result?.ok || !result.messageId) throw failure('The consolidated HOLA email was not delivered. Findings remain in the audit for retry.', 502);
      }
      const notified = Object.fromEntries(findings.map(item => [item.key, item.fingerprint]));
      await query(`UPDATE la_publication_years SET data=jsonb_set(data,'{notified}',$2::jsonb),version=version+1 WHERE year=$1 AND mail_lease=$3`,
        [yearValue(year), JSON.stringify(notified), lease]);
      return { sent: changed.length > 0 };
    } finally { await query('UPDATE la_publication_years SET mail_lease=NULL,mail_until=NULL WHERE year=$1 AND mail_lease=$2', [yearValue(year), lease]); }
  }
  let running = false;
  async function scheduled() {
    if (running || !scheduledIdentity) return;
    running = true;
    try {
      for (const year of [2026, 2027]) {
        const settings = await yearData(year);
        if (!settings.enabled) continue;
        const identity = await scheduledIdentity(settings.ownerId);
        if (!identity?.canViewStaffOverview) throw failure('Scheduled HOLA access is no longer verified.', 403);
        await refresh({ ...identity, baseUrl }, year);
      }
    } finally { running = false; }
  }
  return { snapshot, strandSummary, get, story, draft, builderSnapshot, builderPreview, saveBuilder, configureTechEvents,
    image, imageDetails, submit, review, decide, refresh, configure, preview, testEmail, notify, scheduled };
}

module.exports = { createPublications, DISCIPLINES, seeds, articleDocument, nextAction, missingFindings, emailPreview, ARCHIVE, WORKING_2026 };
