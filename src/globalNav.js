const SCRIPT_TAG = '<script src="/global-nav.js" defer></script>';
const FAVICON_TAG = '<link rel="icon" type="image/x-icon" href="/images/favicon.ico">';
const { moduleForPath } = require('./moduleSearch');
const { effectiveTrainingRole } = require('./modules/classTraining');
const { accessForEmail, effectiveDtechView } = require('./modules/dtechHub');
const { accessibleModules } = require('./moduleAccess');
const { developmentProjects: listDevelopmentProjects } = require('./developmentProjects');

// Adds the global left navigation script to every full HTML page, including the static legacy pages.
function injectGlobalNav(req, res, next) {
  // Pages cached before the script existed would otherwise keep answering 304 Not Modified.
  if (String(req.headers.accept || '').includes('text/html')) {
    delete req.headers['if-none-match'];
    delete req.headers['if-modified-since'];
  }

  const write = res.write.bind(res);
  const end = res.end.bind(res);
  let chunks = null;
  let decided = false;

  const buffering = () => {
    if (!decided) {
      decided = true;
      const type = String(res.getHeader('Content-Type') || '');
      if (!res.headersSent && res.statusCode === 200 && /text\/html/i.test(type) && !res.getHeader('Content-Encoding')) {
        chunks = [];
      }
    }
    return chunks !== null;
  };

  const toBuffer = (chunk, encoding) => (Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), typeof encoding === 'string' ? encoding : 'utf8'));

  res.write = (chunk, encoding, callback) => {
    if (!buffering()) return write(chunk, encoding, callback);
    if (chunk) chunks.push(toBuffer(chunk, encoding));
    const done = typeof encoding === 'function' ? encoding : callback;
    if (typeof done === 'function') done();
    return true;
  };

  res.end = (chunk, encoding, callback) => {
    if (typeof chunk === 'function') return res.end(null, null, chunk);
    if (typeof encoding === 'function') return res.end(chunk, null, encoding);
    if (!buffering()) return end(chunk, encoding, callback);

    if (chunk) chunks.push(toBuffer(chunk, encoding));
    const original = Buffer.concat(chunks);
    let html = original.toString('utf8');
    const pagePath = req.originalUrl.split('?')[0];
    const guidancePage = /^\/(?:apps|student-apps)\/guidance-counsellor-app(?:\/|$)/.test(pagePath)
      || pagePath === '/hubs/app-guidance-counsellor-app/roles';
    if (guidancePage && /<\/head\s*>/i.test(html) && /<\/body>/i.test(html)) {
      html = html.replace(/<\/head\s*>/i, '<link rel="stylesheet" href="/guidance-navigation.css">\n</head>')
        .replace(/<\/body>/i, '<script src="/guidance-navigation.js" defer></script>\n</body>');
    }
    const footer = res.locals.studentAppFooter;
    if (footer && /<body\b[^>]*>/i.test(html) && /<\/body>/i.test(html)) {
      const registered = new Date(footer.registeredAt);
      const updated = new Date(footer.updatedAt);
      if (!Number.isFinite(registered.getTime()) || !Number.isFinite(updated.getTime())) {
        throw new Error('Student app footer requires valid registration and update dates.');
      }
      const year = new Intl.DateTimeFormat('en-NZ', { year: 'numeric', timeZone: 'Pacific/Auckland' }).format(registered);
      const monthYear = new Intl.DateTimeFormat('en-NZ', { month: 'long', year: 'numeric', timeZone: 'Pacific/Auckland' }).format(updated);
      html = html.replace(/<\/head\s*>/i, '<link rel="stylesheet" href="/student-app-footer.css">\n</head>')
        .replace(/<body\b[^>]*>/i, '$&<div id="whs-student-app-viewport">')
        .replace(/<\/body>/i, `</div><footer id="whs-student-app-footer"><span>This website was made by a Westland High School student. &copy; ${year}. Last Updated: ${monthYear}</span></footer></body>`);
    }
    if (/<\/head\s*>/i.test(html)) {
      if (!html.includes('href="/account-controls.css"')) {
        html = html.replace(/<\/head\s*>/i, '<link rel="stylesheet" href="/account-controls.css">\n</head>');
      }
      html = html.replace(/<link\b[^>]*>/gi, (tag) => {
        const rel = tag.match(/\brel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
        return rel && /^(?:icon|shortcut\s+icon)$/i.test((rel[1] ?? rel[2] ?? rel[3]).trim()) ? '' : tag;
      }).replace(/<\/head\s*>/i, `${FAVICON_TAG}\n</head>`);
    }
    const index = html.toLowerCase().lastIndexOf('</body>');
    chunks = null;

    if (index !== -1 && !html.includes('/global-nav.js')) {
      html = `${html.slice(0, index)}${SCRIPT_TAG}\n${html.slice(index)}`;
    }
    if (html === original.toString('utf8')) {
      return end(original, callback);
    }

    const output = Buffer.from(html, 'utf8');
    res.removeHeader('ETag');
    res.removeHeader('Last-Modified');
    if (!String(res.getHeader('Cache-Control') || '').includes('no-store')) res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Content-Length', output.length);
    return end(output, callback);
  };

  return next();
}

