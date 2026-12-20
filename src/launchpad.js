const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const { query } = require('./db');
const { ensureAuthenticated, ensureRole } = require('./middleware');
const { accessibleModules, registeredModules } = require('./moduleAccess');
const { appDestination, launchDestination } = require('./appAddresses');
const { developmentProjects } = require('./developmentProjects');
const { authorisedModuleUser } = require('./moduleIdentity');
const { canReviewAccounts, createLiveAccountReviewService } = require('./internationalAccountReview');
const { internationalSharedContentAvailable, sendSharedInternationalContent } = require('./internationalParent');
const { canManageParentLinks } = require('./internationalSchool');
const config = require('./config');

const template = fs.readFileSync(path.join(__dirname, '..', 'views', 'launchpad.html'), 'utf8');
const icons = Object.fromEntries([...template.matchAll(/<span class="icon" data-icon="([^"]+)" aria-hidden="true">(<svg[\s\S]*?<\/svg>)<\/span>/g)]
  .map(([, name, svg]) => [name, svg]));
const iconLabels = {
  learning: 'Book', hub: 'Module grid', planner: 'Calendar',
  guidance: 'Conversation', international: 'Globe', bus: 'Bus'
};
const cardRegion = /<!-- LAUNCHPAD_CARDS_START -->[\s\S]*?<!-- LAUNCHPAD_CARDS_END -->/;
const groups = [
  { key: 'modules', title: 'Modules', label: 'Everyday essentials', description: 'Your everyday school tools and services.' },
  { key: 'projects', title: 'Projects', label: 'Specialist apps', description: 'School projects and specialist apps.' },
  { key: 'development', title: 'In Development', label: 'Coming soon', description: 'Apps being prepared for release.' },
  { key: 'hubs', title: 'Hubs', label: 'Learning areas', description: 'Explore learning areas and their resources.' },
  { key: 'student', title: 'Student Apps', label: 'Student created', description: 'Apps created by our students.' }
];
const hubKeys = new Set(['technology-hub', 'food-room', 'sewing-hub', 'workshop']);
const coreFunctions = new Set(['dtech-hub', 'module-builder']);
const escapeHtml = value => String(value).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[char]));

function linkInput(body) {
  const text = key => typeof body[key] === 'string' ? body[key].trim() : '';
  const title = text('title');
  const description = text('description');
  const moduleKey = text('moduleKey');
  const icon = text('icon');
  const order = text('sortOrder');
  if (!title || title.length > 100 || !description || description.length > 500 ||
      !/^[a-z][a-z0-9-]{1,79}$/.test(moduleKey) || !Object.hasOwn(iconLabels, icon) ||
      !/^\d{1,4}$/.test(order) || /[\x00-\x1f\x7f]/.test(title + description)) {
    throw new Error('Enter a title (1-100 characters), description (1-500 characters), registered module, icon and order (0-9999).');
  }
  return { title, description, moduleKey, icon, sortOrder: Number(order), visible: body.visible === 'on' };
}

function renderLaunchpad(links) {
  if (!cardRegion.test(template)) throw new Error('Launchpad template is missing its card markers.');
  const visible = links.filter(link => link.is_visible);
  if (visible.some(link => !groups.some(group => group.key === (link.group || 'modules')))) {
    throw new Error('Launchpad card has an unknown group.');
  }
  const card = link => {
    if (!Object.hasOwn(icons, link.icon)) throw new Error('Unknown Launchpad icon.');
    const destination = appDestination(link.url);
    const badge = link.development ? '<span class="dev-badge">In development · ADMIN only</span>' : '';
    return `<a class="app${link.development ? ' app-dev' : ''}" data-app-card href="${escapeHtml(destination)}">
      <span class="icon" aria-hidden="true">${icons[link.icon]}</span>
      ${badge}<h4>${escapeHtml(link.title)}</h4>
      <p class="description">${escapeHtml(link.description)}</p>
      <span class="open">Open ${escapeHtml(link.title)} <svg aria-hidden="true" viewBox="0 0 24 24"><path d="m9 5 7 7-7 7"/></svg></span>
    </a>`;
  };
  const populated = groups.map(group => ({
    ...group,
    items: visible.filter(link => (link.group || 'modules') === group.key)
      .sort((a, b) => (a.sort_order ?? 100) - (b.sort_order ?? 100) || a.title.localeCompare(b.title))
  })).filter(group => group.items.length);
  const jumps = populated.map(group =>
    `<a href="#group-${group.key}" data-group-link="${group.key}" data-group="${group.key}">${group.title}</a>`).join('');
  const sections = populated.map(group => {
    return `<section class="app-group" data-app-group data-group="${group.key}" aria-labelledby="group-${group.key}">
      <div class="group-heading"><div><p class="group-label">${group.label}</p>
        <h3 id="group-${group.key}">${group.title}</h3><p>${group.description}</p></div>
        <span class="group-count">${group.items.length} ${group.items.length === 1 ? 'app' : 'apps'}</span></div>
      <div class="apps">${group.items.map(card).join('\n')}</div>
    </section>`;
  }).join('\n');
  const content = sections ? `<nav class="group-jumps" aria-label="App categories"><button type="button" data-group-all hidden>All apps</button>${jumps}</nav>${sections}`
    : '<p class="empty-state">No active apps are assigned to your account. Ask your module Lead Teacher or a Global Control administrator for access.</p>';
  return template.replace(cardRegion, () => content);
}

