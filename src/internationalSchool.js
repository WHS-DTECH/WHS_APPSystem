const express = require('express');
const crypto = require('crypto');
const path = require('path');
const { authorisedModuleUser } = require('./moduleIdentity');
const { query } = require('./db');
const { query: kamarQuery } = require('./legacy/kamar-uploader/db');
const { createFirebaseService, reviewDigest, validReportingPeriod, validContentChange } = require('./internationalParent');
const { schoolAccounts, schoolAccountFields, readStudentIdentityReview } = require('./internationalStudentIdentity');

const validUid = (uid) => typeof uid === 'string' && uid.length > 0 && uid.length <= 128 &&
  !/[\/\x00-\x1f\x7f]/.test(uid) && uid !== '.' && uid !== '..' && !/^__.*__$/.test(uid);

function canManageParentLinks(user) {
  return Boolean(user && (user.roles?.includes('ADMIN') || user.module_roles?.includes('lead-teacher')));
}

function requireParentLinkAdmin(req, res, next) {
  if (!canManageParentLinks(res.locals.internationalSchoolUser)) {
    return res.status(403).json({ error: 'Your school account cannot manage International parent links.' });
  }
  return next();
}

function createInternationalSchoolRouter({ env = process.env, authorise = authorisedModuleUser, service, dbQuery = query, directoryQuery = kamarQuery } = {}) {
  const router = express.Router();
  let firebase = service;
  router.use(async (req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    if (env.INTERNATIONAL_SCHOOL_API_ENABLED !== 'true' || env.INTERNATIONAL_FIREBASE_PROJECT_ID !== 'whs-international-test') {
      return res.status(503).json({ error: 'International school access is not available.' });
    }
    if (!req.user?.id || req.user.is_active === false) {
      if (!req.user && req.method === 'GET' && ['/parent-links', '/reports-view', '/student-identity', '/content-view', '/students-view', '/account-reviews'].includes(req.path)) {
        return res.redirect('/auth/google?next=' + encodeURIComponent(req.originalUrl));
      }
      return res.status(401).json({ error: 'Active school sign-in required.' });
    }
    try {
      const user = await authorise(req.user.id, 'international-app');
      if (!user || (!user.roles?.includes('ADMIN') &&
          !user.module_roles?.some((role) => ['lead-teacher', 'teacher'].includes(role)))) {
        return res.status(403).json({ error: 'Your school account cannot access International staff tools.' });
      }
      res.locals.internationalSchoolUser = user;
      return next();
    } catch (error) {
      console.error('[international-school] Unable to verify access.');
      return res.status(503).json({ error: 'International school access is temporarily unavailable.' });
    }
  });
  router.get('/reports', async (req, res) => {
    try {
      if (!firebase) firebase = createFirebaseService(env);
      return res.json({ reports: await firebase.staffReports() });
    } catch (error) {
      console.error('[international-school] Unable to load reports.');
      return res.status(503).json({ error: 'International reports are temporarily unavailable.' });
    }
  });
  router.get('/reporting-tracker', async (req, res) => {
    try {
      if (!firebase) firebase = createFirebaseService(env);
      return res.json(await firebase.reportingTracker());
    } catch (error) {
      console.error('[international-school] Unable to load reporting tracker.');
      return res.status(503).json({ error: 'International reporting tracker is temporarily unavailable.' });
    }
  });
  router.get('/reports-view', (req, res) => res.render('international-school-reports', {
    title: 'International reports (test)', activeRole: 'Teacher', live: false,
    periodManagementEnabled: env.INTERNATIONAL_REPORTING_PERIOD_MANAGEMENT_ENABLED === 'true',
    contentReviewEnabled: env.INTERNATIONAL_CONTENT_REVIEW_ENABLED === 'true',
    studentDirectoryEnabled: env.INTERNATIONAL_STUDENT_DIRECTORY_ENABLED === 'true',
    accountReviewEnabled: env.INTERNATIONAL_ACCOUNT_REVIEW_ENABLED === 'true'
  }));
  router.get('/reports-view.js', (req, res) =>
    res.sendFile(path.join(__dirname, '..', 'public', 'international-school-reports.js')));
  router.get('/students-view', (req, res) => {
    if (env.INTERNATIONAL_STUDENT_DIRECTORY_ENABLED !== 'true') {
      return res.status(503).json({ error: 'International student overview is not available.' });
    }
    return res.render('international-school-students', {
      title: 'International students (test)', activeRole: 'Teacher', live: false,
      identityReviewEnabled: env.INTERNATIONAL_STUDENT_IDENTITY_REVIEW_ENABLED === 'true',
      stagedProfilesEnabled: false
    });
  });
  router.get('/students-view.js', (req, res) => {
    if (env.INTERNATIONAL_STUDENT_DIRECTORY_ENABLED !== 'true') {
      return res.status(503).json({ error: 'International student overview is not available.' });
    }
    return res.sendFile(path.join(__dirname, '..', 'public', 'international-school-students.js'));
  });
  router.get('/students', async (req, res) => {
    if (env.INTERNATIONAL_STUDENT_DIRECTORY_ENABLED !== 'true') {
      return res.status(503).json({ error: 'International student overview is not available.' });
    }
    try {
      if (!firebase) firebase = createFirebaseService(env);
      return res.json({ students: await firebase.students() });
    } catch (error) {
      console.error('[international-school] Unable to load students.');
      return res.status(503).json({ error: 'International students are temporarily unavailable.' });
    }
  });
  registerContentReviewRoutes(router, {
    enabled: () => env.INTERNATIONAL_CONTENT_REVIEW_ENABLED === 'true',
    writeEnabled: () => env.INTERNATIONAL_CONTENT_WRITE_ENABLED === 'true',
    translationReviewEnabled: () => env.INTERNATIONAL_CONTENT_TRANSLATION_REVIEW_ENABLED === 'true',
    getFirebase: () => {
      if (!firebase) firebase = createFirebaseService(env);
      return firebase;
    },
    live: false
  });
  router.get('/reporting-period', async (req, res) => {
    if (env.INTERNATIONAL_REPORTING_PERIOD_MANAGEMENT_ENABLED !== 'true') {
      return res.status(503).json({ error: 'International reporting period management is not available.' });
    }
    try {
      if (!firebase) firebase = createFirebaseService(env);
      return res.json(await firebase.reportingPeriod());
    } catch (error) {
      console.error('[international-school] Unable to load reporting period.');
      return res.status(503).json({ error: 'International reporting period is temporarily unavailable.' });
    }
  });
  router.post('/reporting-period', async (req, res) => {
    if (env.INTERNATIONAL_REPORTING_PERIOD_MANAGEMENT_ENABLED !== 'true') {
      return res.status(503).json({ error: 'International reporting period management is not available.' });
    }
    const body = req.body || {};
    if (!req.is('application/json') || !['open', 'close'].includes(body.action) ||
        body.confirmed !== true || typeof body.revision !== 'string' || !/^[0-9a-f]{64}$/.test(body.revision) ||
        (body.action === 'open' && !validReportingPeriod(body.period))) {
      return res.status(400).json({ error: 'Review and confirm a valid reporting period change.' });
    }
    try {
      if (!firebase) firebase = createFirebaseService(env);
      await firebase.changeReportingPeriod(body.action, body.period, body.revision, req.user.id);
      return res.json({ changed: true });
    } catch (error) {
      if (error.code === 'link-review-conflict') {
        return res.status(409).json({ error: 'The reporting period changed. Reload it before trying again.' });
      }
      console.error('[international-school] Unable to change reporting period.');
      return res.status(503).json({ error: 'International reporting period is temporarily unavailable.' });
    }
  });
  router.get('/account-reviews', (req, res) => {
    if (env.INTERNATIONAL_ACCOUNT_REVIEW_ENABLED !== 'true') {
      return res.status(503).json({ error: 'International account review is not available.' });
    }
    return res.render('international-account-reviews', {
      title: 'International account review (test)', activeRole: 'Teacher', live: false
    });
  });
  router.get('/account-reviews.js', (req, res) => {
    if (env.INTERNATIONAL_ACCOUNT_REVIEW_ENABLED !== 'true') {
      return res.status(503).json({ error: 'International account review is not available.' });
    }
    return res.sendFile(path.join(__dirname, '..', 'public', 'international-account-reviews.js'));
  });
  router.get('/account-review-queue', async (req, res) => {
    if (env.INTERNATIONAL_ACCOUNT_REVIEW_ENABLED !== 'true') {
      return res.status(503).json({ error: 'International account review is not available.' });
    }
    try {
      if (!firebase) firebase = createFirebaseService(env);
      return res.json({ accounts: await firebase.accountReviewQueue() });
    } catch (error) {
      console.error('[international-school] Unable to load account reviews.');
      return res.status(503).json({ error: 'International account review is temporarily unavailable.' });
    }
  });
  router.post('/account-review-decision', async (req, res) => {
    if (env.INTERNATIONAL_ACCOUNT_REVIEW_ENABLED !== 'true') {
      return res.status(503).json({ error: 'International account review is not available.' });
    }
    const body = req.body || {};
    if (!req.is('application/json') || !validUid(body.uid) ||
        !['current-student', 'former-student', 'parent-caregiver', 'other', 'needs-review'].includes(body.decision) ||
        typeof body.revision !== 'string' || !/^[0-9a-f]{64}$/.test(body.revision) || body.confirmed !== true) {
      return res.status(400).json({ error: 'Choose and confirm a valid account review decision.' });
    }
    try {
      if (!firebase) firebase = createFirebaseService(env);
      await firebase.changeAccountReview(body.uid, body.decision, body.revision, req.user.id);
      return res.json({ changed: true });
    } catch (error) {
      if (error.code === 'link-review-conflict') {
        return res.status(409).json({ error: 'The review changed. Reload it before trying again.' });
      }
      console.error('[international-school] Unable to save account review.');
      return res.status(503).json({ error: 'International account review is temporarily unavailable.' });
    }
  });
  router.get('/student-identity', (req, res) => {
    if (env.INTERNATIONAL_STUDENT_IDENTITY_REVIEW_ENABLED !== 'true') {
      return res.status(503).json({ error: 'International student identity review is not available.' });
    }
    return res.render('international-student-identity', {
      title: 'International student identity review (test)', activeRole: 'Teacher', live: false,
      writeEnabled: false, revokeEnabled: false
    });
  });
  router.get('/student-identity.js', (req, res) => {
    if (env.INTERNATIONAL_STUDENT_IDENTITY_REVIEW_ENABLED !== 'true') {
      return res.status(503).json({ error: 'International student identity review is not available.' });
    }
    return res.sendFile(path.join(__dirname, '..', 'public', 'international-student-identity.js'));
  });
  router.post('/student-identity-review', async (req, res) => {
    if (req.session) delete req.session.internationalStudentIdentityReview;
    if (env.INTERNATIONAL_STUDENT_IDENTITY_REVIEW_ENABLED !== 'true') {
      return res.status(503).json({ error: 'International student identity review is not available.' });
    }
    const email = typeof req.body?.schoolEmail === 'string' ? req.body.schoolEmail.trim() : '';
    if (!req.is('application/json') || email.length > 254 ||
        !/^[^\s@]+@westlandhigh\.school\.nz$/i.test(email) || !validUid(req.body?.studentUid)) {
      return res.status(400).json({ error: 'Provide an exact school email and original student ID as JSON.' });
    }
    try {
      if (!firebase) firebase = createFirebaseService(env);
      const result = await readStudentIdentityReview({
        email, studentUid: req.body.studentUid, dbQuery, directoryQuery, firebase
      });
      const { schoolAccount, student, links } = result;
      if (env.INTERNATIONAL_STUDENT_IDENTITY_LINK_WRITE_ENABLED === 'true' && links.coreUserId) {
        if (!req.session) return res.status(503).json({ error: 'International student identity review is temporarily unavailable.' });
        const token = crypto.randomBytes(32).toString('hex');
        req.session.internationalStudentIdentityReview = {
          token, actorId: req.user.id, email, coreUserId: links.coreUserId, studentUid: req.body.studentUid,
          schoolAccountHash: reviewDigest(schoolAccount), studentHash: reviewDigest(student),
          schoolLinkHash: reviewDigest(links.schoolLink), studentLinkHash: reviewDigest(links.studentLink),
          expiresAt: Date.now() + 10 * 60 * 1000
        };
        result.reviewToken = token;
      }
      return res.json(result);
    } catch (error) {
      if (error.code === 'ambiguous-school-account') {
        return res.status(409).json({ error: 'The school email matches more than one account. Resolve the ambiguity before review.' });
      }
      console.error('[international-school] Unable to review student identity.');
      return res.status(503).json({ error: 'International student identity review is temporarily unavailable.' });
    }
  });
  router.post('/student-identity-change', async (req, res) => {
    if (env.INTERNATIONAL_STUDENT_IDENTITY_REVIEW_ENABLED !== 'true' ||
        env.INTERNATIONAL_STUDENT_IDENTITY_LINK_WRITE_ENABLED !== 'true') {
      return res.status(503).json({ error: 'International student identity changes are not available.' });
    }
    const pending = req.session?.internationalStudentIdentityReview;
    const token = typeof req.body?.reviewToken === 'string' ? req.body.reviewToken : '';
    const supplied = Buffer.from(token);
    const expected = Buffer.from(pending?.token || '');
    if (!req.is('application/json') || !pending || pending.actorId !== req.user.id ||
        pending.expiresAt <= Date.now() || !expected.length || supplied.length !== expected.length ||
        !crypto.timingSafeEqual(supplied, expected) || req.body.confirmed !== true ||
        !['approve', 'revoke'].includes(req.body.action) ||
        (req.body.action === 'approve' && req.body.identityVerified !== true)) {
      return res.status(403).json({ error: 'Review and explicitly confirm this student identity change again.' });
    }
    delete req.session.internationalStudentIdentityReview;
    try {
      if (!firebase) firebase = createFirebaseService(env);
      if (req.body.action === 'approve') {
        const accounts = await schoolAccounts(dbQuery, pending.email);
        const account = accounts.rows.length === 1 ? schoolAccountFields(accounts.rows[0]) : null;
        if (!account || !account.isActive || !account.hasStudentRole ||
            account.id !== pending.coreUserId || reviewDigest(account) !== pending.schoolAccountHash) {
          return res.status(409).json({ error: 'The school account changed or is not eligible. Review it again.' });
        }
      }
      const auditId = crypto.createHash('sha256').update(token).digest('hex');
      const link = await firebase.changeStudentIdentityLink(pending, req.body.action, req.user.id, auditId);
      return res.json({ link });
    } catch (error) {
      if (error.code === 'link-review-conflict') {
        return res.status(409).json({ error: 'The student record or identity link changed, or this action is not allowed. Review it again.' });
      }
      console.error('[international-school] Unable to change student identity link.');
      return res.status(503).json({ error: 'International student identity changes are temporarily unavailable.' });
    }
  });
  registerParentLinkRoutes(router, {
    reviewEnabled: () => env.INTERNATIONAL_LINK_REVIEW_ENABLED === 'true',
    writeEnabled: () => env.INTERNATIONAL_LINK_WRITE_ENABLED === 'true',
    getFirebase: () => {
      if (!firebase) firebase = createFirebaseService(env);
      return firebase;
    },
    sessionKey: 'internationalLinkReview', live: false, middleware: [requireParentLinkAdmin]
  });
  return router;
}

