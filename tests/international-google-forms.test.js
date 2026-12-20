const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ejs = require('ejs');
const { google } = require('googleapis');
const { createInternationalGoogleFormsReader, createInternationalGoogleFormsService, parseFormId } = require('../src/internationalGoogleForms');
const { createInternationalStudentRouter } = require('../src/internationalStudent');
const { createLiveAccountReviewRouter } = require('../src/internationalAccountReview');
const { createInternationalReportingService } = require('../src/internationalReporting');
const { createInternationalDraftsService } = require('../src/internationalDrafts');

const id = 'test-google-form-id-123456789';

function fixture() {
  const form = {
    formId: id,
    info: { title: 'Monthly report' },
    settings: { emailCollectionType: 'VERIFIED' },
    linkedSheetId: 'sheet-1',
    publishSettings: { publishState: { isPublished: false, isAcceptingResponses: false } },
    items: [{ title: 'How are you?', questionItem: { question: { questionId: 'q1' } } }]
  };
  let pages = [{ responses: [] }];
  const reader = createInternationalGoogleFormsReader({
    forms: {
      get: async () => ({ data: form }),
      responses: {
        list: async ({ pageToken }) => ({ data: pages[pageToken ? Number(pageToken) : 0] })
      }
    }
  });
  return { form, reader, setPages: value => { pages = value; } };
}

test('separate Forms identity is opt-in and rejects invalid workload credentials without fallback', async t => {
  const { form, reader } = fixture();
  const registration = await reader.prepare(id);
  const provider = 'projects/123/locations/global/workloadIdentityPools/test/providers/render';
  const existing = 'international-account-review@whsinternational.iam.gserviceaccount.com';
  const separate = 'intl-forms-reader-test@whsinternational.iam.gserviceaccount.com';
  const base = 'https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/';
  const credentialsPath = path.resolve('test-render-credentials.json');
  const sourceFile = path.resolve('test-render-token');
  const config = {
    type: 'external_account',
    audience: `//iam.googleapis.com/${provider}`,
    subject_token_type: 'urn:ietf:params:oauth:token-type:jwt',
    token_url: 'https://sts.googleapis.com/v1/token',
    credential_source: { file: sourceFile, format: { type: 'text' } },
    service_account_impersonation_url: `${base}${existing}:generateAccessToken`
  };
  const env = {
    GOOGLE_APPLICATION_CREDENTIALS: credentialsPath,
    GOOGLE_CLOUD_PROJECT: 'whsinternational',
    GCP_SERVICE_ACCOUNT_EMAIL: existing,
    GCP_WORKLOAD_IDENTITY_PROVIDER: provider
  };
  const pool = { query: async () => ({ rows: [{
    form_id: id, title: form.info.title, sheet_id: form.linkedSheetId,
    question_fingerprint: registration.questionFingerprint, period_month: null,
    period_year: null, active: true, registered_at: null
  }] }) };
  let contents = JSON.stringify(config);
  let reads = 0;
  let clientCalls = 0;
  let auth;
  const readFileSync = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (file !== credentialsPath) return readFileSync(file, ...args);
    reads++;
    if (contents === null) throw new Error('Credential file unavailable');
    return contents;
  });
  t.mock.method(google, 'forms', options => {
    clientCalls++;
    auth = options.auth;
    return { forms: { get: async () => ({ data: form }), responses: { list: async () => ({ data: {} }) } } };
  });

  assert.deepEqual(await createInternationalGoogleFormsService({ env, pool }).staffReports(), []);
  assert.equal(reads, 0);
  assert.equal(auth.jsonContent, null);

  env.INTERNATIONAL_GOOGLE_FORMS_SEPARATE_IDENTITY_ENABLED = 'true';
  env.INTERNATIONAL_GOOGLE_FORMS_SERVICE_ACCOUNT_EMAIL = separate;
  assert.deepEqual(await createInternationalGoogleFormsService({ env, pool }).staffReports(), []);
  assert.deepEqual(auth.scopes, [
    'https://www.googleapis.com/auth/forms.body.readonly',
    'https://www.googleapis.com/auth/forms.responses.readonly'
  ]);
  assert.deepEqual(auth.jsonContent, {
    ...config, service_account_impersonation_url: `${base}${separate}:generateAccessToken`
  });
  assert.equal(config.service_account_impersonation_url, `${base}${existing}:generateAccessToken`);

  const before = clientCalls;
  for (const invalid of [
    { ...config, audience: '//iam.googleapis.com/other' },
    { ...config, token_url: 'https://example.test/token' },
    { ...config, subject_token_type: 'other' },
    { ...config, service_account_impersonation_url: `${base}${separate}:generateAccessToken` },
    { ...config, credential_source: { url: 'https://example.test', format: { type: 'text' } } }
  ]) {
    contents = JSON.stringify(invalid);
    await assert.rejects(createInternationalGoogleFormsService({ env, pool }).staffReports(), /credential configuration is invalid/);
  }
  contents = null;
  await assert.rejects(createInternationalGoogleFormsService({ env, pool }).staffReports(), /Credential file unavailable/);
  env.INTERNATIONAL_GOOGLE_FORMS_SERVICE_ACCOUNT_EMAIL = existing;
  await assert.rejects(createInternationalGoogleFormsService({ env, pool }).staffReports(), /identity is not configured/);
  assert.equal(clientCalls, before);
});

test('only an empty, unpublished form collecting verified email can be connected', async () => {
  const { form, reader, setPages } = fixture();
  const registration = await reader.prepare(id);
  assert.equal(registration.sheetId, 'sheet-1');
  form.settings.emailCollectionType = 'RESPONDER_INPUT';
  await assert.rejects(reader.prepare(id), /verified email/);
  form.settings.emailCollectionType = 'VERIFIED';
  form.publishSettings.publishState.isPublished = true;
  await assert.rejects(reader.prepare(id), /unpublished/);
  form.publishSettings.publishState.isPublished = false;
  setPages([{ responses: [{ responseId: 'existing' }] }]);
  await assert.rejects(reader.prepare(id), /no existing responses/);
});

