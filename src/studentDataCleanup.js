const crypto = require('node:crypto');
const express = require('express');
const { ensureAuthenticated, ensureRole } = require('./middleware');
const { createAssessmentCleanupClient } = require('./assessmentManagerCleanup');
const { createTeacherPlannerCleanupClient } = require('./teacherPlannerCleanup');
const { createInternationalStudentCleanupClient } = require('./internationalStudentCleanup');
const { createConfiguredRecovery, auditGuidanceRecovery } = require('./guidanceRecovery');

const PATH = '/integrations/core/student-data-cleanup';
const validKey = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
const digest = value => crypto.createHash('sha256').update(value).digest('base64url');
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const save = req => new Promise((resolve, reject) => req.session.save(error => error ? reject(error) : resolve()));

function createTrackerCleanupClient({ env = process.env, fetcher = fetch, now = Date.now } = {}) {
  return async body => {
    const key = env.STUDENT_TRACKER_CLEANUP_BRIDGE_KEY;
    if (!validKey(key) || key === env.STUDENT_TRACKER_MCP_BRIDGE_KEY) {
      throw fail('Configure a separate Student Tracker cleanup bridge key.', 503);
    }
    let url;
    try { url = new URL(env.STUDENT_TRACKER_MCP_APP_URL); }
    catch { throw fail('The Student Tracker application address is not configured.', 503); }
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
      throw fail('The Student Tracker application address must be an HTTPS origin.', 503);
    }
    const bytes = Buffer.from(JSON.stringify(body));
    const stamp = String(now()), bodyDigest = digest(bytes);
    const signed = crypto.createHmac('sha256', key)
      .update(stamp + '\nPOST\n' + PATH + '\n' + bodyDigest).digest('base64url');
    let response;
    try {
      response = await fetcher(url.origin + PATH, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000), body: bytes,
        headers: { 'Content-Type': 'application/json', 'x-whs-cleanup-time': stamp,
          'x-whs-cleanup-digest': bodyDigest, 'x-whs-cleanup-signature': signed }
      });
    } catch (error) {
      console.error('Student Tracker cleanup connection failed:', error.message);
      throw fail('Student Tracker did not respond. If deletion was requested, check service logs before retrying.', 503);
    }
    const result = await response.json();
    if (!response.ok) throw fail(typeof result.error === 'string' ? result.error : 'Student Tracker cleanup failed.', response.status);
    return result;
  };
}

