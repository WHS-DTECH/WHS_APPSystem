const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const path = require('path');
const config = require('./config');
const passport = require('./auth');
const { pool, query, runMigrations } = require('./db');
const { importLegacySewingActivities } = require('./legacySewingImport');
const { importLegacyWorkshop } = require('./legacyWorkshopImport');
const { ensureAuthenticated, ensureRole } = require('./middleware');
const kamarUploader = require('./modules/kamarUploader');
const kamarUploaderApi = require('./legacy/kamar-uploader/routes');
const learningSites = require('./modules/learningSites');
const { adminRouter: technologyHubAdmin, publicRouter: technologyHubPublic } = require('./modules/technologyHub');
const sewingHub = require('./modules/sewingHub');
const workshop = require('./modules/workshop');
const foodRoom = require('./modules/foodRoom');
const { createDtechRouter } = require('./modules/dtechHub');
const { createClassTrainingRouter, trainingEmail, canManageCourses } = require('./modules/classTraining');
const { createModuleSearch } = require('./moduleSearch');
const { importLegacyFoodRoom } = require('./legacyFoodRoomImport');
const hubRoles = require('./hubRoles');
const assessmentStandards = require('./assessmentStandards');
const emailPreferences = require('./emailPreferences');
const studentApps = require('./studentApps');
const { injectGlobalNav, navData, safeNext, readCookie, NEXT_COOKIE, setLoginReturn } = require('./globalNav');
const { describeModules } = require('./moduleDocs');
const { createModuleBuilderRouter } = require('./moduleBuilder');
const { createInfrastructureCostsRouter } = require('./infrastructureCosts');
const { createSecurityNoticesRouter } = require('./securityNotices');
const { createSystemDiagnostics, createSystemManagerRouter } = require('./systemManager');
const { createModuleIdentityRouter, authorisedModuleUser } = require('./moduleIdentity');
const { createContactRouter } = require('./contact');
const { createHelpdeskRouters } = require('./helpdesk');
const { createAdminUsersRouter } = require('./adminUsers');
const { createProjectCategoriesRouter } = require('./projectCategories');
const { createHostedAppReleaseRouter } = require('./hostedAppRelease');
const { createStudentBuildersRouter } = require('./studentBuilders');
const maintenanceNotifications = require('./maintenanceNotifications');
const { createLaunchpad, createLaunchpadVisit, createLaunchApp, createInternationalSchoolLaunch, createLaunchpadAdminRouter } = require('./launchpad');
const { accessibleModules, createModuleAccessGuard } = require('./moduleAccess');
const { appDestination } = require('./appAddresses');
const { createTeacherPlannerRouter } = require('./modules/teacherPlanner');
const { createAssessmentManagerRouter } = require('./modules/assessmentManager');
const { createReliefLibraryRouter } = require('./modules/reliefLibrary');
const { createLearningAreaManagerRouter } = require('./modules/learningAreaManager');
const { createTypingAttendanceRouter } = require('./modules/typingAttendance');
const { createBusControllerRouter, renderFirebaseUsers } = require('./busController');
const { createInternationalHome, createInternationalParentRouter } = require('./internationalParent');
const { createInternationalSchoolRouter } = require('./internationalSchool');
const { createLiveAccountReviewRouter, createLiveAccountReviewService, canReviewAccounts } = require('./internationalAccountReview');
const { createInternationalStudentRouter } = require('./internationalStudent');
const { createInternationalParentViewRouter } = require('./internationalParentView');
const { createInternationalStudentViewRouter } = require('./internationalStudentView');
const { createInternationalProfilesRouter } = require('./internationalProfiles');
const { createTeacherPlannerMcpRouter } = require('./teacherPlannerMcp');
const { createStudentTrackerMcpRouter } = require('./studentTrackerMcp');
const { createTechnologyHubMcpRouter } = require('./technologyHubMcp');
const { createDtechCatalogueMcpRouter } = require('./dtechCatalogueMcp');
const { createAssessmentManagerMcpRouter } = require('./assessmentManagerMcp');
const { createLearningAreaManagerMcpRouter } = require('./learningAreaManagerMcp');
const { transferLegacyConnection } = require('./legacyTrelloConnection');

