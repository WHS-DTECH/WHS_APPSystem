const express = require('express');
const { authorisedModuleUser } = require('./moduleIdentity');
const { createFirebaseService } = require('./internationalParent');

function createInternationalSchoolRouter({ env = process.env, authorise = authorisedModuleUser, service } = {}) {
  const router = express.Router();
  let firebase = service;
  router.get('/reports', async (req, res) => {
    res.set('Cache-Control', 'no-store');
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
      if (!firebase) firebase = createFirebaseService(env);
      return res.json({ reports: await firebase.staffReports() });
    } catch (error) {
      console.error('[international-school] Unable to verify access or load reports.');
      return res.status(503).json({ error: 'International reports are temporarily unavailable.' });
    }
  });
  return router;
}

module.exports = { createInternationalSchoolRouter };