test('only the matching school account receives its responses, across pages', async () => {
  const { reader, setPages } = fixture();
  const registration = await reader.prepare(id);
  setPages([
    { responses: [{ respondentEmail: 'other@westlandhigh.school.nz', createTime: '2026-03-01T10:00:00Z',
      answers: { q1: { textAnswers: { answers: [{ value: 'Private' }] } } } }], nextPageToken: '1' },
    { responses: [{ respondentEmail: 'PUPIL@westlandhigh.school.nz', createTime: '2026-03-31T12:00:00Z',
      answers: { q1: { textAnswers: { answers: [{ value: 'Good' }] } } } }] }
  ]);
  const reports = await reader.studentResponses(registration, 'pupil@westlandhigh.school.nz');
  assert.equal(reports.length, 1);
  assert.match(reports[0].report, /Good/);
  assert.doesNotMatch(reports[0].report, /Private/);
  assert.equal(reports[0].month, 'April');
  await assert.rejects(reader.studentResponses(registration, 'pupil@example.com'), /school email/);
});

test('a changed question, linked sheet, or email setting blocks response access', async () => {
  const { form, reader } = fixture();
  const registration = await reader.prepare(id);
  form.items[0].title = 'A different question';
  await assert.rejects(reader.studentResponses(registration, 'pupil@westlandhigh.school.nz'), /questions have changed/);
  form.items[0].title = 'How are you?';
  form.linkedSheetId = 'sheet-2';
  await assert.rejects(reader.studentResponses(registration, 'pupil@westlandhigh.school.nz'), /spreadsheet/);
  form.linkedSheetId = 'sheet-1';
  form.settings.emailCollectionType = 'RESPONDER_INPUT';
  await assert.rejects(reader.studentResponses(registration, 'pupil@westlandhigh.school.nz'), /verified email/);
});

test('a fixed reporting period is applied and unknown questions are not mislabeled', async () => {
  const { reader, setPages } = fixture();
  const registration = await reader.prepare(id);
  const response = { respondentEmail: 'pupil@westlandhigh.school.nz', createTime: '2026-03-31T12:00:00Z',
    answers: { q1: { textAnswers: { answers: [{ value: 'Good' }] } } } };
  setPages([{ responses: [response] }]);
  const reports = await reader.studentResponses(registration, response.respondentEmail, { month: 'February', year: '2026' });
  assert.equal(reports[0].month, 'February');
  response.answers = { unknown: { textAnswers: { answers: [{ value: 'Good' }] } } };
  await assert.rejects(reader.studentResponses(registration, response.respondentEmail), /unknown question/);
});

test('responses with missing identity and repeated pagination fail closed', async () => {
  const { reader, setPages } = fixture();
  const registration = await reader.prepare(id);
  setPages([{ responses: [{ createTime: '2026-03-01T10:00:00Z' }] }]);
  await assert.rejects(reader.studentResponses(registration, 'pupil@westlandhigh.school.nz'), /missing its respondent email/);
  setPages([{ nextPageToken: '1' }, { nextPageToken: '1' }]);
  await assert.rejects(reader.studentResponses(registration, 'pupil@westlandhigh.school.nz'), /repeated page token/);
});

test('active form links are restricted to Google and responses cannot predate registration', async () => {
  const { form, reader, setPages } = fixture();
  const registration = { ...await reader.prepare(id), registeredAt: '2026-03-01T10:00:00Z' };
  assert.equal(await reader.activeForm(registration), null);
  form.publishSettings.publishState = { isPublished: true, isAcceptingResponses: true };
  form.responderUri = 'https://docs.google.com/forms/d/e/form_123/viewform';
  assert.equal((await reader.activeForm(registration)).url, form.responderUri);
  form.responderUri = 'https://example.test/forms/d/e/form_123/viewform';
  await assert.rejects(reader.activeForm(registration), /responder link/);
  setPages([{ responses: [{ respondentEmail: 'pupil@westlandhigh.school.nz',
    createTime: '2026-03-01T09:59:59Z', answers: {} }] }]);
  await assert.rejects(reader.studentResponses(registration, 'pupil@westlandhigh.school.nz'), /before it was connected/);
});

test('staff can review Google responses without returning another student to a student reader', async () => {
  const { reader, setPages } = fixture();
  const registration = { ...await reader.prepare(id), period: { month: 'March', year: '2026' } };
  setPages([{ responses: [
    { respondentEmail: 'pupil@westlandhigh.school.nz', createTime: '2026-03-01T10:00:00Z',
      answers: { q1: { textAnswers: { answers: [{ value: 'First' }] } } } },
    { respondentEmail: 'other@westlandhigh.school.nz', createTime: '2026-03-02T10:00:00Z',
      answers: { q1: { textAnswers: { answers: [{ value: 'Second' }] } } } }
  ] }]);
  const staff = await reader.staffResponses(registration);
  assert.deepEqual(staff.map(report => report.studentName), ['pupil@westlandhigh.school.nz', 'other@westlandhigh.school.nz']);
  assert.equal(staff[0].submitted, true);
  assert.equal((await reader.studentResponses(registration, 'pupil@westlandhigh.school.nz', registration.period)).length, 1);
});

test('staff archive matches Google responses to unique student profile emails', async () => {
  const responses = [
    { studentName: 'pupil@westlandhigh.school.nz', studentId: null, source: 'google', submitted: true },
    { studentName: 'duplicate@westlandhigh.school.nz', studentId: null, source: 'google', submitted: true },
    { studentName: 'unknown@westlandhigh.school.nz', studentId: null, source: 'google', submitted: true }
  ];
  let failProfiles = false;
  const service = createInternationalGoogleFormsService({
    pool: { query: async (sql, params) => {
      if (sql.includes('FROM international_students')) {
        assert.deepEqual(params, [[
          'pupil@westlandhigh.school.nz', 'duplicate@westlandhigh.school.nz', 'unknown@westlandhigh.school.nz'
        ]]);
        if (failProfiles) throw new Error('Profiles unavailable');
        return { rows: [
          { id: 'student-1', first_name: 'Pupil', last_name: 'One', school_email: ' PUPIL@westlandhigh.school.nz ' },
          { id: 'student-2', first_name: 'Same', last_name: 'Email', school_email: 'duplicate@westlandhigh.school.nz' },
          { id: 'student-3', first_name: 'Other', last_name: 'Student', school_email: 'duplicate@westlandhigh.school.nz' }
        ] };
      }
      return { rows: [{ form_id: id, title: 'Monthly', sheet_id: 'sheet', question_fingerprint: 'hash',
        period_month: null, period_year: null, active: true, registered_at: new Date('2026-01-01') }] };
    } },
    reader: { staffResponses: async () => responses }
  });
  const reports = await service.staffReports();
  assert.equal(reports[0].studentId, 'student-1');
  assert.equal(reports[0].studentName, 'Pupil One');
  assert.deepEqual(reports.slice(1), responses.slice(1));
  assert.equal(responses[0].studentId, null);
  failProfiles = true;
  await assert.rejects(service.staffReports(), /Profiles unavailable/);
});

