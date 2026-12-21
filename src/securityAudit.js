const crypto = require('node:crypto');
const express = require('express');
const { query } = require('./db');
const { ensureAuthenticated, ensureRole } = require('./middleware');
const { controls } = require('./securityAuditControls');
const baseline = require('./securityAuditBaseline');

const recoveryContext = {
  'teacher-planning': 'Source review: planner_sections stores planner content in the separate Teacher Planner database. Original entries may be irreplaceable; independent copies and recovery coverage are unverified.',
  'teaching-order': 'Some shared order is held in Trello, but Planner progress and confirmed records remain separate. Determine which records can actually be reconstructed.',
  'session-notes': 'Source review: planner_sessions stores session content and confirmed content in the separate Teacher Planner database. Trello does not replace confirmed notes and outcomes.',
  configuration: 'Reported: configuration has multiple recovery locations. Verify availability without recording secret values here.',
  'resource-mappings': 'Mappings and relationships may be unique to the application. Inventory and recovery coverage remain unverified.',
  'exclusive-records': 'Identify remaining records created only in the application before deciding on recovery needs.',
  'curriculum-documents': 'Reported: curriculum planning documents are independently stored in Google Drive.',
  'unit-library': 'Reported: Unit Library content is sourced from spreadsheets wherever possible; verify exceptions.',
  'operational-tasks': 'Reported: department and operational tasks are independently stored in Trello where applicable.',
  guidance: 'A post-rotation Guidance backup and isolated restoration test were completed. Guidance was last confirmed paused; older backups were designated for secure disposal subject to retention requirements.'
};

const recoveryItems = [
  ['teacher-planning', 'Original Teacher Planning'],
  ['teaching-order', 'Teaching Order'],
  ['session-notes', 'Session notes'],
  ['configuration', 'Application-specific configuration'],
  ['resource-mappings', 'Resource mappings and relationships'],
  ['exclusive-records', 'Other information created only in WHS_APPSystem'],
  ['curriculum-documents', 'Curriculum planning documents in Google Drive'],
  ['unit-library', 'Unit Library spreadsheet sources'],
  ['operational-tasks', 'Department and operational tasks in Trello'],
  ['guidance', 'Guidance database and post-rotation backup']
].map(([id, title]) => ({ id, title }));

const statuses = ['not-reviewed', 'in-progress', 'satisfied', 'deferred', 'accepted-risk', 'not-applicable'];
const verificationLevels = ['unknown', 'reported', 'independently-verified'];
const recoveryClasses = ['unknown', 'reconstructable', 'irreplaceable', 'expendable'];
const secretPattern = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:password|passwd|api[_ -]?key|client[_ -]?secret|access[_ -]?token|refresh[_ -]?token|recovery[_ -]?code)\s*[:=]\s*\S+|\bBearer\s+[A-Za-z0-9._~+\/-]{12,}|\bAIza[0-9A-Za-z_-]{30,}/i;

