const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const express = require('express');
const { query } = require('./db');
const { ensureAuthenticated, ensureRole } = require('./middleware');
const { describeModules } = require('./moduleDocs');
const { mcpSettings } = require('./teacherPlannerMcp');
const { diagnostics: hostedDiagnostics } = require('./hostedApps');

const SAMPLE_MS = 5 * 60 * 1000;
const statuses = ['Investigating', 'Monitoring', 'Resolved'];
const missingFile = error => ['ENOENT', 'ENOTDIR'].includes(error.code);
const bytes = text => /^\d+$/.test(text.trim()) && Number.isSafeInteger(Number(text.trim())) ? Number(text.trim()) : null;
const mib = value => Number.isFinite(value) ? (value / 1048576).toFixed(1) + ' MB' : 'Unavailable';

async function readContainerMemory(readFile = fs.readFile) {
  for (const [usagePath, limitPath] of [
    ['/sys/fs/cgroup/memory.current', '/sys/fs/cgroup/memory.max'],
    ['/sys/fs/cgroup/memory/memory.usage_in_bytes', '/sys/fs/cgroup/memory/memory.limit_in_bytes']
  ]) {
    try {
      const [usageText, limitText] = await Promise.all([readFile(usagePath, 'utf8'), readFile(limitPath, 'utf8')]);
      const usedBytes = bytes(usageText), rawLimit = bytes(limitText);
      const limitBytes = rawLimit > 0 && rawLimit < Number.MAX_SAFE_INTEGER ? rawLimit : null;
      if (usedBytes === null || (limitText.trim() !== 'max' && !/^[1-9]\d*$/.test(limitText.trim()))) {
        throw new Error('Invalid container memory counter');
      }
      return { usedBytes, limitBytes, percent: limitBytes ? Math.round(usedBytes / limitBytes * 1000) / 10 : null,
        source: usagePath, status: limitBytes ? 'Available' : 'No finite container limit reported' };
    } catch (error) {
      if (!missingFile(error)) return { usedBytes: null, limitBytes: null, percent: null,
        status: 'Container memory could not be read' };
    }
  }
  return { usedBytes: null, limitBytes: null, percent: null, status: 'Container counters unavailable on this host' };
}

async function readProcesses({ pid = process.pid, readFile = fs.readFile, readdir = fs.readdir } = {}) {
  let entries;
  try { entries = await readdir('/proc'); }
  catch { return { rows: [], status: 'Process tree unavailable on this host' }; }
  const all = new Map();
  let failed = false;
  for (const entry of entries.filter(name => /^\d+$/.test(name)).slice(0, 512)) {
    try {
      const stat = await readFile('/proc/' + entry + '/stat', 'utf8');
      const end = stat.lastIndexOf(')');
      const fields = stat.slice(end + 2).split(' ');
      const ppid = Number(fields[1]);
      if (end < 0 || !Number.isInteger(ppid)) { failed = true; continue; }
      all.set(Number(entry), { pid: Number(entry), parentPid: ppid,
        name: stat.slice(stat.indexOf('(') + 1, end).slice(0, 80) });
    } catch (error) { if (!missingFile(error) && error.code !== 'ESRCH') failed = true; }
  }
  const selected = new Set([pid]);
  for (let changed = true; changed;) {
    changed = false;
    for (const row of all.values()) if (selected.has(row.parentPid) && !selected.has(row.pid)) {
      selected.add(row.pid); changed = true;
    }
  }
  const rows = [];
  for (const id of selected) {
    const row = all.get(id);
    if (!row) { failed = true; continue; }
    try {
      const status = await readFile('/proc/' + id + '/status', 'utf8');
      const rss = status.match(/^VmRSS:\s+(\d+)\s+kB$/m);
      if (!rss) failed = true;
      rows.push({ ...row, rssBytes: rss ? Number(rss[1]) * 1024 : null });
    } catch (error) { if (!missingFile(error) && error.code !== 'ESRCH') failed = true; }
  }
  return { rows: rows.sort((a, b) => (b.rssBytes || 0) - (a.rssBytes || 0)),
    status: failed || entries.filter(name => /^\d+$/.test(name)).length > 512 ?
      'Partial process tree; some counters could not be read' : 'Core process and descendants only' };
}

function configurationStatus(env) {
  const modules = describeModules(env);
  const settings = Object.entries(modules).map(([key, value]) => ({
    key, variables: value.env.map(item => ({ name: item.name, optional: Boolean(item.optional),
      configured: Boolean(env[item.name]) }))
  }));
  const oauth = ['teacher-planner', 'student-tracker', 'dtech-catalogue', 'assessment-manager'].map(integration => {
    let status;
    try { status = mcpSettings(env, integration).callback ? 'Configured; live token renewal not checked' : 'Callback not configured'; }
    catch { status = 'Invalid origin or callback configuration'; }
    return { integration, status, refresh: integration === 'dtech-catalogue' ? 'Rotating refresh tokens supported' : 'Reconnect after eight hours' };
  });
  return { modules: settings, oauth,
    google: env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET ? 'Credentials configured; sign-in not tested' : 'Credentials incomplete' };
}

