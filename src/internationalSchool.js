const express = require('express');
const { authorisedModuleUser } = require('./moduleIdentity');
const { createFirebaseService } = require('./internationalParent');

function createInternationalSchoolRouter({ env = process.env, authorise = authorisedModuleUser, service } = {}) {
  const router = express.Router();
  let firebase = service;
  router.use(async (req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    if (env.INTERNATIONAL_SCHOOL_API_ENABLED !== 'true' || env.INTERNATIONAL_FIREBASE_PROJECT_ID !== 'whs-international-test') {
      return res.status(503).json({ error: 'International school access is not available.' });
    }
    if (!req.user?.id || req.user.is_active === false) {
      return res.status(401).json({ error: 'Active school sign-in required.' });
    }
    try {
      const user = await authorise(req.user.id, 'international-app');
      if (!user || (!user.roles?.includes('ADMIN') &&
          !user.module_roles?.some((role) => ['lead-teacher', 'teacher'].includes(role)))) {
        return res.status(403).json({ error: 'Your school account cannot review International reports.' });
      }
      return next();
    } catch (error) {
      console.error('[international-school] Unable to verify access.');
      return res.status(503).json({ error: 'International school access is temporarily unavailable.' });
    }
  });
  router.get('/reports', async (req, res) => {
    try {
      if (!firebase) firebase = createFirebaseService(env);
      return res.json({ reports: await firebase.staffReports() });
    } catch (error) {
      console.error('[international-school] Unable to load reports.');
      return res.status(503).json({ error: 'International reports are temporarily unavailable.' });
    }
  });
  router.post('/parent-link-review', async (req, res) => {
    if (env.INTERNATIONAL_LINK_REVIEW_ENABLED !== 'true') {
      return res.status(503).json({ error: 'International link review is not available.' });
    }
    const validUid = (uid) => typeof uid === 'string' && uid.length > 0 && uid.length <= 128 &&
      !/[\/\x00-\x1f\x7f]/.test(uid) && uid !== '.' && uid !== '..' && !/^__.*__$/.test(uid);
    if (!req.is('application/json') || !validUid(req.body?.parentUid) || !validUid(req.body?.studentUid)) {
      return res.status(400).json({ error: 'Provide exact parent and student IDs as JSON.' });
    }
    try {
      if (!firebase) firebase = createFirebaseService(env);
      const review = await firebase.reviewParentLink(req.body.parentUid, req.body.studentUid);
      return res.json(review);
    } catch (error) {
      if (error.code === 'auth/user-not-found') return res.status(404).json({ error: 'Parent account not found.' });
      console.error('[international-school] Unable to load link review.');
      return res.status(503).json({ error: 'International link review is temporarily unavailable.' });
    }
  });
  return router;
}

module.exports = { createInternationalSchoolRouter };
