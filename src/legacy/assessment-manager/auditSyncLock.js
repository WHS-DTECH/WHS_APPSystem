const LOCK_ID = 1377474882;

async function withAuditSync(pool, work) {
  const client = await pool.connect();
  let locked = false;
  let discard = false;
  try {
    await client.query('SELECT pg_advisory_lock_shared($1)', [LOCK_ID]);
    locked = true;
    const result = await client.query('SELECT paused, generation::text AS generation FROM assessment_cleanup_sync_lock WHERE singleton');
    if (result.rows.length !== 1) throw new Error('Assessment audit sync state is unavailable.');
    if (result.rows[0].paused) {
      throw Object.assign(new Error('Assessment audit sync is paused by an administrator.'), { status: 409 });
    }
    await client.query("SELECT set_config('whs.assessment_sync_generation', $1, false)", [result.rows[0].generation]);
    return await work(client.query.bind(client));
  } finally {
    try {
      await client.query('RESET whs.assessment_sync_generation');
      if (locked) await client.query('SELECT pg_advisory_unlock_shared($1)', [LOCK_ID]);
    } catch (error) {
      discard = true;
      console.error('Assessment audit sync lease could not be released:', error.message);
    }
    client.release(discard);
  }
}

module.exports = { LOCK_ID, withAuditSync };