const app = express();
const moduleEnv = { ...process.env };
const legacyTrelloStatus = { status: 'not-checked', owner: process.env.TEACHER_PLANNER_TRELLO_OWNER_ID?.toLowerCase() };
const dtechHub = createDtechRouter();
const systemDiagnostics = createSystemDiagnostics();

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '..', 'views'));
app.set('trust proxy', 1);

app.get('/favicon.ico', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'images', 'favicon.ico')));

app.use(helmet({ contentSecurityPolicy: false }));
app.use('/integrations/typing-attendance', rateLimit({ windowMs: 60000, limit: 120 }), createTypingAttendanceRouter());
// Interactive legacy apps make frequent API calls and use their own access/form guards.
app.use(rateLimit({ windowMs: 15 * 60 * 1000, limit: 300, skip: (req) => req.path.startsWith('/food-room/') || req.path.startsWith('/dtech-hub/') || req.path.startsWith('/teacher-planner/') || req.path.startsWith('/whs-assessment-manager/') || req.path === '/nav-data' }));
// Hosted Flask apps receive their request bodies untouched, including training uploads.
const parseBodies = [express.urlencoded({ extended: false }), express.json({ limit: '25mb' })];
app.use((req, res, next) => (req.path.startsWith('/apps/') || req.path.startsWith('/dtech-hub/class-training/') || req.path.startsWith('/teacher-planner/') || req.path.startsWith('/whs-assessment-manager/') || req.path.startsWith('/integrations/teacher-planner/') || req.path.startsWith('/integrations/student-tracker/') || req.path.startsWith('/integrations/dtech-catalogue/') || req.path.startsWith('/integrations/learning-area-manager/')
  ? next()
  : parseBodies[0](req, res, (error) => (error ? next(error) : parseBodies[1](req, res, next)))));
app.use(session({
  cookie: {
    httpOnly: true,
    maxAge: 1000 * 60 * 60 * 8,
    sameSite: 'lax',
    secure: config.isProduction
  },
  name: 'whs.sid',
  resave: false,
  saveUninitialized: false,
  secret: config.sessionSecret,
  store: new PgSession({
    createTableIfMissing: true,
    pool,
    tableName: 'user_sessions'
  })
}));
app.use(passport.initialize());
app.use(passport.session());
app.use(createTeacherPlannerMcpRouter());
app.use(createStudentTrackerMcpRouter());
app.use(createTechnologyHubMcpRouter());
app.use(createDtechCatalogueMcpRouter({ readCatalogue: () => dtechHub.readPublishedCatalogue() }));
app.use(createAssessmentManagerMcpRouter());
app.use(createLearningAreaManagerMcpRouter());
// Must come after session middleware so it sees the response before the session writes the headers.
app.use(injectGlobalNav);
app.get('/international/', createInternationalHome());
app.get('/international-home.css', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'international-home.css')));
app.use('/international-parent',
  createInternationalParentRouter({ live: true, liveServiceFactory: createLiveAccountReviewService }),
  createInternationalParentRouter());
app.use('/international-school', createInternationalProfilesRouter(), createLiveAccountReviewRouter(), createInternationalSchoolRouter());
app.use('/international-student', createInternationalStudentRouter());
app.use('/international-parent-view', createInternationalParentViewRouter());
app.use('/international-student-view', createInternationalStudentViewRouter());

app.use((req, res, next) => {
  res.locals.currentUser = req.user;
  res.locals.isAdmin = req.user?.roles?.includes('ADMIN') || false;
  res.locals.activeRole = req.user?.roles?.includes('ADMIN')
    ? (req.query.view === 'student' ? 'Student' : req.query.view === 'teacher' ? 'Teacher' : 'ADMIN')
    : req.user?.roles?.find((role) => ['Teacher', 'Student', 'Staff'].includes(role)) || 'Staff';
  next();
});

