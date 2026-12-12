const express = require('express');
const { createLiveAccountReviewService, validInternationalUid } = require('./internationalAccountReview');

function createInternationalStudentViewRouter({ env = process.env, service, serviceFactory = createLiveAccountReviewService } = {}) {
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
    if (env.INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED !== 'true' || env.INTERNATIONAL_STAFF_READ_LIVE_ENABLED !== 'true') {
      return res.status(503).json({ error: 'International student view is not available.' });
    }
    return next();
  });
  router.get('/students', async (req, res) => {
    try {
      const students = await getService().students();
      await getService().auditStudentView(req.user.id, null, 'student-list');
      return res.json({ students });
    } catch (error) {
      console.error('[international-student-view] Unable to load students.');
      return res.status(503).json({ error: 'Students are temporarily unavailable.' });
    }
  });
  router.post('/select', async (req, res) => {
    if (!req.is('application/json') || (req.get('Sec-Fetch-Site') && req.get('Sec-Fetch-Site') !== 'same-origin')) {
      return res.status(403).json({ error: 'Student selection requires a same-origin request.' });
    }
    const uid = req.body?.studentUid;
    if (!validInternationalUid(uid)) return res.status(400).json({ error: 'Select a valid student.' });
    if (!req.session) return res.status(503).json({ error: 'Student View is temporarily unavailable.' });
    delete req.session.internationalStudentView;
    try {
      const student = await getService().studentRecord(uid);
      if (!student || student.role !== 'student') return res.status(404).json({ error: 'The student was not found.' });
      await getService().auditStudentView(req.user.id, uid, 'select');
      req.session.internationalStudentView = { uid, actorId: req.user.id, expiresAt: Date.now() + 15 * 60 * 1000 };
      return res.json({ selected: true });
    } catch (error) {
      console.error('[international-student-view] Unable to select student.');
      return res.status(503).json({ error: 'Student View is temporarily unavailable.' });
    }
  });
  router.get('/record', async (req, res) => {
    const view = req.session?.internationalStudentView;
    if (!view || view.actorId !== req.user.id || view.expiresAt <= Date.now() || !validInternationalUid(view.uid)) {
      return res.status(403).json({ error: 'Select the student again to continue.' });
    }
    try {
      await getService().auditStudentView(req.user.id, view.uid, 'record');
      const record = await getService().studentPreview(view.uid);
      if (!record) return res.status(403).json({ error: 'The student record is no longer available.' });
      return res.json(record);
    } catch (error) {
      console.error('[international-student-view] Unable to load student record.');
      return res.status(503).json({ error: 'Student records are temporarily unavailable.' });
    }
  });
  return router;
}

module.exports = { createInternationalStudentViewRouter };