function launchpadGroup(module, development) {
  if (development) return 'development';
  if (module.navigation_category === 'project') return 'projects';
  if (hubKeys.has(module.module_key)) return 'hubs';
  if (/^(?:student-app-|app-)/.test(module.module_key) && !module.app_moved_to_development_at) return 'student';
  return 'modules';
}

function createLaunchpadVisit({ dbQuery = query, enabled = process.env.LAUNCHPAD_METRICS_ENABLED !== 'false' } = {}) {
  return async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!enabled) return res.sendStatus(204);
    if (!req.is('application/json') || (req.get('Sec-Fetch-Site') && req.get('Sec-Fetch-Site') !== 'same-origin')) {
      return res.sendStatus(403);
    }
    const cookie = String(req.headers.cookie || '').split(/;\s*/).find(part => part.startsWith('whs.launchpad.browser='));
    const value = cookie ? cookie.slice('whs.launchpad.browser='.length) : '';
    const browserId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)
      ? value : crypto.randomUUID();
    try {
      await dbQuery(`INSERT INTO launchpad_visitors (browser_id, visits) VALUES ($1, 1)
        ON CONFLICT (browser_id) DO UPDATE SET
          visits = launchpad_visitors.visits + CASE WHEN launchpad_visitors.last_seen < NOW() - INTERVAL '30 minutes' THEN 1 ELSE 0 END,
          last_seen = NOW()`, [browserId]);
      res.cookie('whs.launchpad.browser', browserId, {
        httpOnly: true, secure: config.isProduction, sameSite: 'lax',
        maxAge: 2 * 365 * 24 * 60 * 60 * 1000, path: '/launchpad/visit'
      });
      return res.sendStatus(204);
    } catch (error) {
      console.error('[launchpad] Could not record visit:', error);
      return res.sendStatus(503);
    }
  };
}

function createLaunchpad({ dbQuery = query } = {}) {
  return async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store');
      if (!req.user) return res.render('home', { title: 'WHS Launchpad', modules: [], loginFailed: req.query.login === 'failed' });
      if (req.user.is_active === false) {
        return res.status(403).render('error', { title: 'Access denied', message: 'This school account is inactive.' });
      }
      const modules = await accessibleModules(req.user, dbQuery);
      const development = await developmentProjects(req.user, dbQuery);
      const { rows } = await dbQuery('SELECT * FROM launchpad_links ORDER BY sort_order,title,id');
      const cards = modules.filter(module => !coreFunctions.has(module.module_key)).map(module => {
        const configured = rows.find(link => link.module_key === module.module_key);
        const inDevelopment = development.some(project => project.slug === module.module_key);
        const group = launchpadGroup(module, inDevelopment);
        return configured ? { ...configured, group, development: inDevelopment, url: `/launchpad/apps/${encodeURIComponent(module.module_key)}` } : {
          title: module.display_name, description: module.description || 'Open your assigned school app.',
          icon: 'hub', is_visible: true, sort_order: 100, group, development: inDevelopment,
          url: `/launchpad/apps/${encodeURIComponent(module.module_key)}`
        };
      }).sort((a, b) => a.sort_order - b.sort_order || a.title.localeCompare(b.title));
      const origin = value => { try { return new URL(value).origin; } catch { return null; } };
      const shownNames = new Set(cards.map(card => card.title.trim().toLowerCase())
        .concat(modules.map(module => String(module.display_name || '').trim().toLowerCase())));
      const shownOrigins = new Set(modules.map(module => origin(module.path)).filter(Boolean));
      for (const project of development) {
        if (shownNames.has(project.name.trim().toLowerCase()) || shownOrigins.has(origin(project.app_url))) continue;
        cards.push({
          title: project.name, icon: 'hub', is_visible: true, development: true, group: 'development',
          description: project.description || (project.app_url
            ? 'New app in development. Only global administrators can see this card.'
            : 'Not deployed yet. Open its setup in Module Builder.'),
          url: project.app_url || `/module-builder/${project.id}/setup`
        });
      }
      res.type('html').send(renderLaunchpad(cards));
    } catch (error) {
      console.error('[launchpad] Could not load assigned apps:', error);
      res.status(503).render('launchpad-unavailable', { title: 'Launchpad temporarily unavailable' });
    }
  };
}

