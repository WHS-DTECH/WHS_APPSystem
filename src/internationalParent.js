const express = require('express');
const crypto = require('crypto');
const path = require('path');
const { cert, getApps, initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');

const AUTH_FAILURES = new Set([
  'auth/argument-error', 'auth/id-token-expired', 'auth/id-token-revoked',
  'auth/invalid-id-token', 'auth/user-disabled', 'auth/user-not-found'
]);

// Pin the test web API key fingerprint so a misconfigured key cannot target the live Firebase project.
const TEST_WEB_KEY_SHA256 = 'fed27ded8dc2b4c17a3be0e78a8a3a2fb35be7cf0f48bb9042d4697668241c1b';
const LIVE_WEB_KEY_SHA256 = '9566365b3d6864712fcc3efc7784d2a7a015d2c35871289a1a89454a13ecb415';

function createFirebaseService(env) {
  const projectId = env.INTERNATIONAL_FIREBASE_PROJECT_ID;
  if (projectId !== 'whs-international-test' || !env.INTERNATIONAL_FIREBASE_SERVICE_ACCOUNT) {
    throw new Error('International Firebase is not configured.');
  }
  const account = JSON.parse(env.INTERNATIONAL_FIREBASE_SERVICE_ACCOUNT);
  if (account.project_id !== projectId || !account.client_email || !account.private_key) {
    throw new Error('International Firebase service account does not match the project.');
  }
  const appName = `international-parent-${projectId}`;
  const app = getApps().find((item) => item.name === appName)
    || initializeApp({ credential: cert(account), projectId }, appName);
  return {
    verifyToken: (token) => getAuth(app).verifyIdToken(token, true),
    reports: (uid) => readParentReports(getFirestore(app), uid),
    parentContent: (uid, kind, language) => readAudienceContent(getFirestore(app), 'parent', uid, kind, language),
    studentContent: (uid, kind, language) => readAudienceContent(getFirestore(app), 'student', uid, kind, language),
    sharedContent: (kind, language) => readSharedContent(getFirestore(app), kind, language),
    audienceAccess: (audience, uid) => readAudienceAccess(getFirestore(app), audience, uid),
    staffReports: () => readStaffReports(getFirestore(app)),
    reportingTracker: () => readReportingTracker(getFirestore(app)),
    content: (kind) => readInternationalContent(getFirestore(app), kind),
    students: () => readInternationalStudents(getFirestore(app)),
    changeContent: (kind, change, actorId) => changeInternationalContent(getFirestore(app), kind, change, actorId),
    studentRecord: (uid) => readStudentRecord(getFirestore(app), uid),
    accountReviewQueue: () => readAccountReviewQueue(getAuth(app), getFirestore(app)),
    changeAccountReview: (uid, decision, revision, actorId) =>
      changeAccountReview(getFirestore(app), uid, decision, revision, actorId),
    studentIdentityLinks: (coreUserId, uid) => readStudentIdentityLinks(getFirestore(app), coreUserId, uid),
    studentReports: (coreUserId) => readOwnStudentReports(getFirestore(app), coreUserId),
    submitStudentReport: (coreUserId, period, report) =>
      submitOwnStudentReport(getFirestore(app), coreUserId, period, report),
    reportingPeriod: () => readReportingPeriod(getFirestore(app)),
    changeReportingPeriod: (action, period, revision, actorId) =>
      changeReportingPeriod(getFirestore(app), action, period, revision, actorId),
    changeStudentIdentityLink: (review, action, actorId, auditId) =>
      changeStudentIdentityLink(getFirestore(app), review, action, actorId, auditId),
    reviewParentLink: (parentUid, studentUid) => reviewParentLink(getAuth(app), getFirestore(app), parentUid, studentUid),
    changeParentLink: (review, action, actorId, auditId) =>
      changeParentLink(getAuth(app), getFirestore(app), review, action, actorId, auditId)
  };
}

function reportFields(report) {
  return {
    studentId: report.studentId,
    studentName: report.schuelerName,
    month: report.monat,
    year: report.jahr,
    report: report.report,
    timestamp: report.timestamp
  };
}

function parentStudentIds(link) {
  if (!link.exists || link.data().active !== true) return null;
  const studentIds = link.data().studentIds;
  if (!Array.isArray(studentIds) || !studentIds.every((id) => typeof id === 'string' && id.length > 0)) {
    throw new Error('Invalid International parent link.');
  }
  return studentIds;
}

async function readParentReports(db, uid, requiredStudentUid = null) {
  return db.runTransaction(async (transaction) => {
    const studentIds = parentStudentIds(await transaction.get(db.collection('international_parent_links').doc(uid)));
    if (!studentIds || (requiredStudentUid && !studentIds.includes(requiredStudentUid))) return null;
    const reports = [];
    for (const studentId of new Set(studentIds)) {
      const snapshot = await transaction.get(db.collection('reports').where('studentId', '==', studentId));
      for (const item of snapshot.docs) {
        const report = item.data();
        if (report.studentId !== studentId || report.abgegeben !== true) continue;
        reports.push(reportFields(report));
      }
    }
    return reports;
  });
}

async function readStaffReports(db) {
  const snapshot = await db.collection('reports')
    .select('studentId', 'schuelerName', 'monat', 'jahr', 'report', 'timestamp', 'abgegeben').get();
  return snapshot.docs.map((item) => {
    const report = item.data();
    return { ...reportFields(report), submitted: report.abgegeben === true };
  });
}

const INTERNATIONAL_CONTENT = {
  information: { document: 'information_page', field: 'paragraphs' },
  activities: { document: 'activity_page', field: 'paragraphs' },
  calendar: { document: 'calendar_page', field: 'events' }
};
const INTERNATIONAL_TRANSLATION_LANGUAGES = new Set([
  'de', 'es', 'fr', 'it', 'ja', 'zh', 'pt', 'nl', 'pl', 'ru', 'ko', 'da', 'hi', 'ar'
]);

function contentSourceDigest(entry) {
  return reviewDigest({ title: entry.title, text: entry.text, start: entry.start ?? null, end: entry.end ?? null });
}

function contentApprovalDigest(entry, translation) {
  return reviewDigest({ source: contentSourceDigest(entry), title: translation.title, text: translation.text });
}

function internationalContentDefinition(kind) {
  const definition = Object.hasOwn(INTERNATIONAL_CONTENT, kind) && INTERNATIONAL_CONTENT[kind];
  if (!definition) throw new Error('Invalid International content type.');
  return definition;
}

function internationalContentState(snapshot, kind) {
  const definition = internationalContentDefinition(kind);
  const updated = snapshot.exists ? snapshot.updateTime : null;
  if (snapshot.exists && (!updated || !Number.isInteger(updated.seconds) || !Number.isInteger(updated.nanoseconds))) {
    throw new Error('Invalid International content version.');
  }
  const entries = snapshot.exists ? snapshot.data()?.[definition.field] : [];
  if (!Array.isArray(entries)) throw new Error('Invalid International content.');
  const ids = new Set();
  const result = entries.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
        typeof entry.id !== 'string' || !entry.id || entry.id.length > 128 || ids.has(entry.id) ||
        typeof entry.title !== 'string' || typeof entry.text !== 'string' ||
        (entry.translationsStale != null && typeof entry.translationsStale !== 'boolean') ||
        (kind === 'calendar' && (typeof entry.start !== 'string' ||
          (entry.end != null && typeof entry.end !== 'string')))) {
      throw new Error('Invalid International content entry.');
    }
    ids.add(entry.id);
    const translations = {};
    if (entry.translations != null) {
      if (typeof entry.translations !== 'object' || Array.isArray(entry.translations)) {
        throw new Error('Invalid International translations.');
      }
      for (const [language, translation] of Object.entries(entry.translations)) {
        if (!/^[a-z]{2}$/.test(language) || !translation ||
            typeof translation !== 'object' || Array.isArray(translation) ||
            (translation.title != null && typeof translation.title !== 'string') ||
            (translation.text != null && typeof translation.text !== 'string')) {
          throw new Error('Invalid International translation.');
        }
        translations[language] = {
          title: translation.title || entry.title,
          text: translation.text || entry.text,
          incomplete: !translation.title || !translation.text
        };
      }
    }
    const drafts = {};
    if (entry.translationReviewDrafts != null) {
      if (typeof entry.translationReviewDrafts !== 'object' || Array.isArray(entry.translationReviewDrafts)) {
        throw new Error('Invalid International translation drafts.');
      }
      for (const [language, draft] of Object.entries(entry.translationReviewDrafts)) {
        if (!INTERNATIONAL_TRANSLATION_LANGUAGES.has(language) || !draft ||
            typeof draft !== 'object' || Array.isArray(draft) ||
            typeof draft.title !== 'string' || !draft.title.trim() || draft.title.length > 200 ||
            typeof draft.text !== 'string' || !draft.text.trim() || draft.text.length > 10000 ||
            typeof draft.sourceDigest !== 'string' || !/^[0-9a-f]{64}$/.test(draft.sourceDigest) ||
            (draft.sourceChanged != null && typeof draft.sourceChanged !== 'boolean')) {
          throw new Error('Invalid International translation draft.');
        }
        drafts[language] = {
          title: draft.title, text: draft.text,
          stale: draft.sourceChanged === true || draft.sourceDigest !== contentSourceDigest(entry)
        };
      }
    }
    const approvals = entry.translationReviewApprovals;
    if (approvals != null && (typeof approvals !== 'object' || Array.isArray(approvals) ||
        Object.entries(approvals).some(([language, digest]) =>
          !INTERNATIONAL_TRANSLATION_LANGUAGES.has(language) ||
          typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)))) {
      throw new Error('Invalid International translation approvals.');
    }
    const reviewedLanguages = Object.keys(approvals || {}).filter((language) =>
      translations[language] && !translations[language].incomplete &&
      approvals[language] === contentApprovalDigest(entry, translations[language]));
    const item = { id: entry.id, title: entry.title, text: entry.text, translations,
      translationDrafts: drafts, reviewedLanguages,
      translationsStale: entry.translationsStale === true };
    if (kind === 'calendar') {
      item.start = entry.start;
      item.end = entry.end ?? null;
    }
    return item;
  });
  if (kind === 'calendar') result.sort((a, b) => a.start.localeCompare(b.start));
  return {
    entries: result,
    revision: reviewDigest({ kind, updated: updated && { seconds: updated.seconds, nanoseconds: updated.nanoseconds } })
  };
}