function navData(query, canManageHubRoles, datasetManagerUrl, canManageCourses = async () => false) {
  return async (req, res, next) => {
    try {
      const user = req.user;
      const modules = await accessibleModules(user, query);
      const developmentProjects = (await listDevelopmentProjects(user, query))
        .filter((project) => !modules.some((module) => module.module_key === project.slug && module.navigation_category === 'project'));
      const releasedProjects = user ? (await query(`SELECT slug FROM module_builder_projects
        WHERE stage='released' AND deployment_type='embedded' AND NOT listed_as_student_app`)).rows : [];
      const releasedSlugs = new Set(releasedProjects.map((project) => project.slug));
      let assignRolesUrl = null;
      let datasetUrl = null;
      let courseManagementUrl = null;
      let homepageEventSettingsUrl = null;
      let hubManagementUrl = null;
      let roleViews = [];
      let roleViewModule = null;
      let activeView = null;
      const currentPath = String(req.query.path || '');
      if (user && /^\/dtech-hub\/class-training(?:\/|$)/.test(currentPath) && await canManageCourses(user)) {
        activeView = effectiveTrainingRole(true, req.session);
        roleViewModule = 'Class Training';
        roleViews = ['teacher', 'student'].map((key) => ({
          key, label: key === 'teacher' ? 'Teacher View' : 'Student View',
          url: `/dtech-hub/class-training/view/${key}`
        }));
        courseManagementUrl = activeView === 'student'
          ? '/dtech-hub/class-training/view/teacher?page=management' : '/dtech-hub/class-training/admin/';
      } else if (user && moduleForPath(currentPath)?.key === 'dtech') {
        const access = await accessForEmail(user.email, query);
        if (access.active && access.admin) {
          homepageEventSettingsUrl = '/dtech-hub/settings.html';
          hubManagementUrl = '/dtech-hub/admin-menu.html';
        }
        if (access.active && access.teacher) {
          roleViewModule = 'ClassSystem';
          activeView = effectiveDtechView(access, req.session, currentPath);
          roleViews = ['teacher', 'student'].map((key) => ({
            key, label: key === 'teacher' ? 'Teacher View' : 'Student View',
            url: `/dtech-hub/view/${key}`
          }));
        }
      } else if (user && /^\/teacher-planner(?:\/|$)/.test(currentPath)) {
        if (await canManageHubRoles(user, 'teacher-planner')) assignRolesUrl = '/hubs/teacher-planner/roles';
      } else if (user && /^\/whs-assessment-manager(?:\/|$)/.test(currentPath)) {
        if (await canManageHubRoles(user, 'whs-assessment-manager')) assignRolesUrl = '/hubs/whs-assessment-manager/roles';
      } else if (user && /^\/whs-unit-library(?:\/|$)/.test(currentPath)) {
        if (await canManageHubRoles(user, 'whs-unit-library')) assignRolesUrl = '/hubs/whs-unit-library/roles';
      } else if (user && /^\/relief-plan(?:\/|$)/.test(currentPath)) {
        if (await canManageHubRoles(user, 'whs-relief-library')) assignRolesUrl = '/hubs/whs-relief-library/roles';
      } else if (user?.roles?.includes('ADMIN') && /^\/apps\/guidance-counsellor-app(?:\/|$)/.test(currentPath)) {
        roleViewModule = 'Guidance';
        activeView = req.session?.guidanceTestActive ? 'counsellor' : 'admin';
        roleViews = [
          { key: 'admin', label: 'ADMIN View', url: '/student-apps/guidance-counsellor-app/test-view?mode=admin' },
          { key: 'counsellor', label: 'Counsellor Test View', url: '/student-apps/guidance-counsellor-app/test-view?mode=counsellor' }
        ];
      } else if (user?.roles?.includes('ADMIN') && /^\/international(?:-school|-student|-parent-view|-parent)?(?:\/|$)/.test(currentPath)) {
        roleViewModule = 'International App';
        activeView = /^\/international-parent-view(?:\/|$)/.test(currentPath)
          ? 'parent' : (['admin', 'teacher', 'student'].includes(req.session?.internationalView)
            ? req.session.internationalView : 'admin');
        roleViews = ['admin', 'teacher', 'student'].map((key) => ({
          key, label: key === 'admin' ? 'ADMIN View' : key === 'teacher' ? 'Teacher View' : 'Student View',
          url: `/international/dashboard?view=${key}`
        }));
        roleViews.push({ key: 'parent', label: 'Parent View', url: '/international-parent-view/' });
      } else if (user?.roles?.includes('ADMIN') && moduleForPath(currentPath)?.key === 'core') {
        roleViewModule = 'Core Administration';
        roleViews = ['admin', 'teacher', 'student'].map((key) => ({
          key, label: key === 'admin' ? 'ADMIN View' : key === 'teacher' ? 'Teacher View' : 'Student View',
          url: `/dashboard?view=${key}`
        }));
      }
      const appPath = currentPath.match(/^\/(?:apps|student-apps)\/([a-z0-9-]+)(?:\/|$)/)
        || currentPath.match(/^\/hubs\/app-([a-z0-9-]+)\/roles(?:\/|$)/);
      if (user && appPath) {
        const app = (await query('SELECT hub_key FROM student_apps WHERE slug = $1', [appPath[1]])).rows[0];
        if (app && await canManageHubRoles(user, app.hub_key)) {
          assignRolesUrl = `/hubs/${app.hub_key}/roles`;
        }
        if (app) datasetUrl = await datasetManagerUrl(user, appPath[1]);
      }
      if (user && (/^\/dtech-hub(?:\/|$)/.test(currentPath) || currentPath === '/hubs/dtech-hub/roles')
        && await canManageHubRoles(user, 'dtech-hub')) {
        assignRolesUrl = '/hubs/dtech-hub/roles';
      }
      const teachingHub = {
        sewing: 'sewing-hub', food: 'food-room', workshop: 'workshop',
        technology: 'technology-hub', learning: 'learning-sites'
      }[moduleForPath(currentPath)?.key];
      const rolesPage = currentPath.match(/^\/hubs\/([a-z0-9-]+)\/roles(?:\/|$)/);
      const hubKey = teachingHub || rolesPage?.[1];
      if (user && !assignRolesUrl && hubKey && await canManageHubRoles(user, hubKey)) assignRolesUrl = `/hubs/${hubKey}/roles`;
      res.set('Cache-Control', 'no-store');
      res.json({
        signedIn: Boolean(user),
        name: user ? user.display_name || user.email : null,
        email: user ? user.email : null,
        avatarUrl: user ? user.avatar_url || null : null,
        assignRolesUrl,
        datasetManagerUrl: datasetUrl,
        courseManagementUrl,
        homepageEventSettingsUrl,
        hubManagementUrl,
        userRoleManagementUrl: user?.roles?.includes('ADMIN') && /^\/admin\/kamar-uploader(?:\/|$)/.test(currentPath)
          ? '/admin/users' : null,
        roleViews,
        roleViewModule,
        activeView,
        searchModule: user ? moduleForPath(currentPath) : null,
        role: res.locals.activeRole,
        isAdmin: res.locals.isAdmin,
        developmentProjects: developmentProjects.map((project) => ({
          name: project.name, url: project.app_url || `/module-builder/${project.id}`,
          deployed: Boolean(project.app_url)
        })),
        modules: modules.filter((module) => module.module_key !== 'module-builder'
          && (!module.app_moved_to_development_at || module.app_hosted_module_released_at || releasedSlugs.has(module.module_key) || module.navigation_category === 'project')
          // Already listed under In Development, so not repeated under Student Apps.
          && !developmentProjects.some((project) => project.slug === module.module_key))
          .map((module) => ({
            name: module.display_name, path: module.path,
            launchPath: `/launchpad/apps/${encodeURIComponent(module.module_key)}`,
            productionIntegration: Boolean(module.app_hosted_module_released_at) || releasedSlugs.has(module.module_key),
            ...(module.navigation_category === 'project' ? { isProject: true } : {})
          }))
      });
    } catch (error) {
      next(error);
    }
  };
}

const NEXT_COOKIE = 'whs_next';

function setLoginReturn(req, res) {
  const target = safeNext(req.query.next) || '/';
  res.cookie(NEXT_COOKIE, target, { maxAge: 10 * 60 * 1000, httpOnly: true, sameSite: 'lax', secure: req.secure });
}

// Only same-site relative paths are accepted, so login can't be used as an open redirect.
function safeNext(value) {
  const next = String(value || '');
  if (!next.startsWith('/') || next.startsWith('//') || next.includes('\\') || /[\r\n]/.test(next)) return null;
  if (/^\/integrations\/(?:teacher-planner|student-tracker|dtech-catalogue|assessment-manager|learning-area-manager)\/oauth\/authorize\?/.test(next)) {
    return encodeURIComponent(next).length <= 3000 ? next : null;
  }
  return next.slice(0, 500);
}

function readCookie(req, name) {
  const match = String(req.headers.cookie || '').split(/;\s*/).find((part) => part.startsWith(`${name}=`));
  return match ? decodeURIComponent(match.slice(name.length + 1)) : null;
}

module.exports = { injectGlobalNav, navData, safeNext, readCookie, NEXT_COOKIE, setLoginReturn };
