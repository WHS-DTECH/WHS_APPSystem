const express = require('express');
const path = require('path');
const crypto = require('crypto');
const { renderShell, renderCourseDevelopment, renderHealthSafety, renderTechnologyPublications, renderPublicationPortal, renderBudgetResources } = require('./shell');
const { createPublications } = require('./publications');
const { createPublicationRouter } = require('./publicationRoutes');
const { renderDepartmentWork, renderStaffingHistory } = require('./departmentWork');
const { renderPgc, renderProfile } = require('./pgc');
const { createDocumentRouter } = require('./documentRoutes');
const { createHealthSafetyRouter } = require('./healthSafety');
const { createMontyFinance, DEPARTMENTS } = require('./montyFinance');
const { createMontyConnection, MontyConnectionError } = require('./montyConnection');
const { readStaffOverviewCards, readStaffOverviewChecklists, updateStaffOverviewItem } = require('./staffOverviewTrello');
const normalise = value => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
const STAFF_OVERVIEW_DEPARTMENT = 'Technology';

function canViewStaffOverview(departments) {
  return departments.some(name => normalise(name) === normalise(STAFF_OVERVIEW_DEPARTMENT));
}

// Embedded hosting supplies req.user from Global Control; never trust identity headers.
function createModuleRouter({ loadTeam, loadTimetable, documentQuery, documentEnv, documentDrive,
  loadLeadershipDepartments, trelloEnv = process.env, trelloFetch,
  montyEnv = process.env, montyFinance = createMontyFinance({ query: documentQuery }),
  montyConnection = createMontyConnection({ query: documentQuery, env: montyEnv }),
  publicationConnection = createMontyConnection({ query: documentQuery, env: montyEnv, publications: true }),
  publicationSendEmail = input => require('../../email').sendEmail(input), publicationScheduledIdentity, staffingHistory, publicationAssignments, publicationHola,
  publications = createPublications({ query: documentQuery, connection: publicationConnection,
    sendEmail: publicationSendEmail, scheduledIdentity: publicationScheduledIdentity, staffingHistory,
    teachingAssignments: publicationAssignments, holaIdentity: publicationHola }) } = {}) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!req.user) return res.status(401).json({ error: 'School sign-in required.' });
    if (!req.user.roles?.some((role) => ['ADMIN', 'Teacher'].includes(role))) {
      return res.status(403).json({ error: 'Teacher access required.' });
    }
    next();
  });
  router.use('/framework', express.static(path.join(__dirname, 'public')));
  router.get('/', teamData, staffOverviewAccess, (req, res) => {
    const standalone = Boolean(req.moduleStandalone);
    const coreUrl = standalone ? new URL(process.env.GLOBAL_CONTROL_URL).origin : '';
    const activeView = req.query.view === undefined || req.query.view === 'department'
      ? 'department' : 'my-work';
    res.type('html').send(renderShell({
      baseUrl: req.baseUrl.replace(/\/$/, '') + '/', coreUrl, standalone, activeView,
      showStaffOverview: req.canViewStaffOverview
    }));
  });
  router.get('/course-development', (req, res) => {
    const standalone = Boolean(req.moduleStandalone);
    res.type('html').send(renderCourseDevelopment({
      baseUrl: req.baseUrl.replace(/\/$/, '') + '/',
      coreUrl: standalone ? new URL(process.env.GLOBAL_CONTROL_URL).origin : '',
      standalone
    }));
  });
  router.get('/technology-publications', (req, res) => {
    const standalone = Boolean(req.moduleStandalone);
    res.type('html').send(renderTechnologyPublications({
      baseUrl: req.baseUrl.replace(/\/$/, '') + '/',
      coreUrl: standalone ? new URL(process.env.GLOBAL_CONTROL_URL).origin : '',
      standalone
    }));
  });
  router.get('/publication-submissions', (req, res) => {
    const standalone = Boolean(req.moduleStandalone);
    res.type('html').send(renderPublicationPortal({
      baseUrl: req.baseUrl.replace(/\/$/, '') + '/',
      coreUrl: standalone ? new URL(process.env.GLOBAL_CONTROL_URL).origin : '', standalone
    }));
  });
  const pageOptions = req => ({ baseUrl: req.baseUrl.replace(/\/$/, '') + '/',
    coreUrl: req.moduleStandalone ? new URL(process.env.GLOBAL_CONTROL_URL).origin : '',
    standalone: Boolean(req.moduleStandalone) });
  router.get('/health-safety', (req, res) => {
    res.type('html').send(renderHealthSafety(pageOptions(req)));
  });
  router.get('/technology-publications/my-dept-work', teamData, staffOverviewAccess, (req, res) => {
    if (!req.canViewStaffOverview) return res.status(403).type('text').send('Verified Technology HOLA access required.');
    res.type('html').send(renderDepartmentWork(pageOptions(req)));
  });
  router.get('/staff-development/staffing-history', teamData, staffOverviewAccess, (req, res) => {
    if (!req.canViewStaffOverview && !req.team.myId) return res.status(403).type('text').send('Your Staff Profile could not be verified.');
    res.type('html').send(renderStaffingHistory(pageOptions(req)));
  });
  router.use('/api/publications', createPublicationRouter({
    service: publications, connection: publicationConnection, teamData, staffOverviewAccess, staffingHistory
  }));
  if (publicationScheduledIdentity) {
    const timer = setInterval(() => {
      publications.scheduled().catch(error => console.error('Publication scheduled audit failed:', error.message));
    }, 60 * 60 * 1000);
    timer.unref();
  }
  router.get('/budget-resources', (req, res) => {
    const standalone = Boolean(req.moduleStandalone);
    res.type('html').send(renderBudgetResources({
      baseUrl: req.baseUrl.replace(/\/$/, '') + '/',
      coreUrl: standalone ? new URL(process.env.GLOBAL_CONTROL_URL).origin : '',
      standalone,
      activeTab: req.query.tab
    }));
  });
  router.use('/api/budget/monty', (req, res, next) => {
    if (req.method === 'GET' && req.path === '/callback' && typeof req.query.state === 'string' &&
        (req.query.state.startsWith('publication_') || req.session?.publicationGoogle?.state === req.query.state)) return publicationConnection.callback(req, res);
    next();
  }, montyConnection.router);
  async function readMonty(req, discipline, options) {
    const { token, connectionId } = await montyConnection.access(req);
    const result = await montyFinance.read(token, req.user, discipline, options);
    await montyConnection.unchanged(req, connectionId);
    return result;
  }
  router.get('/api/strand-overview/budgets', teamData, staffOverviewAccess, async (req, res) => {
    if (!req.canViewStaffOverview) return res.status(403).json({ error: 'Strand Overview is not available for this department.' });
    try {
      const { percentages, period, source } = await readMonty(req, 'dtech', { percentagesOnly: true });
      res.json({ percentages, period, source });
    } catch (error) {
      console.error('Strand Overview budget request failed:', error.name);
      res.status(error instanceof MontyConnectionError ? error.status : 502)
        .json({ error: error.message || 'Strand budgets are unavailable. Refresh or reconnect Google Drive.' });
    }
  });
  router.get('/api/strand-overview/publications', teamData, staffOverviewAccess, async (req, res) => {
    if (!req.canViewStaffOverview) return res.status(403).json({ error: 'Strand Overview is not available for this department.' });
    try {
      const year = Number(new Intl.DateTimeFormat('en-NZ', { timeZone: 'Pacific/Auckland', year: 'numeric' }).format(Date.now()));
      res.json(await publications.strandSummary(req, year));
    } catch (error) {
      console.error('Strand Overview publication request failed:', error.name, error.status || 503);
      res.status([400, 403, 404, 409, 502, 503].includes(error.status) ? error.status : 503)
        .json({ error: error.status ? error.message : 'School Magazine statuses are unavailable. Open Publication Audit or retry.' });
    }
  });
  router.get('/api/budget/monty/:discipline', async (req, res) => {
    if (!Object.hasOwn(DEPARTMENTS, req.params.discipline)) {
      return res.status(400).json({ error: 'Choose DTECH, TEXT, FOOD or WOOD.' });
    }
    try {
      res.json(await readMonty(req, req.params.discipline));
    } catch (error) {
      console.error('MONTY summary request failed:', error.name);
      res.status(error instanceof MontyConnectionError ? error.status : 502)
        .json({ error: error.message || 'MONTY finance summary is unavailable. Reconnect Google Drive and retry.' });
    }
  });
  async function teamData(req, res, next) {
    try {
      if (!loadTeam) throw new Error('Team directory provider not configured.');
      const team = await loadTeam(req);
      if (typeof team?.access?.all !== 'boolean' || !Array.isArray(team.access.departments)
        || team.access.departments.some(name => typeof name !== 'string')
        || !Array.isArray(team.departments) || team.departments.some(name => typeof name !== 'string')
        || !Array.isArray(team.people) || typeof team.unmatched !== 'boolean'
        || (team.myId !== null && typeof team.myId !== 'string')
        || team.people.some(person => typeof person.id !== 'string' || typeof person.name !== 'string'
          || typeof person.code !== 'string' || typeof person.own !== 'boolean'
          || !Array.isArray(person.departments) || person.departments.some(name => typeof name !== 'string'))
        || new Set(team.people.map(person => person.id)).size !== team.people.length
        || team.people.some(person => person.own !== (person.id === team.myId))) {
        throw new Error('Invalid team directory response.');
      }
      const authorised = person => person.own || team.access.all
        || person.departments.some(name => team.access.departments.some(item => normalise(item) === normalise(name)));
      team.people = team.people.filter(authorised);
      req.team = team;
      next();
    } catch (error) {
      console.error('Staff development team directory load failed:', error.message);
      res.status(503).type('text').send('The team directory or department access could not be verified. Please retry.');
    }
  }
  async function staffOverviewAccess(req, res, next) {
    try {
      let departments = req.team.access.departments;
      if (req.team.access.all) {
        if (!loadLeadershipDepartments) throw new Error('Leadership provider not configured.');
        departments = await loadLeadershipDepartments(req);
        if (!Array.isArray(departments) || departments.some(name => typeof name !== 'string')) {
          throw new Error('Invalid leadership response.');
        }
      }
      req.canViewStaffOverview = canViewStaffOverview(departments);
      next();
    } catch (error) {
      console.error('Staff Overview leadership verification failed:', error.message);
      res.status(503).type('text').send('Department leadership could not be verified. Please retry.');
    }
  }
  router.use('/api/health-safety/actions', teamData, (req, res, next) => {
    const own = req.team.people.find(person => person.id === req.team.myId && person.own);
    if (!req.team.access.all && !canViewStaffOverview(req.team.access.departments) &&
        !own?.departments.some(name => normalise(name) === normalise(STAFF_OVERVIEW_DEPARTMENT))) {
      return res.status(403).json({ error: 'Technology department access could not be verified.' });
    }
    next();
  }, createHealthSafetyRouter({ query: documentQuery }));
  router.get('/api/staff-overview', teamData, staffOverviewAccess, async (req, res) => {
    if (!req.canViewStaffOverview) {
      return res.status(403).json({ error: 'Staff Overview is not available for this department.' });
    }
    try {
      const cards = await readStaffOverviewCards({ env: trelloEnv, fetchImpl: trelloFetch });
      res.json({ cards });
    } catch (error) {
      const code = ['board_read_failed', 'grant_read_failed', 'list_read_failed', 'cards_read_failed',
        'board_mismatch', 'grant_mismatch', 'list_mismatch', 'invalid_cards'].includes(error.code)
        ? error.code : 'unavailable';
      if (error.status === 503) console.warn('Staff Overview Trello integration is not configured.');
      else console.error('Staff Overview Trello read failed:', code, error.upstreamStatus || '');
      res.status(error.status === 503 ? 503 : 502).json({ error: 'Staff Overview is unavailable.', code });
    }
  });
  function staffChecklistAccess(req, res, next) {
    if (!req.canViewStaffOverview) {
      return res.status(403).json({ error: 'Staff Overview is not available for this department.' });
    }
    if (!req.session) return res.status(503).json({ error: 'Your session is unavailable. Reload the page.' });
    if (!req.session.staffOverviewCsrf) req.session.staffOverviewCsrf = crypto.randomBytes(32).toString('hex');
    if (req.method !== 'GET') {
      const actual = Buffer.from(req.get('x-staff-overview-csrf') || '');
      const expected = Buffer.from(req.session.staffOverviewCsrf);
      if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
        return res.status(403).json({ error: 'Your session changed. Reload the checklist and try again.' });
      }
    }
    next();
  }
  function checklistError(res, error) {
    console.error('Staff Overview checklist operation failed:', error.code || 'unavailable', error.status || '');
    const status = [400, 409, 503].includes(error.status) ? error.status : 502;
    const message = status === 400 ? 'Invalid checklist change.'
      : status === 409 ? 'The card or checklist changed in Trello. Refresh the checklist before saving.'
      : status === 503 ? 'Checklist access is not configured. Ask the administrator to check the Trello connection.'
      : 'Trello could not confirm the checklist. Refresh it and check before retrying.';
    res.status(status).json({ error: message });
  }
  const checklistAccess = [teamData, staffOverviewAccess, staffChecklistAccess];
  router.get('/api/staff-overview/cards/:card/checklists', ...checklistAccess, async (req, res) => {
    try {
      const checklists = await readStaffOverviewChecklists(req.params.card, { env: trelloEnv, fetchImpl: trelloFetch });
      res.json({ checklists, csrf: req.session.staffOverviewCsrf });
    } catch (error) { checklistError(res, error); }
  });
  router.put('/api/staff-overview/cards/:card/checklists/:checklist/items/:item',
    ...checklistAccess, express.json({ limit: '2kb' }), async (req, res) => {
      if (!req.body || Object.keys(req.body).sort().join(',') !== 'expectedState,state') {
        return res.status(400).json({ error: 'Invalid checklist change.' });
      }
      try {
        const checklists = await updateStaffOverviewItem({
          cardId: req.params.card, checklistId: req.params.checklist, itemId: req.params.item,
          state: req.body.state, expectedState: req.body.expectedState
        }, { env: trelloEnv, fetchImpl: trelloFetch });
        res.json({ checklists });
      } catch (error) { checklistError(res, error); }
    });
  router.get('/staff-development', teamData, (req, res) => {
      const team = req.team;
      const canViewDepartment = team.access.all || team.access.departments.length > 0;
      if (req.query.view === 'department' && !canViewDepartment) {
        return res.status(403).type('text').send('Department Overview is available to verified HoLAs and global administrators.');
      }
      const standalone = Boolean(req.moduleStandalone);
      res.type('html').send(renderPgc({
        baseUrl: req.baseUrl.replace(/\/$/, '') + '/',
        coreUrl: standalone ? new URL(process.env.GLOBAL_CONTROL_URL).origin : '',
        standalone, team, canViewDepartment, requestedDepartment: req.query.department, staffingHistoryAvailable: Boolean(staffingHistory),
        activeView: canViewDepartment && req.query.view !== 'my-work' ? 'department' : 'my-work'
      }));
  });
  if (documentQuery) router.use('/staff-development/profile/:id/documents', teamData,
    createDocumentRouter({ query: documentQuery, env: documentEnv, drive: documentDrive }));
  router.get('/staff-development/profile/:id', teamData, async (req, res, next) => {
    try {
      const person = req.team.people.find(item => item.id === req.params.id);
      if (!person) return res.status(404).type('text').send('Profile not found or not authorised.');
      let timetable, timetableError = '';
      try {
        if (!loadTimetable) throw new Error('Timetable provider not configured.');
        timetable = await loadTimetable(req, person.id);
        if (!Number.isInteger(timetable?.year) || typeof timetable.term !== 'string'
          || typeof timetable.uploadedOn !== 'string' || !Array.isArray(timetable.periods)
          || !timetable.periods.length || timetable.periods.some(period => typeof period.label !== 'string'
            || !Array.isArray(period.cells) || period.cells.length !== 5
            || period.cells.some(cell => typeof cell !== 'string'))) throw new Error('Invalid timetable response.');
      } catch (error) {
        timetable = undefined;
        if (error.code === 'profile_not_found') return res.status(404).type('text').send('Profile not found or not authorised.');
        console.error('Staff development timetable load failed:', error.code || error.message);
        timetableError = ['timetable_not_found', 'ambiguous_staff', 'ambiguous_timetable', 'invalid_timetable'].includes(error.code)
          ? error.message : 'The KAMAR staff timetable could not be loaded. Please retry.';
      }
      const standalone = Boolean(req.moduleStandalone);
      res.type('html').send(renderProfile({
        baseUrl: req.baseUrl.replace(/\/$/, '') + '/',
        coreUrl: standalone ? new URL(process.env.GLOBAL_CONTROL_URL).origin : '',
        standalone, person, timetable, timetableError, team: req.team, requestedDepartment: req.query.department,
        documentTab: req.query.document === 'observation' ? 'observation' : 'pgc',
        documentsAvailable: Boolean(documentQuery), staffingHistoryAvailable: Boolean(staffingHistory)
      }));
    } catch (error) { next(error); }
  });
  return router;
}

module.exports = { createModuleRouter, canViewStaffOverview };