app.get(['/', '/launchpad', '/launchpad.html'], createLaunchpad());
app.post('/launchpad/visit', createLaunchpadVisit());
app.get('/launchpad-visit.js', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'launchpad-visit.js')));
app.get('/launchpad/apps/:moduleKey', createLaunchApp());
app.get('/international/school', createInternationalSchoolLaunch());
app.get('/international/dashboard', createInternationalSchoolLaunch({ page: 'dashboard' }));
app.get('/international/settings', createInternationalSchoolLaunch({ page: 'settings' }));
app.get('/international/map', createInternationalSchoolLaunch({ page: 'map' }));
app.get('/international/map-image', createInternationalSchoolLaunch({ page: 'map-image' }));
app.get('/international/content-view', createInternationalSchoolLaunch({ page: 'content-view' }));
app.get('/international/content/:kind', createInternationalSchoolLaunch({ page: 'shared-content' }));
const { faults: faultReports, helpdesk } = createHelpdeskRouters();
app.use('/faults', faultReports);
app.use(createModuleAccessGuard());
const teacherPlanner = createTeacherPlannerRouter({ env: moduleEnv, legacyTrelloStatus,
  readTeachingCatalogue: () => dtechHub.readPublishedCatalogue() });
app.use('/teacher-planner', teacherPlanner);
app.use('/whs-assessment-manager', createAssessmentManagerRouter({ env: moduleEnv }));
app.use('/relief-plan', createReliefLibraryRouter());
app.use('/whs-learning-area-manager', createLearningAreaManagerRouter({ env: moduleEnv }));

app.get('/healthz', (req, res) => {
  res.status(200).json({ ok: true });
});

app.get('/nav-data', navData(query, hubRoles.canManageHubRoles, studentApps.datasetManagerUrl, canManageCourses));
app.get('/module-search', createModuleSearch());
app.use('/contact', createContactRouter());

app.get('/email-status', (req, res) => {
  res.json({
    enabled: config.email.gmail.isConfigured,
    sender: config.email.gmail.senderEmail || null,
    recipients: config.email.gmail.defaultRecipients
  });
});

app.get('/admin/google-login', ensureAuthenticated, ensureRole('ADMIN'), async (req, res, next) => {
  try {
    const [totals, recent, noRoles] = await Promise.all([
      query(`SELECT COUNT(*)::int AS total,
                    COUNT(*) FILTER (WHERE is_active)::int AS active,
                    COUNT(*) FILTER (WHERE last_login_at > NOW() - INTERVAL '7 days')::int AS week,
                    COUNT(*) FILTER (WHERE last_login_at > NOW() - INTERVAL '30 days')::int AS month
             FROM users`),
      query('SELECT display_name, email, last_login_at, is_active FROM users ORDER BY last_login_at DESC NULLS LAST LIMIT 15'),
      query(`SELECT COUNT(*)::int AS count FROM users
             WHERE NOT EXISTS (SELECT 1 FROM user_roles WHERE user_roles.user_id = users.id)`)
    ]);
    const google = config.google;
    const checks = [
      { label: 'Google client ID and secret', ok: google.isConfigured },
      { label: 'Domain restriction', ok: Boolean(google.hostedDomain), detail: google.hostedDomain || 'Not set - any Google account can attempt sign-in' },
      { label: 'Administrator emails', ok: config.adminEmails.length > 0, detail: `${config.adminEmails.length} configured` },
      { label: 'Secure session cookies', ok: config.isProduction, detail: config.isProduction ? 'Production mode' : 'Development mode' },
      { label: 'Gmail sending (Email Service)', ok: config.email.gmail.isConfigured }
    ];
    res.render('admin/google-login', {
      title: 'Google Login Status',
      callbackUrl: google.callbackUrl,
      checks,
      noRoles: noRoles.rows[0].count,
      recent: recent.rows,
      totals: totals.rows[0]
    });
  } catch (error) {
    next(error);
  }
});
app.get('/admin/school-terms', ensureAuthenticated, ensureRole('ADMIN'), (req, res) => {
  res.render('admin/school-terms', { title: 'School Terms & Holidays' });
});
app.get('/admin/firebase-users', ensureAuthenticated, ensureRole('ADMIN'), renderFirebaseUsers);

