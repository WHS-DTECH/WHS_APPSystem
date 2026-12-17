const crypto = require('crypto');
const express = require('express');
const { pool, query } = require('./db');
const { normaliseRepoUrl, parseGithubLinks, SCHOOL_EMAIL } = require('./dtechRecords');

const BASE = '/student-apps/transitions';
const CHOICE = /^([a-z0-9]+(?:-[a-z0-9]+)*)\|([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const key = (value) => String(value || '').trim().toLowerCase();

class TransitionError extends Error {
  constructor(message, status = 409) {
    super(message);
    this.status = status;
  }
}

function identifyApps(studentApps, projects, builders) {
  const apps = new Map();
  for (const app of studentApps) apps.set(app.slug, { slug: app.slug, name: app.name, studentApp: app });
  for (const project of projects) {
    const app = apps.get(project.slug) || { slug: project.slug, name: project.name };
    apps.set(project.slug, { ...app, project });
  }
  return [...apps.values()].filter((app) =>
    (app.studentApp && !app.studentApp.moved_to_development_at) || app.project?.listed_as_student_app
  ).map((app) => {
    const names = new Set([app.slug, app.name, app.project?.name].map(key).filter(Boolean));
    const repository = normaliseRepoUrl(app.project?.repository?.startsWith('https://')
      ? app.project.repository : `https://github.com/${app.project?.repository || ''}`);
    const matches = builders.filter((builder) => {
      const links = parseGithubLinks(builder.github_url);
      return String(builder.projects || '').split(/\r?\n/).some((name) => names.has(key(name)))
        || links.some((link) => names.has(key(link.project))
          || (repository && key(normaliseRepoUrl(link.url)) === key(repository)));
    });
    const builder = matches.length === 1 ? matches[0] : null;
    let reason = null;
    if (!matches.length) reason = 'Record this project against its Student Builder first.';
    else if (!builder) reason = 'More than one Student Builder matches. Resolve the project attribution first.';
    else if (!builder.full_name?.trim() || !SCHOOL_EMAIL.test(key(builder.school_email)) || !builder.credit_name?.trim()) {
      reason = 'Complete the Student Builder name, school email and credit name first.';
    } else if (!builder.permission_recorded_at) reason = 'Record the Student Builder permission first.';
    if (app.project && (!['draft', 'development', 'staging'].includes(app.project.stage)
      || app.project.active_operation || app.project.operation_pending)) {
      reason = 'The Module Builder project is released, archived or has an unresolved operation. Review it first.';
    }
    return { ...app, builder, reason, ready: !reason };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

async function loadApps(dbQuery, lock = false) {
  const studentApps = (await dbQuery(`SELECT id, slug, name, moved_to_development_at FROM student_apps ORDER BY name${lock ? ' FOR UPDATE' : ''}`)).rows;
  const projects = (await dbQuery(`SELECT p.id, p.slug, p.name, p.repository, p.stage, p.revision,
    p.listed_as_student_app, p.active_operation
    FROM module_builder_projects p
    WHERE p.listed_as_student_app OR EXISTS (SELECT 1 FROM student_apps s WHERE s.slug=p.slug)
    ORDER BY p.name${lock ? ' FOR UPDATE OF p' : ''}`)).rows;
  if (lock) await dbQuery('LOCK TABLE module_builder_operations IN SHARE MODE');
  const operations = (await dbQuery(`SELECT project_id FROM module_builder_operations
    WHERE status IN ('running','uncertain')`)).rows;
  const pending = new Set(operations.map((operation) => operation.project_id));
  const builders = (await dbQuery(`SELECT id, full_name, school_email, credit_name, projects, github_url,
    permission_recorded_at FROM student_builders ORDER BY lower(full_name)`)).rows;
  return identifyApps(studentApps, projects.map((project) => ({ ...project, operation_pending: pending.has(project.id) })), builders);
}

async function transitionView(req, dbQuery = query) {
  if (!req.session.studentAppTransitionCsrf) req.session.studentAppTransitionCsrf = crypto.randomBytes(32).toString('hex');
  const apps = await loadApps(dbQuery);
  const history = (await dbQuery(`SELECT app_name, credit_name, transitioned_at
    FROM student_app_transitions ORDER BY transitioned_at DESC LIMIT 100`)).rows;
  const completed = req.session.studentAppTransitionNotice;
  delete req.session.studentAppTransitionNotice;
  return { apps, history, completed, csrf: req.session.studentAppTransitionCsrf };
}

function createStudentAppTransitionsRouter({ dbQuery = query, dbPool = pool } = {}) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!req.user?.roles?.includes('ADMIN') || req.user.is_active === false) {
      return res.status(403).render('error', { title: 'Access denied', message: 'Only active global administrators can transition student apps.' });
    }
    if (!req.session.studentAppTransitionCsrf) req.session.studentAppTransitionCsrf = crypto.randomBytes(32).toString('hex');
    if (req.method === 'POST') {
      const supplied = Buffer.from(typeof req.body.csrf === 'string' ? req.body.csrf : '');
      const expected = Buffer.from(req.session.studentAppTransitionCsrf);
      if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
        return res.status(403).render('error', { title: 'Form expired', message: 'Reload Student App Transition and try again. No apps were moved.' });
      }
    }
    next();
  });

  async function renderPage(req, res, status = 200, error = null) {
    return res.status(status).render('student-apps/transitions', {
      title: 'Student App Transition', error, ...await transitionView(req, dbQuery)
    });
  }

  router.get('/', async (req, res, next) => {
    try { return await renderPage(req, res); } catch (error) { return next(error); }
  });

  router.post('/', async (req, res, next) => {
    let client;
    try {
      const choices = [].concat(req.body.apps || []);
      if (!choices.length || choices.length > 200 || choices.some((choice) => typeof choice !== 'string' || !CHOICE.test(choice))) {
        throw new TransitionError('Tick at least one eligible Student App to transition.', 400);
      }
      const selected = choices.map((choice) => {
        const [, slug, builderId] = choice.match(CHOICE);
        return { slug, builderId };
      });
      if (new Set(selected.map((app) => app.slug)).size !== selected.length) {
        throw new TransitionError('Select each app only once.', 400);
      }
      if (req.body.confirm !== 'yes') throw new TransitionError('Confirm that the selected apps should move to In Development.', 400);
      client = await dbPool.connect();
      await client.query('BEGIN');
      // Keep identification and operation checks stable until the entire batch is committed.
      await client.query('LOCK TABLE student_builders IN SHARE MODE');
      const apps = await loadApps(client.query.bind(client), true);
      const batch = selected.map((choice) => {
        const app = apps.find((item) => item.slug === choice.slug);
        if (!app) throw new TransitionError('A selected app has already moved or no longer exists. Reload the checklist. No apps were moved.');
        if (!app.ready) throw new TransitionError(`${app.name}: ${app.reason} No apps were moved.`);
        if (app.builder.id !== choice.builderId) throw new TransitionError(`${app.name}: its Student Builder identification changed. Reload the checklist. No apps were moved.`);
        return app;
      });
      for (const app of batch) {
        if (app.studentApp && !app.studentApp.moved_to_development_at) {
          const moved = await client.query(`UPDATE student_apps SET moved_to_development_at=NOW()
            WHERE id=$1 AND moved_to_development_at IS NULL RETURNING id`, [app.studentApp.id]);
          if (!moved.rows.length) throw new TransitionError(`${app.name} changed. Reload the checklist. No apps were moved.`);
        }
        if (app.project?.listed_as_student_app) {
          const moved = await client.query(`UPDATE module_builder_projects
            SET listed_as_student_app=false, revision=revision+1, updated_by=$2, updated_at=NOW()
            WHERE id=$1 AND revision=$3 AND listed_as_student_app AND active_operation IS NULL RETURNING id`,
          [app.project.id, req.user.id, app.project.revision]);
          if (!moved.rows.length) throw new TransitionError(`${app.name} changed. Reload the checklist. No apps were moved.`);
        }
        await client.query(`INSERT INTO student_app_transitions
          (app_slug, app_name, student_app_id, project_id, builder_id, credit_name, actor_id)
          VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [app.slug, app.name, app.studentApp?.id || null, app.project?.id || null, app.builder.id, app.builder.credit_name, req.user.id]);
      }
      await client.query('COMMIT');
      req.session.studentAppTransitionNotice = batch.map((app) => app.name);
      const returnTo = req.body.returnTo === '/student-apps/handovers' ? '/student-apps/handovers'
        : req.body.returnTo === '/admin/student-builders' ? '/admin/student-builders#student-app-transition' : BASE;
      return res.redirect(303, returnTo);
    } catch (error) {
      if (client) {
        try { await client.query('ROLLBACK'); } catch (rollbackError) { return next(rollbackError); }
      }
      if (!(error instanceof TransitionError)) return next(error);
      console.warn('[student-app-transition] rejected:', error.message);
      try { return await renderPage(req, res, error.status, error.message); } catch (renderError) { return next(renderError); }
    } finally { if (client) client.release(); }
  });
  return router;
}

module.exports = { createStudentAppTransitionsRouter, identifyApps, transitionView };
