const crypto = require('crypto');
const path = require('path');
const express = require('express');
const { validAudienceContentRequest, internationalParentLiveWebAvailable, parentPagePolicy,
  internationalSharedContentAvailable, sendSharedInternationalContent } = require('./internationalParent');
const { createLiveAccountReviewService } = require('./internationalAccountReview');

function createInternationalParentViewRouter({ env = process.env, service, serviceFactory = createLiveAccountReviewService,
  webAvailable = internationalParentLiveWebAvailable } = {}) {
  const router = express.Router();
  let firebase = service;
  const getService = () => {
    if (!firebase) firebase = serviceFactory(env);
    return firebase;
  };
  router.use((req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    if (!req.user?.id || req.user.is_active === false || !req.user.roles?.includes('ADMIN')) {
      return res.status(403).json({ error: 'Global administrator access is required.' });
    }
    if (env.INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED !== 'true' ||
        env.INTERNATIONAL_PARENT_API_LIVE_ENABLED !== 'true' || !webAvailable(env)) {
      return res.status(503).json({ error: 'International parent access is not available.' });
    }
    return next();
  });
  router.get('/', (req, res) => {
    res.set('Content-Security-Policy', parentPagePolicy);
    return res.render('international-home', {
      schoolUser: req.user, parentAvailable: true, parentPreview: true,
      contentEnabled: internationalSharedContentAvailable(env)
    });
  });
  router.get('/shared-map', (req, res) =>
    res.sendFile(path.join(__dirname, 'international-school-map.jpg'), { cacheControl: false }));
  router.get('/shared/content/:kind', (req, res) =>
    sendSharedInternationalContent(req, res, getService, env));
  router.post('/select', async (req, res) => {
    if (!req.is('application/json') || (req.get('Sec-Fetch-Site') && req.get('Sec-Fetch-Site') !== 'same-origin')) {
      return res.status(403).json({ error: 'Parent selection requires a same-origin request.' });
    }
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || email.endsWith('@westlandhigh.school.nz')) {
      return res.status(400).json({ error: 'Enter the exact parent email address.' });
    }
    if (!req.session) return res.status(503).json({ error: 'Parent View is temporarily unavailable.' });
    delete req.session.internationalParentView;
    try {
      const parent = await getService().parentViewAccountByEmail(email);
      if (!parent || parent.disabled || !parent.uid || !parent.email ||
          parent.email.trim().toLowerCase() !== email) {
        return res.status(404).json({ error: 'An active parent account was not found.' });
      }
      await getService().auditParentView(req.user.id, parent.uid, 'select');
      const token = crypto.randomBytes(32).toString('hex');
      req.session.internationalParentView = { token, uid: parent.uid, actorId: req.user.id, expiresAt: Date.now() + 15 * 60 * 1000 };
      return res.json({ token, email: parent.email, verified: parent.emailVerified === true });
    } catch (error) {
      if (error.code === 'auth/user-not-found') return res.status(404).json({ error: 'An active parent account was not found.' });
      console.error('[international-parent-view] Unable to select parent.');
      return res.status(503).json({ error: 'Parent View is temporarily unavailable.' });
    }
  });
  router.use('/data/:token', async (req, res, next) => {
    const view = req.session?.internationalParentView;
    if (!view || view.actorId !== req.user.id || view.expiresAt <= Date.now() ||
        !/^[0-9a-f]{64}$/.test(req.params.token) || req.params.token !== view.token) {
      return res.status(403).json({ error: 'Select the parent again to continue.' });
    }
    try {
      const parent = await getService().parentViewAccount(view.uid);
      const email = typeof parent?.email === 'string' ? parent.email.trim().toLowerCase() : '';
      if (!parent || parent.disabled || parent.uid !== view.uid || parent.emailVerified !== true ||
          !email || email.endsWith('@westlandhigh.school.nz')) {
        return res.status(403).json({ error: 'This account does not have verified parent access.' });
      }
      req.internationalPreviewUid = view.uid;
      return next();
    } catch (error) {
      if (error.code === 'auth/user-not-found') return res.status(403).json({ error: 'This account does not have verified parent access.' });
      console.error('[international-parent-view] Unable to verify parent.');
      return res.status(503).json({ error: 'Parent View is temporarily unavailable.' });
    }
  });
  router.get('/data/:token/reports', async (req, res) => {
    try {
      await getService().auditParentView(req.user.id, req.internationalPreviewUid, 'reports');
      const reports = await getService().reports(req.internationalPreviewUid);
      if (reports === null) return res.status(403).json({ error: 'This account does not have parent access.' });
      return res.json({ reports });
    } catch (error) {
      console.error('[international-parent-view] Unable to load reports.');
      return res.status(503).json({ error: 'International parent reports are temporarily unavailable.' });
    }
  });
  router.get('/data/:token/content/:kind', async (req, res) => {
    if (env.INTERNATIONAL_PARENT_CONTENT_LIVE_ENABLED !== 'true') return res.status(503).json({ error: 'International content is not available.' });
    if (!validAudienceContentRequest(req.params.kind, req.query.language)) return res.status(400).json({ error: 'Select a valid content type and language.' });
    try {
      await getService().auditParentView(req.user.id, req.internationalPreviewUid, `content:${req.params.kind}`);
      const content = await getService().parentContent(req.internationalPreviewUid, req.params.kind, req.query.language);
      if (!content) return res.status(403).json({ error: 'This account does not have parent access.' });
      return res.json(content);
    } catch (error) {
      console.error('[international-parent-view] Unable to load content.');
      return res.status(503).json({ error: 'International content is temporarily unavailable.' });
    }
  });
  router.get('/data/:token/map', async (req, res) => {
    if (env.INTERNATIONAL_PARENT_CONTENT_LIVE_ENABLED !== 'true') return res.status(503).json({ error: 'International map is not available.' });
    try {
      await getService().auditParentView(req.user.id, req.internationalPreviewUid, 'map');
      if (!await getService().audienceAccess('parent', req.internationalPreviewUid)) return res.status(403).json({ error: 'This account does not have parent access.' });
      return res.sendFile(path.join(__dirname, 'international-school-map.jpg'), { cacheControl: false });
    } catch (error) {
      console.error('[international-parent-view] Unable to load map.');
      return res.status(503).json({ error: 'International map is temporarily unavailable.' });
    }
  });
  return router;
}

module.exports = { createInternationalParentViewRouter };
