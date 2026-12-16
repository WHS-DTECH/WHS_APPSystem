const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const { pool, query } = require('./db');
const { ensureAuthenticated, ensureRole } = require('./middleware');
const hostedApps = require('./hostedApps');

const BASE = '/admin/hosted-app-release';
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const REVIEWS = ['access', 'workflow', 'backup', 'rollback'];

function hostedConfiguration(slug, env) {
  if (!SLUG.test(slug) || !hostedApps.isHosted(slug)) return 'No hosted app manifest is available in this deployment.';
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'hosted-apps', slug, 'app.json'), 'utf8'));
  const name = manifest.databaseEnv;
  if (typeof name !== 'string' || name === 'DATABASE_URL' || !env[name] || !env.DATABASE_URL || env[name] === env.DATABASE_URL) {
    return 'The app and Core must have separately configured database settings before release.';
  }
  return null;
}

async function loadCandidate(dbQuery, slug, lock = false) {
  const app = (await dbQuery(`SELECT id, slug, name, hub_key, status, roles_mapped_at,
      moved_to_development_at, hosted_module_released_at FROM student_apps
    WHERE slug=$1${lock ? ' FOR UPDATE' : ''}`, [slug])).rows[0];
  if (!app) return null;
  const modules = (await dbQuery(`SELECT module_key, display_name, path, is_active, navigation_category
    FROM modules WHERE module_key=$1 OR module_key=$2 ORDER BY module_key${lock ? ' FOR UPDATE' : ''}`,
  [app.hub_key, `student-app-${app.slug}`])).rows;
  const projects = (await dbQuery(`SELECT id FROM module_builder_projects WHERE slug=$1 OR slug=$2 LIMIT 1`,
    [app.slug, `student-app-${app.slug}`])).rows;
  return { ...app, modules, hasProject: projects.length > 0 };
}

function releaseProblem(app, env) {
  if (!app.moved_to_development_at) return 'Complete Student App Transition first.';
  if (app.status !== 'active' || !app.roles_mapped_at) return 'The app must be active with its role mappings completed.';
  if (app.hasProject) return 'A Module Builder project exists for this app. Use its own production review instead.';
  if (app.modules.length !== 1) return 'Exactly one registered module is required; resolve the module registrations first.';
  const module = app.modules[0];
  if (!module.is_active || module.path !== `/student-apps/${app.slug}/open` || module.navigation_category !== 'module') {
    return 'The active module must use the existing hosted-app launch route and Modules category.';
  }
  return hostedConfiguration(app.slug, env);
}

function createHostedAppReleaseRouter({ dbQuery = query, dbPool = pool, env = process.env } = {}) {
  const router = express.Router();
  router.use(ensureAuthenticated, ensureRole('ADMIN'));
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.user.is_active === false) return res.status(403).render('error', { title: 'Access denied', message: 'An active global administrator is required.' });
    if (!req.session.hostedAppReleaseCsrf) req.session.hostedAppReleaseCsrf = crypto.randomBytes(32).toString('hex');
    if (req.method === 'POST') {
      const supplied = Buffer.from(typeof req.body.csrf === 'string' ? req.body.csrf : '');
      const expected = Buffer.from(req.session.hostedAppReleaseCsrf);
      if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
        return res.status(403).render('error', { title: 'Form expired', message: 'Reload Hosted App Review. Nothing was changed.' });
      }
    }
    next();
  });

  router.get('/', async (req, res, next) => {
    try {
      const slugs = (await dbQuery(`SELECT slug FROM student_apps WHERE moved_to_development_at IS NOT NULL ORDER BY name,slug`)).rows;
      const candidates = [];
      for (const { slug } of slugs) {
        if (!SLUG.test(slug) || !hostedApps.isHosted(slug)) continue;
        const app = await loadCandidate(dbQuery, slug);
        if (app) candidates.push({ ...app, problem: releaseProblem(app, env) });
      }
      const history = (await dbQuery(`SELECT e.*, u.display_name AS actor_name FROM hosted_app_release_events e
        LEFT JOIN users u ON u.id=e.actor_id ORDER BY e.created_at DESC LIMIT 100`)).rows;
      const notice = req.session.hostedAppReleaseNotice;
      delete req.session.hostedAppReleaseNotice;
      return res.render('admin/hosted-app-release', { title: 'Hosted App Review', candidates, history, notice, csrf: req.session.hostedAppReleaseCsrf });
    } catch (error) { return next(error); }
  });

  router.post('/', async (req, res, next) => {
    const { slug, moduleKey, action, confirm } = req.body;
    if (typeof slug !== 'string' || !SLUG.test(slug) || typeof moduleKey !== 'string' || !SLUG.test(moduleKey) ||
        !['release', 'rollback'].includes(action) || confirm !== 'yes') {
      return res.status(400).render('error', { title: 'Review incomplete', message: 'Select a valid app and confirm the action. Nothing was changed.' });
    }
    const reviews = {};
    if (action === 'release') {
      for (const field of REVIEWS) {
        const value = typeof req.body[field] === 'string' ? req.body[field].trim() : '';
        if (value.length < 10 || value.length > 500 || req.body[`${field}Confirmed`] !== 'yes') {
          return res.status(400).render('error', { title: 'Review incomplete', message: 'Complete and confirm all four checks with a short evidence reference (10–500 characters). Nothing was changed.' });
        }
        reviews[field] = value;
      }
    }
    let client;
    try {
      client = await dbPool.connect();
      await client.query('BEGIN');
      await client.query('LOCK TABLE module_builder_projects IN SHARE MODE');
      const app = await loadCandidate(client.query.bind(client), slug, true);
      const module = app?.modules.length === 1 ? app.modules[0] : null;
      const stale = !app || !app.moved_to_development_at || !module || module.module_key !== moduleKey ||
        (action === 'release' ? Boolean(app.hosted_module_released_at) || releaseProblem(app, env) : !app.hosted_module_released_at);
      if (stale) {
        await client.query('ROLLBACK');
        return res.status(409).render('error', { title: 'App changed or not ready', message: 'Reload Hosted App Review and resolve any eligibility issues. Nothing was changed.' });
      }
      if (action === 'rollback' && module.navigation_category !== 'module') {
        await client.query(`UPDATE modules SET navigation_category='module', updated_at=NOW() WHERE module_key=$1`, [moduleKey]);
      }
      await client.query(`UPDATE student_apps SET hosted_module_released_at=${action === 'release' ? 'NOW()' : 'NULL'} WHERE id=$1`, [app.id]);
      await client.query(`INSERT INTO hosted_app_release_events
        (app_id, app_slug, app_name, module_key, action, access_review, workflow_review, backup_review, rollback_review, actor_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [app.id, app.slug, app.name, moduleKey, action, reviews.access || null, reviews.workflow || null, reviews.backup || null, reviews.rollback || null, req.user.id]);
      await client.query('COMMIT');
      req.session.hostedAppReleaseNotice = action === 'release'
        ? `${app.name} moved to Modules.` : `${app.name} returned to In Development. Existing access and the running service are unchanged.`;
      return res.redirect(303, BASE);
    } catch (error) {
      if (client) {
        try { await client.query('ROLLBACK'); } catch (rollbackError) { return next(rollbackError); }
      }
      return next(error);
    } finally { if (client) client.release(); }
  });
  return router;
}

module.exports = { createHostedAppReleaseRouter, releaseProblem };