test('current reporting month uses the New Zealand calendar', () => {
  const service = createInternationalGoogleFormsService({ now: () => new Date('2026-03-31T11:30:00Z') });
  assert.deepEqual(service.currentPeriod(), { month: 'April', year: '2026' });
});

test('current-month tracker uses submitted legacy reports even when the previous period is closed', async () => {
  let includeTest = false;
  const client = {
    query: async (sql, params) => {
      if (['BEGIN', 'COMMIT'].includes(sql)) return {};
      assert.match(sql, /FROM international_students/);
      assert.deepEqual(params, includeTest ? ['April', '2026', 'test-core'] : ['April', '2026']);
      if (includeTest) assert.match(sql, /international_test_students t WHERE t\.student_id=s\.id AND t\.enabled=true/);
      const rows = [
        { id: 'a', first_name: 'Alpha', last_name: 'Student', submitted_count: 1 },
        { id: 'b', first_name: 'Beta', last_name: 'Student', submitted_count: 0 }
      ];
      if (includeTest) rows.push({ id: 't', first_name: 'Test', last_name: 'Student',
        kamar_status: 'Test', submitted_count: 0 });
      return { rows };
    },
    release() {}
  };
  const service = createInternationalReportingService({ connect: async () => client });
  const tracker = await service.reportingTracker({ month: 'April', year: '2026' });
  assert.deepEqual(tracker.students.map(student => student.status), ['submitted', 'not-submitted']);
  includeTest = true;
  const withTest = await service.reportingTracker({ month: 'April', year: '2026' }, 'test-core');
  assert.equal(withTest.students[2].test, true);
});

test('tracker includes arrival and leaving months and preserves behaviour for incomplete dates', async () => {
  const client = {
    async query(sql) {
      if (['BEGIN', 'COMMIT'].includes(sql)) return {};
      return { rows: [
        { id: 'arrival', arrival_date: '2026-04-30', leaving_date: '2026-08-01', submitted_count: 0 },
        { id: 'leaving', arrival_date: '2026-01-31', leaving_date: '2026-04-01', submitted_count: 1 },
        { id: 'future', arrival_date: '2026-05-01', leaving_date: '2026-10-01', submitted_count: 0 },
        { id: 'left', arrival_date: '2025-12-01', leaving_date: '2026-03-31', submitted_count: 1 },
        { id: 'missing', arrival_date: null, leaving_date: '2026-03-01', submitted_count: 0 },
        { id: 'test', kamar_status: 'Test', arrival_date: null, leaving_date: null, submitted_count: 0 }
      ] };
    },
    release() {}
  };
  const service = createInternationalReportingService({ connect: async () => client });
  const tracker = await service.reportingTracker({ month: 'April', year: '2026' }, 'test-core');
  assert.deepEqual(tracker.students.map(student => student.uid), ['arrival', 'leaving', 'missing', 'test']);
  assert.deepEqual(tracker.students.map(student => student.status), ['not-submitted', 'submitted', 'not-submitted', 'not-submitted']);
  assert.equal(tracker.students[3].test, true);
});

test('form IDs are accepted only from Google edit links or plain IDs', () => {
  assert.equal(parseFormId(`https://docs.google.com/forms/d/${id}/edit`), id);
  assert.equal(parseFormId(id), id);
  assert.equal(parseFormId(`https://example.test/forms/d/${id}/edit`), null);
  assert.equal(parseFormId(`https://docs.google.com.evil.test/forms/d/${id}/edit`), null);
});

test('the service requires the current International profile to match the school email', async () => {
  let matches = true;
  const pool = {
    query: async (sql, params) => {
      if (sql.includes('FROM international_students')) {
        assert.deepEqual(params, ['core-1', 'pupil@westlandhigh.school.nz']);
        return { rows: matches ? [{ id: 'student-1' }] : [] };
      }
      return { rows: [{ form_id: id, title: 'Monthly', sheet_id: 'sheet', question_fingerprint: 'hash',
        period_month: null, period_year: null, active: true, registered_at: new Date('2026-01-01') }] };
    }
  };
  const reader = {
    studentResponses: async (entry, email) => {
      assert.equal(email, 'pupil@westlandhigh.school.nz');
      return [{ report: 'My response', month: 'March', year: '2026' }];
    },
    activeForm: async () => ({ title: 'Monthly', url: 'https://docs.google.com/forms/d/e/form/viewform' })
  };
  const service = createInternationalGoogleFormsService({ pool, reader });
  const result = await service.studentReports('pupil@westlandhigh.school.nz', 'core-1');
  assert.equal(result.connected, true);
  assert.equal(result.reports[0].source, 'google');
  matches = false;
  await assert.rejects(service.studentReports('pupil@westlandhigh.school.nz', 'core-1'), /no longer matches/);
});

test('test student Google responses require the matching enabled test profile', async () => {
  let enabled = true;
  let reads = 0;
  const env = { INTERNATIONAL_TEST_STUDENT_ENABLED: 'true', INTERNATIONAL_TEST_STUDENT_CORE_ID: 'test-admin' };
  const service = createInternationalGoogleFormsService({
    env,
    pool: { query: async (sql, params) => {
      if (sql.includes('international_test_students')) {
        assert.match(sql, /t\.enabled=true/);
        assert.match(sql, /s\.kamar_status='Test'/);
        return { rows: enabled && params[0] === 'test-admin' && params[1] === 'own@westlandhigh.school.nz'
          ? [{ id: 'test-profile' }] : [] };
      }
      return { rows: [{ form_id: id, title: 'Monthly', sheet_id: 'sheet', question_fingerprint: 'hash',
        period_month: null, period_year: null, active: false, registered_at: new Date('2026-01-01') }] };
    } },
    reader: { studentResponses: async (entry, email) => { reads++; return [{ report: email }]; } }
  });
  const result = await service.testStudentReports('OWN@westlandhigh.school.nz', 'test-admin');
  assert.equal(result.reports[0].report, 'OWN@westlandhigh.school.nz');
  await assert.rejects(service.testStudentReports('other@westlandhigh.school.nz', 'test-admin'), /no longer matches/);
  await assert.rejects(service.testStudentReports('own@westlandhigh.school.nz', 'other-admin'), /not enabled/);
  enabled = false;
  await assert.rejects(service.testStudentReports('own@westlandhigh.school.nz', 'test-admin'), /no longer matches/);
  env.INTERNATIONAL_TEST_STUDENT_ENABLED = 'false';
  await assert.rejects(service.testStudentReports('own@westlandhigh.school.nz', 'test-admin'), /not enabled/);
  assert.equal(reads, 1);
});