function deploymentDetails(env) {
  const commit = String(env.RENDER_GIT_COMMIT || '');
  return { commit: /^[a-f0-9]{7,40}$/i.test(commit) ? commit : null,
    nodeVersion: process.version, platform: process.platform,
    service: /^[A-Za-z0-9_-]{1,100}$/.test(env.RENDER_SERVICE_NAME || '') ? env.RENDER_SERVICE_NAME : 'WHS APPSystem',
    renderServiceId: /^srv-[a-z0-9]+$/.test(env.RENDER_SERVICE_ID || '') ? env.RENDER_SERVICE_ID : null };
}

function createSystemDiagnostics({ dbQuery = query, env = process.env, containerMemory = readContainerMemory,
  processTree = readProcesses, hosted = hostedDiagnostics, now = () => new Date(),
  memoryUsage = () => process.memoryUsage(), uptime = () => process.uptime(),
  schedule = setInterval, cancel = clearInterval } = {}) {
  const instanceId = crypto.randomUUID();
  let timer, recording = false, lastSaved = null, lastError = null;
  async function capture() {
    const [container, processes] = await Promise.all([containerMemory(), processTree()]);
    const memory = memoryUsage();
    const started = Date.now();
    let core;
    try { await dbQuery('SELECT 1 AS system_manager_connection_check'); core = { status: 'Connected', latencyMs: Date.now() - started }; }
    catch { core = { status: 'Connection check failed', latencyMs: null }; }
    return { observedAt: now().toISOString(), instanceId, uptimeSeconds: Math.floor(uptime()),
      deployment: deploymentDetails(env), container, node: { rssBytes: memory.rss, heapUsedBytes: memory.heapUsed,
        heapTotalBytes: memory.heapTotal, externalBytes: memory.external, arrayBufferBytes: memory.arrayBuffers },
      processes, hostedApps: hosted(), configuration: configurationStatus(env), core };
  }
  async function save(kind) {
    if (recording) throw new Error('A diagnostic snapshot is already being recorded. Try again shortly.');
    recording = true;
    try {
      const details = await capture();
      const result = await dbQuery(`INSERT INTO system_diagnostic_snapshots(kind,instance_id,details)
        VALUES($1,$2,$3::jsonb) RETURNING id`, [kind, instanceId, JSON.stringify(details)]);
      await dbQuery(`DELETE FROM system_diagnostic_snapshots WHERE recorded_at < NOW() - INTERVAL '7 days'`);
      lastSaved = now().toISOString(); lastError = null;
      return result.rows[0].id;
    } catch (error) {
      lastError = 'Diagnostic recording failed. Check Core database availability and migrations.';
      console.error('System Manager diagnostic recording failed.');
      throw new Error(lastError);
    } finally { recording = false; }
  }
  async function automatic(kind) {
    try { await save(kind); } catch { /* save reports the sanitized failure to administrators and logs it. */ }
  }
  function start() {
    if (timer) return;
    automatic('startup');
    timer = schedule(() => { if (!recording) automatic('sample'); }, SAMPLE_MS);
    timer.unref?.();
  }
  function stop() { if (timer) cancel(timer); timer = undefined; }
  return { capture, save, start, stop, state: () => ({ instanceId, lastSaved, lastError, recording }) };
}

function validateIncident(body) {
  const details = {};
  for (const [key, limit] of Object.entries({ title: 200, occurredAt: 30, symptoms: 4000,
    cause: 4000, actions: 4000, outcome: 4000 })) {
    if (typeof body[key] !== 'string' || body[key].trim().length > limit) throw new Error('Enter valid ' + key + ' text.');
    details[key] = body[key].trim();
  }
  const date = details.occurredAt;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})$/.test(date) ||
      !Number.isFinite(Date.parse(date)) || Number(date.slice(11, 13)) > 23 ||
      new Date(date.slice(0, 10)).toISOString().slice(0, 10) !== date.slice(0, 10)) {
    throw new Error('Enter an ISO date and time including timezone, for example 2026-11-30T07:51:00+13:00.');
  }
  details.occurredAt = new Date(date).toISOString();
  if (!details.title || !details.symptoms || !statuses.includes(body.status)) throw new Error('Title, symptoms and a valid status are required.');
  if (body.status === 'Resolved' && !details.outcome) throw new Error('Record the verified outcome before resolving an incident.');
  if (Object.values(details).some(value => /-----BEGIN .*PRIVATE KEY-----|Bearer\s+[A-Za-z0-9._-]{15,}|(?:postgres(?:ql)?|https?):\/\/[^/\s]+:[^/\s]+@/i.test(value))) {
    throw new Error('Remove credentials or tokens before saving incident notes.');
  }
  return { ...details, status: body.status };
}