async function readInternationalContent(db, kind) {
  const definition = internationalContentDefinition(kind);
  return internationalContentState(await db.collection('app_content').doc(definition.document).get(), kind);
}

function validContentChange(kind, change) {
  if (!Object.hasOwn(INTERNATIONAL_CONTENT, kind) || !change || typeof change !== 'object' ||
      typeof change.revision !== 'string' || !/^[0-9a-f]{64}$/.test(change.revision) ||
      !['add', 'edit', 'delete', 'up', 'down', 'translation-draft', 'translation-approve'].includes(change.action) ||
      change.confirmed !== true) return false;
  if (change.action !== 'add' && (typeof change.id !== 'string' || !change.id || change.id.length > 128)) return false;
  if (['translation-draft', 'translation-approve'].includes(change.action)) {
    if (!INTERNATIONAL_TRANSLATION_LANGUAGES.has(change.language)) return false;
    if (change.action === 'translation-approve') return true;
    return typeof change.title === 'string' && Boolean(change.title.trim()) && change.title.length <= 200 &&
      typeof change.text === 'string' && Boolean(change.text.trim()) && change.text.length <= 10000;
  }
  if (kind === 'calendar' && ['up', 'down'].includes(change.action)) return false;
  if (!['add', 'edit'].includes(change.action)) return true;
  if (typeof change.title !== 'string' || !change.title.trim() || change.title.length > 200 ||
      typeof change.text !== 'string' || !change.text.trim() || change.text.length > 10000) return false;
  if (kind !== 'calendar') return true;
  const validDate = (value) => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return false;
    const date = new Date(`${value}:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 16) === value;
  };
  return validDate(change.start) && (change.end == null || change.end === '' ||
    (validDate(change.end) && change.end >= change.start));
}

function applyInternationalContentChange(kind, change, sourceEntries) {
  const newId = crypto.randomUUID();
  const entries = [...sourceEntries];
  const index = change.action === 'add' ? -1 : entries.findIndex((entry) => entry.id === change.id);
  if (change.action !== 'add' && index < 0) throw linkConflict();
  let id = change.id;
  if (change.action === 'add' || change.action === 'edit') {
    const previous = index < 0 ? null : entries[index];
    id = previous ? previous.id : newId;
    const entry = { ...previous, id, title: change.title.trim(), text: change.text.trim() };
    if (kind === 'calendar') {
      entry.start = change.start;
      entry.end = change.end || null;
    }
    if (previous && contentSourceDigest(previous) !== contentSourceDigest(entry)) {
      entry.translationsStale = true;
      if (previous.translationReviewApprovals) entry.translationReviewApprovals = {};
      if (previous.translationReviewDrafts) {
        entry.translationReviewDrafts = Object.fromEntries(Object.entries(previous.translationReviewDrafts)
          .map(([language, draft]) => [language, { ...draft, sourceChanged: true }]));
      }
    }
    if (!previous) entry.translations = {};
    if (previous) entries[index] = entry;
    else entries.push(entry);
  } else if (change.action === 'translation-draft') {
    const entry = entries[index];
    entries[index] = { ...entry, translationReviewDrafts: {
      ...entry.translationReviewDrafts,
      [change.language]: { title: change.title.trim(), text: change.text.trim(), sourceDigest: contentSourceDigest(entry) }
    } };
  } else if (change.action === 'translation-approve') {
    const entry = entries[index];
    const draft = entry.translationReviewDrafts?.[change.language];
    if (!draft || draft.sourceChanged === true || draft.sourceDigest !== contentSourceDigest(entry)) throw linkConflict();
    const drafts = { ...entry.translationReviewDrafts };
    delete drafts[change.language];
    entries[index] = { ...entry,
      translations: { ...entry.translations, [change.language]: { title: draft.title, text: draft.text } },
      translationReviewDrafts: drafts,
      translationReviewApprovals: { ...entry.translationReviewApprovals, [change.language]: contentApprovalDigest(entry, draft) }
    };
  } else if (change.action === 'delete') {
    entries.splice(index, 1);
  } else {
    const target = index + (change.action === 'up' ? -1 : 1);
    if (target < 0 || target >= entries.length) throw linkConflict();
    [entries[index], entries[target]] = [entries[target], entries[index]];
  }
  return { entries, id };
}

async function changeInternationalContent(db, kind, change, actorId) {
  if (!validContentChange(kind, change)) throw new Error('Invalid International content change.');
  const definition = internationalContentDefinition(kind);
  const ref = db.collection('app_content').doc(definition.document);
  const auditRef = db.collection('international_content_audit').doc();
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const state = internationalContentState(snapshot, kind);
    if (state.revision !== change.revision) throw linkConflict();
    const { entries, id } = applyInternationalContentChange(kind, change,
      snapshot.exists ? snapshot.data()[definition.field] : []);
    transaction.set(ref, { [definition.field]: entries }, { merge: true });
    const audit = {
      actorId, kind, action: change.action, entryId: id, confirmed: true,
      createdAt: FieldValue.serverTimestamp()
    };
    if (change.action.startsWith('translation-')) audit.language = change.language;
    transaction.create(auditRef, audit);
  });
}

function studentFields(snapshot, uid) {
  if (!snapshot.exists) return null;
  const student = snapshot.data();
  return {
    uid,
    name: typeof student.name === 'string' ? student.name : null,
    email: typeof student.email === 'string' ? student.email : null,
    role: typeof student.role === 'string' ? student.role : null,
    isActive: typeof student.isActive === 'boolean' ? student.isActive : null
  };
}

async function readStudentRecord(db, uid) {
  return studentFields(await db.collection('users').doc(uid).get(), uid);
}

async function readInternationalStudents(db) {
  const snapshot = await db.collection('users').where('role', '==', 'student')
    .select('name', 'email', 'role', 'isActive').get();
  return snapshot.docs.map((doc) => studentFields(doc, doc.id))
    .filter((student) => student && student.role === 'student')
    .map(({ uid, name, email, isActive }) => ({ uid, name, email, isActive }))
    .sort((a, b) => (a.name || '').localeCompare(b.name || '') || a.uid.localeCompare(b.uid));
}

async function readStudentPreviewRecord(db, uid) {
  if (!validStudentId(uid)) throw new Error('Invalid International student ID.');
  return db.runTransaction(async (transaction) => {
    const student = studentFields(await transaction.get(db.collection('users').doc(uid)), uid);
    if (!student || student.role !== 'student') return null;
    const snapshot = await transaction.get(db.collection('reports').where('studentId', '==', uid));
    const reports = snapshot.docs.map((doc) => doc.data())
      .filter((report) => report.studentId === uid)
      .map((report) => ({ ...reportFields(report), submitted: report.abgegeben === true }));
    return { student: { uid: student.uid, name: student.name, email: student.email, isActive: student.isActive }, reports };
  });
}

function parentRecordFields(snapshot) {
  if (!snapshot.exists) return null;
  return { role: typeof snapshot.data().role === 'string' ? snapshot.data().role : null };
}

function linkFields(snapshot) {
  if (!snapshot.exists) return null;
  const link = snapshot.data();
  if (!link || typeof link.active !== 'boolean' || !Array.isArray(link.studentIds) ||
      !link.studentIds.every((id) => typeof id === 'string' && id.length > 0)) {
    throw new Error('Invalid International parent link.');
  }
  return { active: link.active, studentIds: link.studentIds };
}

async function parentFields(auth, uid) {
  let parent;
  try { parent = await auth.getUser(uid); }
  catch (error) {
    if (error.code === 'auth/user-not-found') return null;
    throw error;
  }
  return {
    uid: parent.uid,
    email: typeof parent.email === 'string' ? parent.email : null,
    emailVerified: parent.emailVerified === true,
    disabled: parent.disabled === true
  };
}

async function reviewParentLink(auth, db, parentUid, studentUid) {
  const [parent, parentDoc, studentDoc, linkDoc] = await Promise.all([
    parentFields(auth, parentUid),
    db.collection('users').doc(parentUid).get(),
    db.collection('users').doc(studentUid).get(),
    db.collection('international_parent_links').doc(parentUid).get()
  ]);
  return {
    parent,
    parentRecord: parentRecordFields(parentDoc),
    student: studentFields(studentDoc, studentUid),
    currentLink: linkFields(linkDoc)
  };
}

function linkConflict() {
  return Object.assign(new Error('International link review is no longer current.'), { code: 'link-review-conflict' });
}

function reviewDigest(value) {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

const validCoreId = (id) => typeof id === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id);
const validStudentId = (id) => typeof id === 'string' && id.length > 0 && id.length <= 128 &&
  !/[\/\x00-\x1f\x7f]/.test(id) && id !== '.' && id !== '..' && !/^__.*__$/.test(id);

const ACCOUNT_REVIEW_DECISIONS = new Set([
  'current-student', 'former-student', 'parent-caregiver', 'other', 'needs-review'
]);

function accountReviewState(snapshot) {
  if (!snapshot.exists || !validStudentId(snapshot.id)) throw new Error('Invalid International account review.');
  const decision = snapshot.data()?.decision;
  const updated = snapshot.updateTime;
  if ((decision !== 'pending' && !ACCOUNT_REVIEW_DECISIONS.has(decision)) ||
      !updated || !Number.isInteger(updated.seconds) || !Number.isInteger(updated.nanoseconds)) {
    throw new Error('Invalid International account review state.');
  }
  return {
    uid: snapshot.id, decision,
    revision: reviewDigest({ uid: snapshot.id, decision, seconds: updated.seconds, nanoseconds: updated.nanoseconds })
  };
}

async function readAccountReviewQueue(auth, db) {
  const snapshot = await db.collection('international_account_reviews').get();
  return Promise.all(snapshot.docs.map(async (doc) => {
    const state = accountReviewState(doc);
    const [account, historical] = await Promise.all([
      parentFields(auth, state.uid), readStudentRecord(db, state.uid)
    ]);
    return { ...state, account, historical };
  }));
}

async function changeAccountReview(db, uid, decision, revision, actorId) {
  if (!validStudentId(uid) || !ACCOUNT_REVIEW_DECISIONS.has(decision) ||
      typeof revision !== 'string' || !/^[0-9a-f]{64}$/.test(revision) ||
      typeof actorId !== 'string' || !actorId) {
    throw new Error('Invalid International account review change.');
  }
  const ref = db.collection('international_account_reviews').doc(uid);
  const audit = db.collection('international_account_review_audit').doc();
  await db.runTransaction(async (transaction) => {
    const current = await transaction.get(ref);
    if (!current.exists || accountReviewState(current).revision !== revision) throw linkConflict();
    const previousDecision = current.data().decision;
    transaction.update(ref, { decision, reviewedBy: actorId, reviewedAt: FieldValue.serverTimestamp() });
    transaction.create(audit, {
      uid, previousDecision, decision, actorId, timestamp: FieldValue.serverTimestamp()
    });
  });
}

function studentIdentityLink(snapshot, field) {
  if (!snapshot.exists) return null;
  const data = snapshot.data();
  const valid = field === 'coreUserId' ? validCoreId(data?.[field]) : validStudentId(data?.[field]);
  if (!data || typeof data.active !== 'boolean' || !valid ||
      (data.revision !== undefined && (typeof data.revision !== 'string' || !data.revision))) {
    throw new Error('Invalid International student identity link.');
  }
  const link = { [field]: data[field], active: data.active };
  if (data.revision !== undefined) link.revision = data.revision;
  return link;
}

async function readStudentIdentityLinks(db, coreUserId, studentUid) {
  const studentDoc = await db.collection('international_student_links_by_student').doc(studentUid).get();
  const studentLink = studentIdentityLink(studentDoc, 'coreUserId');
  const resolvedCoreId = coreUserId || studentLink?.coreUserId || null;
  if (resolvedCoreId && !validCoreId(resolvedCoreId)) throw new Error('Invalid International school account ID.');
  const schoolLink = resolvedCoreId
    ? studentIdentityLink(await db.collection('international_student_links_by_core').doc(resolvedCoreId).get(), 'studentUid')
    : null;
  return { coreUserId: resolvedCoreId, schoolLink, studentLink };
}

const reportMonths = new Set([
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
]);
const validReportingPeriod = (period) => period && reportMonths.has(period.month) &&
  typeof period.year === 'string' && /^\d{4}$/.test(period.year);

function reportingPeriod(snapshot) {
  if (!snapshot.exists || snapshot.data().reports_active === false) return null;
  const config = snapshot.data();
  const year = String(config.active_year ?? '');
  if (config.reports_active !== true || !reportMonths.has(config.active_month) || !/^\d{4}$/.test(year)) {
    throw new Error('Invalid International reporting configuration.');
  }
  return { month: config.active_month, year };
}

function reportingState(snapshot) {
  const period = reportingPeriod(snapshot);
  const updated = snapshot.exists ? snapshot.updateTime : null;
  if (snapshot.exists && (!updated || !Number.isInteger(updated.seconds) || !Number.isInteger(updated.nanoseconds))) {
    throw new Error('Invalid International reporting configuration version.');
  }
  return {
    period,
    revision: reviewDigest({ period, updated: updated && { seconds: updated.seconds, nanoseconds: updated.nanoseconds } })
  };
}

async function readReportingPeriod(db) {
  return reportingState(await db.collection('system_settings').doc('reports_config').get());
}

async function readReportingTracker(db) {
  return db.runTransaction(async (transaction) => {
    const config = await transaction.get(db.collection('system_settings').doc('reports_config'));
    const period = reportingPeriod(config);
    if (!period) return { period: null, students: [] };
    const studentsQuery = db.collection('users').where('role', '==', 'student')
      .select('name', 'role', 'isActive');
    const reportsQuery = db.collection('reports').where('monat', '==', period.month)
      .select('studentId', 'jahr', 'abgegeben');
    const [students, reports] = await Promise.all([
      transaction.get(studentsQuery), transaction.get(reportsQuery)
    ]);
    const byStudent = new Map();
    const addStatus = (uid, status) => {
      const entries = byStudent.get(uid) || [];
      entries.push(status);
      byStudent.set(uid, entries);
    };
    const prefix = `rep_${period.month}_${period.year}_`;
    for (const doc of reports.docs) {
      const report = doc.data();
      const idStudent = doc.id.startsWith(prefix) ? doc.id.slice(prefix.length) : '';
      const fieldStudent = typeof report.studentId === 'string' ? report.studentId : '';
      const samePeriod = String(report.jahr) === period.year;
      if (samePeriod && fieldStudent) {
        addStatus(fieldStudent, idStudent && idStudent !== fieldStudent ? undefined : report.abgegeben);
      }
      if (idStudent && (!samePeriod || idStudent !== fieldStudent)) addStatus(idStudent, undefined);
    }
    return {
      period,
      students: students.docs.map((doc) => studentFields(doc, doc.id))
        .filter((student) => student && student.role === 'student' && student.isActive === true)
        .map((student) => {
          const entries = byStudent.get(student.uid) || [];
          let status = 'not-submitted';
          if (entries.length > 1 || (entries.length === 1 && typeof entries[0] !== 'boolean')) {
            status = 'needs-review';
          } else if (entries[0] === true) {
            status = 'submitted';
          }
          return { uid: student.uid, name: student.name, status };
        })
        .sort((a, b) => (a.name || '').localeCompare(b.name || '') || a.uid.localeCompare(b.uid))
    };
  });
}

async function changeReportingPeriod(db, action, period, revision, actorId) {
  if (!['open', 'close'].includes(action) || typeof revision !== 'string' || !/^[0-9a-f]{64}$/.test(revision) ||
      (action === 'open' && !validReportingPeriod(period))) {
    throw new Error('Invalid International reporting period change.');
  }
  const configRef = db.collection('system_settings').doc('reports_config');
  const auditRef = db.collection('international_reporting_period_audit').doc();
  await db.runTransaction(async (transaction) => {
    const state = reportingState(await transaction.get(configRef));
    if (state.revision !== revision || (action === 'open' ? !!state.period : !state.period)) throw linkConflict();
    const target = action === 'open' ? period : state.period;
    transaction.set(configRef, {
      reports_active: action === 'open',
      active_month: action === 'open' ? target.month : '',
      active_year: action === 'open' ? target.year : ''
    }, { merge: true });
    transaction.create(auditRef, {
      actorId, action, month: target.month, year: target.year,
      confirmed: true, createdAt: FieldValue.serverTimestamp()
    });
  });
}

async function studentAccess(transaction, db, coreUserId) {
  if (!validCoreId(coreUserId)) throw new Error('Invalid International school account ID.');
  const core = studentIdentityLink(
    await transaction.get(db.collection('international_student_links_by_core').doc(coreUserId)), 'studentUid');
  if (!core?.active) return null;
  const [reverseDoc, studentDoc] = await Promise.all([
    transaction.get(db.collection('international_student_links_by_student').doc(core.studentUid)),
    transaction.get(db.collection('users').doc(core.studentUid))
  ]);
  const reverse = studentIdentityLink(reverseDoc, 'coreUserId');
  const student = studentFields(studentDoc, core.studentUid);
  if (!reverse?.active || reverse.coreUserId !== coreUserId ||
      !student || student.role !== 'student' || student.isActive !== true) return null;
  return student;
}

function validAudienceContentRequest(kind, language) {
  return Object.hasOwn(INTERNATIONAL_CONTENT, kind) &&
    (language === 'en' || INTERNATIONAL_TRANSLATION_LANGUAGES.has(language));
}

async function audienceAccess(transaction, db, audience, uid) {
  if (audience === 'parent') {
    const students = parentStudentIds(await transaction.get(db.collection('international_parent_links').doc(uid)));
    return students && students.length > 0 ? students : null;
  }
  if (audience === 'student') return studentAccess(transaction, db, uid);
  throw new Error('Invalid International audience.');
}

async function readAudienceAccess(db, audience, uid) {
  return db.runTransaction(async (transaction) => Boolean(await audienceAccess(transaction, db, audience, uid)));
}

function projectAudienceContent(state, kind, language) {
  return {
    entries: state.entries.map((entry) => {
      const reviewed = language !== 'en' && entry.reviewedLanguages.includes(language);
      const text = reviewed ? entry.translations[language] : entry;
      const item = { title: text.title, text: text.text, language: reviewed ? language : 'en' };
      if (kind === 'calendar') {
        item.start = entry.start;
        item.end = entry.end;
      }
      return item;
    })
  };
}

async function readSharedContent(db, kind, language) {
  if (!validAudienceContentRequest(kind, language)) throw new Error('Invalid International content request.');
  const definition = internationalContentDefinition(kind);
  const snapshot = await db.collection('app_content').doc(definition.document).get();
  return projectAudienceContent(internationalContentState(snapshot, kind), kind, language);
}

function internationalSharedContentAvailable(env) {
  return env.INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED === 'true' &&
    env.INTERNATIONAL_SHARED_CONTENT_DISABLED !== 'true';
}

async function sendSharedInternationalContent(req, res, getService, env) {
  if (!internationalSharedContentAvailable(env)) return res.status(503).json({ error: 'International content is not available.' });
  if (!validAudienceContentRequest(req.params.kind, req.query.language)) return res.status(400).json({ error: 'Select a valid content type and language.' });
  try {
    return res.json(await getService().sharedContent(req.params.kind, req.query.language));
  } catch (error) {
    console.error('[international] Unable to load shared content.');
    return res.status(503).json({ error: 'International content is temporarily unavailable.' });
  }
}

async function readAudienceContent(db, audience, uid, kind, language) {
  if (!['parent', 'student'].includes(audience) || !validAudienceContentRequest(kind, language)) {
    throw new Error('Invalid International content request.');
  }
  return db.runTransaction(async (transaction) => {
    const authorised = await audienceAccess(transaction, db, audience, uid);
    if (!authorised) return null;
    const definition = internationalContentDefinition(kind);
    const snapshot = await transaction.get(db.collection('app_content').doc(definition.document));
    const state = internationalContentState(snapshot, kind);
    return projectAudienceContent(state, kind, language);
  });
}

async function readOwnStudentReports(db, coreUserId) {
  return db.runTransaction(async (transaction) => {
    const student = await studentAccess(transaction, db, coreUserId);
    if (!student) return null;
    const [config, reports] = await Promise.all([
      transaction.get(db.collection('system_settings').doc('reports_config')),
      transaction.get(db.collection('reports').where('studentId', '==', student.uid))
    ]);
    const period = reportingPeriod(config);
    const history = reports.docs.map((doc) => doc.data())
      .filter((report) => report.studentId === student.uid && report.abgegeben === true)
      .sort((a, b) => (Number.isFinite(b.timestamp) ? b.timestamp : 0) -
        (Number.isFinite(a.timestamp) ? a.timestamp : 0))
      .map(reportFields);
    const currentId = period && `rep_${period.month}_${period.year}_${student.uid}`;
    const submitted = Boolean(currentId && reports.docs.some((doc) =>
      doc.id === currentId && doc.data().studentId === student.uid && doc.data().abgegeben === true));
    return { period, submitted, reports: history };
  });
}

async function submitOwnStudentReport(db, coreUserId, requestedPeriod, report) {
  return db.runTransaction(async (transaction) => {
    const student = await studentAccess(transaction, db, coreUserId);
    if (!student) return null;
    const config = await transaction.get(db.collection('system_settings').doc('reports_config'));
    const period = reportingPeriod(config);
    if (!period || period.month !== requestedPeriod.month || period.year !== requestedPeriod.year) throw linkConflict();
    const reportId = `rep_${period.month}_${period.year}_${student.uid}`;
    const ref = db.collection('reports').doc(reportId);
    const [previous, reports] = await Promise.all([
      transaction.get(ref),
      transaction.get(db.collection('reports').where('studentId', '==', student.uid))
    ]);
    if (reports.docs.some((doc) => {
      const data = doc.data();
      return doc.id !== reportId &&
        data.monat === period.month && String(data.jahr) === period.year;
    })) throw linkConflict();
    if (previous.exists) {
      const data = previous.data();
      if (data.studentId !== student.uid || data.monat !== period.month ||
          String(data.jahr) !== period.year || data.abgegeben !== false) throw linkConflict();
    }
    transaction.set(ref, {
      studentId: student.uid, schuelerName: student.name || 'Student', monat: period.month,
      jahr: period.year, report, abgegeben: true, timestamp: Date.now()
    }, { merge: true });
    return { submitted: true };
  });
}

async function changeStudentIdentityLink(db, review, action, actorId, auditId) {
  const { coreUserId, studentUid, schoolLinkHash, studentLinkHash, studentHash } = review;
  if (!validCoreId(coreUserId) || !validStudentId(studentUid) || !['approve', 'revoke'].includes(action)) {
    throw new Error('Invalid International student link change.');
  }
  const coreRef = db.collection('international_student_links_by_core').doc(coreUserId);
  const studentLinkRef = db.collection('international_student_links_by_student').doc(studentUid);
  const studentRef = db.collection('users').doc(studentUid);
  const auditRef = db.collection('international_student_link_audit').doc(auditId);
  return db.runTransaction(async (transaction) => {
    const [coreDoc, studentLinkDoc, studentDoc, auditDoc] = await Promise.all([
      transaction.get(coreRef), transaction.get(studentLinkRef), transaction.get(studentRef), transaction.get(auditRef)
    ]);
    const schoolLink = studentIdentityLink(coreDoc, 'studentUid');
    const studentLink = studentIdentityLink(studentLinkDoc, 'coreUserId');
    if (auditDoc.exists || reviewDigest(schoolLink) !== schoolLinkHash ||
        reviewDigest(studentLink) !== studentLinkHash) throw linkConflict();
    if (action === 'approve') {
      const currentStudent = studentFields(studentDoc, studentUid);
      if (schoolLink?.active || studentLink?.active || !currentStudent || reviewDigest(currentStudent) !== studentHash ||
          currentStudent.role !== 'student' || currentStudent.isActive !== true) throw linkConflict();
      transaction.set(coreRef, { studentUid, active: true, revision: auditId });
      transaction.set(studentLinkRef, { coreUserId, active: true, revision: auditId });
    } else {
      if (!schoolLink?.active || !studentLink?.active || schoolLink.studentUid !== studentUid ||
          studentLink.coreUserId !== coreUserId) throw linkConflict();
      transaction.update(coreRef, { active: false, revision: auditId });
      transaction.update(studentLinkRef, { active: false, revision: auditId });
    }
    transaction.create(auditRef, {
      actorId, coreUserId, studentUid, action, reviewConfirmed: true,
      identityVerified: action === 'approve', createdAt: FieldValue.serverTimestamp()
    });
    return { active: action === 'approve' };
  });
}

async function changeParentLink(auth, db, review, action, actorId, auditId) {
  const { parentUid, studentUid, parentHash, parentRecordHash, studentHash, linkHash } = review;
  if (action !== 'approve' && action !== 'revoke') throw new Error('Invalid International link action.');
  if (action === 'approve') {
    const currentParent = await parentFields(auth, parentUid);
    const email = currentParent?.email?.trim().toLowerCase();
    if (parentUid === studentUid || !currentParent || reviewDigest(currentParent) !== parentHash ||
        !currentParent.emailVerified || currentParent.disabled || !email || email.endsWith('@westlandhigh.school.nz')) {
      throw linkConflict();
    }
  }
  const linkRef = db.collection('international_parent_links').doc(parentUid);
  const studentRef = db.collection('users').doc(studentUid);
  const parentRef = db.collection('users').doc(parentUid);
  const auditRef = db.collection('international_parent_link_audit').doc(auditId);
  return db.runTransaction(async (transaction) => {
    const [linkDoc, studentDoc, parentDoc, auditDoc] = await Promise.all([
      transaction.get(linkRef), transaction.get(studentRef), transaction.get(parentRef), transaction.get(auditRef)
    ]);
    const previous = linkFields(linkDoc);
    if (auditDoc.exists || reviewDigest(previous) !== linkHash) throw linkConflict();
    const ids = previous?.studentIds || [];
    let next;
    if (action === 'approve') {
      const currentStudent = studentFields(studentDoc, studentUid);
      const currentParentRecord = parentRecordFields(parentDoc);
      if (!currentStudent || reviewDigest(currentStudent) !== studentHash ||
          reviewDigest(currentParentRecord) !== parentRecordHash ||
          (currentParentRecord && currentParentRecord.role !== 'parent') ||
          currentStudent.role !== 'student' || currentStudent.isActive !== true ||
          (previous?.active && ids.includes(studentUid)) ||
          (previous && !previous.active && ids.some((id) => id !== studentUid))) throw linkConflict();
      next = { active: true, studentIds: ids.includes(studentUid) ? ids : [...ids, studentUid] };
    } else {
      if (!previous || !ids.includes(studentUid)) throw linkConflict();
      const remaining = ids.filter((id) => id !== studentUid);
      next = { active: previous.active && remaining.length > 0, studentIds: remaining };
    }
    transaction.set(linkRef, next, { merge: true });
    transaction.create(auditRef, {
      actorId, parentUid, studentUid, action, previous, next,
      reviewConfirmed: true, relationshipVerified: action === 'approve', createdAt: FieldValue.serverTimestamp()
    });
    return next;
  });
}

function internationalParentWebConfig(env, live, webKeyHash) {
  const apiEnabled = live
    ? env.INTERNATIONAL_PARENT_API_LIVE_ENABLED === 'true' && env.INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED === 'true'
    : env.INTERNATIONAL_PARENT_API_ENABLED === 'true';
  const rawKey = live ? env.INTERNATIONAL_FIREBASE_LIVE_WEB_API_KEY : env.INTERNATIONAL_FIREBASE_TEST_WEB_API_KEY;
  const apiKey = typeof rawKey === 'string' ? rawKey.trim() : '';
  const projectId = live ? 'whsinternational' : 'whs-international-test';
  const webEnabled = live ? env.INTERNATIONAL_PARENT_WEB_LIVE_ENABLED : env.INTERNATIONAL_PARENT_WEB_ENABLED;
  if (!apiEnabled || webEnabled !== 'true' ||
      (!live && env.INTERNATIONAL_FIREBASE_PROJECT_ID !== projectId) || !apiKey ||
      crypto.createHash('sha256').update(apiKey).digest('hex') !== webKeyHash) return null;
  return { apiKey, authDomain: `${projectId}.firebaseapp.com`, projectId };
}

function internationalParentLiveWebAvailable(env) {
  return Boolean(internationalParentWebConfig(env, true, LIVE_WEB_KEY_SHA256));
}

function internationalParentProfilesEnabled(env) {
  return env.INTERNATIONAL_PARENT_PROFILE_ENABLED === 'true' &&
    env.INTERNATIONAL_POSTGRES_REPORTS_ENABLED === 'true' &&
    env.INTERNATIONAL_POSTGRES_CONTENT_ENABLED === 'true';
}

const parentPagePolicy = "default-src 'none'; script-src 'self' https://www.gstatic.com https://apis.google.com; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self' https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://www.googleapis.com https://apis.google.com https://www.gstatic.com; frame-src https://accounts.google.com https://whsinternational.firebaseapp.com https://whs-international-test.firebaseapp.com; img-src 'self' https://*.googleusercontent.com data: blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function createInternationalHome({ env = process.env, webKeyHash = LIVE_WEB_KEY_SHA256 } = {}) {
  return (req, res) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': parentPagePolicy,
      'Cross-Origin-Opener-Policy': 'same-origin-allow-popups' });
    res.render('international-home', {
      schoolUser: req.user || null,
      parentAvailable: Boolean(internationalParentWebConfig(env, true, webKeyHash)),
      parentPreview: false,
      parentGoogleEnabled: env.INTERNATIONAL_PARENT_GOOGLE_ENABLED === 'true',
      parentProfilesEnabled: internationalParentProfilesEnabled(env),
      calendarEnabled: env.INTERNATIONAL_GOOGLE_CALENDAR_ENABLED === 'true',
      contentEnabled: internationalSharedContentAvailable(env)
    });
  };
}

function createInternationalParentRouter({ env = process.env, service, live = false, liveServiceFactory, calendarService,
  webKeyHash = live ? LIVE_WEB_KEY_SHA256 : TEST_WEB_KEY_SHA256 } = {}) {
  const router = express.Router();
  let firebase = service;
  const apiEnabled = () => live
    ? env.INTERNATIONAL_PARENT_API_LIVE_ENABLED === 'true' && env.INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED === 'true'
    : env.INTERNATIONAL_PARENT_API_ENABLED === 'true';
  if (live) router.use((req, res, next) =>
    env.INTERNATIONAL_PARENT_API_LIVE_ENABLED === 'true' ? next() : next('router'));
  const webConfig = () => internationalParentWebConfig(env, live, webKeyHash);
  const contentEnabled = () => live
    ? env.INTERNATIONAL_PARENT_CONTENT_LIVE_ENABLED === 'true'
    : env.INTERNATIONAL_AUDIENCE_CONTENT_ENABLED === 'true' &&
      env.INTERNATIONAL_FIREBASE_PROJECT_ID === 'whs-international-test';
  router.get(['/signin', '/signin.js', '/signin.css', '/web-config'], (req, res) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    const config = webConfig();
    if (!config) return res.status(503).json({ error: 'International parent sign-in is not available.' });
    if (req.path === '/web-config') return res.json(config);
    if (req.path === '/signin.js') return res.sendFile(path.join(__dirname, '..', 'public', 'international-parent-signin.js'));
    if (req.path === '/signin.css') return res.sendFile(path.join(__dirname, '..', 'public', 'international-parent-signin.css'));
    res.set('Content-Security-Policy', parentPagePolicy);
    res.set('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    return res.render('international-parent-signin', { title: live ? 'International parent sign-in' : 'International parent sign-in (test)', activeRole: null, live,
      home: false, parentAvailable: true, contentEnabled: contentEnabled(),
      parentGoogleEnabled: env.INTERNATIONAL_PARENT_GOOGLE_ENABLED === 'true',
      parentProfilesEnabled: live && internationalParentProfilesEnabled(env),
      calendarEnabled: live && env.INTERNATIONAL_GOOGLE_CALENDAR_ENABLED === 'true' });
  });
  router.get('/content.js', (req, res) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    if (!webConfig() || !contentEnabled()) {
      return res.status(503).json({ error: 'International content is not available.' });
    }
    return res.sendFile(path.join(__dirname, '..', 'public', 'international-audience-content.js'));
  });
  router.use(['/reports', '/students', '/content', '/map', '/shared-map', '/shared'], async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!apiEnabled()) {
      return res.status(503).json({ error: 'International parent access is not available.' });
    }
    const match = /^Bearer ([^\s]+)$/.exec(req.get('Authorization') || '');
    if (!match) return res.status(401).json({ error: 'Parent sign-in required.' });
    let user;
    try {
      if (!firebase) firebase = live ? liveServiceFactory(env) : createFirebaseService(env);
      user = await firebase.verifyToken(match[1]);
    } catch (error) {
      if (AUTH_FAILURES.has(error.code)) return res.status(401).json({ error: 'Parent sign-in is invalid or expired.' });
      console.error('[international-parent] Firebase authentication unavailable.');
      return res.status(503).json({ error: 'International parent access is temporarily unavailable.' });
    }
    const email = typeof user.email === 'string' ? user.email.trim().toLowerCase() : '';
    if (typeof user.uid !== 'string' || !user.uid || user.uid.includes('/') || user.email_verified !== true || !email || email.endsWith('@westlandhigh.school.nz')) {
      return res.status(403).json({ error: 'This account does not have parent access.' });
    }
    req.internationalParentUid = user.uid;
    req.internationalParentEmail = email;
    return next();
  });
  router.get('/reports', async (req, res) => {
    try {
      const reports = await firebase.reports(req.internationalParentUid, null, req.internationalParentEmail);
      if (reports === null) return res.status(403).json({ error: 'This account does not have parent access.' });
      return res.json({ reports });
    } catch (error) {
      console.error('[international-parent] Unable to load parent reports.');
      return res.status(503).json({ error: 'International parent reports are temporarily unavailable.' });
    }
  });
  router.get('/students', async (req, res) => {
    if (!live || !internationalParentProfilesEnabled(env)) {
      return res.status(503).json({ error: 'Parent student profiles are not available.' });
    }
    try {
      const students = await firebase.parentStudents(req.internationalParentUid, null, req.internationalParentEmail);
      if (!students) return res.status(403).json({ error: 'This account does not have parent access.' });
      return res.json({ students });
    } catch (error) {
      console.error('[international-parent] Unable to load parent student profiles.');
      return res.status(503).json({ error: 'Student profiles are temporarily unavailable.' });
    }
  });
  router.get('/shared-map', (req, res) =>
    res.sendFile(path.join(__dirname, 'international-school-map.jpg'), { cacheControl: false }));
  router.get('/shared/calendar', async (req, res) => {
    const calendar = require('./internationalCalendarRoutes');
    if (!live || !calendar.enabled(env)) return res.status(503).json({ error: 'International Google Calendar is not available.' });
    try {
      if (!await firebase.audienceAccess('parent', req.internationalParentUid, req.internationalParentEmail)) {
        return res.status(403).json({ error: 'This account does not have parent access.' });
      }
      return calendar.sendCalendar(req, res, calendarService);
    } catch (error) {
      console.error('[international-parent] Unable to verify calendar access.');
      return res.status(503).json({ error: 'International calendar access is temporarily unavailable.' });
    }
  });
  router.get('/shared/content/:kind', (req, res) =>
    sendSharedInternationalContent(req, res, () => firebase, live ? env : {}));
  router.get('/content/:kind', async (req, res) => {
    if (!contentEnabled()) {
      return res.status(503).json({ error: 'International content is not available.' });
    }
    if (!validAudienceContentRequest(req.params.kind, req.query.language)) {
      return res.status(400).json({ error: 'Select a valid content type and language.' });
    }
    try {
      const content = await firebase.parentContent(req.internationalParentUid, req.params.kind, req.query.language, req.internationalParentEmail);
      if (!content) return res.status(403).json({ error: 'This account does not have parent access.' });
      return res.json(content);
    } catch (error) {
      console.error('[international-parent] Unable to load content.');
      return res.status(503).json({ error: 'International content is temporarily unavailable.' });
    }
  });
  router.get('/map', async (req, res) => {
    if (!contentEnabled()) {
      return res.status(503).json({ error: 'International map is not available.' });
    }
    try {
      if (!await firebase.audienceAccess('parent', req.internationalParentUid, req.internationalParentEmail)) {
        return res.status(403).json({ error: 'This account does not have parent access.' });
      }
      return res.sendFile(path.join(__dirname, 'international-school-map.jpg'), { cacheControl: false });
    } catch (error) {
      console.error('[international-parent] Unable to load map.');
      return res.status(503).json({ error: 'International map is temporarily unavailable.' });
    }
  });
  return router;
}

module.exports = { createInternationalHome, createInternationalParentRouter, createFirebaseService, internationalParentLiveWebAvailable, internationalParentProfilesEnabled, parentPagePolicy, readParentReports, readStaffReports, readReportingTracker, readInternationalContent, readAudienceContent, readSharedContent, readAudienceAccess, validAudienceContentRequest, internationalSharedContentAvailable, sendSharedInternationalContent, changeInternationalContent, validContentChange, internationalContentState, projectAudienceContent, applyInternationalContentChange, readStudentRecord, readInternationalStudents, readStudentPreviewRecord, readAccountReviewQueue, changeAccountReview, readStudentIdentityLinks, readOwnStudentReports, submitOwnStudentReport, readReportingPeriod, changeReportingPeriod, validReportingPeriod, changeStudentIdentityLink, reviewParentLink, changeParentLink, reviewDigest };
