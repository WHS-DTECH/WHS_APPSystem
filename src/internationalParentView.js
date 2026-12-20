const crypto = require('crypto');
const path = require('path');
const express = require('express');
const { validAudienceContentRequest, internationalParentLiveWebAvailable, parentPagePolicy,
  internationalSharedContentAvailable, internationalParentProfilesEnabled, sendSharedInternationalContent } = require('./internationalParent');
const { createLiveAccountReviewService, validInternationalUid } = require('./internationalAccountReview');

function createInternationalParentViewRouter({ env = process.env, service, calendarService, serviceFactory = createLiveAccountReviewService,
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
      parentProfilesEnabled: internationalParentProfilesEnabled(env),
      calendarEnabled: env.INTERNATIONAL_GOOGLE_CALENDAR_ENABLED === 'true',
      contentEnabled: internationalSharedContentAvailable(env)
    });
  });
  router.get('/shared-map', (req, res) =>
    res.sendFile(path.join(__dirname, 'international-school-map.jpg'), { cacheControl: false }));
  router.get('/shared/content/:kind', (req, res) =>
    sendSharedInternationalContent(req, res, getService, env));
  router.get('/students', async (req, res) => {
    try {
      const students = await getService().parentViewStudents();
      await getService().auditStudentView(req.user.id, null, 'parent-student-list');
      return res.json({ students });
    } catch (error) {
      console.error('[international-parent-view] Unable to load students.');
      return res.status(503).json({ error: 'Students are temporarily unavailable.' });
    }
  });
  router.post('/parents', async (req, res) => {
    if (!req.is('application/json') || (req.get('Sec-Fetch-Site') && req.get('Sec-Fetch-Site') !== 'same-origin')) {
      return res.status(403).json({ error: 'Parent lookup requires a same-origin request.' });
    }
    const studentUid = req.body?.studentUid;
    if (!validInternationalUid(studentUid)) {
      return res.status(400).json({ error: 'Select a valid student.' });
    }
    try {
      const parents = await getService().parentViewCandidates(studentUid);
      if (!parents) return res.status(404).json({ error: 'The student was not found.' });
      await getService().auditStudentView(req.user.id, studentUid, 'parent-options');
      return res.json({ parents });
    } catch (error) {
      console.error('[international-parent-view] Unable to load linked parents.');
      return res.status(503).json({ error: 'Linked parents are temporarily unavailable.' });
    }
  });
  router.post('/select', async (req, res) => {
    if (!req.is('application/json') || (req.get('Sec-Fetch-Site') && req.get('Sec-Fetch-Site') !== 'same-origin')) {
      return res.status(403).json({ error: 'Parent selection requires a same-origin request.' });
    }
    const studentUid = req.body?.studentUid;
    const parentUid = req.body?.parentUid;
    if (!validInternationalUid(studentUid) || !validInternationalUid(parentUid)) {
      return res.status(400).json({ error: 'Select a valid student and linked parent.' });
    }
    if (!req.session) return res.status(503).json({ error: 'Parent View is temporarily unavailable.' });
    delete req.session.internationalParentView;
    try {
      const candidates = await getService().parentViewCandidates(studentUid);
      const parent = candidates?.find((item) => item.uid === parentUid);
      if (!parent) return res.status(403).json({ error: 'This parent is not currently verified and linked to the selected student.' });
      await getService().auditParentView(req.user.id, parent.uid, 'select', studentUid);
      const token = crypto.randomBytes(32).toString('hex');
      req.session.internationalParentView = { token, uid: parent.uid, studentUid, actorId: req.user.id, expiresAt: Date.now() + 15 * 60 * 1000 };
      return res.json({ token, email: parent.email, verified: true });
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
      if (view.studentUid && !await getService().parentViewLinked(view.uid, view.studentUid, email)) {
        return res.status(403).json({ error: 'The parent is no longer linked to the selected student.' });
      }
      req.internationalPreviewUid = view.uid;
      req.internationalPreviewEmail = email;
      return next();
    } catch (error) {
      if (error.code === 'auth/user-not-found') return res.status(403).json({ error: 'This account does not have verified parent access.' });
      console.error('[international-parent-view] Unable to verify parent.');
      return res.status(503).json({ error: 'Parent View is temporarily unavailable.' });
    }
  });
  router.get('/data/:token/reports', async (req, res) => {
    try {
      await getService().auditParentView(req.user.id, req.internationalPreviewUid, 'reports', req.session.internationalParentView.studentUid);
      const reports = await getService().parentViewReports(req.internationalPreviewUid, req.session.internationalParentView.studentUid, req.internationalPreviewEmail);
      if (reports === null) return res.status(403).json({ error: 'This account does not have parent access.' });
      return res.json({ reports });
    } catch (error) {
      console.error('[international-parent-view] Unable to load reports.');
      return res.status(503).json({ error: 'International parent reports are temporarily unavailable.' });
    }
  });
  router.get('/data/:token/students', async (req, res) => {
    if (!internationalParentProfilesEnabled(env)) return res.status(503).json({ error: 'Parent student profiles are not available.' });
    try {
      const studentUid = req.session.internationalParentView.studentUid;
      await getService().auditParentView(req.user.id, req.internationalPreviewUid, 'students', studentUid);
      const students = await getService().parentStudents(req.internationalPreviewUid, studentUid, req.internationalPreviewEmail);
      if (!students) return res.status(403).json({ error: 'This account does not have parent access.' });
      return res.json({ students });
    } catch (error) {
      console.error('[international-parent-view] Unable to load student profile.');
      return res.status(503).json({ error: 'Student profiles are temporarily unavailable.' });
    }
  });
  router.get('/data/:token/calendar', async (req, res) => {
    const calendar = require('./internationalCalendarRoutes');
    if (!calendar.enabled(env)) return res.status(503).json({ error: 'International Google Calendar is not available.' });
    try {
      if (!await getService().audienceAccess('parent', req.internationalPreviewUid, req.internationalPreviewEmail)) {
        return res.status(403).json({ error: 'This account does not have parent access.' });
      }
      await getService().auditParentView(req.user.id, req.internationalPreviewUid, 'calendar', req.session.internationalParentView.studentUid);
      return calendar.sendCalendar(req, res, calendarService);
    } catch (error) {
      console.error('[international-parent-view] Unable to verify calendar access.');
      return res.status(503).json({ error: 'International calendar access is temporarily unavailable.' });
    }
  });
  router.get('/data/:token/content/:kind', async (req, res) => {
    if (env.INTERNATIONAL_PARENT_CONTENT_LIVE_ENABLED !== 'true') return res.status(503).json({ error: 'International content is not available.' });
    if (!validAudienceContentRequest(req.params.kind, req.query.language)) return res.status(400).json({ error: 'Select a valid content type and language.' });
    try {
      await getService().auditParentView(req.user.id, req.internationalPreviewUid, `content:${req.params.kind}`);
      const content = await getService().parentContent(req.internationalPreviewUid, req.params.kind, req.query.language, req.internationalPreviewEmail);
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
      if (!await getService().audienceAccess('parent', req.internationalPreviewUid, req.internationalPreviewEmail)) return res.status(403).json({ error: 'This account does not have parent access.' });
      return res.sendFile(path.join(__dirname, 'international-school-map.jpg'), { cacheControl: false });
    } catch (error) {
      console.error('[international-parent-view] Unable to load map.');
      return res.status(503).json({ error: 'International map is temporarily unavailable.' });
    }
  });
  return router;
}

module.exports = { createInternationalParentViewRouter };