function createSystemManagerRouter({ dbQuery = query, diagnostics = createSystemDiagnostics({ dbQuery }) } = {}) {
  const router = express.Router();
  router.use(ensureAuthenticated, ensureRole('ADMIN'));
  router.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (!req.session.systemManagerCsrf) req.session.systemManagerCsrf = crypto.randomBytes(32).toString('hex');
    if (!['GET', 'HEAD'].includes(req.method)) {
      const supplied = Buffer.from(typeof req.body?.csrf === 'string' ? req.body.csrf : '');
      const expected = Buffer.from(req.session.systemManagerCsrf);
      if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
        return res.status(403).render('error', { title: 'Form expired', message: 'Reload System Manager before saving. No changes were made.' });
      }
    }
    next();
  });
  router.get('/', async (req, res, next) => {
    try {
      const [current, samples, modules, migrations, incidents] = await Promise.all([
        diagnostics.capture(),
        dbQuery(`SELECT id,recorded_at,kind,instance_id,details->'container' AS container,details->'node' AS node
          FROM system_diagnostic_snapshots WHERE recorded_at >= NOW() - INTERVAL '7 days' ORDER BY recorded_at DESC LIMIT 2016`),
        dbQuery('SELECT module_key,display_name,path,is_active FROM modules ORDER BY display_name'),
        dbQuery('SELECT id,applied_at FROM schema_migrations ORDER BY id DESC LIMIT 8'),
        dbQuery('SELECT id,details,version,updated_at FROM system_incidents ORDER BY updated_at DESC,id DESC LIMIT 20')
      ]);
      res.render('admin/system-manager', { title: 'System Manager', pageStylesheet: '/system-manager.css',
        current, samples: samples.rows, modules: modules.rows, migrations: migrations.rows, incidents: incidents.rows,
        recorder: diagnostics.state(), csrf: req.session.systemManagerCsrf, statuses, mib,
        saved: req.query.saved === '1' });
    } catch (error) { next(error); }
  });
  router.post('/snapshots', async (req, res, next) => {
    try { const id = await diagnostics.save('manual'); res.redirect('/admin/system-manager/snapshots/' + id + '?saved=1'); }
    catch (error) { next(error); }
  });
  router.get('/snapshots/:id', async (req, res, next) => {
    if (!/^[1-9]\d{0,17}$/.test(req.params.id)) return res.status(400).render('error', { title: 'Invalid snapshot', message: 'Choose a valid diagnostic snapshot.' });
    try {
      const result = await dbQuery(`SELECT id,recorded_at,kind,details FROM system_diagnostic_snapshots
        WHERE id=$1 AND recorded_at >= NOW() - INTERVAL '7 days'`, [req.params.id]);
      if (!result.rows.length) return res.status(404).render('error', { title: 'Snapshot unavailable', message: 'The snapshot does not exist or has passed its seven-day retention limit.' });
      res.render('admin/system-snapshot', { title: 'System snapshot', pageStylesheet: '/system-manager.css',
        snapshot: result.rows[0], saved: req.query.saved === '1' });
    } catch (error) { next(error); }
  });
  router.get('/incidents/:id', async (req, res, next) => {
    if (!/^[1-9]\d{0,17}$/.test(req.params.id)) return res.status(400).render('error', { title: 'Invalid incident', message: 'Choose a valid incident.' });
    try {
      const result = await dbQuery('SELECT * FROM system_incidents WHERE id=$1', [req.params.id]);
      if (!result.rows.length) return res.status(404).render('error', { title: 'Incident unavailable', message: 'This incident does not exist.' });
      res.render('admin/system-incident', { title: 'System incident', pageStylesheet: '/system-manager.css',
        incident: result.rows[0], statuses, csrf: req.session.systemManagerCsrf });
    } catch (error) { next(error); }
  });
  for (const route of ['/incidents', '/incidents/:id']) router.post(route, async (req, res, next) => {
    let details;
    try {
      details = validateIncident(req.body);
      if (req.params.id && (!/^[1-9]\d{0,17}$/.test(req.params.id) || !/^[1-9]\d{0,8}$/.test(req.body.version || ''))) {
        throw new Error('A valid incident and version are required.');
      }
    } catch (error) { return res.status(400).render('error', { title: 'Invalid incident', message: error.message }); }
    try {
      if (req.params.id) {
        const result = await dbQuery(`UPDATE system_incidents SET
          history=history || jsonb_build_array(jsonb_build_object('details',details,'version',version,'updated_at',updated_at,'updated_by',updated_by)),
          details=$1::jsonb,updated_by=$2,updated_at=NOW(),version=version+1
          WHERE id=$3 AND version=$4 RETURNING id`, [JSON.stringify(details), req.user.email, req.params.id, Number(req.body.version)]);
        if (!result.rows.length) return res.status(409).render('error', { title: 'Incident changed', message: 'Reload the incident before saving. No changes were made.' });
      } else await dbQuery('INSERT INTO system_incidents(details,created_by,updated_by) VALUES($1::jsonb,$2,$2)', [JSON.stringify(details), req.user.email]);
      res.redirect('/admin/system-manager?saved=1');
    } catch (error) { next(error); }
  });
  return router;
}

module.exports = { createSystemDiagnostics, createSystemManagerRouter, readContainerMemory, readProcesses, validateIncident };
