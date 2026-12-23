'use strict';

const express = require('express');
const path = require('path');
const { renderShell } = require('./shell');
const { TYPES } = require('./syncStore');

function statusError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function sendError(res, error) {
  const status = error.status && error.status >= 400 && error.status <= 599 ? error.status : 502;
  res.status(status).json({ error: status === 502 ? 'Learning Sites Sync is unavailable. Retry shortly or contact an administrator.' : error.message });
}

function toAssessments(type, items) {
  return type === 'junior-units'
    ? items
    : items.map(item => `${item.number} - ${item.title}`);
}

// Embedded hosting supplies req.user from Global Control; never trust identity headers.
function createModuleRouter({ profileRequest, syncRequest, courseEvidenceRequest, sourceStore, unitIndexStore, googleClientId, automaticSpreadsheet } = {}) {
  const router = express.Router();

  async function coreSync(req, body) {
    if (!syncRequest) throw statusError('The Global Control Learning Sites Sync connection is not configured.', 503);
    const response = await syncRequest(req, body);
    const result = await response.json();
    if (!response.ok) throw statusError(result.error || 'Learning Sites Sync request failed.', response.status);
    return result;
  }

  async function requireSyncAccess(req) {
    const result = await coreSync(req, { action: 'access' });
    if (!result.canSync) throw statusError('Learning Sites administrator access is required to manage or sync course content.', 403);
  }

  async function verifyTarget(req, courseCode, year) {
    if (!Number.isInteger(year) || year < 2000 || year > 2100) {
      throw statusError('Choose a valid school year for the course mapping.', 400);
    }
    if (!profileRequest) throw statusError('The Global Control Learning Area Profile connection is not configured.', 503);
    const response = await profileRequest(req, { year });
    const profile = await response.json();
    if (!response.ok) throw statusError(profile.error || 'Learning Area Profile is unavailable.', response.status);
    const mapped = profile.departments?.some(area => area.classes?.some(item =>
      item.learningSiteCodes?.includes(courseCode)));
    const loaded = profile.learningSites?.some(site => site.code === courseCode && site.status === 'loaded');
    if (!mapped || !loaded) throw statusError('Choose a course mapped to a current Learning Site in this profile.', 400);
  }

  function verifyTypeTarget(courseCode, type) {
    const matches = type === 'junior-units'
      ? /^J/.test(courseCode)
      : /^(?:11|12|13)/.test(courseCode);
    if (!matches) throw statusError('Choose a Junior course for unit names or a Senior course for standards.', 400);
  }

  async function source(req, courseCode, type, year) {
    if (!sourceStore) throw statusError('Unit Library source storage is not configured.', 503);
    if (typeof courseCode !== 'string' || !/^[A-Z0-9-]{1,20}$/.test(courseCode) || !TYPES.has(type)) {
      throw statusError('Choose a valid Learning Sites course and sync type.', 400);
    }
    verifyTypeTarget(courseCode, type);
    await verifyTarget(req, courseCode, year);
    return sourceStore.get(courseCode, type);
  }

  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!req.user) return res.status(401).json({ error: 'School sign-in required.' });
    if (!req.user.roles?.some((role) => ['ADMIN', 'Teacher'].includes(role))) {
      return res.status(403).json({ error: 'Teacher access required.' });
    }
    next();
  });
  router.use('/framework', express.static(path.join(__dirname, 'public')));
  router.get('/api/lesson-activities', async (req, res, next) => {
    try {
      if (!unitIndexStore) throw statusError('Lesson Activity storage is not configured.', 503);
      res.json(await unitIndexStore.readLessonActivities());
    } catch (error) {
      if (error.status) return res.status(error.status).json({ error: error.message });
      next(error);
    }
  });
  router.get('/api/theme-guides', async (req, res, next) => {
    try {
      if (!unitIndexStore) throw statusError('Theme Guide storage is not configured.', 503);
      res.json(await unitIndexStore.readThemeGuides());
    } catch (error) {
      if (error.status) return res.status(error.status).json({ error: error.message });
      next(error);
    }
  });
  router.get('/api/unit-index', async (req, res, next) => {
    try {
      if (!unitIndexStore) throw statusError('Unit Library storage is not configured.', 503);
      const isAdmin = req.user.roles.includes('ADMIN');
      res.json({ ...(await unitIndexStore.read()), isAdmin, googleClientId: isAdmin ? googleClientId || null : null,
        automaticConfigured: Boolean(automaticSpreadsheet?.configured) });
    } catch (error) {
      if (error.status) return res.status(error.status).json({ error: error.message });
      next(error);
    }
  });
  router.get('/api/unit-index/automatic/:action', async (req, res, next) => {
    try {
      if (!req.user.roles.includes('ADMIN')) throw statusError('Global administrator access is required.', 403);
      if (!automaticSpreadsheet || !req.session) throw statusError('Automatic spreadsheet sync is not configured.', 503);
      if (req.params.action === 'connect') {
        const target = automaticSpreadsheet.start(req);
        await new Promise((resolve, reject) => req.session.save(error => error ? reject(error) : resolve()));
        return res.redirect(target);
      }
      if (req.params.action === 'callback') {
        await automaticSpreadsheet.finish(req);
        return res.redirect((req.baseUrl || '') + '/#unit-library');
      }
      res.status(404).send('Unknown spreadsheet connection action.');
    } catch (error) {
      if (error.status) return res.status(error.status).type('text').send(error.message);
      console.error('Spreadsheet connection failed.');
      res.status(502).type('text').send('Spreadsheet connection failed. Check Google access and configuration, then retry.');
    }
  });
  router.post('/api/unit-index/automatic/disconnect', async (req, res, next) => {
    try {
      if (!req.user.roles.includes('ADMIN')) throw statusError('Global administrator access is required.', 403);
      if (!automaticSpreadsheet) throw statusError('Automatic spreadsheet sync is not configured.', 503);
      await automaticSpreadsheet.disconnect();
      res.json({ disconnected: true });
    } catch (error) {
      if (error.status) return res.status(error.status).json({ error: error.message });
      next(error);
    }
  });
  router.post('/api/unit-index/:action', express.json({ limit: '1mb' }), async (req, res, next) => {
    try {
      if (!req.user.roles.includes('ADMIN')) throw statusError('Global administrator access is required to sync the Unit Library.', 403);
      if (!unitIndexStore) throw statusError('Unit Library storage is not configured.', 503);
      if (req.params.action === 'preview') return res.json(await unitIndexStore.preview(req.body?.rows, req.body?.overviews));
      if (req.params.action === 'apply') return res.json(await unitIndexStore.apply(req.body?.rows, req.body?.revision, req.user.id, req.body?.overviews));
      res.status(404).json({ error: 'Unknown Unit Library action.' });
    } catch (error) {
      if (error.status) return res.status(error.status).json({ error: error.message });
      next(error);
    }
  });
  router.get('/api/learning-areas', async (req, res, next) => {
    if (typeof req.query.year !== 'string' || !/^(?:20\d\d|2100)$/.test(req.query.year)) {
      return res.status(400).json({ error: 'Choose a school year from 2000 to 2100.' });
    }
    if (!profileRequest) return res.status(503).json({ error: 'The Global Control Learning Area Profile connection is not configured.' });
    try {
      const response = await profileRequest(req, { year: Number(req.query.year) });
      res.status(response.status).json(await response.json());
    } catch (error) { next(error); }
  });
  router.get('/api/year-groups', async (req, res, next) => {
    if (typeof req.query.year !== 'string' || !/^(?:20\d\d|2100)$/.test(req.query.year)) {
      return res.status(400).json({ error: 'Choose a school year from 2000 to 2100.' });
    }
    if (!profileRequest) return res.status(503).json({ error: 'The Global Control Learning Area Profile connection is not configured.' });
    try {
      const response = await profileRequest(req, { year: Number(req.query.year), includeYearGroups: true });
      res.status(response.status).json(await response.json());
    } catch (error) { next(error); }
  });
  router.post('/api/course-evidence', express.json({ limit: '4kb' }), async (req, res, next) => {
    if (!courseEvidenceRequest) return res.status(503).json({ error: 'Course evidence is not configured.' });
    try {
      const { year, area, course, classCode, terms, band } = req.body || {};
      const response = await courseEvidenceRequest(req, { year, area, course, classCode, terms, band });
      res.status(response.status).json(await response.json());
    } catch (error) { next(error); }
  });
  router.get('/api/sync/access', async (req, res) => {
    try {
      res.json(await coreSync(req, { action: 'access' }));
    } catch (error) { sendError(res, error); }
  });
  router.get('/api/sync/standards', async (req, res) => {
    if (typeof req.query.year !== 'string' || !/^(?:20\d\d|2100)$/.test(req.query.year)) {
      return res.status(400).json({ error: 'Choose a school year from 2000 to 2100.' });
    }
    try {
      await requireSyncAccess(req);
      res.json(await coreSync(req, { action: 'standards', year: Number(req.query.year) }));
    } catch (error) { sendError(res, error); }
  });
  router.get('/api/sync/source', async (req, res) => {
    try {
      await requireSyncAccess(req);
      const year = Number(req.query.year);
      res.json(await source(req, req.query.courseCode, req.query.type, year));
    } catch (error) { sendError(res, error); }
  });
  router.put('/api/sync/source', express.json({ limit: '32kb' }), async (req, res) => {
    try {
      await requireSyncAccess(req);
      if (!sourceStore) throw statusError('Unit Library source storage is not configured.', 503);
      if (!TYPES.has(req.body?.type)) throw statusError('Choose Junior unit names or Senior standards.', 400);
      if (!Array.isArray(req.body.items)) throw statusError('Enter a list of source items.', 400);
      if (typeof req.body.courseCode !== 'string' || !/^[A-Z0-9-]{1,20}$/.test(req.body.courseCode)) {
        throw statusError('Choose a valid Learning Sites course.', 400);
      }
      verifyTypeTarget(req.body.courseCode, req.body.type);
      await verifyTarget(req, req.body.courseCode, req.body.year);
      if (req.body.type === 'senior-standards') {
        const existing = await sourceStore.get(req.body.courseCode, req.body.type);
        const prior = new Set(existing.items.map(item => item.number + '\u0000' + item.title));
        const additions = req.body.items.filter(item => !prior.has(item?.number + '\u0000' + item?.title));
        if (additions.length) {
          if (!Number.isInteger(req.body.year) || req.body.year < 2000 || req.body.year > 2100) {
            throw statusError('Choose a valid school year to check My Standards.', 400);
          }
          const result = await coreSync(req, { action: 'standards', year: req.body.year });
          const available = new Set((result.standards || []).map(item => item.number + '\u0000' + item.title));
          if (!additions.every(item => available.has(item?.number + '\u0000' + item?.title))) {
            throw statusError("Choose Senior standards from the signed-in user's Teacher Planner My Standards list.", 400);
          }
        }
      }
      const saved = await sourceStore.save({
        courseCode: req.body.courseCode,
        type: req.body.type,
        items: req.body.items,
        year: req.body.year,
        actorId: req.user.id
      });
      res.json(saved);
    } catch (error) { sendError(res, error); }
  });
  router.post('/api/sync/preview', express.json({ limit: '32kb' }), async (req, res) => {
    try {
      await requireSyncAccess(req);
      const saved = await source(req, req.body?.courseCode, req.body?.type, req.body?.year);
      if (!saved.items.length) throw statusError('Save at least one source item before previewing.', 400);
      const result = await coreSync(req, {
        action: 'preview',
        entries: [{ courseCode: req.body.courseCode, assessments: toAssessments(req.body.type, saved.items) }]
      });
      res.json(result);
    } catch (error) { sendError(res, error); }
  });
  router.post('/api/sync/apply', express.json({ limit: '32kb' }), async (req, res) => {
    try {
      await requireSyncAccess(req);
      if (req.body?.confirm !== true) throw statusError('Review the preview and confirm before syncing.', 400);
      const saved = await source(req, req.body?.courseCode, req.body?.type, req.body?.year);
      if (!saved.items.length) throw statusError('Save at least one source item before syncing.', 400);
      const result = await coreSync(req, {
        action: 'apply',
        entries: [{ courseCode: req.body.courseCode, assessments: toAssessments(req.body.type, saved.items) }]
      });
      res.json(result);
    } catch (error) { sendError(res, error); }
  });
  router.get('/', (req, res) => {
    const standalone = Boolean(req.moduleStandalone);
    const coreUrl = standalone ? new URL(process.env.GLOBAL_CONTROL_URL).origin : '';
    res.type('html').send(renderShell({ baseUrl: req.baseUrl.replace(/\/$/, '') + '/', coreUrl, standalone }));
  });
  return router;
}

module.exports = { createModuleRouter, toAssessments };
