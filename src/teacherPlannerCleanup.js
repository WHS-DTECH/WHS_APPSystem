const crypto = require('node:crypto');
const { Pool } = require('pg');
const { databaseOptions } = require('./modules/teacherPlanner');
const { migrate } = require('./legacy/teacher-planner/migrate');
const { attendanceCleanupReport } = require('./legacy/teacher-planner/attendanceCleanupReport');
const { validGroups } = require('./legacy/teacher-planner/attendance');

const tables = [
  { name: 'planner_attendance_groups', order: 'owner_id, year' },
  { name: 'planner_attendance_marks', order: 'owner_id, year, student_id, lesson_date, period' },
  { name: 'planner_attendance_admin_sync', order: 'admin_id, year' }
];
const fail = (message, status = 409) => Object.assign(new Error(message), { status });
const object = value => value && typeof value === 'object' && !Array.isArray(value);

function cleanedGroups(content) {
  if (!object(content) || Object.keys(content).some(key => !['groups', 'imports', 'driveSync'].includes(key)) ||
      !validGroups({ groups: content.groups }) ||
      (content.imports !== undefined && !object(content.imports)) ||
      (content.driveSync !== undefined && !object(content.driveSync))) {
    throw fail('A saved Attendance class list is invalid. No data was changed.');
  }
  const cleaned = { ...content, groups: content.groups.map(group => ({ ...group, students: [] })) };
  if (Object.hasOwn(cleaned, 'imports')) cleaned.imports = {};
  if (cleaned.driveSync) cleaned.driveSync = { ...cleaned.driveSync, processed: {} };
  return cleaned;
}

async function snapshot(client, year, generation) {
  const hash = crypto.createHash('sha256').update(JSON.stringify([year, generation]));
  const buckets = new Map([
    ['Attendance marks', new Map()],
    ['Saved student roster entries', new Map()],
    ['Import history entries', new Map()],
    ['Personal Drive checkpoint entries', new Map()],
    ['Admin Drive checkpoint entries', new Map()]
  ]);
  const add = (label, y, count) => {
    if (count) buckets.get(label).set(y, (buckets.get(label).get(y) || 0) + count);
  };
  for (const table of tables) {
    const result = await client.query(`SELECT row_to_json(item)::text AS row FROM
      (SELECT * FROM ${table.name} WHERE ($1::integer IS NULL OR year=$1) ORDER BY ${table.order}) item`, [year]);
    hash.update(table.name + '\n');
    for (const item of result.rows) {
      hash.update(item.row + '\n');
      const row = JSON.parse(item.row);
      if (table.name === 'planner_attendance_marks') add('Attendance marks', row.year, 1);
      if (table.name === 'planner_attendance_groups') {
        cleanedGroups(row.content);
        add('Saved student roster entries', row.year, row.content.groups.reduce((n, group) => n + group.students.length, 0));
        add('Import history entries', row.year, Object.keys(row.content.imports || {}).length);
        const processed = row.content.driveSync?.processed;
        if (processed !== undefined && !object(processed)) throw fail('Personal Attendance Drive checkpoints are invalid. No data was changed.');
        add('Personal Drive checkpoint entries', row.year, Object.keys(processed || {}).length);
      }
      if (table.name === 'planner_attendance_admin_sync') {
        if (!object(row.processed) || !Object.values(row.processed).every(object)) {
          throw fail('Admin Attendance Drive checkpoints are invalid. No data was changed.');
        }
        add('Admin Drive checkpoint entries', row.year,
          Object.values(row.processed).reduce((n, entries) => n + Object.keys(entries).length, 0));
      }
    }
  }
  return { token: hash.digest('base64url'), counts: [...buckets].map(([label, years]) => ({
    label, years: [...years].sort((a, b) => a[0] - b[0]).map(([year, count]) => ({ year, count }))
  })) };
}