function createStudentDataCleanupRouter({ callTracker = createTrackerCleanupClient(), callAssessment = createAssessmentCleanupClient(),
  callPlanner = createTeacherPlannerCleanupClient(), callInternational = createInternationalStudentCleanupClient(),
  guidanceRecovery: injectedRecovery, guidanceAudit = auditGuidanceRecovery, now = Date.now } = {}) {
  const router = express.Router();
  let guidanceRecovery = injectedRecovery;
  const guidance = () => {
    if (!guidanceRecovery) guidanceRecovery = createConfiguredRecovery();
    return guidanceRecovery;
  };
  const modules = { 'student-tracker': callTracker, 'assessment-manager': callAssessment,
    'teacher-planner-attendance': callPlanner, 'international': callInternational };
  const labels = { 'student-tracker': 'Student Tracker', 'assessment-manager': 'Assessment Manager',
    'teacher-planner-attendance': 'Teacher Planner Attendance', 'international': 'International App',
    'guidance': 'Guidance Counsellor App' };
  const getModule = value => {
    if (!Object.hasOwn(modules, value)) throw fail('Choose an available module.');
    return modules[value];
  };
  router.use(ensureAuthenticated, ensureRole('ADMIN'));
  router.use((req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    if (req.user.is_active === false) return res.status(403).render('error', { title: 'Access denied', message: 'An active administrator account is required.' });
    if (!req.session.studentCleanupCsrf) req.session.studentCleanupCsrf = crypto.randomBytes(32).toString('hex');
    if (req.method !== 'GET') {
      const supplied = Buffer.from(typeof req.body.csrf === 'string' ? req.body.csrf : '');
      const expected = Buffer.from(req.session.studentCleanupCsrf);
      if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
        return res.status(403).render('error', { title: 'Form expired', message: 'Reload the page and review a new PDF.' });
      }
    }
    next();
  });
  router.get('/', async (req, res, next) => {
    try {
      const selectedModule = req.query.module || '';
      if (selectedModule !== '' && selectedModule !== 'guidance') getModule(selectedModule);
      const reviewed = req.session.studentCleanupReview;
      if (reviewed && (!Object.hasOwn(modules, reviewed.module) || reviewed.actor !== req.user.id ||
          now() - reviewed.generated > 30 * 60 * 1000)) delete req.session.studentCleanupReview;
      let sync = null;
      if (selectedModule) {
        sync = selectedModule === 'guidance' ? await guidance().getStatus() :
          await getModule(selectedModule)({ operation: 'sync-status', actor: req.user.id });
        if (typeof sync.paused !== 'boolean') throw fail('The module returned an invalid sync status.', 502);
      }
      const guidanceReview = req.session.guidanceCleanupReview;
      if (guidanceReview && (guidanceReview.actor !== req.user.id || now() - guidanceReview.time > 30 * 60 * 1000 ||
          now() - guidanceReview.backupTime > 30 * 60 * 1000 || now() - guidanceReview.testTime > 30 * 60 * 1000 ||
          (selectedModule === 'guidance' && (!sync.paused || sync.generation !== guidanceReview.generation)))) {
        delete req.session.guidanceCleanupReview;
      }
      const notice = req.session.studentCleanupNotice;
      delete req.session.studentCleanupNotice;
      res.render('admin/student-data-cleanup', { title: 'Student Data Cleanup', selectedModule, sync, labels,
        csrf: req.session.studentCleanupCsrf, reviewed: reviewed?.module === selectedModule ? req.session.studentCleanupReview : null, notice,
        confirmationRequested: req.query.continue === '1', guidanceReview: req.session.guidanceCleanupReview });
    } catch (error) { next(error); }
  });
  router.post('/pause-sync', async (req, res, next) => {
    try {
      const callModule = getModule(req.body.module);
      const result = await callModule({ operation: 'pause-sync', actor: req.user.id });
      if (result.paused !== true) throw fail('The module could not confirm that sync is paused.', 502);
      delete req.session.studentCleanupReview;
      await save(req);
      res.redirect('/admin/student-data-cleanup?module=' + encodeURIComponent(req.body.module));
    } catch (error) { next(error); }
  });
  router.post('/resume-sync', async (req, res, next) => {
    try {
      const callModule = getModule(req.body.module);
      delete req.session.studentCleanupReview;
      await save(req);
      const result = await callModule({ operation: 'resume-sync', actor: req.user.id });
      if (result.paused !== false) throw fail('The module could not confirm that sync is resumed.', 502);
      res.redirect('/admin/student-data-cleanup?module=' + encodeURIComponent(req.body.module));
    } catch (error) { next(error); }
  });
  router.post('/review', async (req, res, next) => {
    try {
      const callModule = getModule(req.body.module);
      const year = req.body.year === 'all' ? null : Number(req.body.year);
      if (!(year === null || (/^\d{4}$/.test(req.body.year || '') && Number.isInteger(year) && year >= 2000 && year <= 2100))) {
        throw fail('Select all years or a year between 2000 and 2100.');
      }
      delete req.session.studentCleanupReview;
      await save(req);
      const result = await callModule({ operation: 'prepare', actor: req.user.id, year });
      if (typeof result.report !== 'string' || typeof result.token !== 'string' || !Array.isArray(result.counts)) {
        throw fail('The module returned an invalid review. No deletion was requested.', 502);
      }
      const report = Buffer.from(result.report, 'base64');
      if (report.length > 5 * 1024 * 1024 || report.subarray(0, 5).toString() !== '%PDF-') {
        throw fail('The module returned an invalid PDF. No deletion was requested.', 502);
      }
      req.session.studentCleanupReview = { module: req.body.module, year, actor: req.user.id, generated: now(), token: result.token, counts: result.counts };
      await save(req);
      res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${req.body.module}-cleanup-review.pdf"` });
      res.send(report);
    } catch (error) { next(error); }
  });
  router.post('/delete', async (req, res, next) => {
    try {
      const reviewed = req.session.studentCleanupReview;
      if (!reviewed || !Object.hasOwn(modules, reviewed.module) || req.body.module !== reviewed.module ||
          reviewed.actor !== req.user.id || now() - reviewed.generated > 30 * 60 * 1000 ||
          req.body.confirm !== 'DELETE STUDENT DATA' || req.body.reviewed !== 'yes') {
        throw fail('Download and review the PDF, then confirm the exact deletion wording.', 409);
      }
      delete req.session.studentCleanupReview;
      await save(req);
      const result = await getModule(reviewed.module)({ operation: 'delete', actor: req.user.id, year: reviewed.year, token: reviewed.token });
      if (!Array.isArray(result.deleted)) throw fail('Deletion result could not be verified. Check the module logs.', 502);
      req.session.studentCleanupNotice = { module: reviewed.module, year: reviewed.year, deleted: result.deleted };
      await save(req);
      res.redirect('/admin/student-data-cleanup?module=' + encodeURIComponent(reviewed.module));
    } catch (error) { next(error); }
  });
  router.post('/cancel', async (req, res, next) => {
    try {
      const guidanceCancel = req.body.module === 'guidance';
      const module = guidanceCancel ? 'guidance' : req.session.studentCleanupReview?.module || 'student-tracker';
      if (guidanceCancel) delete req.session.guidanceCleanupReview;
      else delete req.session.studentCleanupReview;
      await save(req);
      res.redirect('/admin/student-data-cleanup?module=' + encodeURIComponent(module));
    } catch (error) { next(error); }
  });
  router.post('/guidance-review', async (req, res, next) => {
    try {
      delete req.session.guidanceCleanupReview;
      const backup = req.session.guidanceCleanupBackup;
      const tested = req.session.guidanceRecoveryReview;
      if (!backup || !tested || !tested.cleanupEligible || backup.actor !== req.user.id ||
          tested.actor !== req.user.id || backup.digest !== tested.digest || backup.generation !== tested.generation ||
          now() - backup.time > 30 * 60 * 1000 || now() - tested.time > 30 * 60 * 1000) {
        await save(req);
        throw fail('Download and test a new Guidance backup in this session before cleanup.', 409);
      }
      const result = await guidance().reviewStudentCleanup(tested.generation, tested.counts?.students);
      req.session.guidanceCleanupReview = { actor: req.user.id, generation: tested.generation,
        count: result.count, time: now(), backupTime: backup.time, testTime: tested.time };
      await save(req);
      res.redirect('/admin/student-data-cleanup?module=guidance&continue=1#confirmation');
    } catch (error) { next(error); }
  });
  router.post('/guidance-delete', async (req, res, next) => {
    try {
      const reviewed = req.session.guidanceCleanupReview;
      if (!reviewed || reviewed.actor !== req.user.id || now() - reviewed.time > 30 * 60 * 1000 ||
          now() - reviewed.backupTime > 30 * 60 * 1000 || now() - reviewed.testTime > 30 * 60 * 1000 ||
          req.body.reviewed !== 'yes' || req.body.confirm !== 'DELETE STUDENT DATA') {
        throw fail('Review the tested Guidance backup and confirm the exact deletion wording.', 409);
      }
      try { await guidanceAudit({ actor: req.user.id, action: 'cleanup', phase: 'requested' }); }
      catch (error) {
        console.error('Guidance cleanup request audit could not be recorded:', error.code || error.name);
        throw fail('Cleanup could not start because its audit record failed.', 503);
      }
      delete req.session.guidanceCleanupReview;
      delete req.session.guidanceRecoveryReview;
      delete req.session.guidanceCleanupBackup;
      await save(req);
      let result;
      try { result = await guidance().deleteStudents(reviewed.generation, reviewed.count); }
      catch (error) {
        try { await guidanceAudit({ actor: req.user.id, action: 'cleanup', phase: 'failed' }); }
        catch (auditError) { console.error('Guidance cleanup failure audit could not be recorded:', auditError.code || auditError.name); }
        throw error;
      }
      if (!Number.isSafeInteger(result?.count) || result.count !== reviewed.count) {
        throw fail('Cleanup completion could not be verified. Check the result before retrying.', 503);
      }
      try {
        await guidanceAudit({ actor: req.user.id, action: 'cleanup', phase: 'completed',
          counts: { students: result.count } });
      } catch (error) {
        console.error('Guidance cleanup completion audit could not be recorded:', error.code || error.name);
        throw fail('Cleanup finished but its audit record failed. Check the result before retrying.', 503);
      }
      req.session.studentCleanupNotice = { module: 'guidance', year: null,
        deleted: [{ label: 'Student profiles, including sessions and notes', count: result.count }] };
      await save(req);
      res.redirect('/admin/student-data-cleanup?module=guidance');
    } catch (error) { next(error); }
  });
  router.use((error, req, res, next) => {
    console.error('Student data cleanup:', error.message);
    if (res.headersSent) return next(error);
    res.status(error.status || 503).render('error', { title: 'Student data cleanup', message: error.message });
  });
  return router;
}

module.exports = { createStudentDataCleanupRouter, createTrackerCleanupClient };
