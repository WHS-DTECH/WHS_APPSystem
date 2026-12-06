const crypto = require('crypto');
const express = require('express');

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const categories = ['procedure', 'equipment', 'training'];
const statuses = ['open', 'completed'];

function validate(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      !categories.includes(input.category) || !statuses.includes(input.status)) return null;
  const field = (value, limit, required = false) => typeof value === 'string' &&
    value.trim().length <= limit && (!required || value.trim().length > 0) &&
    !/[\u0000-\u001f\u007f]/.test(value) ? value.trim() : null;
  const title = field(input.title, 160, true);
  const owner = field(input.owner, 120, true);
  const notes = field(input.notes, 500);
  const due = field(input.due, 10, true);
  if (title === null || owner === null || notes === null || due === null ||
      !/^\d{4}-\d{2}-\d{2}$/.test(due) || Number(due.slice(0, 4)) < 1000) return null;
  const date = new Date(due + 'T00:00:00Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== due) return null;
  return { category: input.category, title, owner, notes, due, status: input.status };
}

function createHealthSafetyRouter({ query }) {
  const router = express.Router();
  let ready;
  async function initialize() {
    if (!query) throw new Error('Health and Safety storage is not configured.');
    if (!ready) ready = query(`CREATE TABLE IF NOT EXISTS la_health_safety_actions (
      id uuid PRIMARY KEY, category text NOT NULL, title text NOT NULL, owner text NOT NULL,
      due date NOT NULL, status text NOT NULL, notes text NOT NULL, version integer NOT NULL DEFAULT 1,
      updated_at timestamptz NOT NULL DEFAULT now())`).catch(error => { ready = null; throw error; });
    await ready;
  }
  router.use((req, res, next) => {
    if (!req.session) return res.status(503).json({ error: 'Your school session is unavailable. Reload the page.' });
    if (!req.session.healthSafetyCsrf) req.session.healthSafetyCsrf = crypto.randomBytes(32).toString('hex');
    if (req.method !== 'GET') {
      const actual = Buffer.from(req.get('x-health-safety-csrf') || '');
      const expected = Buffer.from(req.session.healthSafetyCsrf);
      if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
        return res.status(403).json({ error: 'Your session changed. Reload the page and try again.' });
      }
    }
    next();
  });
  const handle = action => async (req, res) => {
    try { await initialize(); await action(req, res); }
    catch (error) {
      console.error('Health and Safety tracking failed:', error.name);
      res.status(503).json({ error: 'Health and Safety tracking is unavailable. Please retry.' });
    }
  };
  const columns = "id,category,title,owner,to_char(due,'YYYY-MM-DD') AS due,status,notes,version";
  router.get('/', handle(async (req, res) => {
    const result = await query(`SELECT ${columns} FROM la_health_safety_actions ORDER BY due, title, id`);
    const parts = new Intl.DateTimeFormat('en-NZ', { timeZone: 'Pacific/Auckland',
      year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
    const part = name => parts.find(item => item.type === name).value;
    const today = `${part('year')}-${part('month')}-${part('day')}`;
    res.json({ records: result.rows, today, csrf: req.session.healthSafetyCsrf });
  }));
  router.post('/', express.json({ limit: '4kb' }), handle(async (req, res) => {
    const data = validate(req.body);
    if (!data) return res.status(400).json({ error: 'Enter a category, title, owner, valid due date and status. Notes must be under 500 characters.' });
    const result = await query(`INSERT INTO la_health_safety_actions (id,category,title,owner,due,status,notes)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING ${columns}`,
    [crypto.randomUUID(), data.category, data.title, data.owner, data.due, data.status, data.notes]);
    res.status(201).json({ record: result.rows[0] });
  }));
  router.put('/:id', express.json({ limit: '4kb' }), handle(async (req, res) => {
    const data = validate(req.body);
    if (!UUID.test(req.params.id) || !data || !Number.isSafeInteger(req.body.version) || req.body.version < 1) {
      return res.status(400).json({ error: 'Enter valid tracking details and reload before editing.' });
    }
    const result = await query(`UPDATE la_health_safety_actions SET category=$1,title=$2,owner=$3,due=$4,status=$5,
      notes=$6,version=version+1,updated_at=now() WHERE id=$7 AND version=$8 RETURNING ${columns}`,
    [data.category, data.title, data.owner, data.due, data.status, data.notes, req.params.id, req.body.version]);
    if (!result.rows.length) return res.status(409).json({ error: 'This record changed or is no longer available. Reload the tracking list before saving.' });
    res.json({ record: result.rows[0] });
  }));
  return router;
}

module.exports = { createHealthSafetyRouter };