function createLaunchApp({ dbQuery = query } = {}) {
  return async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!req.user) return res.redirect('/auth/google?next=' + encodeURIComponent(req.originalUrl));
    try {
      const modules = await registeredModules(req.user, dbQuery);
      const module = modules.find(item => item.module_key === req.params.moduleKey);
      const project = !module && req.user.is_active !== false
        ? (await developmentProjects(req.user, dbQuery)).find(item => item.slug === req.params.moduleKey)
        : null;
      if (req.user.is_active === false || (module ? !module.is_active || !module.has_access : !project?.app_url)) {
        return res.status(403).render('error', { title: 'App access denied', message: 'This app is inactive or has not been assigned to your active school account.' });
      }
      const destination = launchDestination(module?.module_key, module ? module.path : project.app_url);
      res.redirect(destination);
    } catch (error) { next(error); }
  };
}

function createInternationalSchoolLaunch({ dbQuery = query, env = process.env, page = 'launch',
  serviceFactory = createLiveAccountReviewService } = {}) {
  let testService;
  return async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!req.user) return res.redirect('/auth/google?next=' + encodeURIComponent(req.originalUrl));
    try {
      const modules = await registeredModules(req.user, dbQuery);
      const module = modules.find(item => item.module_key === 'international-app');
      if (req.user.is_active === false || !module?.is_active || !module.has_access) {
        return res.status(403).render('error', { title: 'App access denied', message: 'This app is inactive or has not been assigned to your active school account.' });
      }
      const internationalUser = await authorisedModuleUser(req.user.id, 'international-app', dbQuery);
      const actualStaff = canReviewAccounts(internationalUser);
      if (!actualStaff && !req.user.roles?.includes('Student')) {
        return res.status(403).render('error', { title: 'App access denied', message: 'Your school account cannot access the International app.' });
      }
      if (page === 'launch') return res.redirect('/international/dashboard');
      const isAdmin = internationalUser?.roles?.includes('ADMIN') === true;
      if (page === 'dashboard' && isAdmin && ['admin', 'teacher', 'student'].includes(req.query.view) && req.session) {
        req.session.internationalView = req.query.view;
      }
      let testStudent = false;
      if (isAdmin && req.session?.internationalView === 'student' &&
          env.INTERNATIONAL_TEST_STUDENT_ENABLED === 'true' &&
          req.user.id === env.INTERNATIONAL_TEST_STUDENT_CORE_ID) {
        if (!testService) testService = serviceFactory(env);
        testStudent = await testService.isTestStudent(req.user.id);
      }
      const preview = !testStudent && isAdmin && ['teacher', 'student'].includes(req.session?.internationalView)
        ? req.session.internationalView : null;
      const staff = actualStaff && preview !== 'student' && !testStudent;
      const live = env.INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED === 'true';
      if (page === 'settings') return res.render('international-settings', {
        parentLinkAvailable: live && !preview && canManageParentLinks(internationalUser) &&
          env.INTERNATIONAL_PARENT_LINK_REVIEW_LIVE_ENABLED === 'true'
      });
      if (page === 'map' || page === 'map-image') {
        if (page === 'map-image') return res.sendFile(path.join(__dirname, 'international-school-map.jpg'));
        return res.render('international-map');
      }
      if (page === 'shared-content') {
        return sendSharedInternationalContent(req, res, () => serviceFactory(env), env);
      }
      if (page === 'shared-calendar') {
        const calendar = require('./internationalCalendarRoutes');
        if (!calendar.enabled(env)) return res.status(503).json({ error: 'International Google Calendar is not available.' });
        if (!actualStaff && !await serviceFactory(env).audienceAccess('student', req.user.id)) {
          return res.status(403).json({ error: 'Your International student identity is not linked or is inactive.' });
        }
        return calendar.sendCalendar(req, res);
      }
      if (page === 'content-view') {
        if (!internationalSharedContentAvailable(env)) return res.status(503).render('error', { title: 'Content unavailable', message: 'International content is not available.' });
        if (!['information', 'activities', 'calendar'].includes(req.query.kind)) return res.status(400).render('error', { title: 'Invalid content', message: 'Select a valid content type.' });
        return res.render('international-student-content', { contentKind: req.query.kind, sharedContent: true,
          calendarEnabled: env.INTERNATIONAL_GOOGLE_CALENDAR_ENABLED === 'true' });
      }
      const staffContentAvailable = staff && live && env.INTERNATIONAL_CONTENT_REVIEW_LIVE_ENABLED === 'true';
      return res.render('international-dashboard', {
        staff, preview, testStudent, staffContentAvailable,
        contentAvailable: staffContentAvailable || internationalSharedContentAvailable(env),
        reportsAvailable: live && (staff ? env.INTERNATIONAL_STAFF_READ_LIVE_ENABLED === 'true'
          : !preview && env.INTERNATIONAL_STUDENT_REPORTS_LIVE_ENABLED === 'true'),
        accountReviewAvailable: live && staff
      });
    } catch (error) { next(error); }
  };
}