test('form preview uses only the active registration and respects a closed form', async () => {
  let active = true;
  let accepting = true;
  const service = createInternationalGoogleFormsService({
    pool: { query: async () => ({ rows: [{
      form_id: id, title: 'Monthly', sheet_id: 'sheet', question_fingerprint: 'hash',
      period_month: null, period_year: null, active, registered_at: new Date('2026-01-01')
    }] }) },
    reader: { activeForm: async entry => {
      assert.equal(entry.formId, id);
      return accepting ? { title: entry.title, url: 'https://docs.google.com/forms/d/e/form_123/viewform' } : null;
    } }
  });
  assert.equal((await service.activeForm()).title, 'Monthly');
  accepting = false;
  assert.equal(await service.activeForm(), null);
  active = false;
  assert.equal(await service.activeForm(), null);
});

test('active form period uses New Zealand submission time or the configured fixed period', async () => {
  let time = '2026-03-31T10:59:59Z';
  let fixed = null;
  const service = createInternationalGoogleFormsService({
    now: () => new Date(time),
    pool: { query: async sql => sql.includes('FROM international_students')
      ? { rows: [{ id: 'student-1' }] }
      : { rows: [{ form_id: id, title: 'Monthly', sheet_id: 'sheet', question_fingerprint: 'hash',
        period_month: fixed?.month || null, period_year: fixed?.year || null, active: true,
        registered_at: new Date('2026-01-01') }] } },
    reader: {
      studentResponses: async () => [],
      activeForm: async () => ({ title: 'Monthly', url: 'https://docs.google.com/forms/d/e/form_123/viewform' })
    }
  });
  assert.deepEqual((await service.activeForm()).period, { month: 'March', year: '2026' });
  time = '2026-03-31T11:00:00Z';
  let form = (await service.studentReports('pupil@westlandhigh.school.nz', 'core-1')).activeForm;
  assert.deepEqual(form.period, { month: 'April', year: '2026' });
  assert.equal(form.periodMode, 'submission');
  time = '2026-12-31T11:00:00Z';
  assert.deepEqual((await service.activeForm()).period, { month: 'January', year: '2027' });
  fixed = { month: 'December', year: '2025' };
  form = (await service.studentReports('pupil@westlandhigh.school.nz', 'core-1')).activeForm;
  assert.deepEqual(form.period, fixed);
  assert.equal(form.periodMode, 'fixed');
  assert.deepEqual((await service.activeForm()).period, fixed);
});

test('legacy submission and draft transactions lock against connecting a Google form', async () => {
  const queries = [];
  const client = {
    query: async sql => {
      queries.push(sql);
      if (sql.includes('SELECT 1 FROM international_google_forms')) return { rows: [{}] };
      return { rows: [] };
    },
    release() {}
  };
  const pool = { connect: async () => client };
  const reporting = createInternationalReportingService(pool, { blockGoogleForms: true });
  await assert.rejects(reporting.submitStudentReport('core-1', { month: 'March', year: '2026' }, 'Text'),
    { code: 'google-forms-active' });
  const drafts = createInternationalDraftsService(pool, { blockGoogleForms: true });
  const fields = { hostFamily: '', hostSiblings: '', happiness: '', school: '', activities: '', friends: '', concerns: '' };
  await assert.rejects(drafts.saveDraft('core-1', { month: 'March', year: '2026' }, fields, 0),
    { code: 'google-forms-active' });
  assert.equal(queries.filter(sql => sql.includes('pg_advisory_xact_lock')).length, 2);
  assert.equal(queries.some(sql => sql.includes('INSERT INTO international_reports')), false);
});