app.get('/admin/school-terms/data', ensureAuthenticated, ensureRole('ADMIN'), async (req, res) => {
  try {
    res.json(await require('./legacy/workshop/routes').loadSchoolTerms());
  } catch (error) {
    console.error('School terms fetch error:', error);
    res.status(502).json({ error: 'Failed to load school terms from the Ministry website.' });
  }
});

app.get('/admin/emails', ensureAuthenticated, ensureRole('ADMIN'), async (req, res, next) => {
  try {
    const source = String(req.query.source || '').slice(0, 80);
    const status = ['sent', 'failed', 'skipped'].includes(req.query.status) ? req.query.status : '';
    const where = [];
    const params = [];
    if (source) { params.push(source); where.push(`source = $${params.length}`); }
    if (status) { params.push(status); where.push(`status = $${params.length}`); }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const [emails, sources, totals] = await Promise.all([
      query(`SELECT id, sent_at, source, status, to_addresses, bcc_addresses, subject, body_text, message_id, error
             FROM email_log ${clause} ORDER BY sent_at DESC, id DESC LIMIT 200`, params),
      query('SELECT DISTINCT source FROM email_log ORDER BY source'),
      query('SELECT status, COUNT(*)::int AS n FROM email_log GROUP BY status')
    ]);
    res.render('admin/emails', {
      title: 'Email Service',
      emails: emails.rows,
      sources: sources.rows.map((row) => row.source),
      totals: Object.fromEntries(totals.rows.map((row) => [row.status, row.n])),
      filter: { source, status },
      emailStatus: {
        enabled: config.email.gmail.isConfigured,
        sender: config.email.gmail.senderEmail || null,
        recipients: config.email.gmail.defaultRecipients
      }
    });
  } catch (error) {
    next(error);
  }
});

app.use('/hubs', assessmentStandards.router);
app.use('/hubs', hubRoles.router);
app.use('/apps/:slug', studentApps.hostedProxy);
app.use('/student-apps', studentApps.router);
app.use('/api/student-apps', studentApps.apiRouter);
app.use('/admin/kamar-uploader', kamarUploader);
app.use(kamarUploaderApi);
app.use('/learning-sites', learningSites);
app.use('/', learningSites.pagesRouter);
app.use('/api', learningSites.apiRouter);
app.use('/technology-hub', technologyHubPublic);
app.use('/admin/technology-hub', technologyHubAdmin);
app.use('/sewing-hub', sewingHub.pageGuards);
app.use('/sewing-hub', sewingHub);
app.use('/api', sewingHub.apiRouter);
app.use('/workshop', workshop);
app.use('/food-room', foodRoom);
app.post('/internal/dtech-class-training/email', trainingEmail);
app.get(/^\/dtech-hub\/class-training$/, (req, res) => res.redirect('/dtech-hub/class-training/'));
app.use('/dtech-hub/class-training', createClassTrainingRouter());
app.get(/^\/dtech-hub$/, (req, res) => res.redirect(`/dtech-hub/${req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''}`));
app.use('/dtech-hub', dtechHub);
app.use('/module-builder', createModuleBuilderRouter());
app.use('/module-auth', createModuleIdentityRouter({
  loadMyStandards: (userId, year) => teacherPlanner.loadMyStandards(userId, year)
}));
app.get(/^\/bus-controller$/, (req, res) => res.redirect(`/bus-controller/${req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''}`));
app.use('/bus-controller', createBusControllerRouter());
app.use(express.static(path.join(__dirname, '..', 'public')));

