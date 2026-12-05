const express = require('express');
const crypto = require('node:crypto');
const multer = require('multer');
const { MAX_FILE } = require('./publicationImages');
const { suggestions } = require('./articleBuilder');

function createPublicationRouter({ service, connection, teamData, staffOverviewAccess, staffingHistory }) {
  const router = express.Router();
  router.use(teamData, staffOverviewAccess);
  router.use('/google', connection.router);
  router.use((req, res, next) => {
    if (!req.session) return res.status(503).json({ error: 'Your school session is unavailable. Sign in again.' });
    req.session.publicationApiCsrf ||= crypto.randomBytes(32).toString('hex');
    if (!['GET', 'HEAD'].includes(req.method)) {
      const actual = Buffer.from(req.get('x-publication-csrf') || '');
      const expected = Buffer.from(req.session.publicationApiCsrf);
      if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
        return res.status(403).json({ error: 'Your session changed. Reload publications before saving.' });
      }
    }
    next();
  });
  const wrap = action => async (req, res) => {
    try { res.json(await action(req)); }
    catch (error) {
      console.error('Publication operation failed:', error.name, error.status || 503);
      res.status([400, 403, 404, 409, 502, 503].includes(error.status) ? error.status : 503)
        .json({ error: error.status ? error.message : 'Publications could not be saved or verified. Keep your text and retry; contact the administrator if this continues.' });
    }
  };
  router.use(express.json({ limit: '500kb' }));
  router.get('/staffing/profiles', wrap(async req => {
    if (!staffingHistory) throw Object.assign(new Error('Staff Profile history is not configured.'), { status: 503 });
    return { profiles: await staffingHistory.list(req), csrf: req.session.publicationApiCsrf };
  }));
  router.put('/staffing/profiles/:id', wrap(async req => {
    if (!staffingHistory) throw Object.assign(new Error('Staff Profile history is not configured.'), { status: 503 });
    return staffingHistory.save(req, req.params.id, req.body);
  }));
  router.post('/staffing/compare', wrap(async req => {
    if (!staffingHistory) throw Object.assign(new Error('Staff Profile history is not configured.'), { status: 503 });
    return staffingHistory.compare(req, req.body.year);
  }));
  router.post(['/staffing/profiles/:id/change', '/staffing/profiles/:id/arrival'], wrap(async req => {
    if (!staffingHistory) throw Object.assign(new Error('Staff Profile history is not configured.'), { status: 503 });
    const person = await staffingHistory.confirmChange(req, req.params.id, req.body);
    return { version: person.version, suggestions: suggestions([person], req.body.year) };
  }));
  router.get('/:year/builder', wrap(async req => ({
    ...await service.builderSnapshot(req, req.params.year), csrf: req.session.publicationApiCsrf
  })));
  router.post('/:year/builder/preview', wrap(req => service.builderPreview(req, req.params.year, req.body)));
  router.put('/:year/builder', wrap(req => service.saveBuilder(req, req.params.year, req.body)));
  router.get('/:year', wrap(async req => ({
    ...await service.snapshot(req, req.params.year), csrf: req.session.publicationApiCsrf
  })));
  router.post('/:year/stories', wrap(req => service.story(req, req.params.year)));
  router.post('/:year/refresh', wrap(req => service.refresh(req, req.params.year)));
  router.put('/:year/settings', wrap(req => service.configure(req, req.params.year, req.body)));
  router.put('/:year/tech-event-source', wrap(req => service.configureTechEvents(req, req.params.year, req.body)));
  router.get('/:year/email-preview', wrap(req => service.preview(req, req.params.year)));
  router.post('/:year/test-email', wrap(req => service.testEmail(req, req.params.year)));
  router.get('/contributions/:id', wrap(req => service.get(req, req.params.id)));
  router.put('/contributions/:id/draft', wrap(req => service.draft(req, req.params.id, req.body)));
  router.put('/contributions/:id/review', wrap(req => service.review(req, req.params.id, req.body)));
  router.post('/contributions/:id/submit', wrap(req => service.submit(req, req.params.id, req.body.version)));
  router.post('/contributions/:id/image-decision', wrap(req => service.decide(req, req.params.id, req.body)));
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE, files: 1, fields: 10, fieldSize: 5000 } });
  router.post('/contributions/:id/images', upload.single('image'), wrap(req => service.image(req, req.params.id, req.body, req.file)));
  router.put('/contributions/:id/images/:image', wrap(req => service.imageDetails(req, req.params.id, req.params.image, req.body)));
  router.use((error, _req, res, _next) => {
    console.error('Publication upload or input rejected:', error.code || error.name);
    res.status(400).json({ error: 'The request could not be read. Upload one JPG, PNG or TIF under 8 MB and keep text within the displayed limits.' });
  });
  return router;
}

module.exports = { createPublicationRouter };
