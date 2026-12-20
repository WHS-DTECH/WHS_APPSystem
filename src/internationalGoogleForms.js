const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { google } = require('googleapis');
const { validReportingPeriod } = require('./internationalParent');
const { createInternationalPool, requireCutover, withTransaction } = require('./internationalDatabase');

const schoolEmail = /^[^\s@]+@westlandhigh\.school\.nz$/i;
const accountReviewEmail = 'international-account-review@whsinternational.iam.gserviceaccount.com';
const formsScopes = [
  'https://www.googleapis.com/auth/forms.body.readonly',
  'https://www.googleapis.com/auth/forms.responses.readonly'
];

function separateFormsCredentials(env) {
  const email = env.INTERNATIONAL_GOOGLE_FORMS_SERVICE_ACCOUNT_EMAIL;
  if (typeof email !== 'string' ||
      !/^[a-z][a-z0-9-]{4,28}[a-z0-9]@whsinternational\.iam\.gserviceaccount\.com$/.test(email) ||
      email === accountReviewEmail) {
    throw new Error('The separate International Google Forms identity is not configured.');
  }
  const config = JSON.parse(fs.readFileSync(env.GOOGLE_APPLICATION_CREDENTIALS, 'utf8'));
  const source = config.credential_source;
  const impersonationBase = 'https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/';
  if (config.type !== 'external_account' ||
      config.audience !== `//iam.googleapis.com/${env.GCP_WORKLOAD_IDENTITY_PROVIDER}` ||
      config.subject_token_type !== 'urn:ietf:params:oauth:token-type:jwt' ||
      config.token_url !== 'https://sts.googleapis.com/v1/token' ||
      config.service_account_impersonation_url !== `${impersonationBase}${accountReviewEmail}:generateAccessToken` ||
      typeof source?.file !== 'string' || !path.isAbsolute(source.file) || source.format?.type !== 'text') {
    throw new Error('The International workload identity credential configuration is invalid.');
  }
  return {
    type: config.type,
    audience: config.audience,
    subject_token_type: config.subject_token_type,
    token_url: config.token_url,
    credential_source: { file: source.file, format: { type: 'text' } },
    service_account_impersonation_url: `${impersonationBase}${email}:generateAccessToken`
  };
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

function questionFingerprint(items) {
  if (!Array.isArray(items) || items.length === 0) throw new Error('The Google form questions are unavailable.');
  return crypto.createHash('sha256').update(JSON.stringify(canonical(items))).digest('hex');
}

function checkForm(form, registration) {
  if (form.settings?.emailCollectionType !== 'VERIFIED') {
    throw new Error('The Google form must collect verified email addresses.');
  }
  if (!form.linkedSheetId || (registration && registration.sheetId !== form.linkedSheetId)) {
    throw new Error('The linked Google response spreadsheet is missing or has changed.');
  }
  const fingerprint = questionFingerprint(form.items);
  if (registration && registration.questionFingerprint !== fingerprint) {
    throw new Error('The Google form questions have changed. International staff must review this form.');
  }
  return fingerprint;
}

function labelsFor(items) {
  const labels = new Map();
  for (const item of items) {
    const label = typeof item.title === 'string' && item.title.trim() ? item.title.trim() : 'Untitled question';
    const question = item.questionItem?.question;
    if (question?.questionId) labels.set(question.questionId, label);
    for (const row of item.questionGroupItem?.questions || []) {
      if (row.questionId) labels.set(row.questionId, `${label} - ${row.rowQuestion?.title || 'Row'}`);
    }
  }
  return labels;
}

function responsePeriod(response, period) {
  if (period) {
    if (!validReportingPeriod(period)) throw new Error('The Google form reporting period is invalid.');
    return period;
  }
  const date = new Date(response.createTime);
  if (!Number.isFinite(date.getTime())) throw new Error('A Google form response has an invalid submission time.');
  const parts = new Intl.DateTimeFormat('en-NZ', {
    timeZone: 'Pacific/Auckland', month: 'long', year: 'numeric'
  }).formatToParts(date);
  return {
    month: parts.find(part => part.type === 'month').value,
    year: parts.find(part => part.type === 'year').value
  };
}

function formatResponse(response, labels, period) {
  const sections = [];
  for (const [id, answer] of Object.entries(response.answers || {})) {
    const label = labels.get(id);
    if (!label) throw new Error('A Google form response refers to an unknown question.');
    const values = (answer.textAnswers?.answers || []).map(item => item.value);
    if (answer.fileUploadAnswers?.answers?.length) values.push('[File uploaded in Google Forms]');
    if (values.some(value => typeof value !== 'string')) throw new Error('A Google form answer is invalid.');
    if (values.length) sections.push(`**${label}:**\n${values.join(', ')}`);
  }
  const timestamp = new Date(response.lastSubmittedTime || response.createTime).getTime();
  if (!Number.isFinite(timestamp)) throw new Error('A Google form response has an invalid submission time.');
  return {
    ...responsePeriod(response, period),
    report: sections.join('\n\n') || 'No answers were recorded.',
    timestamp
  };
}

function createInternationalGoogleFormsReader(forms) {
  if (!forms?.forms?.get || !forms.forms.responses?.list) {
    throw new Error('A Google Forms API client is required.');
  }

  async function getForm(formId) {
    if (typeof formId !== 'string' || !/^[a-zA-Z0-9_-]{20,200}$/.test(formId)) {
      throw new Error('The Google form ID is invalid.');
    }
    const result = await forms.forms.get({ formId });
    if (!result.data || result.data.formId !== formId) throw new Error('The Google form response is invalid.');
    return result.data;
  }

  async function getResponses(formId) {
    const result = [];
    const tokens = new Set();
    let pageToken;
    do {
      const page = await forms.forms.responses.list({ formId, pageSize: 500, pageToken });
      if (!page.data || (page.data.responses && !Array.isArray(page.data.responses))) {
        throw new Error('The Google form responses are invalid.');
      }
      result.push(...(page.data.responses || []));
      pageToken = page.data.nextPageToken;
      if (pageToken && tokens.has(pageToken)) throw new Error('Google Forms returned a repeated page token.');
      if (pageToken) tokens.add(pageToken);
    } while (pageToken);
    return result;
  }

  async function prepare(formId) {
    const form = await getForm(formId);
    const fingerprint = checkForm(form);
    if (!form.publishSettings?.publishState || form.publishSettings.publishState.isPublished === true ||
        form.publishSettings.publishState.isAcceptingResponses === true) {
      throw new Error('Connect a new, unpublished Google form before accepting responses.');
    }
    if ((await getResponses(formId)).length) {
      throw new Error('Connect a new Google form with no existing responses.');
    }
    return {
      formId,
      sheetId: form.linkedSheetId,
      questionFingerprint: fingerprint,
      title: form.info?.title || 'Google form'
    };
  }

  async function read(registration) {
    const period = registration.period || null;
    if (period && !validReportingPeriod(period)) throw new Error('The Google form reporting period is invalid.');
    const form = await getForm(registration.formId);
    checkForm(form, registration);
    const labels = labelsFor(form.items);
    const responses = await getResponses(registration.formId);
    if (responses.some(response => typeof response.respondentEmail !== 'string' ||
        !response.respondentEmail.trim())) {
      throw new Error('A Google form response is missing its respondent email.');
    }
    if (registration.registeredAt) {
      const registeredAt = new Date(registration.registeredAt).getTime();
      if (!Number.isFinite(registeredAt) || responses.some(response => {
        const time = new Date(response.createTime).getTime();
        return !Number.isFinite(time) || time < registeredAt;
      })) {
        throw new Error('The Google form contains a response from before it was connected.');
      }
    }
    return { form, labels, responses, period };
  }

  async function studentResponses(registration, email, period = null) {
    // The caller must independently verify the current student's unique school identity.
    if (typeof email !== 'string' || !schoolEmail.test(email.trim())) {
      throw new Error('A verified school email is required.');
    }
    const result = await read({ ...registration, period });
    const address = email.trim().toLowerCase();
    return result.responses
      .filter(response => response.respondentEmail.trim().toLowerCase() === address)
      .map(response => formatResponse(response, result.labels, result.period));
  }

  async function staffResponses(registration) {
    const result = await read(registration);
    return result.responses.map(response => ({
      ...formatResponse(response, result.labels, result.period),
      studentName: response.respondentEmail.trim().toLowerCase(),
      studentId: null,
      submitted: true,
      source: 'google'
    }));
  }

  async function activeForm(registration) {
    const form = await getForm(registration.formId);
    checkForm(form, registration);
    if (!form.publishSettings?.publishState?.isPublished ||
        !form.publishSettings.publishState.isAcceptingResponses) return null;
    let url;
    try { url = new URL(form.responderUri); } catch { throw new Error('The Google form responder link is invalid.'); }
    if (url.protocol !== 'https:' || url.hostname !== 'docs.google.com' ||
        !/^\/forms\/d\/e\/[a-zA-Z0-9_-]+\/viewform$/.test(url.pathname)) {
      throw new Error('The Google form responder link is invalid.');
    }
    return { title: registration.title, url: url.href };
  }

  return { prepare, studentResponses, staffResponses, activeForm };
}

function parseFormId(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (/^[a-zA-Z0-9_-]{20,200}$/.test(text)) return text;
  try {
    const url = new URL(text);
    if (url.protocol !== 'https:' || url.hostname !== 'docs.google.com') return null;
    const match = url.pathname.match(/^\/forms\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]{20,200})(?:\/edit)?\/?$/);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

function googleFormsEnabled(env) {
  return env.INTERNATIONAL_GOOGLE_FORMS_ENABLED === 'true';
}

function createInternationalGoogleFormsService({ env = process.env, pool, reader, now = () => new Date() } = {}) {
  let database = pool;
  let api = reader;
  const getPool = () => {
    if (!database) {
      if (env.INTERNATIONAL_POSTGRES_REPORTS_ENABLED !== 'true' ||
          env.INTERNATIONAL_POSTGRES_CONTENT_ENABLED !== 'true' ||
          env.INTERNATIONAL_POSTGRES_PROFILES_ENABLED !== 'true') {
        throw new Error('Google Forms requires the International PostgreSQL cutover.');
      }
      database = requireCutover(createInternationalPool(env));
    }
    return database;
  };
  const getReader = () => {
    if (!api) {
      if (!env.GOOGLE_APPLICATION_CREDENTIALS || env.GOOGLE_CLOUD_PROJECT !== 'whsinternational' ||
          env.GCP_SERVICE_ACCOUNT_EMAIL !== accountReviewEmail ||
          !/^projects\/\d+\/locations\/global\/workloadIdentityPools\/[a-z0-9-]+\/providers\/[a-z0-9-]+$/.test(
            env.GCP_WORKLOAD_IDENTITY_PROVIDER || '')) {
        throw new Error('The International Google Forms service identity is not configured.');
      }
      const options = { scopes: formsScopes };
      if (env.INTERNATIONAL_GOOGLE_FORMS_SEPARATE_IDENTITY_ENABLED === 'true') {
        options.credentials = separateFormsCredentials(env);
      }
      const auth = new google.auth.GoogleAuth(options);
      api = createInternationalGoogleFormsReader(google.forms({ version: 'v1', auth }));
    }
    return api;
  };
  async function registrations() {
    const { rows } = await getPool().query(`SELECT form_id,title,sheet_id,question_fingerprint,
      period_month,period_year,active,registered_at FROM international_google_forms
      ORDER BY registered_at DESC,form_id`);
    return rows.map(row => ({
      formId: row.form_id, title: row.title, sheetId: row.sheet_id,
      questionFingerprint: row.question_fingerprint,
      period: row.period_month === null && row.period_year === null
        ? null : { month: row.period_month, year: row.period_year },
      active: row.active, registeredAt: row.registered_at
    }));
  }
  async function register(value, period, actorId) {
    const id = parseFormId(value);
    if (!id || (period !== null && !validReportingPeriod(period))) {
      throw Object.assign(new Error('Enter a valid Google form and reporting period.'), { status: 400 });
    }
    const form = await getReader().prepare(id);
    await withTransaction(getPool(), async db => {
      await db.query("SELECT pg_advisory_xact_lock(hashtext('international-google-forms'))");
      await db.query('UPDATE international_google_forms SET active=false WHERE active=true');
      await db.query(`INSERT INTO international_google_forms
        (form_id,title,sheet_id,question_fingerprint,period_month,period_year,active,registered_by)
        VALUES ($1,$2,$3,$4,$5,$6,true,$7)`, [
        form.formId, form.title, form.sheetId, form.questionFingerprint,
        period?.month || null, period?.year || null, actorId
      ]);
      await db.query(`INSERT INTO international_reporting_audit(actor_id,action,details)
        VALUES ($1,'google-form-register',$2)`, [actorId, JSON.stringify({ formId: id, period })]);
    });
  }
  async function setActive(formId, active, actorId) {
    if (!parseFormId(formId) || parseFormId(formId) !== formId || typeof active !== 'boolean') {
      throw Object.assign(new Error('Invalid Google form selection.'), { status: 400 });
    }
    if (active) {
      const selected = (await registrations()).find(entry => entry.formId === formId);
      if (!selected) throw Object.assign(new Error('The form was not found.'), { status: 404 });
      await getReader().activeForm(selected);
    }
    await withTransaction(getPool(), async db => {
      await db.query("SELECT pg_advisory_xact_lock(hashtext('international-google-forms'))");
      const selected = await db.query('SELECT form_id FROM international_google_forms WHERE form_id=$1', [formId]);
      if (selected.rows.length !== 1) throw Object.assign(new Error('The form was not found.'), { status: 404 });
      if (active) await db.query('UPDATE international_google_forms SET active=false WHERE active=true');
      await db.query('UPDATE international_google_forms SET active=$2 WHERE form_id=$1', [formId, active]);
      await db.query(`INSERT INTO international_reporting_audit(actor_id,action,details)
        VALUES ($1,'google-form-active',$2)`, [actorId, JSON.stringify({ formId, active })]);
    });
  }
  async function describeActiveForm(entry) {
    const form = await getReader().activeForm(entry);
    if (!form) return null;
    return {
      ...form,
      period: responsePeriod({ createTime: now().toISOString() }, entry.period),
      periodMode: entry.period ? 'fixed' : 'submission'
    };
  }
  async function reportsForEmail(email) {
    const entries = await registrations();
    const reports = [];
    let activeForm = null;
    for (const entry of entries) {
      const responses = await getReader().studentResponses(entry, email, entry.period);
      reports.push(...responses.map(response => ({ ...response, source: 'google' })));
      if (entry.active) activeForm = await describeActiveForm(entry);
    }
    return { connected: entries.length > 0, activeForm, reports };
  }
  function verifyStudentAccount(email, coreUserId) {
    if (typeof email !== 'string' || !schoolEmail.test(email.trim()) || !coreUserId) {
      throw new Error('A verified International student is required.');
    }
  }
  async function studentReports(email, coreUserId) {
    verifyStudentAccount(email, coreUserId);
    const profile = await getPool().query(`SELECT id FROM international_students
      WHERE core_user_id=$1 AND kamar_status='Current' AND lower(trim(school_email))=$2 LIMIT 2`,
    [coreUserId, email.trim().toLowerCase()]);
    if (profile.rows.length !== 1) throw new Error('The International student email no longer matches.');
    return reportsForEmail(email);
  }
  async function testStudentReports(email, coreUserId) {
    verifyStudentAccount(email, coreUserId);
    if (env.INTERNATIONAL_TEST_STUDENT_ENABLED !== 'true' || coreUserId !== env.INTERNATIONAL_TEST_STUDENT_CORE_ID) {
      throw new Error('The International test student is not enabled.');
    }
    const profile = await getPool().query(`SELECT s.id FROM international_students s
      JOIN international_test_students t ON t.student_id=s.id AND t.enabled=true
      WHERE s.core_user_id=$1 AND s.kamar_status='Test' AND lower(trim(s.school_email))=$2 LIMIT 2`,
    [coreUserId, email.trim().toLowerCase()]);
    if (profile.rows.length !== 1) throw new Error('The International test student email no longer matches.');
    return reportsForEmail(email);
  }
  async function activeForm() {
    const entry = (await registrations()).find(form => form.active);
    return entry ? describeActiveForm(entry) : null;
  }
  function currentPeriod() {
    return responsePeriod({ createTime: now().toISOString() }, null);
  }
  async function staffReports() {
    const entries = await registrations();
    const reports = [];
    for (const entry of entries) reports.push(...await getReader().staffResponses(entry));
    const emails = [...new Set(reports.map(report => report.studentName)
      .filter(email => typeof email === 'string' && schoolEmail.test(email))
      .map(email => email.toLowerCase()))];
    if (!emails.length) return reports;
    const { rows } = await getPool().query(`SELECT id,first_name,last_name,school_email
      FROM international_students WHERE lower(trim(school_email)) = ANY($1::text[])`, [emails]);
    const matches = new Map();
    for (const row of rows) {
      const email = row.school_email.trim().toLowerCase();
      if (!matches.has(email)) matches.set(email, []);
      matches.get(email).push(row);
    }
    return reports.map(report => {
      const students = matches.get(typeof report.studentName === 'string' ? report.studentName.toLowerCase() : '');
      if (!students || students.length !== 1) return report;
      const student = students[0];
      const name = [student.first_name, student.last_name]
        .filter(value => typeof value === 'string' && value.trim()).map(value => value.trim()).join(' ');
      return { ...report, studentId: student.id, studentName: name || report.studentName };
    });
  }
  return { registrations, register, setActive, studentReports, testStudentReports, activeForm, currentPeriod, staffReports };
}

module.exports = { createInternationalGoogleFormsReader, createInternationalGoogleFormsService, googleFormsEnabled, parseFormId };