app.get('/auth/google', (req, res, next) => {
  if (!config.google.isConfigured) {
    return res.status(503).render('error', {
      title: 'Google login not configured',
      message: 'Google OAuth is not configured yet. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET before attempting to sign in.'
    });
  }

  setLoginReturn(req, res);

  return passport.authenticate('google', {
    hd: config.google.hostedDomain,
    prompt: 'select_account',
    scope: ['profile', 'email']
  })(req, res, next);
});

app.get('/auth/google/callback', (req, res, next) => {
  if (!config.google.isConfigured) {
    return res.status(503).render('error', {
      title: 'Google login not configured',
      message: 'Google OAuth is not configured yet. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET before attempting to sign in.'
    });
  }

  return passport.authenticate('google', { failureRedirect: '/?login=failed' })(req, res, () => {
    const target = safeNext(readCookie(req, NEXT_COOKIE)) || '/';
    res.clearCookie(NEXT_COOKIE);
    res.redirect(target);
  });
});

app.post('/logout', ensureAuthenticated, (req, res, next) => {
  req.logout((error) => {
    if (error) {
      return next(error);
    }

    return res.redirect('/');
  });
});

app.get('/auth/logout', ensureAuthenticated, (req, res, next) => {
  req.logout((error) => (error ? next(error) : res.redirect('/')));
});

app.get('/dashboard', ensureAuthenticated, async (req, res, next) => {
  try {
    const modules = (await accessibleModules(req.user)).map(module => ({
      ...module, path: `/launchpad/apps/${encodeURIComponent(module.module_key)}`
    }));

    const accountReviewAvailable = process.env.INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED === 'true' &&
      canReviewAccounts(await authorisedModuleUser(req.user.id, 'international-app'));
    const identityReviewAvailable = accountReviewAvailable &&
      process.env.INTERNATIONAL_STUDENT_IDENTITY_REVIEW_LIVE_ENABLED === 'true';
    const internationalStaffReadAvailable = accountReviewAvailable &&
      process.env.INTERNATIONAL_STAFF_READ_LIVE_ENABLED === 'true';
    const internationalStudentReportsAvailable = process.env.INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED === 'true' &&
      process.env.INTERNATIONAL_STUDENT_REPORTS_LIVE_ENABLED === 'true' && req.user.roles?.includes('Student');
    res.render('dashboard', { modules, accountReviewAvailable, identityReviewAvailable,
      internationalStaffReadAvailable, internationalStudentReportsAvailable, title: 'Dashboard' });
  } catch (error) {
    next(error);
  }
});

app.use('/profile/email-preferences', emailPreferences.router);

app.get('/profile', ensureAuthenticated, async (req, res, next) => {
  try {
    const hubRoleRows = (await query(
      `SELECT hub_roles.hub_key, hub_roles.display_name
       FROM user_hub_roles
       JOIN hub_roles ON hub_roles.id = user_hub_roles.hub_role_id
       WHERE user_hub_roles.user_id = $1 AND user_hub_roles.area_key IS NULL
       ORDER BY hub_roles.hub_key, hub_roles.display_name`,
      [req.user.id]
    )).rows;
    const myHubRoles = hubRoleRows.map((row) => ({
      hub: (hubRoles.HUBS[row.hub_key] || {}).label || row.hub_key,
      role: row.display_name
    }));
    res.render('profile', { title: 'User Profile', hubRoles: myHubRoles });
  } catch (error) {
    next(error);
  }
});

