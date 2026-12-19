const express = require('express');
const PDFDocument = require('pdfkit');
const fontkit = require('fontkit');
const { UUID } = require('./moderation');
const { moderationAccess } = require('./verifiers');

const fields = ['standardNumber', 'standardTitle', 'version', 'level', 'credits', 'subject', 'course', 'department', 'title'];
const evaluationFields = ['evaluationName', 'evaluationPosition', 'evaluationDate', 'evaluationComments'];
const fontPath = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf');
const font = fontkit.openSync(fontPath);

function text(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new Error('A saved assessment evaluation has invalid fields.');
  return value;
}

function parseObject(value, label) {
  let parsed;
  try { parsed = JSON.parse(value || '{}'); } catch { throw new Error(`Saved ${label} could not be read.`); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`Saved ${label} could not be read.`);
  return parsed;
}

async function loadSummary(query, scope, year) {
  const [owner, departments, all] = scope;
  const records = (await query(`SELECT owner_id::text,content FROM assessment_records
    WHERE year=$4 AND entry_key<>'main' AND parent_record IS NULL
      AND (owner_id=$1 OR $3 OR lower(btrim(content->>'department'))=ANY($2::text[]))
    ORDER BY content->>'standardNumber',content->>'version',owner_id,entry_key`,
  [owner, departments, all, year])).rows;
  const settings = (await query(`SELECT owner_id::text,content FROM assessment_settings
    WHERE year=$3 AND (owner_id=$1 OR $2::boolean) ORDER BY owner_id`, [owner, all, year])).rows;
  const result = records.map(row => {
    if (!row.content || typeof row.content !== 'object' || Array.isArray(row.content)) throw new Error('A saved assessment record could not be read.');
    const internal = parseObject(row.content.internal, 'internal moderation');
    return { owner: row.owner_id, ...Object.fromEntries(fields.map(key => [key, text(row.content[key])])),
      ...Object.fromEntries(evaluationFields.map(key => [key, text(internal[key])])) };
  });
  for (const row of settings) {
    let standards;
    try { standards = JSON.parse(row.content?.selectedStandards || '[]'); }
    catch { throw new Error('Saved assessment standards could not be read.'); }
    if (!Array.isArray(standards)) throw new Error('Saved assessment standards could not be read.');
    for (const standard of standards) {
      if (!standard || typeof standard !== 'object' || Array.isArray(standard)) throw new Error('Saved assessment standards could not be read.');
      const number = text(standard.number), version = text(standard.version);
      if (!number) throw new Error('A saved assessment standard has no number.');
      if (result.some(item => item.owner === row.owner_id && item.standardNumber === number &&
          (!version || !item.version || item.version === version))) continue;
      result.push({ owner: row.owner_id, standardNumber: number, standardTitle: text(standard.title),
        version, level: text(standard.level), credits: text(standard.credits), subject: text(standard.subject),
        course: '', department: '', title: '', ...Object.fromEntries(evaluationFields.map(key => [key, ''])) });
    }
  }
  result.sort((a, b) => a.standardNumber.localeCompare(b.standardNumber, undefined, { numeric: true }) ||
    a.version.localeCompare(b.version, undefined, { numeric: true }) || a.title.localeCompare(b.title));
  return result.map(({ owner: ignored, ...item }) => item);
}

async function makePdf(year, records) {
  for (const item of records) {
    for (const value of Object.values(item)) {
      for (const char of value) {
        if (!/[\r\n\t]/.test(char) && !font.hasGlyphForCodePoint(char.codePointAt(0))) {
          throw Object.assign(new Error('Some evaluation text contains characters the PDF cannot display. Remove those characters and retry.'), { status: 422 });
        }
      }
    }
  }
  const doc = new PDFDocument({ margin: 45, info: { Title: `Assessment evaluation summary ${year}` } });
  doc.font(fontPath);
  const chunks = [];
  const completed = new Promise((resolve, reject) => {
    doc.on('data', chunk => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  doc.fontSize(18).text('Assessment evaluation summary');
  doc.fontSize(10).text(`Assessment year: ${year}`);
  doc.text('Includes authorised moderation records and accessible standards without a moderation record.');
  if (!records.length) doc.moveDown().text('No accessible standards or moderation records were found.');
  for (const item of records) {
    doc.moveDown().fontSize(13).text([item.standardNumber || 'Unnumbered assessment', item.standardTitle || item.title].filter(Boolean).join(' - '));
    doc.fontSize(10);
    for (const [label, key] of [['Assessment', 'title'], ['Version', 'version'], ['Level', 'level'], ['Credits', 'credits'],
      ['Subject', 'subject'], ['Course', 'course'], ['Department', 'department'], ['Evaluator name', 'evaluationName'],
      ['Evaluator position', 'evaluationPosition'], ['Evaluation date', 'evaluationDate'], ['Evaluation comments', 'evaluationComments']]) {
      doc.text(`${label}: ${item[key] || 'Not recorded'}`);
    }
  }
  doc.end();
  return completed;
}

function createAssessmentEvaluationsRouter({ query, loadModerationAccess }) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!req.user?.roles?.some(role => ['ADMIN', 'Teacher'].includes(role)) || !UUID.test(req.user.id || '')) {
      return res.status(403).json({ error: 'Signed-in staff access is required.' });
    }
    if (typeof query !== 'function') return res.status(503).json({ error: 'Assessment storage is not configured.' });
    next();
  });
  router.get('/:year/:format', async (req, res, next) => {
    try {
      if (!/^\d{4}$/.test(req.params.year) || Number(req.params.year) < 2000 || Number(req.params.year) > 2100 ||
          !['summary', 'pdf'].includes(req.params.format)) {
        return res.status(400).json({ error: 'Choose a valid assessment year and report format.' });
      }
      const year = Number(req.params.year);
      const scope = await moderationAccess(req, loadModerationAccess);
      const records = await loadSummary(query, scope, year);
      const pdf = req.params.format === 'pdf' ? await makePdf(year, records) : null;
      const current = await moderationAccess(req, loadModerationAccess);
      if (scope[0] !== current[0] || scope[2] !== current[2] ||
          JSON.stringify([...scope[1]].sort()) !== JSON.stringify([...current[1]].sort())) {
        return res.status(409).json({ error: 'Your moderation access changed. Reload the summary and try again.' });
      }
      if (!pdf) return res.json({ year, records });
      res.set({ 'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="assessment-evaluations-${year}.pdf"` });
      res.send(pdf);
    } catch (error) {
      if (error.status === 422) return res.status(422).json({ error: error.message });
      next(error);
    }
  });
  return router;
}

module.exports = { createAssessmentEvaluationsRouter, loadSummary, makePdf };
