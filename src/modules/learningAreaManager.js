const express = require('express');
const helmet = require('helmet');
const { Pool } = require('pg');
const config = require('../config');
const { query: coreQuery } = require('../db');
const { query: kamarQuery, pool: kamarPool } = require('../legacy/kamar-uploader/db');
const { createStaffingHistory } = require('../legacy/kamar-uploader/staffingHistory');
const { authorisedModuleUser } = require('../moduleIdentity');
const { loadLearningAreaTeam } = require('../learningAreaTeam');
const { verifiedLeadershipDepartments } = require('../assessmentModerationAccess');
const { loadLearningAreaTimetable } = require('../learningAreaTimetable');
const { loadPublicationContributors, loadPublicationHola } = require('../learningAreaPublicationContributors');
const { createModuleRouter, canViewStaffOverview } = require('../legacy/learning-area-manager/app');
const { pickerPolicy } = require('../legacy/assessment-manager/googleDrive');

const PREFIX = '/whs-learning-area-manager';
const MODULE_KEY = 'whs-learning-area-manager';

function databaseOptions(env = process.env, coreUrl = config.databaseUrl) {
  const connectionString = env.LEARNING_AREA_MANAGER_DATABASE_URL;
  if (!connectionString) throw new Error('Set LEARNING_AREA_MANAGER_DATABASE_URL to the existing LA Manager database. No fallback is used.');
  let target;
  try { target = new URL(connectionString); } catch { throw new Error('LA Manager requires its existing PostgreSQL database.'); }
  if (!['postgres:', 'postgresql:'].includes(target.protocol) || !target.hostname || target.pathname === '/') {
    throw new Error('LA Manager requires its existing PostgreSQL database.');
  }
  for (const otherUrl of [coreUrl, env.INTEGRATION_KAMAR_DATABASE_URL, env.TEACHER_PLANNER_DATABASE_URL,
    env.ASSESSMENT_MANAGER_DATABASE_URL, env.DTECH_DATABASE_URL, env.CLASS_TRAINING_DATABASE_URL].filter(Boolean)) {
    let other;
    try { other = new URL(otherUrl); } catch { throw new Error('A database configuration could not be checked for separation.'); }
    if (target.hostname === other.hostname && (target.port || '5432') === (other.port || '5432') && target.pathname === other.pathname) {
      throw new Error('LA Manager must use its own separate database.');
    }
  }
  return { connectionString, ssl: env.LEARNING_AREA_MANAGER_DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
    max: 5, connectionTimeoutMillis: 10000 };
}

function createLearningAreaManagerRouter({ env = process.env, dbQuery = coreQuery, directoryQuery = kamarQuery,
  moduleQuery, authorizeUser = authorisedModuleUser, loadTeam = loadLearningAreaTeam,
  loadTimetable = loadLearningAreaTimetable, staffingHistory = createStaffingHistory({ pool: kamarPool }),
  publicationAssignments = year => loadPublicationContributors(year, directoryQuery),
  publicationHola = () => loadPublicationHola(directoryQuery, dbQuery) } = {}) {
  const router = express.Router();
  let database, ready;
  const query = moduleQuery || ((...args) => {
    if (!database) {
      database = new Pool(databaseOptions(env));
      database.on('error', () => console.error('LA Manager idle database connection failed.'));
    }
    return database.query(...args);
  });
  async function initialize() {
    if (!ready) ready = Promise.resolve().then(async () => {
      if (!moduleQuery) databaseOptions(env);
      const applied = await query('SELECT name FROM module_migrations WHERE name=$1', ['001_initial.sql']);
      if (applied.rows.length !== 1) throw new Error('LA Manager database baseline migration is missing.');
    }).catch(error => { ready = null; throw error; });
    return ready;
  }
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!req.user) return res.redirect('/auth/google?next=' + encodeURIComponent(req.originalUrl));
    next();
  });
  router.use(async (req, res, next) => {
    try {
      const user = await authorizeUser(req.user.id, MODULE_KEY, dbQuery);
      if (!user) return res.status(403).json({ error: 'Learning Area Manager must be active and assigned to your active school account.' });
      req.user = user;
      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
        const baseUrl = env.APP_BASE_URL || env.RENDER_EXTERNAL_URL;
        if (!baseUrl || req.get('origin') !== new URL(baseUrl).origin) {
          return res.status(403).json({ error: 'Submit changes from the Learning Area Manager site.' });
        }
      }
      next();
    } catch (error) { next(error); }
  });
  router.use(async (req, res, next) => {
    try { await initialize(); next(); }
    catch {
      console.error('Learning Area Manager setup failed. Check its separate database and baseline migration.');
      res.status(503).json({ error: 'Learning Area Manager is unavailable. Check its existing separate database and schema. No fallback or data migration is used.' });
    }
  });
  router.use(helmet(pickerPolicy(['https://lh3.googleusercontent.com'])));
  router.use(createModuleRouter({
    loadTeam: req => loadTeam(req.user, directoryQuery, dbQuery),
    loadLeadershipDepartments: req => verifiedLeadershipDepartments(req.user, directoryQuery, dbQuery),
    loadTimetable: (req, staffId) => loadTimetable(req.user, staffId, directoryQuery, dbQuery),
    documentQuery: query, documentEnv: env, trelloEnv: env, montyEnv: env, staffingHistory, publicationAssignments, publicationHola,
    publicationScheduledIdentity: async ownerId => {
      await initialize();
      const user = await authorizeUser(ownerId, MODULE_KEY, dbQuery);
      if (!user || !user.roles?.some(role => ['ADMIN', 'Teacher'].includes(role))) return null;
      const team = await loadTeam(user, directoryQuery, dbQuery);
      const departments = team.access.all
        ? await verifiedLeadershipDepartments(user, directoryQuery, dbQuery) : team.access.departments;
      return { user, team, canViewStaffOverview: canViewStaffOverview(departments) };
    }
  }));
  return router;
}

module.exports = { createLearningAreaManagerRouter, databaseOptions, PREFIX };