app.get('/admin', ensureAuthenticated, ensureRole('ADMIN'), async (req, res, next) => {
  try {
    const [users, roles, modules] = await Promise.all([
      query('SELECT COUNT(*)::int AS count FROM users'),
      query('SELECT COUNT(*)::int AS count FROM roles'),
      query('SELECT COUNT(*)::int AS count FROM modules')
    ]);

    res.render('admin/index', {
      modules: modules.rows[0].count,
      roles: roles.rows[0].count,
      title: 'Administrator Dashboard',
      users: users.rows[0].count
    });
  } catch (error) {
    next(error);
  }
});

app.use('/admin/users', createAdminUsersRouter());
app.use('/admin/project-transition', createProjectCategoriesRouter());
app.use('/admin/hosted-app-release', createHostedAppReleaseRouter());
app.use('/admin/infrastructure-costs', createInfrastructureCostsRouter());
app.use('/admin/security-notices', createSecurityNoticesRouter());
app.use('/admin/system-manager', createSystemManagerRouter({ diagnostics: systemDiagnostics }));
app.use('/admin/launchpad', createLaunchpadAdminRouter());
app.use('/admin/helpdesk', helpdesk);
app.use('/admin/student-builders', ensureAuthenticated, createStudentBuildersRouter());
app.use('/admin/maintenance-notifications', maintenanceNotifications.createMaintenanceRouter());

app.get('/admin/teachers', ensureAuthenticated, ensureRole('ADMIN'), async (req, res, next) => {
  try {
    const teachers = (await query(
      `SELECT users.id, users.display_name, users.email,
              COALESCE(array_agg(DISTINCT assignments.module_id) FILTER (WHERE assignments.module_id IS NOT NULL), '{}') AS module_ids
       FROM users
       INNER JOIN user_roles ON user_roles.user_id = users.id
       INNER JOIN roles ON roles.id = user_roles.role_id AND roles.name IN ('Teacher', 'Lead Teacher')
       LEFT JOIN teacher_module_assignments assignments ON assignments.user_id = users.id
       GROUP BY users.id
       ORDER BY users.email`
    )).rows;
    const modules = (await query('SELECT * FROM modules WHERE is_active = true ORDER BY display_name')).rows;

    res.render('admin/teachers', { modules, teachers, title: 'Assign Teacher Modules' });
  } catch (error) {
    next(error);
  }
});

app.post('/admin/teachers/:userId/modules', ensureAuthenticated, ensureRole('ADMIN'), async (req, res, next) => {
  try {
    const moduleIds = Array.isArray(req.body.moduleIds)
      ? req.body.moduleIds
      : req.body.moduleIds
        ? [req.body.moduleIds]
        : [];

    await query('DELETE FROM teacher_module_assignments WHERE user_id = $1', [req.params.userId]);

    for (const moduleId of moduleIds) {
      await query(
        'INSERT INTO teacher_module_assignments (user_id, module_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [req.params.userId, moduleId]
      );
    }

    res.redirect('/admin/teachers');
  } catch (error) {
    next(error);
  }
});

app.get('/admin/roles', ensureAuthenticated, ensureRole('ADMIN'), async (req, res, next) => {
  try {
    const [rolesResult, permissionsResult, hubRolesResult, hubPermissionsResult] = await Promise.all([
      query(
      `SELECT roles.*, COALESCE(array_agg(permissions.key) FILTER (WHERE permissions.key IS NOT NULL), '{}') AS permissions
       FROM roles
       LEFT JOIN role_permissions ON role_permissions.role_id = roles.id
       LEFT JOIN permissions ON permissions.id = role_permissions.permission_id
       GROUP BY roles.id
       ORDER BY roles.name`
      ),
      query('SELECT * FROM permissions ORDER BY module_key, key'),
      query(
        `SELECT hub_roles.*, COALESCE(array_agg(hub_permissions.permission_key) FILTER (WHERE hub_permissions.permission_key IS NOT NULL), '{}') AS permissions
         FROM hub_roles
         LEFT JOIN hub_role_permissions ON hub_role_permissions.hub_role_id = hub_roles.id
         LEFT JOIN hub_permissions ON hub_permissions.id = hub_role_permissions.hub_permission_id
         GROUP BY hub_roles.id
         ORDER BY hub_roles.hub_key, hub_roles.display_name`
      ),
      query('SELECT * FROM hub_permissions ORDER BY hub_key, permission_key')
    ]);

    res.render('admin/roles', {
      hubPermissions: hubPermissionsResult.rows,
      hubRoles: hubRolesResult.rows,
      permissions: permissionsResult.rows,
      roles: rolesResult.rows,
      title: 'Role Permission Management'
    });
  } catch (error) {
    next(error);
  }
});

