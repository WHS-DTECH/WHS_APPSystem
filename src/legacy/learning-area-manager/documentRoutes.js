const crypto = require('crypto');
const express = require('express');
const { DOCX, importDocument } = require('./documents');
const { configuration, createDocumentDrive, fileIdFromLink, FILE_ID } = require('./documentDrive');

function createDocumentRouter({ query, env = process.env, drive = createDocumentDrive() }) {
  const router = express.Router({ mergeParams: true });
  let ready;
  async function initialize() {
    if (!ready) ready = query(`CREATE TABLE IF NOT EXISTS la_pgc_documents (
      id uuid PRIMARY KEY, staff_id text NOT NULL, kind text NOT NULL CHECK (kind IN ('pgc','observation')),
      drive_id text NOT NULL, drive_version text NOT NULL, title text NOT NULL,
      form jsonb NOT NULL, docx bytea NOT NULL, imported_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE(staff_id, kind, drive_id))`).catch(error => { ready = null; throw error; });
    await ready;
  }
  function token(req) { return req.get('x-pgc-drive-token') || ''; }
  function kind(value) { return value === 'pgc' || value === 'observation'; }
  function safe(req, res, next) {
    if (!req.session) return res.status(503).json({ error: 'A school session is required.' });
    if (!req.team.people.some(person => person.id === req.params.id)) {
      return res.status(404).json({ error: 'Profile not found or not authorised.' });
    }
    if (!req.session.pgcCsrf) req.session.pgcCsrf = crypto.randomBytes(32).toString('hex');
    if (req.method !== 'GET') {
      const actual = Buffer.from(req.get('x-pgc-csrf') || '');
      const expected = Buffer.from(req.session.pgcCsrf);
      if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
        return res.status(403).json({ error: 'Your session changed. Reload the profile and try again.' });
      }
    }
    next();
  }
  const handle = action => async (req, res) => {
    try { await action(req, res); }
    catch (error) {
      console.error('PGC document request failed:', error.name);
      const databaseError = typeof error.code === 'string';
      res.status(databaseError ? 503 : 400).json({ error: databaseError
        ? 'The document storage is unavailable. Please retry.'
        : error.message || 'The document operation failed. Please retry.' });
    }
  };
  router.use(express.json({ limit: '32kb' }), safe);
  router.get('/config', handle(async (req, res) => {
    res.json({ ...configuration(env), csrf: req.session.pgcCsrf });
  }));
  router.post('/list', handle(async (req, res) => {
    if (!kind(req.body?.kind)) return res.status(400).json({ error: 'Choose a PGC form or lesson observation.' });
    await drive.identity(token(req), req.user);
    await initialize();
    const records = (await query(`SELECT id,drive_id,drive_version,title,imported_at
      FROM la_pgc_documents WHERE staff_id=$1 AND kind=$2 ORDER BY imported_at DESC`,
    [req.params.id, req.body.kind])).rows;
    const visible = [];
    for (const record of records) {
      const file = await drive.metadata(token(req), record.drive_id);
      if (file) visible.push({ id: record.id, title: record.title,
        importedAt: record.imported_at, sourceChanged: file.version !== record.drive_version });
    }
    res.json({ documents: visible });
  }));
  router.post('/:documentId/view', handle(async (req, res) => {
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(req.params.documentId)) {
      return res.status(400).json({ error: 'Choose a saved document.' });
    }
    await drive.identity(token(req), req.user);
    await initialize();
    const record = (await query('SELECT drive_id,drive_version,form FROM la_pgc_documents WHERE id=$1 AND staff_id=$2',
      [req.params.documentId, req.params.id])).rows[0];
    const file = record && await drive.metadata(token(req), record.drive_id);
    if (!file) {
      return res.status(404).json({ error: 'The document is unavailable or your account cannot access it.' });
    }
    res.json({ form: record.form, sourceChanged: file.version !== record.drive_version });
  }));
  router.post('/import', handle(async (req, res) => {
    const fileId = typeof req.body?.fileId === 'string' && FILE_ID.test(req.body.fileId) ? req.body.fileId
      : fileIdFromLink(req.body?.fileUrl);
    if (!kind(req.body?.kind) || !fileId) {
      return res.status(400).json({ error: 'Choose a document or paste a valid Google Docs or Google Drive file link.' });
    }
    await drive.identity(token(req), req.user);
    const file = await drive.metadata(token(req), fileId);
    if (!file) return res.status(404).json({ error: 'The document is unavailable or your account cannot download it.' });
    const docx = await drive.download(token(req), file);
    const form = await importDocument(docx, req.body.kind);
    const checked = await drive.metadata(token(req), file.id);
    if (!checked || checked.version !== file.version) {
      return res.status(409).json({ error: 'The source changed or access was removed during import. Nothing was saved; retry.' });
    }
    await initialize();
    const result = await query(`INSERT INTO la_pgc_documents
      (id,staff_id,kind,drive_id,drive_version,title,form,docx)
      VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)
      ON CONFLICT (staff_id,kind,drive_id) DO UPDATE SET
      drive_version=EXCLUDED.drive_version,title=EXCLUDED.title,form=EXCLUDED.form,docx=EXCLUDED.docx,imported_at=now()
      RETURNING id`, [crypto.randomUUID(), req.params.id, req.body.kind, file.id, file.version,
      file.name.slice(0, 500), JSON.stringify(form), docx]);
    res.json({ id: result.rows[0].id });
  }));
  router.post('/:documentId/export', handle(async (req, res) => {
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(req.params.documentId)) {
      return res.status(400).json({ error: 'Choose a saved document.' });
    }
    await drive.identity(token(req), req.user);
    await initialize();
    const record = (await query('SELECT drive_id,title,docx FROM la_pgc_documents WHERE id=$1 AND staff_id=$2',
      [req.params.documentId, req.params.id])).rows[0];
    if (!record || !await drive.metadata(token(req), record.drive_id)) {
      return res.status(404).json({ error: 'The document is unavailable or your account cannot access it.' });
    }
    res.type(DOCX).attachment('pgc-document.docx').send(record.docx);
  }));
  return router;
}

module.exports = { createDocumentRouter };