function registerContentReviewRoutes(router, { enabled, writeEnabled, translationReviewEnabled, getFirebase, live,
  calendarEnabled = () => false, programmeEnabled = () => false, middleware = [] }) {
  router.get('/content-view', ...middleware, (req, res) => {
    if (!enabled()) return res.status(503).json({ error: 'International content review is not available.' });
    return res.render('international-school-content', {
      title: live ? 'International content review' : 'International content review (test)', activeRole: 'Teacher',
      live, contentWriteEnabled: writeEnabled(), translationReviewEnabled: translationReviewEnabled(),
      calendarEnabled: calendarEnabled(), programmeEnabled: programmeEnabled(),
      contentKind: ['information', 'activities', 'calendar'].includes(req.query.kind) ? req.query.kind : 'information',
      autoLoad: ['information', 'activities', 'calendar'].includes(req.query.kind)
    });
  });
  router.get('/content-view.js', ...middleware, (req, res) => {
    if (!enabled()) return res.status(503).json({ error: 'International content review is not available.' });
    return res.sendFile(path.join(__dirname, '..', 'public', 'international-school-content.js'));
  });
  router.get('/content/:kind', ...middleware, async (req, res) => {
    if (!enabled()) return res.status(503).json({ error: 'International content review is not available.' });
    if (!['information', 'activities', 'calendar'].includes(req.params.kind)) {
      return res.status(400).json({ error: 'Invalid International content type.' });
    }
    try {
      const content = await getFirebase().content(req.params.kind);
      if (!translationReviewEnabled()) {
        content.entries = content.entries.map(({ translationDrafts, reviewedLanguages, ...entry }) => entry);
      }
      return res.json(content);
    } catch (error) {
      console.error('[international-school] Unable to load content.');
      return res.status(503).json({ error: 'International content is temporarily unavailable.' });
    }
  });
  router.post('/content/:kind', ...middleware, async (req, res) => {
    if (!enabled() || !writeEnabled()) {
      return res.status(503).json({ error: 'International content editing is not available.' });
    }
    if (!req.is('application/json') || !validContentChange(req.params.kind, req.body)) {
      return res.status(400).json({ error: 'Review and confirm a valid International content change.' });
    }
    if (req.body.action.startsWith('translation-') && !translationReviewEnabled()) {
      return res.status(503).json({ error: 'International translation review is not available.' });
    }
    try {
      await getFirebase().changeContent(req.params.kind, req.body, req.user.id);
      return res.json({ changed: true });
    } catch (error) {
      if (error.code === 'link-review-conflict') {
        return res.status(409).json({ error: 'The content changed. Reload it before trying again.' });
      }
      console.error('[international-school] Unable to change content.');
      return res.status(503).json({ error: 'International content is temporarily unavailable.' });
    }
  });
}

