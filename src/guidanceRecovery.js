const crypto = require('node:crypto');
const path = require('node:path');
const express = require('express');
const multer = require('multer');
const { Pool } = require('pg');
const config = require('./config');
const { pool: corePool, query } = require('./db');
const { ensureAuthenticated, ensureRole } = require('./middleware');
const { createGuidanceRecoveryDatabase } = require('./guidanceRecoveryDatabase');
const { MAX_ARCHIVE_BYTES } = require('./guidanceRecoveryArchive');

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const save = req => new Promise((resolve, reject) => req.session.save(error => error ? reject(error) : resolve()));
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const maxUpload = Math.ceil(MAX_ARCHIVE_BYTES * 1.4) + 4096;
const poolOptions = url => ({ connectionString: url,
  ssl: config.isProduction ? { rejectUnauthorized: false } : false,
  max: 3, connectionTimeoutMillis: 10000 });

function createProtectedPools(env = process.env) {
  const protectedKeys = ['INTERNATIONAL_DATABASE_URL', 'INTEGRATION_KAMAR_DATABASE_URL',
    'TEACHER_PLANNER_DATABASE_URL', 'ASSESSMENT_MANAGER_DATABASE_URL', 'LEARNING_AREA_MANAGER_DATABASE_URL',
    'DTECH_DATABASE_URL', 'CLASS_TRAINING_DATABASE_URL', 'INTEGRATION_FOOD_ROOM_DATABASE_URL',
    'INTEGRATION_LEARNING_SITES_DATABASE_URL', 'INTEGRATION_SEWING_HUB_DATABASE_URL',
    'INTEGRATION_WORKSHOP_DATABASE_URL'];
  return [corePool, ...protectedKeys.filter(key => env[key]).map(key => new Pool(poolOptions(env[key])))];
}

function createConfiguredRecovery(env = process.env) {
  if (env.GUIDANCE_COUNSELLOR_RECOVERY_ENABLED !== 'true') {
    throw fail('Guidance recovery has not been enabled and verified yet.', 503);
  }
  const connectionString = env.GUIDANCE_COUNSELLOR_APP_DATABASE_URL;
  const encryptionKey = env.GUIDANCE_COUNSELLOR_ENCRYPTION_KEY;
  if (!connectionString || !encryptionKey) {
    throw fail('Configure the separate Guidance database and protected encryption key.', 503);
  }
  const protectedPools = createProtectedPools(env);
  const stagingConnectionString = env.GUIDANCE_COUNSELLOR_RECOVERY_TEST_DATABASE_URL;
  return createGuidanceRecoveryDatabase({
    pool: new Pool(poolOptions(connectionString)), connectionString, encryptionKey, protectedPools,
    stagingPool: stagingConnectionString ? new Pool(poolOptions(stagingConnectionString)) : undefined,
    stagingConnectionString, sslMode: config.isProduction ? 'require' : 'disable',
    pythonBin: env.PYTHON_BIN,
    verifyScript: path.join(__dirname, '..', 'hosted-apps', 'guidance-counsellor-app', 'verify_recovery.py')
  });
}

async function auditGuidanceRecovery({ actor, action, phase, counts }) {
  await query('INSERT INTO guidance_recovery_audit(actor_id,action,phase,counts) VALUES ($1,$2,$3,$4)',
    [actor, action, phase, counts || null]);
}

