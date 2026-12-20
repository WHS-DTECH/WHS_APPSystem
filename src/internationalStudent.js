const express = require('express');
const path = require('path');
const { query } = require('./db');
const { createFirebaseService, validAudienceContentRequest, validReportingPeriod } = require('./internationalParent');
const { createLiveAccountReviewService } = require('./internationalAccountReview');
const { draftFields } = require('./internationalDrafts');
const { createInternationalGoogleFormsService, googleFormsEnabled } = require('./internationalGoogleForms');

const relationships = ['Excellent', 'Good', 'Okay', 'Bad', 'Really bad'];
const happinessValues = ['Really happy', 'Happy', 'Mostly happy', 'Okay', 'Really bad'];

function createInternationalStudentRouter({ env = process.env, dbQuery = query, service, studentEligibility, googleForms, calendarService } = {}) {
  const router = express.Router();
  let testFirebase = service;
  let liveFirebase = service;
  let googleFormsService = googleForms;
  const liveEnabled = () => env.INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED === 'true' &&
    env.INTERNATIONAL_STUDENT_REPORTS_LIVE_ENABLED === 'true';
  const testEnabled = () => env.INTERNATIONAL_SCHOOL_API_ENABLED === 'true' &&
    env.INTERNATIONAL_STUDENT_REPORTS_ENABLED === 'true' &&
    env.INTERNATIONAL_FIREBASE_PROJECT_ID === 'whs-international-test';
  const submissionEnabled = () => liveEnabled()
    ? env.INTERNATIONAL_STUDENT_REPORT_WRITE_LIVE_ENABLED === 'true'
    : env.INTERNATIONAL_STUDENT_REPORT_WRITE_ENABLED === 'true';
  const contentEnabled = () => liveEnabled()
    ? env.INTERNATIONAL_STUDENT_CONTENT_LIVE_ENABLED === 'true'
    : env.INTERNATIONAL_AUDIENCE_CONTENT_ENABLED === 'true';
  const draftsEnabled = () => liveEnabled() && env.INTERNATIONAL_POSTGRES_REPORTS_ENABLED === 'true' &&
    env.INTERNATIONAL_POSTGRES_CONTENT_ENABLED === 'true';
  const getFirebase = () => {
    if (liveEnabled()) {
      if (!liveFirebase) liveFirebase = createLiveAccountReviewService(env);
      return liveFirebase;
    }
    if (!testFirebase) testFirebase = createFirebaseService(env);
    return testFirebase;
  };
  const googleEnabled = () => liveEnabled() && googleFormsEnabled(env);
  const getGoogleForms = () => {
    if (!googleFormsService) googleFormsService = createInternationalGoogleFormsService({ env });
    return googleFormsService;
  };
  const legacyWritable = async () => !googleEnabled() || (await getGoogleForms().registrations()).length === 0;
  router.use(async (req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    if (!liveEnabled() && !testEnabled()) {
      return res.status(503).json({ error: 'International student reports are not available.' });
    }
    if (!req.user?.id || req.user.is_active === false) {
      if (!req.user && req.method === 'GET' && ['/', '/content-view'].includes(req.path)) {
        return res.redirect('/auth/google?next=' + encodeURIComponent(req.originalUrl));
      }
      return res.status(401).json({ error: 'Active school sign-in required.' });
    }
    try {
      const result = await dbQuery(`SELECT u.id FROM users u
        WHERE u.id=$1 AND u.is_active=true
          AND EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.role_id
            WHERE ur.user_id=u.id AND r.name='Student')`, [req.user.id]);
      const testCandidate = liveEnabled() && env.INTERNATIONAL_TEST_STUDENT_ENABLED === 'true' &&
        req.user.id === env.INTERNATIONAL_TEST_STUDENT_CORE_ID;
      if (testCandidate) {
        if (!req.user.roles?.includes('ADMIN')) return res.status(403).json({ error: 'Your school account cannot access student reports.' });
        const admin = await dbQuery(`SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id=u.id
          JOIN roles r ON r.id=ur.role_id WHERE u.id=$1 AND u.is_active=true AND r.name='ADMIN'`, [req.user.id]);
        if (admin.rows.length !== 1 || !await getFirebase().isTestStudent(req.user.id)) {
          return res.status(403).json({ error: 'Your school account cannot access student reports.' });
        }
        res.locals.internationalTestStudent = true;
      } else if (result.rows.length !== 1) {
        return res.status(403).json({ error: 'Your school account cannot access student reports.' });
      } else if (draftsEnabled()) {
        const eligible = studentEligibility || require('./internationalStudentAccess').approvedInternationalStudent;
        if (!await eligible(req.user.id)) {
          return res.status(403).json({ error: 'Your International student identity is not linked or is inactive.' });
        }
      }
      return next();
    } catch (error) {
      console.error('[international-student] Unable to verify school account.');
      return res.status(503).json({ error: 'International student reports are temporarily unavailable.' });
    }
  });
  router.get('/', (req, res) => res.render('international-student-reports', {
    title: liveEnabled() ? 'International student reports' : 'International student reports (test)',
    activeRole: 'Student', live: liveEnabled(), contentEnabled: contentEnabled(),
    calendarEnabled: liveEnabled() && env.INTERNATIONAL_GOOGLE_CALENDAR_ENABLED === 'true',
    contentKind: ['information', 'activities', 'calendar', 'map'].includes(req.query.kind) ? req.query.kind : 'information'
  }));
  router.get('/content-view', (req, res) => {
    if (!contentEnabled()) return res.status(503).json({ error: 'International content is not available.' });
    const kinds = ['information', 'activities', 'calendar', 'map'];
    if (!kinds.includes(req.query.kind)) return res.status(400).json({ error: 'Select a valid content type.' });
    return res.render('international-student-content', { contentKind: req.query.kind,
      calendarEnabled: liveEnabled() && env.INTERNATIONAL_GOOGLE_CALENDAR_ENABLED === 'true' });
  });
  router.get('/reports.js', (req, res) =>
    res.sendFile(path.join(__dirname, '..', 'public', 'international-student-reports.js')));
  router.get('/content.js', (req, res) => {
    if (!contentEnabled()) {
      return res.status(503).json({ error: 'International content is not available.' });
    }
    return res.sendFile(path.join(__dirname, '..', 'public', 'international-audience-content.js'));
  });
  router.get('/calendar', async (req, res) => {
    const calendar = require('./internationalCalendarRoutes');
    if (!liveEnabled() || !calendar.enabled(env)) return res.status(503).json({ error: 'International Google Calendar is not available.' });
    try {
      if (!await getFirebase().audienceAccess('student', req.user.id)) {
        return res.status(403).json({ error: 'Your International student identity is not linked or is inactive.' });
      }
      return calendar.sendCalendar(req, res, calendarService);
    } catch (error) {
      console.error('[international-student] Unable to verify calendar access.');
      return res.status(503).json({ error: 'International calendar access is temporarily unavailable.' });
    }
  });
  router.get('/content/:kind', async (req, res) => {
    if (!contentEnabled()) {
      return res.status(503).json({ error: 'International content is not available.' });
    }
    if (!validAudienceContentRequest(req.params.kind, req.query.language)) {
      return res.status(400).json({ error: 'Select a valid content type and language.' });
    }
    try {
      const content = await getFirebase().studentContent(req.user.id, req.params.kind, req.query.language);
      if (!content) return res.status(403).json({ error: 'Your International student identity is not linked or is inactive.' });
      return res.json(content);
    } catch (error) {
      console.error('[international-student] Unable to load content.');
      return res.status(503).json({ error: 'International content is temporarily unavailable.' });
    }
  });
  router.get('/map', async (req, res) => {
    if (!contentEnabled()) {
      return res.status(503).json({ error: 'International map is not available.' });
    }
    try {
      if (!await getFirebase().audienceAccess('student', req.user.id)) {
        return res.status(403).json({ error: 'Your International student identity is not linked or is inactive.' });
      }
      return res.sendFile(path.join(__dirname, 'international-school-map.jpg'), { cacheControl: false });
    } catch (error) {
      console.error('[international-student] Unable to load map.');
      return res.status(503).json({ error: 'International map is temporarily unavailable.' });
    }
  });
  router.get('/reports', async (req, res) => {
    try {
      const result = await getFirebase().studentReports(req.user.id);
      if (!result) return res.status(403).json({ error: 'Your International student identity is not linked or is inactive.' });
      const testStudent = res.locals.internationalTestStudent === true;
      const history = testStudent
        ? { ...result, testStudent: true, reports: result.reports.map(report => ({ ...report, source: 'test' })) }
        : result;
      if (googleEnabled() && (await getGoogleForms().registrations()).length) {
        if (!testStudent) {
          const eligible = studentEligibility || require('./internationalStudentAccess').approvedInternationalStudent;
          if (!await eligible(req.user.id)) {
            return res.status(403).json({ error: 'Your International student identity is not linked or is inactive.' });
          }
        }
        const account = await dbQuery('SELECT email FROM users WHERE id=$1 AND is_active=true', [req.user.id]);
        if (account.rows.length !== 1 || typeof account.rows[0].email !== 'string' ||
            !/^[^\s@]+@westlandhigh\.school\.nz$/i.test(account.rows[0].email.trim())) {
          return res.status(403).json({ error: 'Your school account cannot access student reports.' });
        }
        let google;
        try {
          const email = account.rows[0].email.trim().toLowerCase();
          google = testStudent
            ? await getGoogleForms().testStudentReports(email, req.user.id)
            : await getGoogleForms().studentReports(email, req.user.id);
          if (google.activeForm) {
            const url = new URL(google.activeForm.url);
            if (url.protocol !== 'https:' || url.hostname !== 'docs.google.com' ||
                !/^\/forms\/d\/e\/[a-zA-Z0-9_-]+\/viewform$/.test(url.pathname)) {
              throw new Error('The Google form link is invalid.');
            }
            url.searchParams.set('authuser', email);
            google.activeForm = { ...google.activeForm, url: url.href };
          }
        } catch (error) {
          console.error('[international-student] Unable to load Google form reports.');
          return res.json({
            ...history, submissionEnabled: false, draftsEnabled: draftsEnabled(),
            googleForm: null, googleConnected: true,
            googleError: 'Google Form reports are temporarily unavailable. Contact International staff.'
          });
        }
        return res.json({
          ...history, reports: [...history.reports, ...google.reports],
          submissionEnabled: false, draftsEnabled: draftsEnabled(),
          googleForm: google.activeForm, googleConnected: true
        });
      }
      return res.json({ ...history, submissionEnabled: submissionEnabled(), draftsEnabled: draftsEnabled() });
    } catch (error) {
      console.error('[international-student] Unable to load reports.');
      return res.status(503).json({ error: 'International student reports are temporarily unavailable.' });
    }
  });
  router.get('/drafts', async (req, res) => {
    if (!draftsEnabled()) return res.status(503).json({ error: 'International drafts are not available.' });
    try {
      const drafts = await getFirebase().studentDrafts(req.user.id);
      if (!drafts) return res.status(403).json({ error: 'Your International student identity is not linked or is inactive.' });
      return res.json({ drafts });
    } catch (error) {
      console.error('[international-student] Unable to load drafts.');
      return res.status(503).json({ error: 'International drafts are temporarily unavailable.' });
    }
  });
  router.post('/drafts', async (req, res) => {
    if (!draftsEnabled() || !submissionEnabled()) {
      return res.status(503).json({ error: 'Saving International drafts is not available.' });
    }
    const baseUrl = env.APP_BASE_URL || env.RENDER_EXTERNAL_URL;
    let origin;
    try { origin = new URL(baseUrl).origin; }
    catch {
      console.error('[international-student] Draft origin is not configured.');
      return res.status(503).json({ error: 'Saving International drafts is temporarily unavailable.' });
    }
    if (!req.is('application/json') || req.get('origin') !== origin ||
        (req.get('Sec-Fetch-Site') && req.get('Sec-Fetch-Site') !== 'same-origin')) {
      return res.status(403).json({ error: 'Save drafts from the International app.' });
    }
    const { period, fields, revision } = req.body || {};
    if (!validReportingPeriod(period) || !draftFields(fields) || !Number.isSafeInteger(revision) || revision < 0) {
      return res.status(400).json({ error: 'The draft details are invalid.' });
    }
    try {
      if (!await legacyWritable()) {
        return res.status(409).json({ error: 'Use the connected Google form for new reports.' });
      }
      const result = await getFirebase().saveStudentDraft(req.user.id, period, fields, revision);
      if (!result) return res.status(403).json({ error: 'Your International student identity is not linked or is inactive.' });
      return res.json(result);
    } catch (error) {
      if (error.code === 'google-forms-active') {
        return res.status(409).json({ error: 'Use the connected Google form for new reports.' });
      }
      if (error.code === 'link-review-conflict') {
        return res.status(409).json({ error: 'The draft or reporting period changed. Copy your work and reload before saving.' });
      }
      console.error('[international-student] Unable to save draft.');
      return res.status(503).json({ error: 'International drafts are temporarily unavailable.' });
    }
  });
  router.post('/reports', async (req, res) => {
    if (!submissionEnabled()) {
      return res.status(503).json({ error: 'International report submission is not available.' });
    }
    const body = req.body || {};
    const textFields = ['school', 'activities', 'friends', 'concerns'];
    if (!req.is('application/json') || typeof body.month !== 'string' ||
        typeof body.year !== 'string' || !/^\d{4}$/.test(body.year) ||
        !relationships.includes(body.hostFamily) ||
        ![...relationships, "Don't have host siblings"].includes(body.hostSiblings) ||
        !happinessValues.includes(body.happiness) ||
        !textFields.every((field) => typeof body[field] === 'string' &&
          body[field].trim().length > 0 && body[field].length <= 4000)) {
      return res.status(400).json({ error: 'Complete all report fields with valid answers.' });
    }
    const report = [
      ['Relationship to host family', body.hostFamily],
      ['Relationship to host siblings', body.hostSiblings],
      ['Overall happiness status', body.happiness],
      ['School work', body.school.trim()],
      ['After school activities', body.activities.trim()],
      ['Friends', body.friends.trim()],
      ['Concerns', body.concerns.trim()]
    ].map(([label, answer]) => `**${label}:**\n${answer}`).join('\n\n');
    try {
      if (!await legacyWritable()) {
        return res.status(409).json({ error: 'Use the connected Google form for new reports.' });
      }
      const result = await getFirebase().submitStudentReport(req.user.id, { month: body.month, year: body.year }, report);
      if (!result) return res.status(403).json({ error: 'Your International student identity is not linked or is inactive.' });
      return res.json(result);
    } catch (error) {
      if (error.code === 'google-forms-active') {
        return res.status(409).json({ error: 'Use the connected Google form for new reports.' });
      }
      if (error.code === 'link-review-conflict') {
        return res.status(409).json({ error: 'The reporting period changed or closed, or a conflicting report exists. Reload or contact International staff.' });
      }
      console.error('[international-student] Unable to submit report.');
      return res.status(503).json({ error: 'International report submission is temporarily unavailable.' });
    }
  });
  return router;
}

module.exports = { createInternationalStudentRouter };