function registerParentLinkRoutes(router, { reviewEnabled, writeEnabled, getFirebase, sessionKey, live,
  studentIdsInPostgres = () => false, middleware = [] }) {
  router.get('/parent-links', ...middleware, (req, res) => {
    if (!reviewEnabled()) {
      return res.status(503).json({ error: 'International link review is not available.' });
    }
    return res.render('international-parent-links', {
      title: live ? 'International parent link review' : 'International parent link review (test)', activeRole: 'Teacher',
      live, studentIdsInPostgres: studentIdsInPostgres()
    });
  });
  router.get('/parent-links.js', ...middleware, (req, res) => {
    if (!reviewEnabled()) {
      return res.status(503).json({ error: 'International link review is not available.' });
    }
    return res.sendFile(path.join(__dirname, '..', 'public', 'international-parent-links.js'));
  });
  router.post('/parent-link-review', ...middleware, async (req, res) => {
    if (!reviewEnabled()) {
      return res.status(503).json({ error: 'International link review is not available.' });
    }
    if (req.session) delete req.session[sessionKey];
    if (!req.is('application/json') || !validUid(req.body?.parentUid) || !validUid(req.body?.studentUid)) {
      return res.status(400).json({ error: 'Provide exact parent and student IDs as JSON.' });
    }
    try {
      const review = await getFirebase().reviewParentLink(req.body.parentUid, req.body.studentUid);
      if (writeEnabled()) {
        if (!req.session) return res.status(503).json({ error: 'International link review is temporarily unavailable.' });
        const token = crypto.randomBytes(32).toString('hex');
        req.session[sessionKey] = {
          token, actorId: req.user.id, parentUid: req.body.parentUid, studentUid: req.body.studentUid,
          parentHash: reviewDigest(review.parent), parentRecordHash: reviewDigest(review.parentRecord),
          studentHash: reviewDigest(review.student),
          linkHash: reviewDigest(review.currentLink), expiresAt: Date.now() + 10 * 60 * 1000
        };
        return res.json({ ...review, reviewToken: token });
      }
      return res.json(review);
    } catch (error) {
      console.error('[international-school] Unable to load link review.');
      return res.status(503).json({ error: 'International link review is temporarily unavailable.' });
    }
  });
  router.post('/parent-link-change', ...middleware, async (req, res) => {
    if (!reviewEnabled() || !writeEnabled()) {
      return res.status(503).json({ error: 'International link changes are not available.' });
    }
    const pending = req.session?.[sessionKey];
    const token = typeof req.body?.reviewToken === 'string' ? req.body.reviewToken : '';
    const supplied = Buffer.from(token);
    const expected = Buffer.from(pending?.token || '');
    if (!req.is('application/json') || !pending || pending.actorId !== req.user.id || pending.expiresAt <= Date.now() ||
        !expected.length || supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected) ||
        req.body.confirmed !== true || !['approve', 'revoke'].includes(req.body.action) ||
        (req.body.action === 'approve' && req.body.relationshipVerified !== true)) {
      return res.status(403).json({ error: 'Review and explicitly confirm this link change again.' });
    }
    delete req.session[sessionKey];
    try {
      const auditId = crypto.createHash('sha256').update(token).digest('hex');
      const link = await getFirebase().changeParentLink(pending, req.body.action, req.user.id, auditId);
      return res.json({ currentLink: link });
    } catch (error) {
      if (error.code === 'link-review-conflict') {
        return res.status(409).json({ error: 'The link or account changed, or this action is not allowed. Review it again.' });
      }
      console.error('[international-school] Unable to change parent link.');
      return res.status(503).json({ error: 'International link change is temporarily unavailable.' });
    }
  });
}

module.exports = { createInternationalSchoolRouter, registerContentReviewRoutes, registerParentLinkRoutes,
  canManageParentLinks, requireParentLinkAdmin };