function createGuidanceRecoveryRouter({ recovery: injected, audit = auditGuidanceRecovery, now = Date.now } = {}) {
  const router = express.Router();
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: maxUpload, files: 1, fields: 4 } });
  let recovery = injected;
  const service = () => {
    if (!recovery) recovery = createConfiguredRecovery();
    return recovery;
  };
  router.use(ensureAuthenticated, ensureRole('ADMIN'));
  router.use((req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' });
    if (req.user.is_active === false) return next(fail('An active Global ADMIN account is required.', 403));
    if (!req.session.guidanceRecoveryCsrf) req.session.guidanceRecoveryCsrf = crypto.randomBytes(32).toString('hex');
    next();
  });
  const checkCsrf = (req, res, next) => {
    const provided = req.body?.csrf || '';
    const expected = req.session.guidanceRecoveryCsrf;
    const a = Buffer.from(typeof provided === 'string' ? provided : '');
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return next(fail('The form expired. Reload the page before trying again.', 403));
    }
    next();
  };
  async function recorded(req, action, work) {
    const actor = req.user.id;
    await audit({ actor, action, phase: 'requested' });
    let result;
    try { result = await work(); }
    catch (error) {
      try { await audit({ actor, action, phase: 'failed' }); }
      catch (auditError) { console.error('Guidance recovery failure audit could not be recorded:', auditError.code || auditError.name); }
      throw error;
    }
    try { await audit({ actor, action, phase: 'completed', counts: result?.counts }); }
    catch (error) {
      console.error('Guidance recovery completion audit could not be recorded:', error.code || error.name);
      throw fail('The operation finished but its audit record failed. Check the result before retrying.', 503);
    }
    return result;
  }
  router.get('/', async (req, res, next) => {
    try {
      const status = await service().getStatus();
      const review = req.session.guidanceRecoveryReview;
      if (review && (review.actor !== req.user.id || now() - review.time > 30 * 60 * 1000 ||
          review.generation !== status.generation || !status.paused)) delete req.session.guidanceRecoveryReview;
      const notice = req.session.guidanceRecoveryNotice;
      delete req.session.guidanceRecoveryNotice;
      res.render('admin/guidance-recovery', { title: 'Guidance Backup and Restore', status,
        csrf: req.session.guidanceRecoveryCsrf, review: req.session.guidanceRecoveryReview, notice });
    } catch (error) { next(error); }
  });
  for (const [action, paused] of [['pause', true], ['resume', false]]) {
    router.post(`/${action}`, checkCsrf, async (req, res, next) => {
      try {
        delete req.session.guidanceRecoveryReview;
        delete req.session.guidanceCleanupBackup;
        delete req.session.guidanceCleanupReview;
        await save(req);
        await recorded(req, action, () => service().setPaused(paused));
        res.redirect('/admin/guidance-recovery');
      } catch (error) { next(error); }
    });
  }
  router.post('/download', checkCsrf, async (req, res, next) => {
    try {
      if (req.body.saved !== 'yes') throw fail('Save the recovery key separately before downloading.');
      delete req.session.guidanceCleanupBackup;
      delete req.session.guidanceRecoveryReview;
      delete req.session.guidanceCleanupReview;
      await save(req);
      const before = await service().getStatus();
      const archive = await recorded(req, 'backup', () => service().createBackup(req.body.recoveryKey));
      const after = await service().getStatus();
      if (!before.paused || !after.paused || before.generation !== after.generation) {
        throw fail('Guidance changed during backup. Download a new backup.', 409);
      }
      req.session.guidanceCleanupBackup = { actor: req.user.id, generation: after.generation,
        digest: digest(archive), time: now() };
      await save(req);
      res.set({ 'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename="guidance-database-backup.whsgba"' });
      res.send(archive);
    } catch (error) { next(error); }
  });
  router.post('/test', upload.single('backup'), checkCsrf, async (req, res, next) => {
    try {
      if (!req.file?.buffer) throw fail('Select a Guidance backup file.');
      delete req.session.guidanceRecoveryReview;
      delete req.session.guidanceCleanupReview;
      await save(req);
      const result = await recorded(req, 'test', () => service().testBackup(req.file.buffer, req.body.recoveryKey));
      const backup = req.session.guidanceCleanupBackup;
      req.session.guidanceRecoveryReview = { actor: req.user.id, time: now(), generation: result.generation,
        counts: result.counts, digest: digest(req.file.buffer),
        cleanupEligible: !!backup && backup.actor === req.user.id && backup.generation === result.generation &&
          backup.digest === digest(req.file.buffer) && now() - backup.time <= 30 * 60 * 1000 };
      await save(req);
      res.redirect('/admin/guidance-recovery#restore');
    } catch (error) { next(error); }
  });
  router.post('/restore', upload.single('backup'), checkCsrf, async (req, res, next) => {
    try {
      const reviewed = req.session.guidanceRecoveryReview;
      if (!req.file?.buffer || !reviewed || reviewed.actor !== req.user.id ||
          now() - reviewed.time > 30 * 60 * 1000 || digest(req.file.buffer) !== reviewed.digest ||
          req.body.confirm !== 'REPLACE GUIDANCE DATA' || req.body.understood !== 'yes') {
        throw fail('Test this same backup, then confirm the replacement wording.', 409);
      }
      delete req.session.guidanceRecoveryReview;
      delete req.session.guidanceCleanupReview;
      await save(req);
      await recorded(req, 'restore', () => service().restoreBackup(req.file.buffer, req.body.recoveryKey,
        reviewed.generation, reviewed.counts));
      req.session.guidanceRecoveryNotice = 'Guidance data was restored. Changes remain paused until you resume them.';
      await save(req);
      res.redirect('/admin/guidance-recovery');
    } catch (error) { next(error); }
  });
  router.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    console.error('Guidance recovery:', error.status ? error.message : (error.code || error.name));
    const message = error instanceof multer.MulterError ? 'The backup upload exceeded an allowed limit.' :
      error.status ? error.message : 'Guidance recovery could not be completed. Check the server logs.';
    res.status(error.status || (error instanceof multer.MulterError ? 400 : 503))
      .render('error', { title: 'Guidance Backup and Restore', message });
  });
  return router;
}

module.exports = { createGuidanceRecoveryRouter, createConfiguredRecovery, createProtectedPools, poolOptions, auditGuidanceRecovery };
