const crypto = require('crypto');
const express = require('express');
const path = require('path');
const { authorisedModuleUser } = require('./moduleIdentity');
const { query: kamarQuery } = require('./legacy/kamar-uploader/db');
const { STUDENT_PERIOD_KEYS } = require('./legacy/kamar-uploader/studentTimetable');
const { createInternationalPool, withTransaction } = require('./internationalDatabase');
const { createInternationalReportingService } = require('./internationalReporting');
const { query: coreQuery } = require('./db');
const { schoolAccounts } = require('./internationalStudentIdentity');
const { legacyReportFields } = require('./internationalLegacyReport');

const uuid = value => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

function validOptionalDate(value) {
  if (value === null) return true;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function problem(message, status = 409) {
  return Object.assign(new Error(message), { status });
}

function studentNameKey(first, last) {
  const normalise = value => String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
  const given = normalise(first);
  const family = normalise(last);
  return given && family ? JSON.stringify([given, family]) : null;
}

async function kamarStudent(directoryQuery, id) {
  const details = await directoryQuery(`SELECT id_number,first_name,last_name,email_school,status
    FROM student_details_upload
    WHERE lower(trim(id_number))=lower($1) AND status IN ('Current','Not Current') LIMIT 2`, [id]);
  if (details.rows.length !== 1) {
    throw problem(details.rows.length ? 'This KAMAR ID is ambiguous.' : 'This student was not found in KAMAR.');
  }
  const row = details.rows[0];
  const timetable = row.status === 'Current'
    ? await directoryQuery(`SELECT ${STUDENT_PERIOD_KEYS.join(',')},year_level,form_class,upload_year,upload_term
        FROM student_upload WHERE lower(trim(id_number))=lower($1) AND status='Current' LIMIT 2`, [id])
    : { rows: [] };
  if (timetable.rows.length > 1) throw problem('This student has multiple current KAMAR timetables.');
  return {
    kamarId: String(row.id_number).trim(),
    firstName: String(row.first_name || '').trim(),
    lastName: String(row.last_name || '').trim(),
    schoolEmail: String(row.email_school || '').trim() || null,
    status: row.status,
    timetable: timetable.rows[0] || null
  };
}

async function legacySuggestions(query, student) {
  const name = student.first_name?.trim() && student.last_name?.trim()
    ? `${student.first_name} ${student.last_name}`.trim().replace(/\s+/g, ' ').toLowerCase() : null;
  const nameParts = [student.first_name, student.last_name]
    .filter(part => typeof part === 'string' && part.trim().length >= 2)
    .map(part => part.trim().toLowerCase());
  const emails = [student.school_email, student.personal_email]
    .filter(email => typeof email === 'string' && email.trim())
    .map(email => email.trim().toLowerCase());
  const result = await query(`SELECT d.document_id AS uid,d.payload->>'name' AS name,
      d.payload->>'email' AS email,d.payload->'isActive' AS active,
      CASE WHEN l.student_id=$1 THEN 'this-student'
        WHEN l.student_id IS NOT NULL THEN 'other-student' ELSE 'unlinked' END AS link_status
    FROM international_legacy_documents d
    LEFT JOIN international_student_legacy_ids l ON l.legacy_uid=d.document_id
    WHERE d.collection='users' AND d.payload->>'role'='student'
      AND (($2::text IS NOT NULL AND
        regexp_replace(lower(trim(d.payload->>'name')), '[[:space:]]+', ' ', 'g')=$2)
        OR lower(trim(d.payload->>'email'))=ANY($3::text[])
        OR EXISTS (SELECT 1 FROM unnest($4::text[]) AS part
          WHERE strpos(lower(d.payload->>'name'),part)>0))
    ORDER BY CASE WHEN lower(trim(d.payload->>'email'))=ANY($3::text[])
        OR regexp_replace(lower(trim(d.payload->>'name')), '[[:space:]]+', ' ', 'g')=$2
        THEN 0 ELSE 1 END, lower(d.payload->>'name'),d.document_id`, [student.id, name, emails, nameParts]);
  return result.rows;
}

function createInternationalProfilesRouter({
  env = process.env, authorise = authorisedModuleUser, directoryQuery = kamarQuery, dbQuery = coreQuery, pool,
  parentService
} = {}) {
  const router = express.Router();
  let database = pool;
  const getPool = () => {
    if (!database) database = createInternationalPool(env);
    return database;
  };
  const invalidateStagedCutover = async client => {
    if (env.INTERNATIONAL_POSTGRES_REPORTS_ENABLED === 'true') return;
    await client.query("SELECT pg_advisory_xact_lock(hashtext('international-cutover'))");
    await client.query('DELETE FROM international_cutover_ready WHERE singleton=true');
  };
  router.use((req, res, next) => {
    const handled = (req.path === '/students-view' && env.INTERNATIONAL_POSTGRES_REPORTS_ENABLED === 'true') ||
      ['/postgres-students-view', '/profile-view', '/pending-profile-view', '/profiles.js', '/profiles'].includes(req.path) ||
      req.path.startsWith('/profiles/');
    if (env.INTERNATIONAL_POSTGRES_PROFILES_ENABLED !== 'true' || !handled) return next('router');
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    if (!req.user?.id || req.user.is_active === false) {
      if (!req.user && req.method === 'GET' &&
          ['/students-view', '/postgres-students-view', '/profile-view', '/pending-profile-view'].includes(req.path)) {
        return res.redirect('/auth/google?next=' + encodeURIComponent(req.originalUrl));
      }
      return res.status(401).json({ error: 'Active school sign-in required.' });
    }
    return next();
  });
  router.use(async (req, res, next) => {
    try {
      const user = await authorise(req.user.id, 'international-app');
      if (!user || (!user.roles?.includes('ADMIN') &&
          !user.module_roles?.some(role => ['lead-teacher', 'teacher'].includes(role)))) {
        return res.status(403).json({ error: 'Your school account cannot access International staff tools.' });
      }
      if (env.INTERNATIONAL_POSTGRES_REPORTS_ENABLED === 'true') {
        if (env.INTERNATIONAL_POSTGRES_CONTENT_ENABLED !== 'true') {
          throw new Error('International PostgreSQL cutover flags must be enabled together.');
        }
        const ready = await getPool().query('SELECT 1 FROM international_cutover_ready WHERE singleton=true');
        if (ready.rows.length !== 1) throw new Error('International migration is not ready.');
      }
      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
        const baseUrl = env.APP_BASE_URL || env.RENDER_EXTERNAL_URL;
        if (!req.is('application/json') || !baseUrl || req.get('origin') !== new URL(baseUrl).origin ||
            (req.get('Sec-Fetch-Site') && req.get('Sec-Fetch-Site') !== 'same-origin')) {
          return res.status(403).json({ error: 'Submit changes from the International app.' });
        }
      }
      return next();
    } catch (error) {
      console.error('[international-profiles] Unable to verify access.');
      return res.status(503).json({ error: 'International staff access is temporarily unavailable.' });
    }
  });
  const handle = callback => async (req, res) => {
    try {
      await callback(req, res);
    } catch (error) {
      if (error.status) return res.status(error.status).json({ error: error.message });
      if (error.code === 'link-review-conflict') return res.status(409).json({ error: 'The parent or student details changed. Reload and review them again.' });
      if (error.code === '23505') {
        const message = error.constraint === 'international_student_legacy_ids_pkey'
          ? 'This historical record is already linked to a student.'
          : error.constraint === 'international_students_core_user_id_key'
            ? 'This school account is already linked to another student.'
            : 'This student is already in the International overview.';
        return res.status(409).json({ error: message });
      }
      console.error('[international-profiles] Unable to complete the request.');
      return res.status(503).json({ error: 'International student profiles are temporarily unavailable.' });
    }
  };
  const studentsUrl = env.INTERNATIONAL_POSTGRES_REPORTS_ENABLED === 'true'
    ? '/international-school/students-view' : '/international-school/postgres-students-view';
  const parentInvitesEnabled = () => env.INTERNATIONAL_PARENT_PROFILE_ENABLED === 'true' &&
    env.INTERNATIONAL_POSTGRES_REPORTS_ENABLED === 'true' &&
    env.INTERNATIONAL_POSTGRES_CONTENT_ENABLED === 'true';
  const waitingInvitesEnabled = () => env.INTERNATIONAL_WAITING_PARENT_INVITES_ENABLED === 'true' &&
    env.INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED === 'true' &&
    env.INTERNATIONAL_PARENT_API_LIVE_ENABLED === 'true';
  const getParentService = () => {
    if (!parentService) parentService = require('./internationalAccountReview').createLiveAccountReviewService(env);
    return parentService;
  };
  router.get('/students-view', (req, res, next) => env.INTERNATIONAL_POSTGRES_REPORTS_ENABLED === 'true'
    ? res.render('international-profiles', { profile: false, studentsUrl }) : next('route'));
  router.get('/postgres-students-view', (req, res) =>
    res.render('international-profiles', { profile: false, studentsUrl }));
  router.get('/profile-view', (req, res) => res.render('international-profiles', {
    profile: true,
    parentInvitesEnabled: parentInvitesEnabled(),
    studentsUrl: req.query.returnTo === 'overview' &&
      env.INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED === 'true' &&
      env.INTERNATIONAL_STAFF_READ_LIVE_ENABLED === 'true'
      ? '/international-school/students-view' : studentsUrl
  }));
  router.get('/pending-profile-view', (req, res) => res.render('international-waiting-profile', {
    studentsUrl, waitingInvitesEnabled: waitingInvitesEnabled(), parentInvitesEnabled: parentInvitesEnabled()
  }));
  router.get('/profiles.js', (req, res) =>
    res.sendFile(path.join(__dirname, '..', 'public', 'international-profiles.js')));
  router.get('/profiles', handle(async (req, res) => {
    const result = await getPool().query(`SELECT id,first_name,last_name,school_email,kamar_id,kamar_status,
      to_char(arrival_date,'YYYY-MM-DD') AS arrival_date,
      to_char(leaving_date,'YYYY-MM-DD') AS leaving_date
      FROM international_students ORDER BY lower(last_name),lower(first_name),id`);
    res.json({ students: result.rows });
  }));
  router.get('/profiles/:id/parents', handle(async (req, res) => {
    if (!parentInvitesEnabled()) throw problem('Parent invitations are not available.', 503);
    const parents = await getParentService().profileParents(req.params.id);
    if (!parents) throw problem('Student profile not found.', 404);
    res.json({ parents });
  }));
  router.post('/profiles/:id/parents', handle(async (req, res) => {
    if (!parentInvitesEnabled()) throw problem('Parent invitations are not available.', 503);
    if (req.body?.relationshipVerified !== true || req.body?.confirmed !== true) {
      throw problem('Verify and confirm the parent relationship before inviting them.', 400);
    }
    res.json(await getParentService().inviteProfileParent(req.params.id, req.body?.email, req.user.id));
  }));
  router.post('/profiles/:id/parents/revoke', handle(async (req, res) => {
    if (!parentInvitesEnabled()) throw problem('Parent invitations are not available.', 503);
    if (req.body?.confirmed !== true) throw problem('Confirm the parent link to remove.', 400);
    await getParentService().revokeProfileParent(req.params.id, req.body?.parentUid, req.user.id);
    res.json({ revoked: true });
  }));
  router.get('/profiles/pending', handle(async (req, res) => {
    const result = await getPool().query(`SELECT id,first_name,last_name FROM international_pending_students
      WHERE matched_student_id IS NULL AND removed_at IS NULL ORDER BY lower(last_name),lower(first_name),created_at,id`);
    res.json({ students: result.rows });
  }));
  router.get('/profiles/pending/:id', handle(async (req, res) => {
    if (!uuid(req.params.id)) throw problem('Invalid waiting student.', 400);
    const result = await getPool().query(`SELECT id,first_name,last_name,matched_student_id
      FROM international_pending_students WHERE id=$1 AND removed_at IS NULL`, [req.params.id]);
    if (!result.rows.length) throw problem('Waiting student not found.', 404);
    const parents = waitingInvitesEnabled() ? await getParentService().pendingParents(req.params.id) : [];
    res.json({ student: result.rows[0], parents });
  }));
  router.post('/profiles/pending/:id/parents', handle(async (req, res) => {
    if (!waitingInvitesEnabled()) throw problem('Waiting-student invitations are not available.', 503);
    if (req.body?.relationshipVerified !== true || req.body?.confirmed !== true) {
      throw problem('Verify and confirm the parent relationship before inviting them.', 400);
    }
    res.json(await getParentService().invitePendingParent(req.params.id, req.body?.email, req.user.id));
  }));
  router.post('/profiles/pending/:id/parents/revoke', handle(async (req, res) => {
    if (!waitingInvitesEnabled()) throw problem('Waiting-student invitations are not available.', 503);
    if (req.body?.confirmed !== true) throw problem('Confirm the parent registration to remove.', 400);
    await getParentService().revokePendingParent(req.params.id, req.body?.parentUid, req.user.id);
    res.json({ revoked: true });
  }));
  router.post('/profiles/pending/:id/parents/link', handle(async (req, res) => {
    if (!waitingInvitesEnabled() || !parentInvitesEnabled()) throw problem('Student data access is not available before cutover.', 503);
    if (req.body?.confirmed !== true || req.body?.identityVerified !== true) {
      throw problem('Verify the KAMAR student and parent relationship before linking.', 400);
    }
    await getParentService().linkMatchedPendingParent(req.params.id, req.body?.parentUid, req.user.id);
    res.json({ linked: true });
  }));
  router.post('/profiles/pending', handle(async (req, res) => {
    const first = typeof req.body?.firstName === 'string' ? req.body.firstName.trim().replace(/\s+/g, ' ') : '';
    const last = typeof req.body?.lastName === 'string' ? req.body.lastName.trim().replace(/\s+/g, ' ') : '';
    if (!first || !last || first.length > 100 || last.length > 100 ||
        /[\x00-\x1f\x7f]/.test(first + last)) throw problem('Enter a valid first and last name.', 400);
    await withTransaction(getPool(), async client => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('international-pending-students'))");
      await invalidateStagedCutover(client);
      await client.query(`INSERT INTO international_pending_students(id,first_name,last_name,created_by)
        VALUES ($1,$2,$3,$4)`, [crypto.randomUUID(), first, last, req.user.id]);
    });
    res.status(201).json({ added: true });
  }));
  router.post('/profiles/pending/:id/remove', handle(async (req, res) => {
    if (!uuid(req.params.id) || req.body?.confirmed !== true) throw problem('Confirm the student to remove.', 400);
    await withTransaction(getPool(), async client => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('international-pending-students'))");
      await invalidateStagedCutover(client);
      const result = await client.query(`UPDATE international_pending_students SET removed_at=now(),removed_by=$2
        WHERE id=$1 AND matched_student_id IS NULL AND removed_at IS NULL RETURNING id`, [req.params.id, req.user.id]);
      if (!result.rowCount) throw problem('The waiting student changed. Reload the page.');
    });
    res.json({ removed: true });
  }));
  router.post('/profiles/pending/sync', handle(async (req, res) => {
    const result = await withTransaction(getPool(), async client => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('international-pending-students'))");
      const pending = (await client.query(`SELECT id,first_name,last_name FROM international_pending_students
        WHERE matched_student_id IS NULL AND removed_at IS NULL ORDER BY id FOR UPDATE`)).rows;
      if (!pending.length) return { matched: 0, ambiguous: 0, ambiguousIds: [] };
      const directory = await directoryQuery(`SELECT id_number,first_name,last_name FROM student_details_upload
        WHERE status='Current'`);
      const pendingByName = new Map();
      const kamarByName = new Map();
      for (const row of pending) {
        const key = studentNameKey(row.first_name, row.last_name);
        const entries = pendingByName.get(key) || [];
        entries.push(row);
        pendingByName.set(key, entries);
      }
      for (const row of directory.rows) {
        const key = studentNameKey(row.first_name, row.last_name);
        if (!key) continue;
        const entries = kamarByName.get(key) || [];
        entries.push(row);
        kamarByName.set(key, entries);
      }
      let matched = 0;
      const ambiguousIds = [];
      for (const [key, entries] of pendingByName) {
        const candidates = kamarByName.get(key) || [];
        if (!candidates.length) continue;
        if (entries.length !== 1 || candidates.length !== 1 || !String(candidates[0].id_number || '').trim()) {
          ambiguousIds.push(...entries.map(entry => entry.id));
          continue;
        }
        const student = await kamarStudent(directoryQuery, String(candidates[0].id_number).trim());
        if (student.status !== 'Current' || studentNameKey(student.firstName, student.lastName) !== key) {
          throw problem('KAMAR details changed during the check. Reload the page and try again.');
        }
        const existing = await client.query(`SELECT id FROM international_students
          WHERE lower(trim(kamar_id))=lower($1)`, [student.kamarId]);
        let studentId = existing.rows[0]?.id;
        if (studentId) {
          const alreadyMatched = await client.query(`SELECT 1 FROM international_pending_students
            WHERE matched_student_id=$1`, [studentId]);
          if (alreadyMatched.rows.length) { ambiguousIds.push(entries[0].id); continue; }
        }
        await invalidateStagedCutover(client);
        if (!studentId) {
          studentId = crypto.randomUUID();
          const inserted = await client.query(`INSERT INTO international_students
            (id,kamar_id,first_name,last_name,school_email,kamar_status,timetable,kamar_refreshed_at)
            VALUES ($1,$2,$3,$4,$5,$6,$7,now()) ON CONFLICT DO NOTHING RETURNING id`,
          [studentId, student.kamarId, student.firstName, student.lastName, student.schoolEmail,
            student.status, student.timetable ? JSON.stringify(student.timetable) : null]);
          if (!inserted.rowCount) throw problem('A student profile changed during the check. Reload the page.');
        }
        await client.query(`UPDATE international_pending_students SET matched_student_id=$2,matched_at=now(),matched_by=$3
          WHERE id=$1`, [entries[0].id, studentId, req.user.id]);
        await client.query(`INSERT INTO international_profile_audit(student_id,actor_id,action)
          VALUES ($1,$2,'auto-match-pending')`, [studentId, req.user.id]);
        matched += 1;
      }
      return { matched, ambiguous: ambiguousIds.length, ambiguousIds };
    });
    res.json(result);
  }));
  router.get('/profiles/kamar-search', handle(async (req, res) => {
    const term = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (term.length < 2 || term.length > 100) throw problem('Enter at least two characters to search.', 400);
    const result = await directoryQuery(`SELECT id_number,first_name,last_name,email_school,status
      FROM student_details_upload WHERE status IN ('Current','Not Current') AND
      (id_number ILIKE $1 OR first_name ILIKE $1 OR last_name ILIKE $1 OR email_school ILIKE $1
        OR concat_ws(' ',first_name,last_name) ILIKE $1)
      ORDER BY lower(last_name),lower(first_name),id_number LIMIT 30`, ['%' + term + '%']);
    res.json({ students: result.rows });
  }));
  router.get('/profiles/legacy-search', handle(async (req, res) => {
    const term = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const profileId = req.query.profileId;
    if (term.length < 2 || term.length > 100) throw problem('Enter at least two characters to search.', 400);
    if (profileId !== undefined && !uuid(profileId)) throw problem('Invalid student profile.', 400);
    const result = await getPool().query(`SELECT d.document_id AS uid,d.payload->>'name' AS name,
        d.payload->>'email' AS email,d.payload->'isActive' AS active,
        CASE WHEN l.student_id=$2 THEN 'this-student'
          WHEN l.student_id IS NOT NULL THEN 'other-student' ELSE 'unlinked' END AS link_status
      FROM international_legacy_documents d
      LEFT JOIN international_student_legacy_ids l ON l.legacy_uid=d.document_id
      WHERE d.collection='users' AND d.payload->>'role'='student'
        AND (d.document_id ILIKE $1 OR d.payload->>'name' ILIKE $1 OR d.payload->>'email' ILIKE $1)
      ORDER BY lower(d.payload->>'name'),d.document_id LIMIT 30`, ['%' + term + '%', profileId || null]);
    res.json({ students: result.rows });
  }));
  router.post('/profiles', handle(async (req, res) => {
    const id = typeof req.body?.kamarId === 'string' ? req.body.kamarId.trim() : '';
    if (!id || id.length > 128) throw problem('Select a valid KAMAR student.', 400);
    const student = await kamarStudent(directoryQuery, id);
    const studentId = crypto.randomUUID();
    await withTransaction(getPool(), async client => {
      await invalidateStagedCutover(client);
      await client.query(`INSERT INTO international_students
        (id,kamar_id,first_name,last_name,school_email,kamar_status,timetable,kamar_refreshed_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,now())`,
      [studentId, student.kamarId, student.firstName, student.lastName, student.schoolEmail,
        student.status, student.timetable ? JSON.stringify(student.timetable) : null]);
      await client.query(`INSERT INTO international_profile_audit(student_id,actor_id,action)
        VALUES ($1,$2,'add')`, [studentId, req.user.id]);
    });
    res.status(201).json({ id: studentId });
  }));
  router.get('/profiles/:id', handle(async (req, res) => {
    if (!uuid(req.params.id)) throw problem('Invalid student profile.', 400);
    const result = await getPool().query(`SELECT s.id,s.kamar_id,s.first_name,s.last_name,s.school_email,s.core_user_id,
      (SELECT p.id FROM international_pending_students p WHERE p.matched_student_id=s.id AND p.removed_at IS NULL) AS pending_id,
      s.personal_email,s.kamar_status,s.timetable,s.kamar_refreshed_at,
      to_char(s.arrival_date,'YYYY-MM-DD') AS arrival_date,
      to_char(s.leaving_date,'YYYY-MM-DD') AS leaving_date,
      ARRAY(SELECT l.legacy_uid FROM international_student_legacy_ids l WHERE l.student_id=s.id ORDER BY l.legacy_uid) AS legacy_uids
      FROM international_students s WHERE s.id=$1`, [req.params.id]);
    if (!result.rows.length) throw problem('Student profile not found.', 404);
    res.json({ student: result.rows[0] });
  }));
  router.get('/profiles/:id/reports', handle(async (req, res) => {
    if (!uuid(req.params.id)) throw problem('Invalid student profile.', 400);
    const existing = await getPool().query('SELECT id FROM international_students WHERE id=$1', [req.params.id]);
    if (!existing.rows.length) throw problem('Student profile not found.', 404);
    res.json({ reports: await createInternationalReportingService(getPool()).staffReports(req.params.id, {
      includeDraftVersions: env.INTERNATIONAL_POSTGRES_REPORTS_ENABLED === 'true'
    }) });
  }));
  router.get('/profiles/:id/legacy-suggestions', handle(async (req, res) => {
    if (!uuid(req.params.id)) throw problem('Invalid student profile.', 400);
    const result = await getPool().query(`SELECT id,first_name,last_name,school_email,personal_email,core_user_id
      FROM international_students WHERE id=$1`, [req.params.id]);
    if (!result.rows.length) throw problem('Student profile not found.', 404);
    res.json({ students: await legacySuggestions(getPool().query.bind(getPool()), result.rows[0]) });
  }));
  router.post('/profiles/:id/personal-email', handle(async (req, res) => {
    if (!uuid(req.params.id) || typeof req.body?.personalEmail !== 'string') throw problem('Enter a valid email address.', 400);
    const email = req.body.personalEmail.trim();
    if (email.length > 254 || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
      throw problem('Enter a valid email address.', 400);
    }
    await withTransaction(getPool(), async client => {
      await invalidateStagedCutover(client);
      const result = await client.query(`UPDATE international_students SET personal_email=$2,updated_at=now()
        WHERE id=$1 RETURNING id`, [req.params.id, email || null]);
      if (!result.rowCount) throw problem('Student profile not found.', 404);
      await client.query(`INSERT INTO international_profile_audit(student_id,actor_id,action)
        VALUES ($1,$2,'personal-email')`, [req.params.id, req.user.id]);
    });
    res.json({ saved: true });
  }));
  router.post('/profiles/:id/attendance-dates', handle(async (req, res) => {
    const { arrivalDate, leavingDate, previousArrivalDate, previousLeavingDate } = req.body || {};
    if (!uuid(req.params.id) || ![arrivalDate, leavingDate, previousArrivalDate, previousLeavingDate].every(validOptionalDate)) {
      throw problem('Enter valid arrival and leaving dates.', 400);
    }
    if (arrivalDate && leavingDate && arrivalDate > leavingDate) {
      throw problem('The leaving date cannot be before the arrival date.', 400);
    }
    await withTransaction(getPool(), async client => {
      await invalidateStagedCutover(client);
      const result = await client.query(`UPDATE international_students SET arrival_date=$2,leaving_date=$3,updated_at=now()
        WHERE id=$1 AND arrival_date IS NOT DISTINCT FROM $4::date AND leaving_date IS NOT DISTINCT FROM $5::date
        RETURNING id`, [req.params.id, arrivalDate, leavingDate, previousArrivalDate, previousLeavingDate]);
      if (!result.rowCount) throw problem('The student dates changed or the profile no longer exists. Reload and try again.');
      await client.query(`INSERT INTO international_profile_audit(student_id,actor_id,action)
        VALUES ($1,$2,'attendance-dates')`, [req.params.id, req.user.id]);
    });
    res.json({ saved: true });
  }));
  router.post('/profiles/:id/refresh', handle(async (req, res) => {
    if (!uuid(req.params.id)) throw problem('Invalid student profile.', 400);
    const existing = await getPool().query('SELECT kamar_id,kamar_status FROM international_students WHERE id=$1', [req.params.id]);
    if (!existing.rows.length) throw problem('Student profile not found.', 404);
    if (existing.rows[0].kamar_status === 'Test') throw problem('Test students do not have a KAMAR record.', 409);
    const student = await kamarStudent(directoryQuery, existing.rows[0].kamar_id);
    await withTransaction(getPool(), async client => {
      await invalidateStagedCutover(client);
      const result = await client.query(`UPDATE international_students SET first_name=$2,last_name=$3,
        school_email=$4,kamar_status=$5,timetable=$6,kamar_refreshed_at=now(),updated_at=now()
        WHERE id=$1 AND kamar_id=$7 RETURNING id`, [req.params.id, student.firstName, student.lastName,
        student.schoolEmail, student.status, student.timetable ? JSON.stringify(student.timetable) : null,
        existing.rows[0].kamar_id]);
      if (!result.rowCount) throw problem('The student profile changed. Reload and try again.');
      await client.query(`INSERT INTO international_profile_audit(student_id,actor_id,action)
        VALUES ($1,$2,'refresh')`, [req.params.id, req.user.id]);
    });
    res.json({ refreshed: true });
  }));
  async function linkSchoolAccount(req, automatic) {
    if (!uuid(req.params.id)) throw problem('Invalid student profile.', 400);
    const result = await getPool().query(`SELECT kamar_id,school_email,core_user_id
      FROM international_students WHERE id=$1`, [req.params.id]);
    if (!result.rows.length) throw problem('Student profile not found.', 404);
    const existing = result.rows[0];
    if (existing.core_user_id) throw problem('This profile already has a linked school account.');
    const student = await kamarStudent(directoryQuery, existing.kamar_id);
    const email = student.schoolEmail;
    if (student.status !== 'Current' || !email || !/^[^\s@]+@westlandhigh\.school\.nz$/i.test(email) ||
        email.toLowerCase() !== String(existing.school_email || '').trim().toLowerCase()) {
      throw problem('The KAMAR school email is missing or changed. Refresh and review the profile.');
    }
    if (automatic) {
      const kamarMatches = await directoryQuery(`SELECT id_number FROM student_details_upload
        WHERE status='Current' AND lower(trim(email_school))=lower($1) LIMIT 2`, [email]);
      if (kamarMatches.rows.length !== 1 ||
          String(kamarMatches.rows[0].id_number || '').trim().toLowerCase() !== student.kamarId.toLowerCase()) {
        throw problem('The school email does not uniquely identify this current KAMAR student.');
      }
    }
    let accounts = await schoolAccounts(dbQuery, email);
    if (automatic && accounts.rows.length === 0) {
      await dbQuery(`INSERT INTO users (email,display_name) VALUES ($1,$2)
        ON CONFLICT (email) DO NOTHING`, [email.toLowerCase(),
        [student.firstName, student.lastName].filter(Boolean).join(' ') || email]);
      accounts = await schoolAccounts(dbQuery, email);
    }
    if (accounts.rows.length !== 1 || accounts.rows[0].is_active !== true) {
      throw problem('The school email must match one active Core account; contact an administrator if it is missing, inactive or duplicated.');
    }
    if (accounts.rows[0].email !== email.toLowerCase()) {
      throw problem('The Core account email needs administrator review before it can be linked.');
    }
    const coreId = accounts.rows[0].id;
    await withTransaction(getPool(), async client => {
      await invalidateStagedCutover(client);
      const updated = await client.query(`UPDATE international_students SET core_user_id=$2,updated_at=now()
        WHERE id=$1 AND core_user_id IS NULL AND kamar_id=$3 AND school_email=$4 RETURNING id`,
      [req.params.id, coreId, existing.kamar_id, existing.school_email]);
      if (!updated.rowCount) throw problem('The profile changed. Reload and review it again.');
      await client.query(`INSERT INTO international_profile_audit(student_id,actor_id,action)
        VALUES ($1,$2,$3)`, [req.params.id, req.user.id,
        automatic ? 'auto-link-school-account' : 'link-school-account']);
    });
  }
  router.post('/profiles/:id/school-account/auto', handle(async (req, res) => {
    await linkSchoolAccount(req, true);
    res.json({ linked: true });
  }));
  router.post('/profiles/:id/school-account', handle(async (req, res) => {
    if (req.body?.confirmed !== true || req.body?.identityVerified !== true) {
      throw problem('Verify and confirm the student identity before linking the school account.', 400);
    }
    await linkSchoolAccount(req, false);
    res.json({ linked: true });
  }));
  router.post('/profiles/:id/legacy', handle(async (req, res) => {
    const legacyUid = typeof req.body?.legacyUid === 'string' ? req.body.legacyUid.trim() : '';
    if (!uuid(req.params.id) || !legacyUid || legacyUid.length > 128 ||
        /[\/\x00-\x1f\x7f]/.test(legacyUid) ||
        req.body?.confirmed !== true || req.body?.identityVerified !== true) {
      throw problem('Verify and confirm the historical student identity before linking it.', 400);
    }
    const profile = await getPool().query(`SELECT kamar_id FROM international_students WHERE id=$1`, [req.params.id]);
    if (!profile.rows.length) throw problem('Student profile not found.', 404);
    await kamarStudent(directoryQuery, profile.rows[0].kamar_id);
    const counts = await withTransaction(getPool(), async client => {
      await invalidateStagedCutover(client);
      const historical = await client.query(`SELECT payload FROM international_legacy_documents
        WHERE collection='users' AND document_id=$1 FOR SHARE`, [legacyUid]);
      if (historical.rows.length !== 1 || historical.rows[0].payload.role !== 'student') {
        throw problem('The historical student record is unavailable or has changed.');
      }
      const updated = await client.query(`UPDATE international_students SET updated_at=now()
        WHERE id=$1 AND kamar_id=$2 RETURNING id`, [req.params.id, profile.rows[0].kamar_id]);
      if (!updated.rowCount) throw problem('The profile changed. Reload and review it again.');
      await client.query(`INSERT INTO international_student_legacy_ids(legacy_uid,student_id,linked_by)
        VALUES ($1,$2,$3)`, [legacyUid, req.params.id, req.user.id]);
      const reports = await client.query(`SELECT document_id,payload FROM international_legacy_documents
        WHERE collection='reports' AND payload->>'studentId'=$1`, [legacyUid]);
      for (const row of reports.rows) {
        const report = row.payload;
        const fields = legacyReportFields(report);
        await client.query(`INSERT INTO international_reports
          (id,student_id,legacy_student_uid,legacy_report_id,legacy_payload,student_name,month,year,report,submitted,reported_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [crypto.randomUUID(), req.params.id,
          legacyUid, row.document_id, JSON.stringify(report),
          fields.name, fields.month, fields.year, fields.report, fields.submitted, fields.reportedAt]);
      }
      const parents = await client.query(`SELECT document_id,payload FROM international_legacy_documents
        WHERE collection='international_parent_links' AND payload->'studentIds' @> $1::jsonb ORDER BY document_id`,
      [JSON.stringify([legacyUid])]);
      let linkedParents = 0;
      for (const row of parents.rows) {
        const link = row.payload;
        if (typeof link.active !== 'boolean' || !Array.isArray(link.studentIds) ||
            !link.studentIds.every(id => typeof id === 'string' && id.length > 0) ||
            !row.document_id || row.document_id.length > 128 || /[\/\x00-\x1f\x7f]/.test(row.document_id)) {
          throw problem('A historical parent link is invalid and requires review.');
        }
        if (!link.active) continue;
        if (row.document_id === legacyUid) throw problem('A historical parent link is invalid and requires review.');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['international-parent:' + row.document_id]);
        await client.query(`INSERT INTO international_parent_students(parent_uid,student_id)
          VALUES ($1,$2) ON CONFLICT (parent_uid,student_id) DO NOTHING`, [row.document_id, req.params.id]);
        linkedParents += 1;
      }
      await client.query(`INSERT INTO international_profile_audit(student_id,actor_id,action)
        VALUES ($1,$2,'link-legacy-student')`, [req.params.id, req.user.id]);
      return { reports: reports.rows.length, parents: linkedParents };
    });
    res.json({ linked: true, ...counts });
  }));
  return router;
}

module.exports = { createInternationalProfilesRouter, kamarStudent, legacySuggestions };
