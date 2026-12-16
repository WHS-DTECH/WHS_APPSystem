const crypto = require('crypto');
const express = require('express');
const { query } = require('./db');
const { ensureAuthenticated, ensureRole } = require('./middleware');

const ELIGIBLE = `(m.module_key NOT IN ('core','kamar-uploader','module-builder','technology-hub','dtech-hub','food-room','sewing-hub','workshop')
  AND (m.module_key IN ('learning-sites','teacher-planner','whs-assessment-manager','whs-relief-library')
  OR EXISTS (SELECT 1 FROM student_apps s WHERE (m.module_key=s.hub_key OR m.module_key='student-app-'||s.slug)
    AND s.moved_to_development_at IS NOT NULL AND s.hosted_module_released_at IS NOT NULL)
  OR EXISTS (SELECT 1 FROM module_builder_projects p WHERE p.slug=m.module_key
    AND p.stage='released' AND p.deployment_type='embedded' AND NOT p.listed_as_student_app))
  AND (EXISTS (SELECT 1 FROM student_apps s WHERE (m.module_key=s.hub_key OR m.module_key='student-app-'||s.slug)
      AND s.moved_to_development_at IS NOT NULL AND s.hosted_module_released_at IS NOT NULL)
    OR EXISTS (SELECT 1 FROM module_builder_projects p WHERE p.slug=m.module_key
      AND p.stage='released' AND p.deployment_type='embedded' AND NOT p.listed_as_student_app)
    OR (NOT EXISTS (SELECT 1 FROM student_apps s WHERE (m.module_key=s.hub_key OR m.module_key='student-app-'||s.slug)
        AND s.moved_to_development_at IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM student_app_transitions t JOIN module_builder_projects p ON p.id=t.project_id
        WHERE p.slug=m.module_key AND p.stage IN ('draft','development','staging')))))`;

function createProjectCategoriesRouter({ dbQuery = query } = {}) {
  const router = express.Router();
  router.use(ensureAuthenticated, ensureRole('ADMIN'));
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.user.is_active === false) {
      return res.status(403).render('error', { title: 'Access denied', message: 'An active administrator account is required.' });
    }
    if (!req.session.projectCategoriesCsrf) req.session.projectCategoriesCsrf = crypto.randomBytes(32).toString('hex');
    if (req.method !== 'GET') {
      const supplied = Buffer.from(typeof req.body.csrf === 'string' ? req.body.csrf : '');
      const expected = Buffer.from(req.session.projectCategoriesCsrf);
      if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
        return res.status(403).render('error', { title: 'Form expired', message: 'Reload Project Transition and try again. Nothing was moved.' });
      }
    }
    next();
  });

  router.get('/', async (req, res, next) => {
    try {
      const modules = (await dbQuery(`SELECT m.module_key,m.display_name,m.is_active,m.navigation_category
        FROM modules m WHERE ${ELIGIBLE} ORDER BY m.display_name,m.module_key`)).rows;
      const saved = req.session.projectCategoriesNotice;
      delete req.session.projectCategoriesNotice;
      res.render('admin/project-categories', { title: 'Project Transition', modules,
        csrf: req.session.projectCategoriesCsrf, saved });
    } catch (error) { next(error); }
  });

  router.post('/', async (req, res, next) => {
    try {
      const { moduleKey, from, to } = req.body;
      if (typeof moduleKey !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(moduleKey) ||
          !['module', 'project'].includes(from) || !['module', 'project'].includes(to) || from === to) {
        return res.status(400).render('error', { title: 'Invalid transition', message: 'Select a valid module and destination. Nothing was moved.' });
      }
      const result = await dbQuery(`UPDATE modules m SET navigation_category=$3,updated_at=NOW()
        WHERE m.module_key=$1 AND m.navigation_category=$2 AND ${ELIGIBLE}
        RETURNING m.display_name`, [moduleKey, from, to]);
      if (!result.rows.length) {
        return res.status(409).render('error', { title: 'Transition not completed',
          message: 'The app changed or is no longer an eligible module. Reload Project Transition and try again.' });
      }
      req.session.projectCategoriesNotice = `${result.rows[0].display_name} moved to ${to === 'project' ? 'Projects' : 'Modules'}.`;
      res.redirect('/admin/project-transition');
    } catch (error) { next(error); }
  });
  return router;
}

module.exports = { createProjectCategoriesRouter };
