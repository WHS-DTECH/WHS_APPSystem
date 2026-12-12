const express = require('express');
const path = require('path');
const { cert, getApps, initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore } = require('firebase-admin/firestore');
const { authorisedModuleUser } = require('./moduleIdentity');
const { readAccountReviewQueue, changeAccountReview } = require('./internationalParent');

const validUid = (uid) => typeof uid === 'string' && uid.length > 0 && uid.length <= 128 &&
  !/[\/\x00-\x1f\x7f]/.test(uid) && uid !== '.' && uid !== '..' && !/^__.*__$/.test(uid);

function canReviewAccounts(user) {
  return Boolean(user && (user.roles?.includes('ADMIN') ||
    user.module_roles?.some((role) => ['lead-teacher', 'teacher'].includes(role))));
}

function createLiveAccountReviewService(env) {
  if (env.INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED !== 'true' ||
      !env.INTERNATIONAL_ACCOUNT_REVIEW_SERVICE_ACCOUNT) {
    throw new Error('International account review is not configured.');
  }
  const account = JSON.parse(env.INTERNATIONAL_ACCOUNT_REVIEW_SERVICE_ACCOUNT);
  if (account.project_id !== 'whsinternational' ||
      typeof account.client_email !== 'string' ||
      !/^[a-z0-9-]+@whsinternational\.iam\.gserviceaccount\.com$/.test(account.client_email) ||
      !account.private_key) {
    throw new Error('International account review service account does not match the live project.');
  }
  const name = 'international-account-review-live';
  const app = getApps().find((item) => item.name === name)
    || initializeApp({ credential: cert(account), projectId: 'whsinternational' }, name);
  return {
    accountReviewQueue: () => readAccountReviewQueue(getAuth(app), getFirestore(app)),
    changeAccountReview: (uid, decision, revision, actorId) =>
      changeAccountReview(getFirestore(app), uid, decision, revision, actorId)
  };
}

function createLiveAccountReviewRouter({ env = process.env, authorise = authorisedModuleUser, service } = {}) {
  const router = express.Router();
  let firebase = service;
  const guard = async (req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    if (!req.user?.id || req.user.is_active === false) {
      if (!req.user && req.method === 'GET' && req.path.replace(/\/$/, '') === '/account-reviews') {
        return res.redirect('/auth/google?next=' + encodeURIComponent(req.originalUrl));
      }
      return res.status(401).json({ error: 'Active school sign-in required.' });
    }
    try {
      const user = await authorise(req.user.id, 'international-app');
      if (!canReviewAccounts(user)) {
        return res.status(403).json({ error: 'Your school account cannot access International account reviews.' });
      }
      return next();
    } catch (error) {
      console.error('[international-account-review] Unable to verify access.');
      return res.status(503).json({ error: 'International account review is temporarily unavailable.' });
    }
  };
  const liveOnly = (req, res, next) =>
    env.INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED === 'true' ? next() : next('route');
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

module.exports = { createLiveAccountReviewRouter, createLiveAccountReviewService, canReviewAccounts };
