const crypto = require('node:crypto');
const express = require('express');
const { ensureAuthenticated, ensureRole } = require('./middleware');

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

function createStudentDataCleanupRouter({ callTracker = createTrackerCleanupClient(), now = Date.now } = {}) {
  const router = express.Router();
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
      if (selectedModule !== '' && selectedModule !== 'student-tracker') throw fail('Choose an available module.');
      const reviewed = req.session.studentCleanupReview;
      if (reviewed && (reviewed.module !== 'student-tracker' || reviewed.actor !== req.user.id ||
          now() - reviewed.generated > 30 * 60 * 1000)) delete req.session.studentCleanupReview;
      let sync = null;
      if (selectedModule === 'student-tracker') {
        sync = await callTracker({ operation: 'sync-status', actor: req.user.id });
        if (typeof sync.paused !== 'boolean') throw fail('Student Tracker returned an invalid sync status.', 502);
      }
      const notice = req.session.studentCleanupNotice;
      delete req.session.studentCleanupNotice;
      res.render('admin/student-data-cleanup', { title: 'Student Data Cleanup', selectedModule, sync,
        csrf: req.session.studentCleanupCsrf, reviewed: selectedModule ? req.session.studentCleanupReview : null, notice,
        confirmationRequested: req.query.continue === '1' });
    } catch (error) { next(error); }
  });
  router.post('/pause-sync', async (req, res, next) => {
    try {
      if (req.body.module !== 'student-tracker') throw fail('Choose an available module.');
      const result = await callTracker({ operation: 'pause-sync', actor: req.user.id });
      if (result.paused !== true) throw fail('Student Tracker could not confirm that PDF sync is paused.', 502);
      delete req.session.studentCleanupReview;
      await save(req);
      res.redirect('/admin/student-data-cleanup?module=student-tracker');
    } catch (error) { next(error); }
  });
  router.post('/resume-sync', async (req, res, next) => {
    try {
      if (req.body.module !== 'student-tracker') throw fail('Choose an available module.');
      delete req.session.studentCleanupReview;
      await save(req);
      const result = await callTracker({ operation: 'resume-sync', actor: req.user.id });
      if (result.paused !== false) throw fail('Student Tracker could not confirm that PDF sync is resumed.', 502);
      res.redirect('/admin/student-data-cleanup?module=student-tracker');
    } catch (error) { next(error); }
  });
  router.post('/review', async (req, res, next) => {
    try {
      if (req.body.module !== 'student-tracker') throw fail('Choose an available module.');
      const year = req.body.year === 'all' ? null : Number(req.body.year);
      if (!(year === null || (/^\d{4}$/.test(req.body.year || '') && Number.isInteger(year) && year >= 2000 && year <= 2100))) {
        throw fail('Select all years or a year between 2000 and 2100.');
      }
      delete req.session.studentCleanupReview;
      await save(req);
      const result = await callTracker({ operation: 'prepare', actor: req.user.id, year });
      if (typeof result.report !== 'string' || typeof result.token !== 'string' || !Array.isArray(result.counts)) {
        throw fail('Student Tracker returned an invalid review. No deletion was requested.', 502);
      }
      const report = Buffer.from(result.report, 'base64');
      if (report.length > 5 * 1024 * 1024 || report.subarray(0, 5).toString() !== '%PDF-') {
        throw fail('Student Tracker returned an invalid PDF. No deletion was requested.', 502);
      }
      req.session.studentCleanupReview = { module: 'student-tracker', year, actor: req.user.id, generated: now(), token: result.token, counts: result.counts };
      await save(req);
      res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="student-tracker-cleanup-review.pdf"' });
      res.send(report);
    } catch (error) { next(error); }
  });
  router.post('/delete', async (req, res, next) => {
    try {
      const reviewed = req.session.studentCleanupReview;
      if (!reviewed || reviewed.module !== 'student-tracker' || req.body.module !== reviewed.module ||
          reviewed.actor !== req.user.id || now() - reviewed.generated > 30 * 60 * 1000 ||
          req.body.confirm !== 'DELETE STUDENT DATA' || req.body.reviewed !== 'yes') {
        throw fail('Download and review the PDF, then confirm the exact deletion wording.', 409);
      }
      delete req.session.studentCleanupReview;
      await save(req);
      const result = await callTracker({ operation: 'delete', actor: req.user.id, year: reviewed.year, token: reviewed.token });
      if (!Array.isArray(result.deleted)) throw fail('Deletion result could not be verified. Check Student Tracker logs.', 502);
      req.session.studentCleanupNotice = { year: reviewed.year, deleted: result.deleted };
      await save(req);
      res.redirect('/admin/student-data-cleanup?module=student-tracker');
    } catch (error) { next(error); }
  });
  router.post('/cancel', async (req, res, next) => {
    try {
      delete req.session.studentCleanupReview;
      await save(req);
      res.redirect('/admin/student-data-cleanup?module=student-tracker');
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
