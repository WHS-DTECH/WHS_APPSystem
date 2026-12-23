const express = require('express');
const helmet = require('helmet');
const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');
const config = require('../config');
const { query: coreQuery } = require('../db');
const { query: kamarQuery } = require('../legacy/kamar-uploader/db');
const { authorisedModuleUser, createLearningAreaSync } = require('../moduleIdentity');
const { createStudentTrackerService } = require('../studentTracker');
const { createUnitLibraryCourseEvidence } = require('../unitLibraryCourseEvidence');
const { createModuleRouter } = require('../legacy/unit-library/app');
const { createSyncStore } = require('../legacy/unit-library/syncStore');
const { createUnitIndexStore } = require('../legacy/unit-library/unitIndex');
const { createAutomaticSpreadsheet } = require('../legacy/unit-library/automaticSpreadsheet');

const PREFIX = '/whs-unit-library';
const MODULE_KEY = 'whs-unit-library';
const migrations = fs.readdirSync(path.join(__dirname, '..', 'legacy', 'unit-library', 'db', 'migrations'))
  .filter(name => name.endsWith('.sql'));

function databaseOptions(env = process.env, coreUrl = config.databaseUrl) {
  const connectionString = env.UNIT_LIBRARY_DATABASE_URL;
  if (!connectionString) throw new Error('Set UNIT_LIBRARY_DATABASE_URL to the existing Unit Library database. No fallback is used.');
  let target;
  try { target = new URL(connectionString); } catch { throw new Error('Unit Library requires its existing PostgreSQL database.'); }
  if (!['postgres:', 'postgresql:'].includes(target.protocol) || !target.hostname || target.pathname === '/') {
    throw new Error('Unit Library requires its existing PostgreSQL database.');
  }
  for (const otherUrl of [coreUrl, env.INTEGRATION_KAMAR_DATABASE_URL, env.TEACHER_PLANNER_DATABASE_URL,
    env.ASSESSMENT_MANAGER_DATABASE_URL, env.LEARNING_AREA_MANAGER_DATABASE_URL, env.DTECH_DATABASE_URL,
    env.CLASS_TRAINING_DATABASE_URL, env.INTERNATIONAL_DATABASE_URL, env.INTEGRATION_LEARNING_SITES_DATABASE_URL,
    env.INTEGRATION_FOOD_ROOM_DATABASE_URL, env.INTEGRATION_SEWING_HUB_DATABASE_URL,
    env.INTEGRATION_WORKSHOP_DATABASE_URL, env.GUIDANCE_COUNSELLOR_APP_DATABASE_URL].filter(Boolean)) {
    let other;
    try { other = new URL(otherUrl); } catch { throw new Error('A database configuration could not be checked for separation.'); }
    if (target.hostname === other.hostname && (target.port || '5432') === (other.port || '5432') && target.pathname === other.pathname) {
      throw new Error('Unit Library must use its own separate database.');
    }
  }
  return { connectionString, ssl: env.UNIT_LIBRARY_DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
    max: 5, connectionTimeoutMillis: 10000 };
}

