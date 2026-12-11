const express = require('express');
const { cert, getApps, initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore } = require('firebase-admin/firestore');

const AUTH_FAILURES = new Set([
  'auth/argument-error', 'auth/id-token-expired', 'auth/id-token-revoked',
  'auth/invalid-id-token', 'auth/user-disabled', 'auth/user-not-found'
]);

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
    staffReports: () => readStaffReports(getFirestore(app)),
    reviewParentLink: (parentUid, studentUid) => reviewParentLink(getAuth(app), getFirestore(app), parentUid, studentUid)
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

async function readParentReports(db, uid) {
  const link = await db.collection('international_parent_links').doc(uid).get();
  if (!link.exists || link.data().active !== true) return null;
  const studentIds = link.data().studentIds;
  if (!Array.isArray(studentIds) || !studentIds.every((id) => typeof id === 'string' && id.length > 0)) {
    throw new Error('Invalid International parent link.');
  }
  const reports = [];
  for (const studentId of new Set(studentIds)) {
    const snapshot = await db.collection('reports').where('studentId', '==', studentId).get();
    for (const item of snapshot.docs) {
      const report = item.data();
      if (report.studentId !== studentId || report.abgegeben !== true) continue;
      reports.push(reportFields(report));
    }
  }
  return reports;
}

async function readStaffReports(db) {
  const snapshot = await db.collection('reports').get();
  return snapshot.docs.map((item) => {
    const report = item.data();
    return { ...reportFields(report), submitted: report.abgegeben === true };
  });
}

async function reviewParentLink(auth, db, parentUid, studentUid) {
  const [parent, studentDoc, linkDoc] = await Promise.all([
    auth.getUser(parentUid),
    db.collection('users').doc(studentUid).get(),
    db.collection('international_parent_links').doc(parentUid).get()
  ]);
  const student = studentDoc.exists ? studentDoc.data() : null;
  const link = linkDoc.exists ? linkDoc.data() : null;
  if (link && (typeof link.active !== 'boolean' || !Array.isArray(link.studentIds) ||
      !link.studentIds.every((id) => typeof id === 'string' && id.length > 0))) {
    throw new Error('Invalid International parent link.');
  }
  return {
    parent: {
      uid: parent.uid,
      email: typeof parent.email === 'string' ? parent.email : null,
      emailVerified: parent.emailVerified === true,
      disabled: parent.disabled === true
    },
    student: student ? {
      uid: studentUid,
      name: typeof student.name === 'string' ? student.name : null,
      email: typeof student.email === 'string' ? student.email : null,
      role: typeof student.role === 'string' ? student.role : null,
      isActive: typeof student.isActive === 'boolean' ? student.isActive : null
    } : null,
    currentLink: link ? { active: link.active, studentIds: link.studentIds } : null
  };
}

function createInternationalParentRouter({ env = process.env, service } = {}) {
  const router = express.Router();
  let firebase = service;
  router.get('/reports', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (env.INTERNATIONAL_PARENT_API_ENABLED !== 'true') {
      return res.status(503).json({ error: 'International parent access is not available.' });
    }
    const match = /^Bearer ([^\s]+)$/.exec(req.get('Authorization') || '');
    if (!match) return res.status(401).json({ error: 'Parent sign-in required.' });
    let user;
    try {
      if (!firebase) firebase = createFirebaseService(env);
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
    try {
      const reports = await firebase.reports(user.uid);
      if (reports === null) return res.status(403).json({ error: 'This account does not have parent access.' });
      return res.json({ reports });
    } catch (error) {
      console.error('[international-parent] Unable to load parent reports.');
      return res.status(503).json({ error: 'International parent reports are temporarily unavailable.' });
    }
  });
  return router;
}

module.exports = { createInternationalParentRouter, createFirebaseService, readParentReports, readStaffReports, reviewParentLink };