function createLaunchpadAdminRouter({ dbQuery = query } = {}) {
  const router = express.Router();
  router.use(ensureAuthenticated, ensureRole('ADMIN'));
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.user.is_active === false) return res.status(403).render('error', { title: 'Access denied', message: 'This school account is inactive.' });
    if (!req.session.launchpadCsrf) req.session.launchpadCsrf = crypto.randomBytes(32).toString('hex');
    if (req.method !== 'GET') {
      const supplied = Buffer.from(typeof req.body.csrf === 'string' ? req.body.csrf : '');
      const expected = Buffer.from(req.session.launchpadCsrf);
      if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
        return res.status(403).render('error', { title: 'Form expired', message: 'Reload Launchpad Management and try again. No links were changed.' });
      }
    }
    next();
  });
  router.get('/', async (req, res, next) => {
    try {
      const [links, modules, visits] = await Promise.all([
        dbQuery('SELECT * FROM launchpad_links ORDER BY sort_order,title,id'),
        dbQuery('SELECT * FROM modules ORDER BY display_name'),
        dbQuery('SELECT COUNT(*)::text AS browsers, COALESCE(SUM(visits), 0)::text AS visits FROM launchpad_visitors')
      ]);
      res.render('admin/launchpad', {
        title: 'Launchpad Management', links: links.rows, modules: modules.rows, iconLabels,
        csrf: req.session.launchpadCsrf, saved: req.query.saved === '1', visitTotals: visits.rows[0],
        metricsEnabled: process.env.LAUNCHPAD_METRICS_ENABLED !== 'false'
      });
    } catch (error) { next(error); }
  });
  router.get('/download', (req, res) => {
    res.status(410).render('error', { title: 'Standalone download retired', message: 'The Launchpad now requires Google sign-in and live app assignments. Share the WHS_APPSystem address instead of a standalone HTML copy.' });
  });
  router.post('/save', async (req, res, next) => {
    const id = typeof req.body.id === 'string' ? req.body.id : '';
    if (id && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) {
      return res.status(400).render('error', { title: 'Link not saved', message: 'Choose a valid Launchpad link to edit.' });
    }
    let input;
    try {
      input = linkInput(req.body);
    } catch (error) {
      console.warn('[launchpad] Link input rejected:', error.message);
      return res.status(400).render('error', { title: 'Link not saved', message: error.message });
    }
    try {
      const module = (await dbQuery('SELECT * FROM modules WHERE module_key=$1', [input.moduleKey])).rows[0];
      if (!module) return res.status(400).render('error', { title: 'Link not saved', message: 'Choose a registered module. Register the app in App Module Management first.' });
      if ((await dbQuery('SELECT id FROM launchpad_links WHERE module_key=$1 AND id::text<>$2', [input.moduleKey, id])).rows.length) {
        return res.status(409).render('error', { title: 'Link not saved', message: 'This module already has a Launchpad card. Edit that card instead.' });
      }
      const params = [input.title, module.path, input.description, input.icon, input.sortOrder, input.visible, req.user.id, input.moduleKey];
      if (id) {
        const result = await dbQuery(`UPDATE launchpad_links SET title=$1,url=$2,description=$3,icon=$4,
          sort_order=$5,is_visible=$6,updated_by=$7,module_key=$8,updated_at=NOW() WHERE id=$9 RETURNING id`, [...params, id]);
        if (!result.rowCount) return res.status(404).render('error', { title: 'Link not found', message: 'This Launchpad link no longer exists. Reload the page.' });
      } else {
        await dbQuery(`INSERT INTO launchpad_links(title,url,description,icon,sort_order,is_visible,updated_by,module_key)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, params);
      }
      res.redirect(303, '/admin/launchpad?saved=1');
    } catch (error) { next(error); }
  });
  return router;
}

module.exports = { createLaunchpad, createLaunchpadVisit, createLaunchApp, createInternationalSchoolLaunch, createLaunchpadAdminRouter, renderLaunchpad, linkInput };