function createTeacherPlannerCleanupClient({ env = process.env, pool: injectedPool, migratePlanner = migrate } = {}) {
  let pool = injectedPool, ready;
  async function getPool() {
    if (!pool) {
      const options = databaseOptions(env);
      pool = new Pool(options);
      pool.on('error', () => console.error('Teacher Planner cleanup database connection failed.'));
      ready = migratePlanner(options).catch(error => { ready = null; throw error; });
    }
    if (!injectedPool && !ready) ready = migratePlanner(databaseOptions(env)).catch(error => { ready = null; throw error; });
    if (ready) await ready;
    return pool;
  }
  return async ({ operation, actor, year, token }) => {
    const client = await (await getPool()).connect();
    let transaction = false, discard = false;
    try {
      if (operation === 'sync-status') {
        const state = await client.query('SELECT paused FROM planner_attendance_cleanup_lock WHERE singleton');
        if (state.rows.length !== 1) throw fail('Attendance pause status is unavailable.', 503);
        return { paused: state.rows[0].paused };
      }
      await client.query(operation === 'prepare' ? 'BEGIN ISOLATION LEVEL REPEATABLE READ' : 'BEGIN');
      transaction = true;
      if (operation === 'delete') {
        await client.query('LOCK TABLE ' + tables.map(table => table.name).join(', ') + ' IN SHARE ROW EXCLUSIVE MODE');
      }
      const state = await client.query(`SELECT paused,generation::text AS generation FROM planner_attendance_cleanup_lock
        WHERE singleton FOR UPDATE`);
      if (state.rows.length !== 1) throw fail('Attendance pause status is unavailable.', 503);
      if (operation === 'pause-sync' || operation === 'resume-sync') {
        const paused = operation === 'pause-sync';
        await client.query('UPDATE planner_attendance_cleanup_lock SET paused=$1,generation=generation+1 WHERE singleton AND paused<>$1', [paused]);
        await client.query('COMMIT'); transaction = false;
        return { paused };
      }
      if (!state.rows[0].paused) throw fail('Pause Attendance changes before reviewing or cleaning data.');
      if (operation !== 'delete' && operation !== 'prepare') throw fail('Unknown Attendance cleanup operation.', 400);
      const reviewed = await snapshot(client, year, state.rows[0].generation);
      if (operation === 'prepare') {
        await client.query('COMMIT'); transaction = false;
        return { ...reviewed, report: (await attendanceCleanupReport(year, reviewed.counts)).toString('base64') };
      }
      if (typeof token !== 'string' || token !== reviewed.token) {
        throw fail('Attendance data or pause settings changed. Download a new review PDF.');
      }
      await client.query("SELECT set_config('whs.attendance_cleanup', 'enabled', true)");
      await client.query('DELETE FROM planner_attendance_marks WHERE ($1::integer IS NULL OR year=$1)', [year]);
      const groups = await client.query(`SELECT owner_id,year,content FROM planner_attendance_groups
        WHERE ($1::integer IS NULL OR year=$1) ORDER BY owner_id,year`, [year]);
      for (const row of groups.rows) {
        await client.query(`UPDATE planner_attendance_groups SET content=$3::jsonb,revision=revision+1,updated_at=now()
          WHERE owner_id=$1 AND year=$2`, [row.owner_id, row.year, JSON.stringify(cleanedGroups(row.content))]);
      }
      await client.query(`UPDATE planner_attendance_admin_sync SET processed='{}'::jsonb,revision=revision+1,updated_at=now()
        WHERE ($1::integer IS NULL OR year=$1) AND processed<>'{}'::jsonb`, [year]);
      const deleted = reviewed.counts.map(item => ({
        label: item.label, count: item.years.reduce((total, entry) => total + entry.count, 0)
      }));
      await client.query('INSERT INTO planner_attendance_cleanup_receipts(actor_id,attendance_year,counts) VALUES ($1,$2,$3::jsonb)',
        [actor, year, JSON.stringify(deleted)]);
      await client.query('COMMIT'); transaction = false;
      return { deleted };
    } finally {
      if (transaction) {
        try { await client.query('ROLLBACK'); }
        catch (error) { discard = true; console.error('Attendance cleanup rollback failed:', error.message); }
      }
      client.release(discard);
    }
  };
}

module.exports = { createTeacherPlannerCleanupClient, cleanedGroups, snapshot };
