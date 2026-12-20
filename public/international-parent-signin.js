import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js';
import {
  getAuth, setPersistence, inMemoryPersistence, signInWithEmailAndPassword, signInWithPopup, GoogleAuthProvider,
  sendEmailVerification, sendPasswordResetEmail, reload, signOut
} from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js';

const emailInput = document.getElementById('parent-email');
const passwordInput = document.getElementById('parent-password');
const login = document.getElementById('parent-login');
const googleLogin = document.getElementById('parent-google-login');
const resetPassword = document.getElementById('parent-reset-password');
const signinPanel = document.getElementById('parent-signin');
const live = signinPanel.dataset.live === 'true';
const accountPanel = document.getElementById('parent-account');
const emailDisplay = document.getElementById('parent-email-display');
const verification = document.getElementById('parent-verification');
const sendVerification = document.getElementById('parent-send-verification');
const checkVerification = document.getElementById('parent-check-verification');
const loadReports = document.getElementById('parent-load-reports');
const loadStudents = document.getElementById('parent-load-students');
const studentView = document.getElementById('parent-student-view');
const studentList = document.getElementById('parent-students-list');
const studentsBack = document.getElementById('parent-students-back');
const logout = document.getElementById('parent-signout');
const status = document.getElementById('parent-status');
const reportsPanel = document.getElementById('parent-reports');
const reportList = document.getElementById('parent-report-list');
const loginLayout = document.getElementById('international-login-layout');
const campusBackground = document.getElementById('international-campus-background');
const loginStatus = document.getElementById('parent-login-status');
const dashboardStatus = document.getElementById('parent-dashboard-status');
const dashboardTiles = document.getElementById('parent-dashboard-tiles');
const parentSettings = document.getElementById('parent-settings');
const openSettings = document.getElementById('parent-open-settings');
const closeSettings = document.getElementById('parent-close-settings');
const contentBack = document.getElementById('parent-content-back');
const reportsBack = document.getElementById('parent-reports-back');
const reportView = document.getElementById('parent-report-view');
const parentContentButtons = document.querySelectorAll('[data-parent-content]');
let auth;
let user = null;
let busy = false;
const contentPanel = document.getElementById('audience-content');
const contentViewer = contentPanel ? window.createInternationalContentViewer({
  baseUrl: loginLayout ? '/international-parent/shared' : '/international-parent',
  calendarUrl: '/international-parent/shared/calendar',
  sharedMapUrl: '/international-parent/shared-map',
  authorization: async () => {
    if (!user || !user.emailVerified) throw new Error('Verified parent sign-in required.');
    return user.getIdToken(true);
  }
}) : null;

function controls() {
  login.disabled = !auth || busy;
  if (googleLogin) googleLogin.disabled = !auth || busy;
  resetPassword.disabled = !auth || busy;
  emailInput.disabled = busy || Boolean(user);
  passwordInput.disabled = busy || Boolean(user);
  for (const button of [sendVerification, checkVerification, loadReports, logout]) button.disabled = busy;
  if (loadStudents) loadStudents.disabled = busy;
}

function clearReports() {
  reportList.replaceChildren();
  reportsPanel.hidden = true;
  if (contentViewer) contentViewer.reset();
  if (studentView) studentView.hidden = true;
  if (studentList) studentList.replaceChildren();
}

function showAccount() {
  signinPanel.hidden = Boolean(user);
  accountPanel.hidden = !user;
  verification.hidden = !user || user.emailVerified === true;
  loadReports.hidden = !user || user.emailVerified !== true;
  if (loadStudents) loadStudents.hidden = !user || user.emailVerified !== true;
  if (contentPanel) contentPanel.hidden = !user || user.emailVerified !== true || Boolean(loginLayout);
  if (!user && parentSettings && dashboardTiles) {
    parentSettings.hidden = true;
    dashboardTiles.hidden = false;
    if (reportView) reportView.hidden = true;
  }
  if (loginLayout && campusBackground && loginStatus && dashboardStatus) {
    loginLayout.hidden = Boolean(user);
    campusBackground.hidden = Boolean(user);
    document.body.classList.toggle('international-parent-signed-in', Boolean(user));
    document.documentElement.classList.toggle('international-parent-session', Boolean(user));
    (user ? dashboardStatus : loginStatus).append(status);
    for (const button of parentContentButtons) {
      button.disabled = !user || user.emailVerified !== true || !contentPanel ||
        (button.dataset.parentContent !== 'map' && dashboardTiles.dataset.contentEnabled !== 'true');
    }
  }
  emailDisplay.textContent = user ? `Parent account: ${user.email}` : '';
  controls();
}