async function serve(app) {
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

test('student route requires current eligibility, blocks legacy writes, and retains the old archive on Google errors', async () => {
  const env = {
    INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED: 'true', INTERNATIONAL_STUDENT_REPORTS_LIVE_ENABLED: 'true',
    INTERNATIONAL_STUDENT_REPORT_WRITE_LIVE_ENABLED: 'true', INTERNATIONAL_POSTGRES_REPORTS_ENABLED: 'true',
    INTERNATIONAL_POSTGRES_CONTENT_ENABLED: 'true', INTERNATIONAL_GOOGLE_FORMS_ENABLED: 'true'
  };
  let eligible = true;
  let connected = true;
  let fail = false;
  let writes = 0;
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = { id: 'core-1', is_active: true }; next(); });
  app.use('/student', createInternationalStudentRouter({
    env,
    studentEligibility: async () => eligible,
    dbQuery: async sql => ({ rows: sql.includes('SELECT email') ? [{ email: 'pupil@westlandhigh.school.nz' }] : [{ id: 'core-1' }] }),
    service: {
      studentReports: async () => ({ period: { month: 'March', year: '2026' }, submitted: false,
        reports: [{ report: 'Legacy report' }] }),
      submitStudentReport: async () => { writes++; return { submitted: true }; }
    },
    googleForms: {
      registrations: async () => connected ? [{}] : [],
      studentReports: async (email, core) => {
        assert.equal(email, 'pupil@westlandhigh.school.nz');
        assert.equal(core, 'core-1');
        if (fail) throw new Error('Google unavailable');
        return { activeForm: { title: 'Monthly', url: 'https://docs.google.com/forms/d/e/form_123/viewform' },
          reports: [{ report: 'Own Google report', source: 'google' }] };
      }
    }
  }));
  const { server, base } = await serve(app);
  const body = { month: 'March', year: '2026', hostFamily: 'Good', hostSiblings: 'Good', happiness: 'Happy',
    school: 'School', activities: 'Activity', friends: 'Friends', concerns: 'None' };
  const post = () => fetch(`${base}/student/reports`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    let response = await fetch(`${base}/student/reports?email=other@westlandhigh.school.nz`);
    let data = await response.json();
    assert.deepEqual(data.reports.map(report => report.report), ['Legacy report', 'Own Google report']);
    assert.equal(data.googleForm.title, 'Monthly');
    assert.equal(new URL(data.googleForm.url).searchParams.get('authuser'), 'pupil@westlandhigh.school.nz');
    assert.equal(data.submissionEnabled, false);
    assert.equal((await post()).status, 409);
    assert.equal(writes, 0);
    eligible = false;
    assert.equal((await fetch(`${base}/student/reports`)).status, 403);
    eligible = true;
    fail = true;
    data = await (await fetch(`${base}/student/reports`)).json();
    assert.equal(data.reports[0].report, 'Legacy report');
    assert.match(data.googleError, /unavailable/);
    assert.equal(data.submissionEnabled, false);
    connected = false;
    data = await (await fetch(`${base}/student/reports`)).json();
    assert.equal(data.submissionEnabled, true);
    assert.equal((await post()).status, 200);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('a student can open their own Google Form answers in report history', async () => {
  const { form, reader, setPages } = fixture();
  const registration = await reader.prepare(id);
  form.publishSettings.publishState = { isPublished: true, isAcceptingResponses: true };
  form.responderUri = 'https://docs.google.com/forms/d/e/form_123/viewform';
  setPages([{ responses: [
    { respondentEmail: 'pupil@westlandhigh.school.nz', createTime: '2026-03-15T12:00:00Z',
      answers: { q1: { textAnswers: { answers: [{ value: 'My answer' }] } } } },
    { respondentEmail: 'other@westlandhigh.school.nz', createTime: '2026-03-16T12:00:00Z',
      answers: { q1: { textAnswers: { answers: [{ value: 'Another student answer' }] } } } }
  ] }]);
  const googleForms = createInternationalGoogleFormsService({
    reader,
    pool: { query: async sql => sql.includes('FROM international_students')
      ? { rows: [{ id: 'student-1' }] }
      : { rows: [{ form_id: id, title: registration.title, sheet_id: registration.sheetId,
        question_fingerprint: registration.questionFingerprint, period_month: null, period_year: null,
        active: true, registered_at: new Date('2026-03-01T00:00:00Z') }] } }
  });
  const app = express();
  app.use((req, res, next) => { req.user = { id: 'core-1', is_active: true }; next(); });
  app.use('/student', createInternationalStudentRouter({
    env: { INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED: 'true', INTERNATIONAL_STUDENT_REPORTS_LIVE_ENABLED: 'true',
      INTERNATIONAL_POSTGRES_REPORTS_ENABLED: 'true', INTERNATIONAL_POSTGRES_CONTENT_ENABLED: 'true',
      INTERNATIONAL_GOOGLE_FORMS_ENABLED: 'true' },
    studentEligibility: async () => true,
    dbQuery: async sql => ({ rows: sql.includes('SELECT email') ? [{ email: 'pupil@westlandhigh.school.nz' }] : [{ id: 'core-1' }] }),
    service: {
      studentReports: async () => ({ period: null, submitted: false, reports: [] }),
      studentDrafts: async () => []
    },
    googleForms
  }));
  const { server, base } = await serve(app);
  try {
    const nodes = new Map();
    const element = () => ({
      dataset: {}, children: [], hidden: false,
      addEventListener(name, callback) { this[name] = callback; },
      replaceChildren() { this.children = []; },
      append(...children) { this.children.push(...children); },
      reset() {}
    });
    const document = {
      getElementById(nodeId) {
        if (nodeId === 'audience-content') return null;
        if (!nodes.has(nodeId)) nodes.set(nodeId, element());
        if (nodeId === 'student-reports') nodes.get(nodeId).dataset.live = 'true';
        return nodes.get(nodeId);
      },
      createElement: element
    };
    const script = fs.readFileSync(path.join(__dirname, '..', 'public', 'international-student-reports.js'), 'utf8');
    vm.runInNewContext(script, {
      document, URL, window: { renderInternationalContentText: (node, text) => { node.textContent = text; } },
      fetch: (url, options) => fetch(`${base}${url.replace('/international-student', '/student')}`, options)
    });
    await nodes.get('load-reports').click();
    assert.equal(new URL(nodes.get('google-report-link').href).searchParams.get('authuser'), 'pupil@westlandhigh.school.nz');
    const month = nodes.get('reports-list').children[0];
    assert.equal(month.children[0].children[0].textContent, 'March 2026');
    assert.equal(month.children.length, 2);
    assert.equal(month.children[1].children[0].textContent, 'Submitted report - Google Form');
    assert.match(month.children[1].children[1].textContent, /How are you\?.*[\s\S]*My answer/);
    assert.doesNotMatch(month.children[1].children[1].textContent, /Another student answer/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('configured admin test student can access only their own Google response', async () => {
  const env = {
    INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED: 'true', INTERNATIONAL_STUDENT_REPORTS_LIVE_ENABLED: 'true',
    INTERNATIONAL_POSTGRES_REPORTS_ENABLED: 'true', INTERNATIONAL_POSTGRES_CONTENT_ENABLED: 'true',
    INTERNATIONAL_GOOGLE_FORMS_ENABLED: 'true', INTERNATIONAL_TEST_STUDENT_ENABLED: 'true',
    INTERNATIONAL_TEST_STUDENT_CORE_ID: 'test-admin'
  };
  let marked = true;
  let user = { id: 'test-admin', is_active: true, roles: ['ADMIN'] };
  const app = express();
  app.use((req, res, next) => { req.user = user; next(); });
  app.use('/student', createInternationalStudentRouter({
    env,
    dbQuery: async sql => ({ rows: sql.includes("r.name='ADMIN'") ? [{ id: 'test-admin' }]
      : sql.includes('SELECT email') ? [{ email: 'own@westlandhigh.school.nz' }] : [] }),
    studentEligibility: async () => { throw new Error('Test accounts must not bypass student identity checks'); },
    service: {
      isTestStudent: async () => marked,
      studentReports: async () => ({ period: null, submitted: false, reports: [{ report: 'Test archive' }] })
    },
    googleForms: {
      registrations: async () => [{ active: true }],
      studentReports: async () => { throw new Error('Test accounts must use their own test identity'); },
      testStudentReports: async (email, core) => {
        assert.equal(email, 'own@westlandhigh.school.nz');
        assert.equal(core, 'test-admin');
        return { activeForm: { title: 'Monthly', url: 'https://docs.google.com/forms/d/e/form_123/viewform' },
          reports: [{ report: 'Own Google answer', source: 'google' }] };
      }
    }
  }));
  const { server, base } = await serve(app);
  try {
    let response = await fetch(`${base}/student/reports`);
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(data.testStudent, true);
    assert.equal(data.googleForm.title, 'Monthly');
    assert.equal(new URL(data.googleForm.url).searchParams.get('authuser'), 'own@westlandhigh.school.nz');
    assert.equal(data.submissionEnabled, false);
    assert.deepEqual(data.reports, [
      { report: 'Test archive', source: 'test' },
      { report: 'Own Google answer', source: 'google' }
    ]);
    marked = false;
    assert.equal((await fetch(`${base}/student/reports`)).status, 403);
    marked = true;
    user = { id: 'other-admin', is_active: true, roles: ['ADMIN'] };
    assert.equal((await fetch(`${base}/student/reports`)).status, 403);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('test student Google history filters responses through the verified school identity', async () => {
  const { form, reader, setPages } = fixture();
  const registration = await reader.prepare(id);
  form.publishSettings.publishState = { isPublished: true, isAcceptingResponses: true };
  form.responderUri = 'https://docs.google.com/forms/d/e/form_123/viewform';
  setPages([{ responses: [
    { respondentEmail: 'own@westlandhigh.school.nz', createTime: '2026-03-15T12:00:00Z',
      answers: { q1: { textAnswers: { answers: [{ value: 'Own response' }] } } } },
    { respondentEmail: 'other@westlandhigh.school.nz', createTime: '2026-03-15T12:00:00Z',
      answers: { q1: { textAnswers: { answers: [{ value: 'Other response' }] } } } }
  ] }]);
  let matches = true;
  const googleForms = createInternationalGoogleFormsService({
    reader,
    env: { INTERNATIONAL_TEST_STUDENT_ENABLED: 'true', INTERNATIONAL_TEST_STUDENT_CORE_ID: 'test-admin' },
    pool: { query: async (sql, params) => {
      if (sql.includes('international_test_students')) {
        assert.deepEqual(params, ['test-admin', 'own@westlandhigh.school.nz']);
        return { rows: matches ? [{ id: 'test-profile' }] : [] };
      }
      return { rows: [{ form_id: id, title: registration.title, sheet_id: registration.sheetId,
        question_fingerprint: registration.questionFingerprint, period_month: null, period_year: null,
        active: true, registered_at: new Date('2026-03-01T00:00:00Z') }] };
    } }
  });
  const app = express();
  app.use((req, res, next) => { req.user = { id: 'test-admin', is_active: true, roles: ['ADMIN'] }; next(); });
  app.use('/student', createInternationalStudentRouter({
    env: { INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED: 'true', INTERNATIONAL_STUDENT_REPORTS_LIVE_ENABLED: 'true',
      INTERNATIONAL_POSTGRES_REPORTS_ENABLED: 'true', INTERNATIONAL_POSTGRES_CONTENT_ENABLED: 'true',
      INTERNATIONAL_GOOGLE_FORMS_ENABLED: 'true', INTERNATIONAL_TEST_STUDENT_ENABLED: 'true',
      INTERNATIONAL_TEST_STUDENT_CORE_ID: 'test-admin' },
    dbQuery: async sql => ({ rows: sql.includes('SELECT email') ? [{ email: 'own@westlandhigh.school.nz' }] : [{ id: 'test-admin' }] }),
    service: { isTestStudent: async () => true,
      studentReports: async () => ({ period: null, submitted: false, reports: [{ report: 'Test archive' }] }) },
    googleForms
  }));
  const { server, base } = await serve(app);
  try {
    let data = await (await fetch(`${base}/student/reports`)).json();
    assert.equal(data.reports.length, 2);
    assert.equal(data.reports[0].source, 'test');
    assert.match(data.reports[1].report, /Own response/);
    assert.doesNotMatch(JSON.stringify(data), /Other response/);
    assert.equal(new URL(data.googleForm.url).searchParams.get('authuser'), 'own@westlandhigh.school.nz');
    matches = false;
    data = await (await fetch(`${base}/student/reports`)).json();
    assert.match(data.googleError, /unavailable/);
    assert.deepEqual(data.reports, [{ report: 'Test archive', source: 'test' }]);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('Google Forms administration is gated, staff-only, same-origin, and explicitly confirmed', async () => {
  const env = { INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED: 'true', INTERNATIONAL_STAFF_READ_LIVE_ENABLED: 'true',
    INTERNATIONAL_GOOGLE_FORMS_ENABLED: 'true', APP_BASE_URL: 'https://school.example' };
  let role = { roles: [], module_roles: ['teacher'] };
  let registered = 0;
  let googleReports = [{ studentName: 'pupil@westlandhigh.school.nz', studentId: 'pupil', source: 'google',
    submitted: true, month: 'March', year: '2026' }];
  let googleUnavailable = false;
  const googleForms = {
    registrations: async () => [{ formId: id, title: 'Monthly', sheetId: 'sheet', active: true, period: null }],
    register: async (form, period, actor) => { assert.equal(actor, 'staff'); registered++; },
    setActive: async () => {},
    currentPeriod: () => ({ month: 'March', year: '2026' }),
    staffReports: async () => {
      if (googleUnavailable) throw new Error('Google unavailable');
      return googleReports;
    }
  };
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = { id: 'staff', is_active: true }; next(); });
  app.use('/staff', createLiveAccountReviewRouter({
    env, authorise: async () => role, googleForms,
    service: { staffReports: async () => [{ report: 'Legacy', submitted: true }],
      reportingTracker: async period => ({ period, students: [
        { uid: 'pupil', name: 'Pupil', status: 'not-submitted' },
        { uid: 'other', name: 'Other', status: 'not-submitted' },
        { uid: 'legacy', name: 'Legacy', status: 'submitted' }
      ] }) }
  }));
  const { server, base } = await serve(app);
  const post = (body, origin = 'https://school.example') => fetch(`${base}/staff/google-forms`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify(body)
  });
  try {
    assert.equal((await fetch(`${base}/staff/google-forms`)).status, 200);
    const reports = await (await fetch(`${base}/staff/reports`)).json();
    assert.equal(reports.reports.length, 2);
    let tracker = await (await fetch(`${base}/staff/reporting-tracker`)).json();
    assert.equal(tracker.googleFormsConnected, true);
    assert.deepEqual(tracker.students.map(student => student.status), ['submitted', 'not-submitted', 'submitted']);
    googleReports.push({ studentId: null, month: 'February', year: '2026' });
    tracker = await (await fetch(`${base}/staff/reporting-tracker`)).json();
    assert.equal(tracker.googleUnmatched, false);
    googleReports.push({ studentId: null, month: 'March', year: '2026' });
    tracker = await (await fetch(`${base}/staff/reporting-tracker`)).json();
    assert.deepEqual(tracker.students.map(student => student.status), ['submitted', 'needs-review', 'submitted']);
    assert.equal(tracker.googleUnmatched, true);
    googleUnavailable = true;
    assert.equal((await fetch(`${base}/staff/reporting-tracker`)).status, 503);
    googleUnavailable = false;
    assert.equal((await post({ form: id, period: null, confirmed: true }, 'https://evil.example')).status, 403);
    assert.equal((await post({ form: id, period: null })).status, 400);
    assert.equal((await post({ form: id, period: null, confirmed: true })).status, 200);
    assert.equal(registered, 1);
    role = { roles: [], module_roles: ['technician'] };
    assert.equal((await fetch(`${base}/staff/google-forms`)).status, 403);
    assert.equal((await post({ form: id, period: null, confirmed: true })).status, 403);
    role = { roles: [], module_roles: ['teacher'] };
    env.INTERNATIONAL_GOOGLE_FORMS_ENABLED = 'false';
    assert.equal((await fetch(`${base}/staff/google-forms`)).status, 404);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('student page presents the Google form and archived reports without showing the legacy form', async () => {
  const nodes = new Map();
  const element = () => ({
    dataset: {}, children: [], value: '', hidden: false, disabled: false,
    addEventListener(name, callback) { this[name] = callback; },
    replaceChildren() { this.children = []; },
    append(...children) { this.children.push(...children); },
    reset() {}
  });
  const document = {
    getElementById(id) {
      if (id === 'audience-content') return null;
      if (!nodes.has(id)) nodes.set(id, element());
      if (id === 'student-reports') nodes.get(id).dataset.live = 'true';
      return nodes.get(id);
    },
    createElement: element
  };
  let googleForm = { title: 'Monthly', url: 'https://docs.google.com/forms/d/e/form_123/viewform' };
  const script = fs.readFileSync(path.join(__dirname, '..', 'public', 'international-student-reports.js'), 'utf8');
  vm.runInNewContext(script, {
    document, URL, window: { renderInternationalContentText: (node, text) => { node.textContent = text; } },
    fetch: async () => ({ ok: true, json: async () => ({
      period: null, submitted: false, submissionEnabled: false, draftsEnabled: false, googleConnected: true,
      googleForm,
      reports: [{ month: 'March', year: '2026', report: 'Saved response', source: 'google' }]
    }) })
  });
  await nodes.get('load-reports').click();
  assert.equal(nodes.get('report-form').hidden, true);
  assert.equal(nodes.get('google-report').hidden, false);
  assert.equal(nodes.get('google-report-link').href, 'https://docs.google.com/forms/d/e/form_123/viewform');
  assert.equal(nodes.get('google-report-name').textContent, 'Monthly');
  assert.equal(nodes.get('reports-list').children[0].children[0].children[0].textContent, 'March 2026');
  assert.match(nodes.get('reports-list').children[0].children[1].children[0].textContent, /Google Form/);
  googleForm = null;
  await nodes.get('load-reports').click();
  assert.equal(nodes.get('google-report-link').hidden, true);
  assert.equal(nodes.get('google-report-name').textContent, '');
  assert.equal(nodes.get('google-report-closed').hidden, false);
});

test('student report page omits the form instruction boxes and monthly tip', () => {
  const file = path.join(__dirname, '..', 'views', 'international-student-reports.ejs');
  const html = ejs.render(fs.readFileSync(file, 'utf8'), { live: true, contentEnabled: false }, { filename: file });
  assert.doesNotMatch(html, /student-checkin-steps|student-checkin-tip/);
  assert.match(html, /id="google-report-link"/);
  assert.match(html, /id="google-report-months"/);
});

test('test student history separates test records from real Google responses', async () => {
  const nodes = new Map();
  const element = () => ({
    dataset: {}, hidden: false, children: [],
    addEventListener(name, callback) { this[name] = callback; },
    replaceChildren() { this.children = []; },
    append(...children) { this.children.push(...children); },
    reset() {}
  });
  const document = {
    getElementById(id) {
      if (id === 'audience-content') return null;
      if (!nodes.has(id)) nodes.set(id, element());
      if (id === 'student-reports') nodes.get(id).dataset.live = 'true';
      return nodes.get(id);
    },
    createElement: element
  };
  const script = fs.readFileSync(path.join(__dirname, '..', 'public', 'international-student-reports.js'), 'utf8');
  vm.runInNewContext(script, {
    document, URL, window: { renderInternationalContentText: (node, text) => { node.textContent = text; } },
    fetch: async () => ({ ok: true, json: async () => ({
      period: null, submitted: false, submissionEnabled: false, draftsEnabled: false,
      googleConnected: true, testStudent: true,
      googleForm: { title: 'Monthly', url: 'https://docs.google.com/forms/d/e/form_123/viewform' },
      reports: [
        { month: 'March', year: '2026', source: 'test', report: 'Test' },
        { month: 'February', year: '2026', source: 'google', report: 'Own response' }
      ]
    }) })
  });
  await nodes.get('load-reports').click();
  assert.equal(nodes.get('google-report-link').hidden, false);
  assert.equal(nodes.get('reports-status').textContent, 'Your report form is ready.');
  assert.equal(nodes.get('reports-list').children[0].children[1].children[0].textContent, 'Test report');
  assert.equal(nodes.get('reports-list').children[0].children[0].children[1].textContent, '1 test report');
  assert.deepEqual(nodes.get('google-report-submitted-months').children.map(item => item.textContent), ['February 2026']);
});

test('student month summary shows submitted periods, not drafts, and handles unavailable data', async () => {
  const nodes = new Map();
  const element = () => ({
    dataset: {}, children: [], hidden: false,
    addEventListener(name, callback) { this[name] = callback; },
    replaceChildren() { this.children = []; },
    append(...children) { this.children.push(...children); },
    reset() {}
  });
  const document = {
    getElementById(id) {
      if (id === 'audience-content') return null;
      if (!nodes.has(id)) nodes.set(id, element());
      if (id === 'student-reports') nodes.get(id).dataset.live = 'true';
      return nodes.get(id);
    },
    createElement: element
  };
  const data = {
    period: null, submitted: false, submissionEnabled: false, draftsEnabled: true, googleConnected: true,
    googleForm: { title: 'Monthly', url: 'https://docs.google.com/forms/d/e/form_123/viewform',
      period: { month: 'April', year: '2026' }, periodMode: 'submission' },
    reports: [
      { month: 'March', year: '2026' }, { month: 'march', year: '2026' },
      { month: 'December', year: '2025' }, { month: 'unknown', year: '2026' }
    ]
  };
  const drafts = [{ month: 'January', year: '2027', versions: [] }];
  const script = fs.readFileSync(path.join(__dirname, '..', 'public', 'international-student-reports.js'), 'utf8');
  vm.runInNewContext(script, {
    document, URL, window: { renderInternationalContentText: (node, text) => { node.textContent = text; } },
    fetch: async url => ({ ok: true, json: async () => url.endsWith('/drafts') ? { drafts } : data })
  });
  await nodes.get('load-reports').click();
  assert.equal(nodes.get('google-report-current-month').textContent, 'April 2026');
  assert.match(nodes.get('google-report-period-note').textContent, /New Zealand/);
  assert.deepEqual(nodes.get('google-report-submitted-months').children.map(item => item.textContent), ['March 2026', 'December 2025']);
  assert.equal(nodes.get('google-report-months').hidden, false);
  assert.equal(nodes.get('google-report-no-months').hidden, true);
  assert.equal(nodes.get('google-report-unknown-months').hidden, false);

  data.reports = [{ month: 'February', year: '2026', source: 'test' }];
  data.testStudent = true;
  data.googleForm.periodMode = 'fixed';
  await nodes.get('load-reports').click();
  assert.equal(nodes.get('google-report-no-months').hidden, false);
  assert.equal(nodes.get('google-report-unknown-months').hidden, true);
  assert.equal(nodes.get('reports-list').children[0].children[1].children[0].textContent, 'Test draft');
  assert.match(nodes.get('google-report-period-note').textContent, /set for this month/);
  data.googleForm.period = null;
  await nodes.get('load-reports').click();
  assert.equal(nodes.get('google-report-current-month').textContent, 'Month unavailable');
  data.googleError = 'Reports are unavailable.';
  await nodes.get('load-reports').click();
  assert.equal(nodes.get('google-report-months').hidden, true);
});

test('staff form controls submit the chosen period and show connection results', async () => {
  const nodes = new Map();
  const element = () => ({
    dataset: {}, children: [], value: '', hidden: false, disabled: false, textContent: '',
    addEventListener(name, callback) { this[name] = callback; },
    replaceChildren() { this.children = []; },
    append(...children) { this.children.push(...children); },
    reportValidity() { return true; },
    reset() {}
  });
  const document = {
    getElementById(id) {
      if (id === 'load-period') return null;
      if (!nodes.has(id)) nodes.set(id, element());
      if (id === 'load-reports') nodes.get(id).dataset.live = 'true';
      if (id === 'google-forms-management') nodes.get(id).dataset.enabled = 'true';
      return nodes.get(id);
    },
    createElement: element
  };
  let posted;
  let fail = false;
  const script = fs.readFileSync(path.join(__dirname, '..', 'public', 'international-school-reports.js'), 'utf8');
  vm.runInNewContext(script, {
    document, window: { confirm: () => true },
    fetch: async (url, options) => {
      if (options?.method === 'POST') {
        posted = JSON.parse(options.body);
        if (fail) return { ok: false, json: async () => ({ error: 'Form needs verified email.' }) };
        return { ok: true, json: async () => ({ connected: true }) };
      }
      return { ok: true, json: async () => ({ forms: [
        { formId: id, title: 'Monthly', active: true, period: null, sheetId: 'sheet-1' }
      ] }) };
    }
  });
  document.getElementById('google-form-id').value = id;
  nodes.get('google-period-mode').value = 'fixed';
  nodes.get('google-period-mode').change();
  nodes.get('google-period-month').value = 'March';
  nodes.get('google-period-year').value = '2026';
  await nodes.get('connect-google-form').submit({ preventDefault() {} });
  assert.deepEqual(posted, { form: id, period: { month: 'March', year: '2026' }, confirmed: true });
  assert.equal(nodes.get('google-fixed-period').hidden, false);
  assert.match(nodes.get('google-connect-status').textContent, /connected.*Publish/);
  assert.equal(nodes.get('connect-google-submit').disabled, false);
  const card = nodes.get('google-forms-list').children[0];
  assert.equal(card.children[0].textContent, 'Monthly');
  assert.equal(card.children[2].children[0].href, `https://docs.google.com/forms/d/${id}/edit`);
  assert.equal(card.children[2].children[1].href, 'https://docs.google.com/spreadsheets/d/sheet-1/edit');
  fail = true;
  await nodes.get('connect-google-form').submit({ preventDefault() {} });
  assert.equal(nodes.get('google-connect-status').textContent, 'Form needs verified email.');
  assert.equal(nodes.get('connect-google-submit').disabled, false);
});

test('staff page offers form creation and an accessible connection panel only when enabled', () => {
  const file = path.join(__dirname, '..', 'views', 'international-school-reports.ejs');
  const template = fs.readFileSync(file, 'utf8');
  const locals = { live: true, periodManagementEnabled: false, contentReviewEnabled: false,
    studentDirectoryEnabled: false, accountReviewEnabled: false, googleFormsEnabled: true };
  const html = ejs.render(template, locals, { filename: file });
  assert.match(html, /href="https:\/\/docs\.google\.com\/forms\/create"/);
  assert.match(html, /<summary>Connect a new form<\/summary>/);
  assert.match(html, /Collect email addresses.*Verified/);
  assert.match(html, /Keep the form unpublished and empty/);
  assert.match(html, /Publish the form in Google/);
  assert.doesNotMatch(ejs.render(template, { ...locals, googleFormsEnabled: false }, { filename: file }),
    /href="https:\/\/docs\.google\.com\/forms\/create"/);
});

test('previous reporting controls collapse only when Google Forms are enabled', () => {
  const file = path.join(__dirname, '..', 'views', 'international-school-reports.ejs');
  const template = fs.readFileSync(file, 'utf8');
  const locals = { live: true, periodManagementEnabled: true, contentReviewEnabled: false,
    studentDirectoryEnabled: false, accountReviewEnabled: false, googleFormsEnabled: true };
  const html = ejs.render(template, locals, { filename: file });
  assert.match(html, /<details class="previous-report-system">\s*<summary>Previous report system<\/summary>/);
  assert.match(html, /<details class="previous-report-system">[\s\S]*id="open-period"[\s\S]*id="close-period"[\s\S]*<\/details>/);
  const withoutForms = ejs.render(template, { ...locals, googleFormsEnabled: false }, { filename: file });
  assert.doesNotMatch(withoutForms, /class="previous-report-system"/);
  assert.match(withoutForms, /Admin Control Panel/);
  assert.match(withoutForms, /id="open-period"/);
});