function validDate(value) {
  if (!value) return true;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function validateReview(body, kind, item) {
  if (body.noSecrets !== 'yes') throw new Error('Confirm the review contains no secrets or student details.');
  const details = {};
  const limits = { evidence: 4000, findings: 4000, remediation: 4000, testing: 4000, justification: 4000 };
  for (const [field, limit] of Object.entries(limits)) {
    if (typeof body[field] !== 'string' || body[field].length > limit) throw new Error(`Enter valid ${field} text (maximum ${limit} characters).`);
    details[field] = body[field].trim();
    if (secretPattern.test(details[field])) throw new Error('Do not enter credentials, passwords, tokens, recovery codes or keys.');
  }
  if (!statuses.includes(body.status) || !verificationLevels.includes(body.verification)) throw new Error('Select a valid status and evidence level.');
  for (const field of ['reviewDate', 'nextReview']) {
    if (typeof body[field] !== 'string' || !validDate(body[field])) throw new Error('Enter valid review dates.');
    details[field] = body[field];
  }
  if (!details.reviewDate) throw new Error('Enter the review date.');
  if (['satisfied', 'accepted-risk', 'not-applicable'].includes(body.status) && !details.evidence) {
    throw new Error('Record evidence before selecting this status.');
  }
  if (['deferred', 'accepted-risk', 'not-applicable'].includes(body.status) && !details.justification) {
    throw new Error('Record the reason for a deferred, accepted or not-applicable control.');
  }
  if (body.verification === 'independently-verified' && !details.evidence) throw new Error('Describe the independent verification evidence.');
  if (kind === 'control' && /monthly|termly|annually/.test(item.frequency) &&
      body.status !== 'not-applicable' && !details.nextReview) throw new Error('Enter the next review date for this recurring control.');
  if (details.nextReview && details.nextReview < details.reviewDate) throw new Error('The next review date cannot precede the review date.');
  if (kind === 'recovery' && !recoveryClasses.includes(body.classification)) throw new Error('Select a valid recovery classification.');
  if (!['unknown', 'not-implemented', 'implemented', 'tested', 'deployed'].includes(body.progress)) throw new Error('Select valid remediation progress.');
  if (['tested', 'deployed'].includes(body.progress) && !details.testing) throw new Error('Record testing evidence before marking a change tested or deployed.');
  if (body.progress === 'deployed' && !details.remediation) throw new Error('Record the deployed remediation.');
  return { ...details, status: body.status, verification: body.verification, progress: body.progress,
    classification: kind === 'recovery' ? body.classification : '' };
}

function createSecurityAuditRouter({ dbQuery = query } = {}) {
  const router = express.Router();
  router.use(ensureAuthenticated, ensureRole('ADMIN'));
  router.use((req, res, next) => {
    res.set({ 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' });
    if (req.user.is_active === false) return res.status(403).render('error', { title: 'Access denied', message: 'An active Global ADMIN account is required.' });
    if (!req.session.securityAuditCsrf) req.session.securityAuditCsrf = crypto.randomBytes(32).toString('hex');
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const supplied = Buffer.from(typeof req.body?.csrf === 'string' ? req.body.csrf : '');
      const expected = Buffer.from(req.session.securityAuditCsrf);
      if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
        return res.status(403).render('error', { title: 'Form expired', message: 'Reload the page and try again. No changes were made.' });
      }
    }
    next();
  });
  router.get('/', async (req, res, next) => {
    try {
      const [result, notices] = await Promise.all([
        dbQuery('SELECT * FROM security_audit_records ORDER BY updated_at DESC, record_key'),
        dbQuery(`SELECT COUNT(*)::int AS total_count,
          (COUNT(*) FILTER (WHERE COALESCE(details->>'status', '') NOT IN ('resolved', 'not-affected')))::int AS open_count,
          (COUNT(*) FILTER (WHERE details->>'status' = 'resolved'))::int AS resolved_count,
          (COUNT(*) FILTER (WHERE details->>'status' = 'not-affected'))::int AS not_affected_count
          FROM security_vulnerability_notices`)
      ]);
      const records = Object.fromEntries(result.rows.map(row => [row.record_key, row]));
      const customItems = result.rows.filter(row => row.kind === 'recovery' && row.record_key.startsWith('recovery:custom-'))
        .map(row => ({ id: row.record_key.slice('recovery:'.length), title: row.details.title }));
      res.render('admin/security-audit', { title: 'Security & Disaster Recovery', controls, recoveryItems: [...recoveryItems, ...customItems], baseline, recoveryContext,
        records, history: result.rows, noticeCounts: notices.rows[0], statuses, verificationLevels, recoveryClasses,
        csrf: req.session.securityAuditCsrf, saved: req.query.saved === '1' });
    } catch (error) { next(error); }
  });
  router.post('/recovery', async (req, res, next) => {
    let details;
    try {
      if (typeof req.body.title !== 'string' || !req.body.title.trim() || req.body.title.length > 200 ||
          secretPattern.test(req.body.title)) {
        return res.status(400).render('error', { title: 'Invalid recovery record', message: 'Enter a title of up to 200 characters without secrets.' });
      }
      details = { ...validateReview(req.body, 'recovery', {}), title: req.body.title.trim() };
    } catch (error) {
      return res.status(400).render('error', { title: 'Invalid recovery record', message: error.message });
    }
    try {
      await dbQuery(`INSERT INTO security_audit_records (record_key, kind, details, updated_by)
        VALUES ($1, 'recovery', $2::jsonb, $3)`, [`recovery:custom-${crypto.randomUUID()}`, JSON.stringify(details), req.user.email]);
      return res.redirect('/admin/security-recovery?saved=1#recovery');
    } catch (error) { return next(error); }
  });
  router.post('/:kind/:id', async (req, res, next) => {
    const { kind, id } = req.params;
    let item = kind === 'control' ? controls.find(control => control.id === id) :
      kind === 'recovery' ? recoveryItems.find(record => record.id === id) : null;
    if (!item && kind === 'recovery' && /^custom-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) {
      try {
        const found = await dbQuery('SELECT details FROM security_audit_records WHERE record_key = $1 AND kind = $2', [`recovery:${id}`, kind]);
        if (found.rows.length) item = { id, title: found.rows[0].details.title, custom: true };
      } catch (error) { return next(error); }
    }
    if (!item || !/^(0|[1-9]\d{0,8})$/.test(req.body?.version || '')) {
      return res.status(400).render('error', { title: 'Invalid review', message: 'Select a valid record and version.' });
    }
    let details;
    try {
      details = validateReview(req.body, kind, item);
      if (item.custom) details.title = item.title;
    }
    catch (error) { return res.status(400).render('error', { title: 'Invalid review', message: error.message }); }
    const recordKey = `${kind}:${id}`;
    const version = Number(req.body.version);
    try {
      let result;
      if (version === 0) {
        result = await dbQuery(`INSERT INTO security_audit_records (record_key, kind, details, updated_by)
          VALUES ($1, $2, $3::jsonb, $4) ON CONFLICT DO NOTHING RETURNING record_key`,
        [recordKey, kind, JSON.stringify(details), req.user.email]);
      } else {
        result = await dbQuery(`UPDATE security_audit_records SET
          history = history || jsonb_build_array(jsonb_build_object('details', details, 'version', version,
            'updated_by', updated_by, 'updated_at', updated_at)),
          details = $1::jsonb, updated_by = $2, updated_at = NOW(), version = version + 1
          WHERE record_key = $3 AND kind = $4 AND version = $5 RETURNING record_key`,
        [JSON.stringify(details), req.user.email, recordKey, kind, version]);
      }
      if (!result.rows.length) return res.status(409).render('error', { title: 'Review changed', message: 'Reload the page before saving; no changes were made.' });
      return res.redirect('/admin/security-recovery?saved=1');
    } catch (error) { return next(error); }
  });
  return router;
}

module.exports = { createSecurityAuditRouter, validateReview, recoveryItems };
