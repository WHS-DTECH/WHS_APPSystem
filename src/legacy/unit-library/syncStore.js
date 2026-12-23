'use strict';

const TYPES = new Set(['junior-units', 'senior-standards']);

function invalid(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

function validateSource(type, items) {
  if (!TYPES.has(type)) throw invalid('Choose Junior unit names or Senior standards.');
  if (!Array.isArray(items) || items.length > 10) throw invalid('Enter up to 10 sync entries.');

  if (type === 'junior-units') {
    const names = items.map(item => typeof item === 'string' ? item.trim() : '');
    if (names.some(name => !name || name.length > 200 || /replace\s+with/i.test(name))) {
      throw invalid('Each Junior unit needs a real name of 200 characters or fewer.');
    }
    if (new Set(names.map(name => name.toLocaleLowerCase())).size !== names.length) {
      throw invalid('Remove duplicate Junior unit names before saving.');
    }
    return names;
  }

  const standards = items.map(item => ({
    number: typeof item?.number === 'string' ? item.number.trim() : '',
    title: typeof item?.title === 'string' ? item.title.trim() : ''
  }));
  if (standards.some(item => !/^\d{4,8}$/.test(item.number) || !item.title || item.title.length > 300)) {
    throw invalid('Each Senior standard needs a valid standard number and short name.');
  }
  if (new Set(standards.map(item => item.number)).size !== standards.length) {
    throw invalid('Remove duplicate Senior standards before saving.');
  }
  return standards;
}

function createSyncStore(pool) {
  async function get(courseCode, type) {
    const result = await pool.query(
      `SELECT items, source_year, updated_at FROM library_sync_sources
       WHERE learning_site_code = $1 AND source_type = $2`,
      [courseCode, type]
    );
    return {
      items: result.rows[0]?.items || [],
      sourceYear: result.rows[0]?.source_year || null,
      updatedAt: result.rows[0]?.updated_at || null
    };
  }

  async function save({ courseCode, type, items, actorId, year }) {
    if (typeof courseCode !== 'string' || !/^[A-Z0-9-]{1,20}$/.test(courseCode)) {
      throw invalid('Choose a valid Learning Sites course.');
    }
    if (!Number.isInteger(year) || year < 2000 || year > 2100) {
      throw invalid('Choose a valid school year for this Library source.');
    }
    if (typeof actorId !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(actorId)) {
      throw invalid('A verified staff identity is required.');
    }
    const normalized = validateSource(type, items);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO library_sync_sources (learning_site_code, source_type, items, source_year, updated_by)
         VALUES ($1, $2, $3::jsonb, $4, $5)
         ON CONFLICT (learning_site_code, source_type) DO UPDATE
         SET items = EXCLUDED.items, source_year = EXCLUDED.source_year,
             updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
        [courseCode, type, JSON.stringify(normalized), year, actorId]
      );
      await client.query(
        `INSERT INTO library_sync_activity (learning_site_code, source_type, source_year, actor_id, action, item_count)
         VALUES ($1, $2, $3, $4, 'source-save', $5)`,
        [courseCode, type, year, actorId, normalized.length]
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return { courseCode, type, items: normalized, sourceYear: year };
  }

  return { get, save };
}

module.exports = { createSyncStore, validateSource, TYPES };
