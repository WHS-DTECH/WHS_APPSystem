const express = require('express');
const crypto = require('crypto');
const path = require('path');
const { applicationDefault, getApps, initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const { authorisedModuleUser } = require('./moduleIdentity');
const { query } = require('./db');
const { query: kamarQuery } = require('./legacy/kamar-uploader/db');
const { readAccountReviewQueue, changeAccountReview, readStudentRecord, readStudentIdentityLinks,
  changeStudentIdentityLink, reviewDigest, readStaffReports, readInternationalStudents, readStudentPreviewRecord,
  readReportingTracker, readOwnStudentReports, submitOwnStudentReport,
  readReportingPeriod, changeReportingPeriod, validReportingPeriod, reviewParentLink, changeParentLink,
  readParentReports, readInternationalContent, readAudienceContent, readSharedContent, readAudienceAccess,
  changeInternationalContent } = require('./internationalParent');
const { readStudentIdentityReview } = require('./internationalStudentIdentity');
const { registerContentReviewRoutes, registerParentLinkRoutes, requireParentLinkAdmin } = require('./internationalSchool');
const { createInternationalPool, requireCutover } = require('./internationalDatabase');
const { createInternationalReportingService } = require('./internationalReporting');
const { createInternationalDraftsService } = require('./internationalDrafts');
const { createInternationalParentLinkService } = require('./internationalParentLinks');
const { createInternationalPendingParentService } = require('./internationalPendingParents');
const { createInternationalTestStudentService } = require('./internationalTestStudents');
const { createInternationalParentViewProfiles } = require('./internationalParentViewProfiles');
const { createInternationalStudentsStore } = require('./internationalStudentsStore');
const { createInternationalContentStore } = require('./internationalContentStore');
const { createInternationalAccountReviewStore } = require('./internationalAccountReviewStore');
const { createInternationalGoogleFormsService, googleFormsEnabled } = require('./internationalGoogleForms');
const { registerCalendarStaffRoutes } = require('./internationalCalendarRoutes');

const validUid = (uid) => typeof uid === 'string' && uid.length > 0 && uid.length <= 128 &&
  !/[\/\x00-\x1f\x7f]/.test(uid) && uid !== '.' && uid !== '..' && !/^__.*__$/.test(uid);

async function parentViewCandidates(db, auth, studentUid) {
  if (!validUid(studentUid)) throw new Error('Invalid International student ID.');
  const student = await readStudentRecord(db, studentUid);
  if (!student || student.role !== 'student') return null;
  const links = await db.collection('international_parent_links').where('studentIds', 'array-contains', studentUid).get();
  const parents = [];
  for (const link of links.docs) {
    const data = link.data();
    if (data.active !== true) continue;
    if (!Array.isArray(data.studentIds) || !data.studentIds.includes(studentUid)) throw new Error('Invalid International parent link.');
    let parent;
    try { parent = await auth.getUser(link.id); }
    catch (error) {
      if (error.code === 'auth/user-not-found') continue;
      throw error;
    }
    const email = typeof parent.email === 'string' ? parent.email.trim().toLowerCase() : '';
    if (parent.uid !== link.id || !validUid(parent.uid) || parent.disabled || parent.emailVerified !== true ||
        !email || email.endsWith('@westlandhigh.school.nz')) continue;
    parents.push({ uid: parent.uid, email: parent.email });
  }
  return parents.sort((a, b) => a.email.localeCompare(b.email) || a.uid.localeCompare(b.uid));
}

function canReviewAccounts(user) {
  return Boolean(user && (user.roles?.includes('ADMIN') ||
    user.module_roles?.some((role) => ['lead-teacher', 'teacher'].includes(role))));
}

async function excludeCurrentKamarProfiles(accounts, pool, directoryQuery = kamarQuery) {
  if (!accounts.length) return accounts;
  const { rows } = await pool.query(`SELECT l.legacy_uid,s.kamar_id
    FROM international_student_legacy_ids l JOIN international_students s ON s.id=l.student_id
    WHERE l.legacy_uid=ANY($1::text[]) AND s.kamar_status='Current'`, [accounts.map(account => account.uid)]);
  if (!rows.length) return accounts;
  const ids = [...new Set(rows.map(row => row.kamar_id.trim().toLowerCase()))];
  const current = await directoryQuery(`SELECT lower(trim(id_number)) AS kamar_id
    FROM student_details_upload WHERE status='Current' AND lower(trim(id_number))=ANY($1::text[])`, [ids]);
  const counts = new Map();
  for (const row of current.rows) counts.set(row.kamar_id, (counts.get(row.kamar_id) || 0) + 1);
  const confirmed = new Set(rows.filter(row => counts.get(row.kamar_id.trim().toLowerCase()) === 1)
    .map(row => row.legacy_uid));
  return accounts.filter(account => !confirmed.has(account.uid));
}

function createLiveAccountReviewService(env) {
  if (env.INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED !== 'true' ||
      !env.GOOGLE_APPLICATION_CREDENTIALS ||
      env.GOOGLE_CLOUD_PROJECT !== 'whsinternational' ||
      !/^projects\/\d+\/locations\/global\/workloadIdentityPools\/[a-z0-9-]+\/providers\/[a-z0-9-]+$/.test(
        env.GCP_WORKLOAD_IDENTITY_PROVIDER || '') ||
      env.GCP_SERVICE_ACCOUNT_EMAIL !== 'international-account-review@whsinternational.iam.gserviceaccount.com') {
    throw new Error('International account review is not configured.');
  }
  const postgresReports = env.INTERNATIONAL_POSTGRES_REPORTS_ENABLED === 'true';
  const postgresContent = env.INTERNATIONAL_POSTGRES_CONTENT_ENABLED === 'true';
  if (postgresReports !== postgresContent ||
      (postgresReports && env.INTERNATIONAL_POSTGRES_PROFILES_ENABLED !== 'true')) {
    throw new Error('International PostgreSQL cutover flags must be enabled together.');
  }
  const name = 'international-account-review-live';
  const app = getApps().find((item) => item.name === name)
    || initializeApp({ credential: applicationDefault(), projectId: 'whsinternational' }, name);
  let reporting, drafts, rawDatabase, database, parentLinks, pendingParentLinks, testStudents, studentsStore, contentStore, accountStore, parentViewProfiles;
  const getRawDatabase = () => {
    if (!rawDatabase) rawDatabase = createInternationalPool(env);
    return rawDatabase;
  };
  const getDatabase = () => {
    if (!database) database = requireCutover(getRawDatabase());
    return database;
  };
  const getReporting = () => {
    if (!reporting) reporting = createInternationalReportingService(getDatabase(), {
      blockGoogleForms: googleFormsEnabled(env)
    });
    return reporting;
  };
  const getDrafts = () => {
    if (!postgresReports) throw new Error('International draft history requires PostgreSQL cutover.');
    if (!drafts) drafts = createInternationalDraftsService(getDatabase(), {
      blockGoogleForms: googleFormsEnabled(env)
    });
    return drafts;
  };
  const getParentLinks = () => {
    if (!parentLinks) parentLinks = createInternationalParentLinkService(getDatabase(), getAuth(app), {
      baseUrl: env.APP_BASE_URL || env.RENDER_EXTERNAL_URL
    });
    return parentLinks;
  };
  const getPendingParentLinks = () => {
    if (!pendingParentLinks) pendingParentLinks = createInternationalPendingParentService(
      getRawDatabase(), getAuth(app), { baseUrl: env.APP_BASE_URL || env.RENDER_EXTERNAL_URL });
    return pendingParentLinks;
  };
  const getTestStudents = () => {
    if (!testStudents) testStudents = createInternationalTestStudentService(getRawDatabase());
    return testStudents;
  };
  const isTestStudent = async coreUserId => env.INTERNATIONAL_TEST_STUDENT_ENABLED === 'true' &&
    typeof coreUserId === 'string' && coreUserId === env.INTERNATIONAL_TEST_STUDENT_CORE_ID &&
    await getTestStudents().isStudent(coreUserId);
  const getPeriod = () => postgresReports
    ? getReporting().reportingPeriod() : readReportingPeriod(getFirestore(app));
  const getStudents = () => {
    if (!studentsStore) studentsStore = createInternationalStudentsStore(getDatabase(), getReporting());
    return studentsStore;
  };
  const getContent = () => {
    if (!contentStore) contentStore = createInternationalContentStore(getDatabase());
    return contentStore;
  };
  const getAccountStore = () => {
    if (!accountStore) accountStore = createInternationalAccountReviewStore(getDatabase(), getAuth(app));
    return accountStore;
  };
  const getParentViewProfiles = () => {
    if (!parentViewProfiles) parentViewProfiles = createInternationalParentViewProfiles({
      pool: postgresReports ? getDatabase() : getRawDatabase(), auth: getAuth(app),
      legacyCandidates: id => parentViewCandidates(getFirestore(app), getAuth(app), id),
      legacyReports: (uid, id) => readParentReports(getFirestore(app), uid, id),
      postgresCandidates: id => getParentLinks().parentViewCandidates(id),
      postgresReports: (uid, id, email) => getReporting().parentReports(uid, id, email),
      testReports: (uid, email, id) => getTestStudents().parentReports(uid, email, id),
      cutover: postgresReports, testEnabled: env.INTERNATIONAL_TEST_STUDENT_ENABLED === 'true',
      testCoreId: env.INTERNATIONAL_TEST_STUDENT_CORE_ID, testParentUid: env.INTERNATIONAL_TEST_PARENT_UID
    });
    return parentViewProfiles;
  };
  const profileParentView = () => env.INTERNATIONAL_POSTGRES_PROFILES_ENABLED === 'true';
  return {
    verifyToken: (token) => getAuth(app).verifyIdToken(token, true),
    parentViewAccountByEmail: (email) => getAuth(app).getUserByEmail(email),
    parentViewAccount: (uid) => getAuth(app).getUser(uid),
    auditParentView: (actorId, parentUid, action, studentUid = null) => postgresReports
      ? getDatabase().query(`INSERT INTO international_reporting_audit(actor_id,action,student_id,details)
          VALUES ($1,$2,$3,$4)`, [actorId, 'parent-view:' + action, studentUid, JSON.stringify({ parentUid })])
      : getFirestore(app).collection('international_parent_view_audit').doc().create({
        actorId, parentUid, studentUid, action, createdAt: FieldValue.serverTimestamp()
      }),
    auditStudentView: (actorId, studentUid, action) => postgresReports
      ? getDatabase().query(`INSERT INTO international_reporting_audit(actor_id,action,student_id)
          VALUES ($1,$2,$3)`, [actorId, 'student-view:' + action, studentUid])
      : getFirestore(app).collection('international_student_view_audit').doc().create({
        actorId, studentUid, action, createdAt: FieldValue.serverTimestamp()
      }),
    parentViewStudents: () => profileParentView()
      ? getParentViewProfiles().students() : readInternationalStudents(getFirestore(app)),
    parentViewCandidates: (studentUid) => profileParentView()
      ? getParentViewProfiles().candidates(studentUid) : parentViewCandidates(getFirestore(app), getAuth(app), studentUid),
    profileParents: (studentUid) => getParentLinks().profileParents(studentUid),
    pendingStudent: id => getPendingParentLinks().student(id),
    pendingParents: id => getPendingParentLinks().parents(id),
    invitePendingParent: (id, email, actorId) => getPendingParentLinks().invite(id, email, actorId),
    revokePendingParent: (id, uid, actorId) => getPendingParentLinks().revoke(id, uid, actorId),
    linkMatchedPendingParent: (id, uid, actorId) => getPendingParentLinks().linkMatched(id, uid, actorId),
    inviteProfileParent: (studentUid, email, actorId) => getParentLinks().inviteParent(studentUid, email, actorId),
    revokeProfileParent: (studentUid, parentUid, actorId) => getParentLinks().revokeProfileParent(studentUid, parentUid, actorId),
    parentViewLinked: async (uid, studentUid, email) => {
      if (profileParentView()) return getParentViewProfiles().linked(uid, studentUid, email);
      const link = await getFirestore(app).collection('international_parent_links').doc(uid).get();
      const data = link.exists ? link.data() : null;
      return data?.active === true && Array.isArray(data.studentIds) && data.studentIds.includes(studentUid);
    },
    parentViewReports: (uid, studentUid, email) => profileParentView()
      ? getParentViewProfiles().reports(uid, studentUid, email)
      : readParentReports(getFirestore(app), uid, studentUid),
    reports: async (uid, requiredStudentUid, email) => {
      const reports = postgresReports ? await getReporting().parentReports(uid, requiredStudentUid, email)
        : await readParentReports(getFirestore(app), uid, requiredStudentUid);
      if (env.INTERNATIONAL_TEST_STUDENT_ENABLED !== 'true' || !uid ||
          uid !== env.INTERNATIONAL_TEST_PARENT_UID || (!postgresReports && requiredStudentUid)) return reports;
      const testReports = await getTestStudents().parentReports(uid, email, postgresReports ? requiredStudentUid : null);
      if (!reports && !testReports) return null;
      return [...(reports || []), ...(testReports || [])];
    },
    parentStudents: async (uid, requiredStudentUid, email) => {
      if (!postgresReports) throw new Error('Parent student profiles require International PostgreSQL cutover.');
      const students = await getReporting().parentStudents(uid, requiredStudentUid, email);
      if (env.INTERNATIONAL_TEST_STUDENT_ENABLED !== 'true' ||
          uid !== env.INTERNATIONAL_TEST_PARENT_UID) return students;
      const test = await getTestStudents().parentStudents(uid, email, requiredStudentUid);
      if (!students && !test) return null;
      return [...(students || []), ...(test || [])];
    },
    accountReviewQueue: async () => {
      const accounts = postgresReports
        ? await getAccountStore().accountReviewQueue() : await readAccountReviewQueue(getAuth(app), getFirestore(app));
      return env.INTERNATIONAL_POSTGRES_PROFILES_ENABLED === 'true'
        ? excludeCurrentKamarProfiles(accounts, postgresReports ? getDatabase() : getRawDatabase()) : accounts;
    },
    changeAccountReview: (uid, decision, revision, actorId) =>
      postgresReports ? getAccountStore().changeAccountReview(uid, decision, revision, actorId)
        : changeAccountReview(getFirestore(app), uid, decision, revision, actorId),
    studentRecord: (uid) => postgresReports ? getStudents().studentRecord(uid) : readStudentRecord(getFirestore(app), uid),
    studentIdentityLinks: (coreUserId, uid) => {
      if (postgresReports) throw new Error('Use International student profiles to manage school account links.');
      return readStudentIdentityLinks(getFirestore(app), coreUserId, uid);
    },
    staffReports: () => postgresReports ? getReporting().staffReports() : readStaffReports(getFirestore(app)),
    students: () => postgresReports ? getStudents().students() : readInternationalStudents(getFirestore(app)),
    studentPreview: (uid) => postgresReports ? getStudents().studentPreview(uid) : readStudentPreviewRecord(getFirestore(app), uid),
    reportingTracker: period => {
      if (postgresReports) return getReporting().reportingTracker(period,
        period && env.INTERNATIONAL_TEST_STUDENT_ENABLED === 'true' ? env.INTERNATIONAL_TEST_STUDENT_CORE_ID : null);
      if (period) throw new Error('Current-month tracking requires International PostgreSQL.');
      return readReportingTracker(getFirestore(app));
    },
    content: (kind) => postgresContent ? getContent().content(kind) : readInternationalContent(getFirestore(app), kind),
    sharedContent: (kind, language) => postgresContent
      ? getContent().sharedContent(kind, language) : readSharedContent(getFirestore(app), kind, language),
    changeContent: (kind, change, actorId) => postgresContent
      ? getContent().changeContent(kind, change, actorId) : changeInternationalContent(getFirestore(app), kind, change, actorId),
    parentContent: (uid, kind, language, email) => postgresContent
      ? getContent().audienceContent('parent', uid, kind, language, email)
      : readAudienceContent(getFirestore(app), 'parent', uid, kind, language),
    studentContent: (uid, kind, language) => postgresContent
      ? getContent().audienceContent('student', uid, kind, language)
      : readAudienceContent(getFirestore(app), 'student', uid, kind, language),
    audienceAccess: (audience, uid, email) => postgresContent
      ? getContent().audienceAccess(audience, uid, email) : readAudienceAccess(getFirestore(app), audience, uid),
    reportingPeriod: getPeriod,
    changeReportingPeriod: (action, period, revision, actorId) =>
      postgresReports ? getReporting().changeReportingPeriod(action, period, revision, actorId)
        : changeReportingPeriod(getFirestore(app), action, period, revision, actorId),
    reviewParentLink: (parentUid, studentUid) => postgresReports
      ? getParentLinks().reviewParentLink(parentUid, studentUid)
      : reviewParentLink(getAuth(app), getFirestore(app), parentUid, studentUid),
    changeParentLink: (review, action, actorId, auditId) =>
      postgresReports ? getParentLinks().changeParentLink(review, action, actorId, auditId)
        : changeParentLink(getAuth(app), getFirestore(app), review, action, actorId, auditId),
    isTestStudent,
    studentDrafts: async coreUserId => getDrafts().studentDrafts(coreUserId, await isTestStudent(coreUserId)),
    saveStudentDraft: async (coreUserId, period, fields, revision) =>
      getDrafts().saveDraft(coreUserId, period, fields, revision, await isTestStudent(coreUserId)),
    studentReports: async coreUserId => {
      if (await isTestStudent(coreUserId)) {
        return getTestStudents().studentReports(coreUserId, (await getPeriod()).period);
      }
      return postgresReports ? getReporting().studentReports(coreUserId) : readOwnStudentReports(getFirestore(app), coreUserId);
    },
    submitStudentReport: async (coreUserId, period, report) => {
      if (await isTestStudent(coreUserId)) {
        const current = (await getPeriod()).period;
        if (!current || current.month !== period.month || current.year !== period.year) {
          throw Object.assign(new Error('The reporting period changed.'), { code: 'link-review-conflict' });
        }
        return getTestStudents().submitStudentReport(coreUserId, current, report, postgresReports);
      }
      return postgresReports ? getReporting().submitStudentReport(coreUserId, period, report)
        : submitOwnStudentReport(getFirestore(app), coreUserId, period, report);
    },
    changeStudentIdentityLink: (review, action, actorId, auditId) => {
      if (postgresReports) throw new Error('Use International student profiles to manage school account links.');
      return changeStudentIdentityLink(getFirestore(app), review, action, actorId, auditId);
    }
  };
}

function createLiveAccountReviewRouter({ env = process.env, authorise = authorisedModuleUser,
  service, dbQuery = query, directoryQuery = kamarQuery, googleForms, calendarService } = {}) {
  const router = express.Router();
  let firebase = service;
  let googleFormsService = googleForms;
  const getGoogleForms = () => {
    if (!googleFormsService) googleFormsService = createInternationalGoogleFormsService({ env });
    return googleFormsService;
  };
  const guard = async (req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    if (!req.user?.id || req.user.is_active === false) {
      if (!req.user && req.method === 'GET' &&
          ['/account-reviews', '/student-identity', '/reports-view', '/students-view', '/parent-links', '/content-view'].includes(req.path.replace(/\/$/, ''))) {
        return res.redirect('/auth/google?next=' + encodeURIComponent(req.originalUrl));
      }
      return res.status(401).json({ error: 'Active school sign-in required.' });
    }
    try {
      const user = await authorise(req.user.id, 'international-app');
      if (!canReviewAccounts(user)) {
        return res.status(403).json({ error: 'Your school account cannot access International account reviews.' });
      }
      res.locals.internationalSchoolUser = user;
      return next();
    } catch (error) {
      console.error('[international-account-review] Unable to verify access.');
      return res.status(503).json({ error: 'International account review is temporarily unavailable.' });
    }
  };
  const liveOnly = (req, res, next) =>
    env.INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED === 'true' ? next() : next('route');
  const liveIdentityOnly = (req, res, next) =>
    env.INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED === 'true' &&
    env.INTERNATIONAL_POSTGRES_REPORTS_ENABLED !== 'true' &&
    env.INTERNATIONAL_STUDENT_IDENTITY_REVIEW_LIVE_ENABLED === 'true' ? next() : next('route');
  const liveStaffOnly = (req, res, next) =>
    env.INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED === 'true' &&
    env.INTERNATIONAL_STAFF_READ_LIVE_ENABLED === 'true' ? next() : next('route');
  const livePeriodOnly = (req, res, next) =>
    env.INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED === 'true' &&
    env.INTERNATIONAL_STAFF_READ_LIVE_ENABLED === 'true' &&
    env.INTERNATIONAL_REPORTING_PERIOD_MANAGEMENT_LIVE_ENABLED === 'true' ? next() : next('route');
  const liveParentLinkOnly = (req, res, next) =>
    env.INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED === 'true' &&
    env.INTERNATIONAL_PARENT_LINK_REVIEW_LIVE_ENABLED === 'true' ? next() : next('route');
  const liveContentOnly = (req, res, next) =>
    env.INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED === 'true' &&
    env.INTERNATIONAL_CONTENT_REVIEW_LIVE_ENABLED === 'true' ? next() : next('route');
  registerCalendarStaffRoutes(router, { env, middleware: [liveContentOnly, guard],
    ...(calendarService ? { service: () => calendarService } : {}) });
  registerContentReviewRoutes(router, {
    enabled: () => env.INTERNATIONAL_CONTENT_REVIEW_LIVE_ENABLED === 'true',
    writeEnabled: () => env.INTERNATIONAL_CONTENT_WRITE_LIVE_ENABLED === 'true',
    translationReviewEnabled: () => env.INTERNATIONAL_CONTENT_WRITE_LIVE_ENABLED === 'true' &&
      env.INTERNATIONAL_CONTENT_TRANSLATION_REVIEW_LIVE_ENABLED === 'true',
    calendarEnabled: () => env.INTERNATIONAL_GOOGLE_CALENDAR_ENABLED === 'true',
    programmeEnabled: () => env.INTERNATIONAL_PROGRAMME_CALENDAR_ENABLED === 'true',
    getFirebase: () => {
      if (!firebase) firebase = createLiveAccountReviewService(env);
      return firebase;
    },
    live: true, middleware: [liveContentOnly, guard]
  });
  registerParentLinkRoutes(router, {
    reviewEnabled: () => env.INTERNATIONAL_PARENT_LINK_REVIEW_LIVE_ENABLED === 'true',
    writeEnabled: () => env.INTERNATIONAL_PARENT_LINK_WRITE_LIVE_ENABLED === 'true',
    getFirebase: () => {
      if (!firebase) firebase = createLiveAccountReviewService(env);
      return firebase;
    },
    sessionKey: 'internationalLiveLinkReview', live: true,
    studentIdsInPostgres: () => env.INTERNATIONAL_POSTGRES_REPORTS_ENABLED === 'true',
    middleware: [liveParentLinkOnly, guard, requireParentLinkAdmin]
  });
  const canRevoke = () => env.INTERNATIONAL_STUDENT_IDENTITY_LINK_REVOKE_LIVE_ENABLED === 'true';
  const canApprove = () => canRevoke() && env.INTERNATIONAL_STUDENT_IDENTITY_LINK_WRITE_LIVE_ENABLED === 'true';
  router.get('/reports-view', liveStaffOnly, guard, (req, res) =>
    res.render('international-school-reports', {
      title: 'International reports', activeRole: 'Teacher', live: true,
      periodManagementEnabled: env.INTERNATIONAL_REPORTING_PERIOD_MANAGEMENT_LIVE_ENABLED === 'true',
      contentReviewEnabled: env.INTERNATIONAL_CONTENT_REVIEW_LIVE_ENABLED === 'true',
      studentDirectoryEnabled: true, accountReviewEnabled: true, googleFormsEnabled: googleFormsEnabled(env)
    }));
  router.get('/reports-view.js', liveStaffOnly, guard, (req, res) =>
    res.sendFile(path.join(__dirname, '..', 'public', 'international-school-reports.js')));
  router.get('/students-view', liveStaffOnly, guard, (req, res) =>
    res.render('international-school-students', {
      title: 'International students', activeRole: 'Teacher', live: true,
      identityReviewEnabled: env.INTERNATIONAL_STUDENT_IDENTITY_REVIEW_LIVE_ENABLED === 'true',
      stagedProfilesEnabled: env.INTERNATIONAL_POSTGRES_PROFILES_ENABLED === 'true'
    }));
  router.get('/students-view.js', liveStaffOnly, guard, (req, res) =>
    res.sendFile(path.join(__dirname, '..', 'public', 'international-school-students.js')));
  for (const [route, method, field] of [
    ['/reports', 'staffReports', 'reports'],
    ['/students', 'students', 'students'],
    ['/reporting-tracker', 'reportingTracker', null]
  ]) {
    router.get(route, liveStaffOnly, guard, async (req, res) => {
      try {
        if (!firebase) firebase = createLiveAccountReviewService(env);
        if (googleFormsEnabled(env) && route === '/reporting-tracker' &&
            (await getGoogleForms().registrations()).length > 0) {
          const period = getGoogleForms().currentPeriod();
          const tracker = await firebase.reportingTracker(period);
          const googleReports = (await getGoogleForms().staffReports()).filter(report =>
            report.month === period.month && String(report.year) === period.year);
          const matched = new Set(googleReports.map(report => report.studentId).filter(Boolean));
          const unmatched = googleReports.some(report => !report.studentId);
          return res.json({
            ...tracker, googleFormsConnected: true, googleUnmatched: unmatched,
            students: tracker.students.map(student => ({
              ...student, status: student.status === 'needs-review' ? 'needs-review'
                : matched.has(student.uid) ? 'submitted'
                  : unmatched && student.status === 'not-submitted' ? 'needs-review' : student.status
            }))
          });
        }
        const result = await firebase[method]();
        if (googleFormsEnabled(env) && route === '/reports') {
          try {
            const googleReports = await getGoogleForms().staffReports();
            return res.json({ reports: [...result, ...googleReports] });
          } catch (error) {
            console.error('[international-account-review] Unable to load Google form reports.');
            return res.json({ reports: result,
              googleError: 'Google Form reports are unavailable. Check the form settings and service access.' });
          }
        }
        if (googleFormsEnabled(env) && route === '/reporting-tracker') return res.json({ ...result, googleFormsConnected: false });
        return res.json(field ? { [field]: result } : result);
      } catch (error) {
        console.error('[international-account-review] Unable to load International staff data.');
        return res.status(503).json({ error: 'International staff data is temporarily unavailable.' });
      }
    });
  }
  const googleOnly = (req, res, next) => googleFormsEnabled(env) ? next() : next('route');
  const sameOrigin = (req, res, next) => {
    let origin;
    try { origin = new URL(env.APP_BASE_URL || env.RENDER_EXTERNAL_URL).origin; }
    catch {
      console.error('[international-account-review] Google Forms origin is not configured.');
      return res.status(503).json({ error: 'Google Forms setup is temporarily unavailable.' });
    }
    if (!req.is('application/json') || req.get('origin') !== origin ||
        (req.get('Sec-Fetch-Site') && req.get('Sec-Fetch-Site') !== 'same-origin')) {
      return res.status(403).json({ error: 'Change forms from the International app.' });
    }
    return next();
  };
  router.get('/google-forms', liveStaffOnly, googleOnly, guard, async (req, res) => {
    try {
      const entries = await getGoogleForms().registrations();
      return res.json({ forms: entries.map(({ formId, title, sheetId, period, active }) =>
        ({ formId, title, sheetId, period, active })) });
    } catch (error) {
      console.error('[international-account-review] Unable to load Google form configuration.');
      return res.status(503).json({ error: 'Google Forms setup is temporarily unavailable.' });
    }
  });
  router.post('/google-forms', liveStaffOnly, googleOnly, guard, sameOrigin, async (req, res) => {
    const body = req.body || {};
    if (body.confirmed !== true || typeof body.form !== 'string' ||
        (body.period !== null && !validReportingPeriod(body.period))) {
      return res.status(400).json({ error: 'Confirm a valid form and reporting period.' });
    }
    try {
      await getGoogleForms().register(body.form, body.period, req.user.id);
      return res.json({ connected: true });
    } catch (error) {
      const messages = new Set([
        'Enter a valid Google form and reporting period.',
        'The Google form must collect verified email addresses.',
        'The linked Google response spreadsheet is missing or has changed.',
        'The Google form questions are unavailable.',
        'Connect a new, unpublished Google form before accepting responses.',
        'Connect a new Google form with no existing responses.'
      ]);
      if (messages.has(error.message)) return res.status(400).json({ error: error.message });
      if (error.code === '23505') return res.status(409).json({ error: 'This form is already connected.' });
      console.error('[international-account-review] Unable to connect Google form.');
      return res.status(503).json({ error: 'Could not connect the Google form. Check access and try again.' });
    }
  });
  router.post('/google-forms/active', liveStaffOnly, googleOnly, guard, sameOrigin, async (req, res) => {
    const body = req.body || {};
    if (body.confirmed !== true || typeof body.formId !== 'string' || typeof body.active !== 'boolean') {
      return res.status(400).json({ error: 'Confirm a valid form selection.' });
    }
    try {
      await getGoogleForms().setActive(body.formId, body.active, req.user.id);
      return res.json({ changed: true });
    } catch (error) {
      if (error.status === 400 || error.status === 404) return res.status(error.status).json({ error: error.message });
      console.error('[international-account-review] Unable to change Google form selection.');
      return res.status(503).json({ error: 'Could not change the Google form. Please try again.' });
    }
  });
  router.get('/reporting-period', livePeriodOnly, guard, async (req, res) => {
    try {
      if (!firebase) firebase = createLiveAccountReviewService(env);
      return res.json(await firebase.reportingPeriod());
    } catch (error) {
      console.error('[international-account-review] Unable to load reporting period.');
      return res.status(503).json({ error: 'International reporting period is temporarily unavailable.' });
    }
  });
  router.post('/reporting-period', livePeriodOnly, guard, async (req, res) => {
    const body = req.body || {};
    if (!req.is('application/json') || !['open', 'close'].includes(body.action) ||
        body.confirmed !== true || typeof body.revision !== 'string' || !/^[0-9a-f]{64}$/.test(body.revision) ||
        (body.action === 'open' && !validReportingPeriod(body.period))) {
      return res.status(400).json({ error: 'Review and confirm a valid reporting period change.' });
    }
    try {
      if (!firebase) firebase = createLiveAccountReviewService(env);
      await firebase.changeReportingPeriod(body.action, body.period, body.revision, req.user.id);
      return res.json({ changed: true });
    } catch (error) {
      if (error.code === 'link-review-conflict') {
        return res.status(409).json({ error: 'The reporting period changed. Reload it before trying again.' });
      }
      console.error('[international-account-review] Unable to change reporting period.');
      return res.status(503).json({ error: 'International reporting period is temporarily unavailable.' });
    }
  });
  router.get('/student-identity', liveIdentityOnly, guard, (req, res) =>
    res.render('international-student-identity', {
      title: 'International student identity review', activeRole: 'Teacher', live: true,
      writeEnabled: canApprove(), revokeEnabled: canRevoke()
    }));
  router.get('/student-identity.js', liveIdentityOnly, guard, (req, res) =>
    res.sendFile(path.join(__dirname, '..', 'public', 'international-student-identity.js')));
  router.post('/student-identity-review', liveIdentityOnly, guard, async (req, res) => {
    if (req.session) delete req.session.internationalLiveStudentIdentityReview;
    const email = typeof req.body?.schoolEmail === 'string' ? req.body.schoolEmail.trim() : '';
    if (!req.is('application/json') || email.length > 254 ||
        !/^[^\s@]+@westlandhigh\.school\.nz$/i.test(email) || !validUid(req.body?.studentUid)) {
      return res.status(400).json({ error: 'Provide an exact school email and original student ID as JSON.' });
    }
    try {
      if (!firebase) firebase = createLiveAccountReviewService(env);
      const result = await readStudentIdentityReview({
        email, studentUid: req.body.studentUid, dbQuery, directoryQuery, firebase
      });
      const { schoolAccount, kamarStudent, student, links } = result;
      const approvalEligible = canApprove() &&
          schoolAccount?.isActive && schoolAccount.hasStudentRole && kamarStudent.status === 'matched' &&
          student?.role === 'student' && student.isActive === true &&
          !links.schoolLink?.active && !links.studentLink?.active;
      const revocationEligible = canRevoke() && links.coreUserId &&
          links.schoolLink?.active && links.studentLink?.active &&
          links.schoolLink.studentUid === req.body.studentUid && links.studentLink.coreUserId === links.coreUserId;
      if (approvalEligible || revocationEligible) {
        if (!req.session) return res.status(503).json({ error: 'International student identity review is temporarily unavailable.' });
        const token = crypto.randomBytes(32).toString('hex');
        req.session.internationalLiveStudentIdentityReview = {
          token, action: approvalEligible ? 'approve' : 'revoke', actorId: req.user.id, email,
          coreUserId: links.coreUserId, studentUid: req.body.studentUid,
          schoolAccountHash: reviewDigest(schoolAccount), kamarStudentHash: reviewDigest(kamarStudent),
          studentHash: reviewDigest(student), schoolLinkHash: reviewDigest(links.schoolLink),
          studentLinkHash: reviewDigest(links.studentLink), expiresAt: Date.now() + 10 * 60 * 1000
        };
        result.reviewToken = token;
      }
      return res.json(result);
    } catch (error) {
      if (error.code === 'ambiguous-school-account') {
        return res.status(409).json({ error: 'The school email matches more than one account. Resolve the ambiguity before review.' });
      }
      console.error('[international-account-review] Unable to review student identity.');
      return res.status(503).json({ error: 'International student identity review is temporarily unavailable.' });
    }
  });
  router.post('/student-identity-change', liveIdentityOnly, guard, async (req, res) => {
    if (!canApprove() && !canRevoke()) {
      return res.status(503).json({ error: 'International student identity changes are not available.' });
    }
    const pending = req.session?.internationalLiveStudentIdentityReview;
    const token = typeof req.body?.reviewToken === 'string' && /^[0-9a-f]{64}$/.test(req.body.reviewToken)
      ? req.body.reviewToken : '';
    const supplied = Buffer.from(token);
    const expected = Buffer.from(pending?.token || '');
    if (!req.is('application/json') || !pending || pending.actorId !== req.user.id ||
        pending.expiresAt <= Date.now() || !expected.length || supplied.length !== expected.length ||
        !crypto.timingSafeEqual(supplied, expected) || req.body.action !== pending.action ||
        !['approve', 'revoke'].includes(pending.action) || req.body.confirmed !== true ||
        (pending.action === 'approve' && (!canApprove() || req.body.identityVerified !== true)) ||
        (pending.action === 'revoke' && !canRevoke())) {
      return res.status(403).json({ error: 'Review and explicitly confirm this student identity change again.' });
    }
    delete req.session.internationalLiveStudentIdentityReview;
    try {
      if (!firebase) firebase = createLiveAccountReviewService(env);
      if (pending.action === 'approve') {
        const current = await readStudentIdentityReview({
          email: pending.email, studentUid: pending.studentUid, dbQuery, directoryQuery, firebase
        });
        if (!current.schoolAccount?.isActive || !current.schoolAccount.hasStudentRole ||
            current.schoolAccount.id !== pending.coreUserId || current.kamarStudent.status !== 'matched' ||
            reviewDigest(current.schoolAccount) !== pending.schoolAccountHash ||
            reviewDigest(current.kamarStudent) !== pending.kamarStudentHash) {
          return res.status(409).json({ error: 'The school account or KAMAR record changed. Review it again.' });
        }
      }
      const auditId = crypto.createHash('sha256').update(pending.token).digest('hex');
      const link = await firebase.changeStudentIdentityLink(pending, pending.action, req.user.id, auditId);
      return res.json({ link });
    } catch (error) {
      if (error.code === 'link-review-conflict' || error.code === 'ambiguous-school-account') {
        return res.status(409).json({ error: 'The records or identity link changed. Review them again.' });
      }
      console.error('[international-account-review] Unable to change student identity link.');
      return res.status(503).json({ error: 'International student identity change is temporarily unavailable.' });
    }
  });
  router.get('/account-reviews', liveOnly, guard, (req, res) => res.render('international-account-reviews', {
    title: 'International account review', activeRole: 'Teacher', live: true
  }));
  router.get('/account-reviews.js', liveOnly, guard, (req, res) =>
    res.sendFile(path.join(__dirname, '..', 'public', 'international-account-reviews.js')));
  router.get('/account-review-queue', liveOnly, guard, async (req, res) => {
    try {
      if (!firebase) firebase = createLiveAccountReviewService(env);
      return res.json({ accounts: await firebase.accountReviewQueue() });
    } catch (error) {
      console.error('[international-account-review] Unable to load reviews.');
      return res.status(503).json({ error: 'International account review is temporarily unavailable.' });
    }
  });
  router.post('/account-review-decision', liveOnly, guard, async (req, res) => {
    const body = req.body || {};
    if (!req.is('application/json') || !validUid(body.uid) ||
        !['current-student', 'former-student', 'parent-caregiver', 'other', 'needs-review'].includes(body.decision) ||
        typeof body.revision !== 'string' || !/^[0-9a-f]{64}$/.test(body.revision) || body.confirmed !== true) {
      return res.status(400).json({ error: 'Choose and confirm a valid account review decision.' });
    }
    try {
      if (!firebase) firebase = createLiveAccountReviewService(env);
      await firebase.changeAccountReview(body.uid, body.decision, body.revision, req.user.id);
      return res.json({ changed: true });
    } catch (error) {
      if (error.code === 'link-review-conflict') {
        return res.status(409).json({ error: 'The review changed. Reload it before trying again.' });
      }
      console.error('[international-account-review] Unable to save review.');
      return res.status(503).json({ error: 'International account review is temporarily unavailable.' });
    }
  });
  return router;
}

module.exports = { createLiveAccountReviewRouter, createLiveAccountReviewService, canReviewAccounts,
  excludeCurrentKamarProfiles, parentViewCandidates, validInternationalUid: validUid };