async function run(action, failure) {
  if (busy) return;
  busy = true;
  controls();
  try { await action(); }
  catch (error) {
    status.textContent = error.code === 'auth/too-many-requests'
      ? 'Too many attempts. Please wait and try again.'
      : error.code === 'auth/account-exists-with-different-credential'
        ? 'An account already exists for this email. Sign in using its existing method or contact International staff.'
        : failure;
  } finally {
    busy = false;
    controls();
  }
}

async function acceptParent(credential) {
  user = credential.user;
  const actualEmail = typeof user.email === 'string' ? user.email.trim().toLowerCase() : '';
  if (!actualEmail || actualEmail.endsWith('@westlandhigh.school.nz')) {
    await signOut(auth);
    user = null;
    showAccount();
    status.textContent = 'This account cannot use parent sign-in.';
    return;
  }
  clearReports();
  showAccount();
  status.textContent = user.emailVerified
    ? 'Your email is verified. Load submitted reports when ready.'
    : 'Your email is not verified yet.';
}

login.addEventListener('click', () => run(async () => {
  const email = emailInput.value.trim();
  if (!email || !emailInput.checkValidity() || !passwordInput.value) {
    status.textContent = 'Enter a valid email address and password.';
    return;
  }
  if (email.toLowerCase().endsWith('@westlandhigh.school.nz')) {
    status.textContent = 'School accounts must use school Google sign-in.';
    return;
  }
  const password = passwordInput.value;
  passwordInput.value = '';
  status.textContent = `Signing in${live ? '' : ' to the test project'}...`;
  await acceptParent(await signInWithEmailAndPassword(auth, email, password));
}, 'Sign-in failed. Check your details or try again later.'));

if (googleLogin) googleLogin.addEventListener('click', () => run(async () => {
  status.textContent = 'Opening Google sign-in...';
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  await acceptParent(await signInWithPopup(auth, provider));
}, 'Google sign-in could not be completed. Please try again or use your existing parent sign-in.'));

for (const button of parentContentButtons) {
  button.addEventListener('click', () => {
    if (!user || !user.emailVerified || !contentPanel) return;
    const form = document.getElementById('audience-content-form');
    const kind = document.getElementById('audience-content-kind');
    kind.value = button.dataset.parentContent;
    kind.dispatchEvent(new Event('change'));
    const heading = document.getElementById('audience-content-heading');
    const headings = { information: 'Information', calendar: 'Event Calendar', activities: 'Activities', map: 'School Map' };
    if (heading) heading.textContent = headings[kind.value];
    if (dashboardTiles) dashboardTiles.hidden = true;
    contentPanel.hidden = false;
    form.requestSubmit();
    contentPanel.scrollIntoView({ behavior: 'smooth' });
  });
}

if (contentBack && dashboardTiles && contentPanel) {
  contentBack.addEventListener('click', () => {
    contentPanel.hidden = true;
    if (contentViewer) contentViewer.reset();
    dashboardTiles.hidden = false;
  });
}
if (reportsBack && dashboardTiles && reportView) {
  reportsBack.addEventListener('click', () => {
    reportView.hidden = true;
    clearReports();
    dashboardTiles.hidden = false;
  });
}
if (studentsBack && dashboardTiles && studentView) {
  studentsBack.addEventListener('click', () => {
    studentView.hidden = true;
    studentList.replaceChildren();
    dashboardTiles.hidden = false;
  });
}
if (openSettings && closeSettings && parentSettings && dashboardTiles) {
  openSettings.addEventListener('click', () => {
    if (!user) return;
    if (contentPanel) contentPanel.hidden = true;
    reportsPanel.hidden = true;
    dashboardTiles.hidden = true;
    parentSettings.hidden = false;
  });
  closeSettings.addEventListener('click', () => {
    const language = document.getElementById('audience-content-language');
    const preference = document.getElementById('languageSwitcher');
    if (language && preference && contentViewer) {
      language.value = preference.value;
      contentViewer.reset();
    }
    parentSettings.hidden = true;
    dashboardTiles.hidden = false;
  });
}