app.post('/admin/roles/:roleId/permissions', ensureAuthenticated, ensureRole('ADMIN'), async (req, res, next) => {
  try {
    const permissionIds = Array.isArray(req.body.permissionIds)
      ? req.body.permissionIds
      : req.body.permissionIds
        ? [req.body.permissionIds]
        : [];

    await query('DELETE FROM role_permissions WHERE role_id = $1', [req.params.roleId]);

    for (const permissionId of permissionIds) {
      await query('INSERT INTO role_permissions (role_id, permission_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [req.params.roleId, permissionId]);
    }

    res.redirect('/admin/roles');
  } catch (error) {
    next(error);
  }
});

app.post('/admin/hub-roles/:hubRoleId/permissions', ensureAuthenticated, ensureRole('ADMIN'), async (req, res, next) => {
  try {
    const role = (await query('SELECT role_key FROM hub_roles WHERE id=$1', [req.params.hubRoleId])).rows[0];
    if (role?.role_key === 'technician') {
      console.warn('Independent Technician permission change rejected.');
      return res.status(409).render('error', { title: 'Permissions not changed', message: 'Technician mirrors Teacher. Edit the Teacher permissions instead.' });
    }
    const permissionIds = Array.isArray(req.body.permissionIds)
      ? req.body.permissionIds
      : req.body.permissionIds
        ? [req.body.permissionIds]
        : [];

    await query('DELETE FROM hub_role_permissions WHERE hub_role_id = $1', [req.params.hubRoleId]);

    for (const permissionId of permissionIds) {
      await query(
        `INSERT INTO hub_role_permissions (hub_role_id, hub_permission_id)
         SELECT $1, id FROM hub_permissions WHERE id = $2
         ON CONFLICT DO NOTHING`,
        [req.params.hubRoleId, permissionId]
      );
    }

    res.redirect('/admin/roles');
  } catch (error) {
    next(error);
  }
});

app.get('/admin/hub-access', ensureAuthenticated, ensureRole('ADMIN'), async (req, res, next) => {
  try {
    const [usersResult, hubRolesResult] = await Promise.all([
      query(
        `SELECT users.id, users.display_name, users.email,
                COALESCE(array_agg(DISTINCT assignments.hub_role_id::text) FILTER (WHERE assignments.hub_role_id IS NOT NULL), '{}') AS hub_role_ids
         FROM users
         LEFT JOIN user_hub_roles assignments ON assignments.user_id = users.id AND assignments.area_key IS NULL
         GROUP BY users.id
         ORDER BY users.email`
      ),
      query('SELECT * FROM hub_roles ORDER BY hub_key, display_name')
    ]);

    res.render('admin/hub-access', {
      hubRoles: hubRolesResult.rows,
      title: 'Global Hub Access',
      users: usersResult.rows
    });
  } catch (error) {
    next(error);
  }
});

app.post('/admin/hub-access/:userId', ensureAuthenticated, ensureRole('ADMIN'), async (req, res, next) => {
  try {
    const hubRoleIds = Array.isArray(req.body.hubRoleIds)
      ? req.body.hubRoleIds
      : req.body.hubRoleIds
        ? [req.body.hubRoleIds]
        : [];

    await query('DELETE FROM user_hub_roles WHERE user_id = $1 AND area_key IS NULL', [req.params.userId]);

    for (const hubRoleId of hubRoleIds) {
      await query(
        `INSERT INTO user_hub_roles (user_id, hub_role_id, granted_by)
         SELECT $1, id, $2 FROM hub_roles WHERE id = $3
         ON CONFLICT DO NOTHING`,
        [req.params.userId, req.user.id, hubRoleId]
      );
    }

    res.redirect('/admin/hub-access');
  } catch (error) {
    next(error);
  }
});

app.get('/admin/modules', ensureAuthenticated, ensureRole('ADMIN'), async (req, res, next) => {
  try {
    const modules = (await query('SELECT * FROM modules ORDER BY display_name')).rows;
    res.render('admin/modules', { modules, moduleDocs: describeModules(), title: 'App Module Management' });
  } catch (error) {
    next(error);
  }
});

app.post('/admin/modules', ensureAuthenticated, ensureRole('ADMIN'), async (req, res, next) => {
  let destination;
  try {
    destination = appDestination(req.body.path);
  } catch (error) {
    console.warn('[modules] Invalid app destination:', error.message);
    return res.status(400).render('error', { title: 'Module not saved', message: error.message });
  }
  try {
    await query(
      `INSERT INTO modules (module_key, display_name, description, path, is_active)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (module_key)
       DO UPDATE SET display_name = EXCLUDED.display_name, description = EXCLUDED.description, path = EXCLUDED.path, is_active = EXCLUDED.is_active, updated_at = NOW()`,
      [req.body.moduleKey, req.body.displayName, req.body.description || null, destination, req.body.isActive === 'on']
    );

    res.redirect('/admin/modules');
  } catch (error) {
    next(error);
  }
});

app.use((req, res) => {
  res.status(404).render('error', { title: 'Page not found', message: 'The page you requested could not be found.' });
});

app.use((error, req, res, next) => {
  console.error(error);
  res.status(500).render('error', { title: 'Server error', message: 'Something went wrong.' });
});

async function start() {
  for (const key of config.required) {
    if (key === 'SESSION_SECRET' && !config.sessionSecret) {
      console.warn('Missing environment variable: SESSION_SECRET or SECRET_KEY');
      continue;
    }

    if (!process.env[key]) {
      console.warn(`Missing environment variable: ${key}`);
    }
  }

  if (!config.google.isConfigured) {
    console.warn('Google OAuth is not configured: set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET');
  }

  if (config.databaseUrl) {
    await runMigrations();
    try {
      const transferred = await transferLegacyConnection({ query, env: process.env });
      legacyTrelloStatus.status = transferred.status;
      if (transferred.owner) legacyTrelloStatus.owner = transferred.owner;
      if (transferred.values) Object.assign(moduleEnv, transferred.values);
    } catch (error) {
      legacyTrelloStatus.status = 'failed';
      console.error('Legacy Trello transfer failed; existing configuration remains active. Check account, database and encryption configuration.');
    }
    try {
      await importLegacySewingActivities();
    } catch (error) {
      console.error('Legacy Sewing Hub import skipped:', error.message);
    }
    try {
      await importLegacyWorkshop();
    } catch (error) {
      console.error('Legacy Workshop import skipped:', error.message);
    }
  }

  app.listen(config.port, () => {
    console.log(`WHS APPSystem listening on port ${config.port}`);
    require('./hostedApps').start();
    if (config.databaseUrl) {
      systemDiagnostics.start();
      maintenanceNotifications.startMaintenanceScheduler();
      require('./internationalPendingNotifications').startInternationalPendingNotifications();
      console.log('Legacy Food Room import: starting in background...');
      importLegacyFoodRoom()
        .catch((error) => {
          console.error('Legacy Food Room import skipped:', error.message);
        })
        .then(() => {
          try {
            require('./legacy/food-room/routes').startSchedulers();
          } catch (error) {
            console.error('Food Room schedulers not started:', error.message);
          }
        });
    }
  });
}

start().catch((error) => {
  console.error(error);
  process.exit(1);
});