function createUnitLibraryRouter({ env = process.env, dbQuery = coreQuery, directoryQuery = kamarQuery,
  modulePool, authorizeUser = authorisedModuleUser, tracker, courseEvidence, learningAreaSync, loadMyStandards,
  schedule = true } = {}) {
  const router = express.Router();
  let pool = modulePool, ready, embedded;
  const trackerService = tracker || createStudentTrackerService({ dbQuery, directoryQuery });
  const evidence = courseEvidence || createUnitLibraryCourseEvidence({ tracker: trackerService, dbQuery, env });
  const sync = learningAreaSync || createLearningAreaSync({ dbQuery, loadMyStandards });
  let automatic;
  function bridge(handler, fallback) {
    return async (req, body) => {
      try {
        const result = await handler(req.user, body);
        return { ok: true, status: 200, json: async () => result };
      } catch (error) {
        console.error('Unit Library data request failed:', error.status ? error.message : 'Data source unavailable.');
        return { ok: false, status: error.status || 502, json: async () => ({ error: error.status ? error.message : fallback }) };
      }
    };
  }
  const profileRequest = bridge((user, body) => trackerService.learningAreas(user, body),
    'Learning Area Profiles could not be loaded. Check the department directory, KAMAR staff timetables, Student Tracker setup and Learning Sites content, then retry.');
  const courseEvidenceRequest = bridge((user, body) => evidence.read(user, body),
    'Course evidence could not be loaded from its source. Retry or check the source system.');
  const syncRequest = bridge(sync, 'Learning Sites sync is unavailable. Check the Learning Sites and Teacher Planner data sources, then retry.');

  function initialize() {
    if (!ready) ready = Promise.resolve().then(async () => {
      if (!pool) {
        pool = new Pool(databaseOptions(env));
        pool.on('error', () => console.error('Unit Library idle database connection failed.'));
      }
      const applied = await pool.query('SELECT name FROM module_migrations WHERE name = ANY($1::text[])', [migrations]);
      if (applied.rows.length !== migrations.length) throw new Error('The existing Unit Library database migrations are incomplete.');
      await pool.query('SELECT * FROM library_lesson_activities LIMIT 0');
      const origin = env.APP_BASE_URL || env.RENDER_EXTERNAL_URL;
      const store = createUnitIndexStore(pool);
      automatic = createAutomaticSpreadsheet({ pool, store,
        clientId: env.UNIT_LIBRARY_GOOGLE_CLIENT_ID, clientSecret: env.UNIT_LIBRARY_GOOGLE_CLIENT_SECRET,
        sessionSecret: env.UNIT_LIBRARY_SPREADSHEET_TOKEN_KEY, baseUrl: origin, basePath: PREFIX });
      embedded = createModuleRouter({ profileRequest, courseEvidenceRequest, syncRequest, sourceStore: createSyncStore(pool),
        unitIndexStore: store, googleClientId: env.UNIT_LIBRARY_GOOGLE_CLIENT_ID, automaticSpreadsheet: automatic });
    }).catch(error => { ready = null; throw error; });
    return ready;
  }
  if (schedule && env.UNIT_LIBRARY_DATABASE_URL && env.UNIT_LIBRARY_SPREADSHEET_TOKEN_KEY &&
      env.UNIT_LIBRARY_GOOGLE_CLIENT_ID && env.UNIT_LIBRARY_GOOGLE_CLIENT_SECRET && (env.APP_BASE_URL || env.RENDER_EXTERNAL_URL)) {
    const tick = () => initialize().then(() => automatic.run()).catch(() => console.error('Unit Library automatic sync could not start.'));
    const timer = setInterval(tick, 5 * 60 * 1000);
    timer.unref();
    setImmediate(tick);
  }
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!req.user) {
      if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'School sign-in required.' });
      return res.redirect('/auth/google?next=' + encodeURIComponent(req.originalUrl));
    }
    next();
  });
  router.use(async (req, res, next) => {
    try {
      const user = await authorizeUser(req.user.id, MODULE_KEY, dbQuery);
      if (!user) return res.status(403).json({ error: 'Unit Library must be active and assigned to your active school account.' });
      req.user = user;
      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
        const origin = env.APP_BASE_URL || env.RENDER_EXTERNAL_URL;
        if (!origin || req.get('origin') !== new URL(origin).origin) {
          return res.status(403).json({ error: 'Submit changes from the Unit Library site.' });
        }
      }
      next();
    } catch (error) { next(error); }
  });
  router.use(async (req, res, next) => {
    try { await initialize(); next(); }
    catch {
      console.error('Unit Library setup failed. Check its separate database and existing migrations.');
      res.status(503).json({ error: 'Unit Library is unavailable. Check its existing separate database and schema. No fallback or data migration is used.' });
    }
  });
  router.use(helmet({ crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
    contentSecurityPolicy: { directives: {
      imgSrc: ["'self'", 'data:', 'https://lh3.googleusercontent.com'],
      scriptSrc: ["'self'", 'https://accounts.google.com'],
      connectSrc: ["'self'", 'https://accounts.google.com', 'https://sheets.googleapis.com'],
      frameSrc: ['https://accounts.google.com']
    } } }));
  router.use((req, res, next) => embedded(req, res, next));
  return router;
}

module.exports = { createUnitLibraryRouter, databaseOptions, PREFIX };