resetPassword.addEventListener('click', () => run(async () => {
  const email = emailInput.value.trim();
  if (!email || !emailInput.checkValidity()) {
    status.textContent = 'Enter a valid email address.';
    return;
  }
  if (email.toLowerCase().endsWith('@westlandhigh.school.nz')) {
    status.textContent = 'School accounts must use school Google sign-in.';
    return;
  }
  try {
    await sendPasswordResetEmail(auth, email);
  } catch (error) {
    if (error.code !== 'auth/user-not-found') throw error;
  }
  status.textContent = 'If this address has an account, a password reset email will be sent.';
}, 'The password reset request could not be completed. Please try again later.'));

for (const input of [emailInput, passwordInput]) {
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !login.disabled) { event.preventDefault(); login.click(); }
  });
}

sendVerification.addEventListener('click', () => run(async () => {
  if (!user || user.emailVerified) return;
  await sendEmailVerification(user);
  status.textContent = 'Verification email sent. Open it, then return and check your email.';
}, 'The verification email could not be sent. Please try again later.'));

checkVerification.addEventListener('click', () => run(async () => {
  if (!user) return;
  await reload(user);
  if (user.emailVerified) await user.getIdToken(true);
  clearReports();
  showAccount();
  status.textContent = user.emailVerified
    ? 'Your email is verified. Load submitted reports when ready.'
    : 'Your email is not verified yet. Open the verification message and try again.';
}, 'Verification status could not be checked. Please try again.'));

loadReports.addEventListener('click', () => run(async () => {
  if (!user || !user.emailVerified) return;
  if (reportView && dashboardTiles) {
    reportView.hidden = false;
    dashboardTiles.hidden = true;
  }
  clearReports();
  const token = await user.getIdToken(true);
  const response = await fetch('/international-parent/reports', {
    headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', credentials: 'omit'
  });
  if (response.status === 403) {
    status.textContent = 'This account does not currently have access to reports. Contact International staff.';
    return;
  }
  if (!response.ok) throw new Error('Reports unavailable');
  const result = await response.json();
  if (!Array.isArray(result.reports)) throw new Error('Invalid reports response');
  window.renderInternationalParentReports(reportList, result.reports);
  reportsPanel.hidden = false;
  status.textContent = result.reports.length ? 'Submitted reports loaded.' : 'No submitted reports are available.';
}, 'Reports could not be loaded. Please try again.'));

if (loadStudents) loadStudents.addEventListener('click', () => run(async () => {
  if (!user || !user.emailVerified) return;
  const token = await user.getIdToken(true);
  const response = await fetch('/international-parent/students', {
    headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', credentials: 'omit'
  });
  if (response.status === 403) {
    status.textContent = 'This account does not currently have access to student details. Contact International staff.';
    return;
  }
  if (!response.ok) throw new Error('Student details unavailable');
  const result = await response.json();
  if (!Array.isArray(result.students)) throw new Error('Invalid student response');
  window.renderInternationalParentStudents(studentList, result.students);
  if (dashboardTiles) dashboardTiles.hidden = true;
  studentView.hidden = false;
  status.textContent = 'Student details loaded.';
}, 'Student details could not be loaded. Please try again.'));

logout.addEventListener('click', () => run(async () => {
  await signOut(auth);
  user = null;
  passwordInput.value = '';
  clearReports();
  showAccount();
  status.textContent = `Signed out of the ${live ? '' : 'test '}parent account.`;
}, 'Sign-out failed. Close this browser tab and try again.'));

try {
  const response = await fetch('/international-parent/web-config', { cache: 'no-store', credentials: 'omit' });
  if (!response.ok) throw new Error('Parent configuration unavailable');
  auth = getAuth(initializeApp(await response.json(), live ? 'international-parent-live' : 'international-parent-test'));
  await setPersistence(auth, inMemoryPersistence);
  status.textContent = `Sign in with a ${live ? '' : 'test '}parent account.`;
  controls();
} catch (error) {
  auth = null;
  status.textContent = `${live ? 'Parent' : 'Test parent'} sign-in is unavailable. Please try again later.`;
  controls();
}
