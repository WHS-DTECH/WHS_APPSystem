'use strict';

const { isDeepStrictEqual } = require('node:util');

const invalid = message => Object.assign(new Error(message), { status: 400 });

function validateRows(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 1000) {
    throw invalid('The Topic Index must contain between 1 and 1000 topics. Nothing was changed.');
  }
  const seen = new Set();
  return rows.map(row => {
    if (!row || typeof row !== 'object') throw invalid('A spreadsheet row is invalid. Nothing was changed.');
    const fields = ['id', 'years', 'unit', 'pathway'];
    if (fields.some(key => typeof row[key] !== 'string' || !row[key].trim() || row[key].trim().length > 300)) {
      throw invalid('Every topic needs an ID, Years, Topics and Pathway (up to 300 characters). Nothing was changed.');
    }
    if (typeof row.subtopic !== 'string' || row.subtopic.trim().length > 300) {
      throw invalid('Every topic needs a valid Sub-topic field. Refresh the page and sync again.');
    }
    const item = Object.fromEntries(fields.map(key => [key, row[key].trim()]));
    item.subtopic = row.subtopic.trim();
    if (!/^[A-Za-z0-9_-]{1,60}$/.test(item.id) || seen.has(item.id.toUpperCase())) {
      throw invalid('Each unit needs a unique stable ID. Check duplicate or invalid IDs. Nothing was changed.');
    }
    seen.add(item.id.toUpperCase());
    item.id = item.id.toUpperCase();
    return item;
  });
}

function compare(current, incoming) {
  const byId = new Map(current.map(item => [item.id, item]));
  const ids = new Set(incoming.map(item => item.id));
  const added = [], changed = [], unchanged = [];
  for (const item of incoming) {
    const old = byId.get(item.id);
    if (!old) added.push(item);
    else if (old.years !== item.years || old.unit !== item.unit || old.pathway !== item.pathway ||
        old.subtopic !== item.subtopic || old.missing) {
      changed.push({ before: old, after: item });
    } else unchanged.push(item);
  }
  return { added, changed, unchanged: unchanged.length, missing: current.filter(item => !item.removalConfirmed && !ids.has(item.id)) };
}

function pathwayNames(rows) {
  const names = new Set();
  for (const item of rows) {
    for (const part of item.pathway.split(';')) {
      const name = part.trim();
      if (!name) throw invalid('A unit has an empty pathway. Nothing was changed.');
      names.add(name === 'DMI' ? 'Design, Make, and Innovate' : name);
    }
  }
  if (names.size > 50) throw invalid('The Topic Index has more than 50 pathways. Nothing was changed.');
  return names;
}

function validateOverviews(overviews, units) {
  if (overviews === undefined) return null;
  const expected = pathwayNames(units);
  if (!Array.isArray(overviews) || overviews.length !== expected.size) {
    throw invalid('Every pathway sheet must be included in the sync. Nothing was changed.');
  }
  return overviews.map(overview => {
    if (!overview || typeof overview.name !== 'string' || !expected.delete(overview.name) ||
        !Array.isArray(overview.headings) || overview.headings.length < 2 || overview.headings.length > 20 ||
        overview.headings.some(value => typeof value !== 'string' || !value.trim() || value.length > 300) ||
        !Array.isArray(overview.rows) || !overview.rows.length || overview.rows.length > 1000 ||
        overview.rows.some(row => !Array.isArray(row) || row.length !== overview.headings.length ||
          row.some(value => typeof value !== 'string' || value.length > 10000) || !row.some(value => value.trim()))) {
      throw invalid('A pathway sheet is missing, empty or invalid. Nothing was changed.');
    }
    return { name: overview.name, headings: overview.headings, rows: overview.rows };
  });
}

function createUnitIndexStore(pool) {
  async function readLessonActivities() {
    const result = await pool.query(`SELECT activities, synced_at AS "syncedAt", last_error AS "lastError"
      FROM library_lesson_activities WHERE singleton = TRUE`);
    if (!result.rows.length) throw new Error('Lesson Activity storage is not initialized.');
    return result.rows[0];
  }
  async function saveLessonActivities(activities, connectionId) {
    const result = await pool.query(`UPDATE library_lesson_activities SET activities = $1::jsonb, synced_at = NOW(), last_error = NULL
      WHERE singleton = TRUE AND EXISTS
      (SELECT 1 FROM library_spreadsheet_connection WHERE singleton = TRUE AND connection_id = $2)`,
    [JSON.stringify(activities), connectionId]);
    if (result.rowCount !== 1) throw new Error('The spreadsheet connection changed during Lesson Activity sync.');
  }
  async function failLessonActivities(connectionId) {
    await pool.query(`UPDATE library_lesson_activities SET last_error = $1 WHERE singleton = TRUE AND EXISTS
      (SELECT 1 FROM library_spreadsheet_connection WHERE singleton = TRUE AND connection_id = $2)`,
    ['Lesson Activity sync failed. Check spreadsheet access and format; the last saved activities may be out of date.', connectionId]);
  }
  async function readThemeGuides() {
    const result = await pool.query(`SELECT guides, synced_at AS "syncedAt", last_error AS "lastError"
      FROM library_theme_guides WHERE singleton = TRUE`);
    if (!result.rows.length) throw new Error('Theme Guide storage is not initialized.');
    return result.rows[0];
  }
  async function saveThemeGuides(guides, connectionId) {
    const result = await pool.query(`UPDATE library_theme_guides SET guides = $1::jsonb, synced_at = NOW(), last_error = NULL
      WHERE singleton = TRUE AND EXISTS
      (SELECT 1 FROM library_spreadsheet_connection WHERE singleton = TRUE AND connection_id = $2)`,
    [JSON.stringify(guides), connectionId]);
    if (result.rowCount !== 1) throw new Error('The spreadsheet connection changed during Theme Guide sync.');
  }
  async function failThemeGuides(connectionId) {
    await pool.query(`UPDATE library_theme_guides SET last_error = $1 WHERE singleton = TRUE AND EXISTS
      (SELECT 1 FROM library_spreadsheet_connection WHERE singleton = TRUE AND connection_id = $2)`,
    ['Theme Guide sync failed. Check spreadsheet access and format; the last saved guides may be out of date.', connectionId]);
  }
  async function read(client = pool) {
    const state = await client.query('SELECT revision, synced_at FROM library_unit_index_state WHERE singleton = TRUE');
    const records = await client.query(
      'SELECT source_id AS id, years, unit_name AS unit, pathway, subtopic, missing_from_source AS missing, removal_confirmed AS "removalConfirmed" FROM library_unit_index ORDER BY source_id'
    );
    const overviews = await client.query('SELECT name, headings, rows, synced_at AS "syncedAt" FROM library_pathway_overviews ORDER BY name');
    const details = await client.query('SELECT source_id AS id, details, synced_at AS "syncedAt" FROM library_unit_details ORDER BY source_id');
    const connection = await client.query('SELECT last_attempt AS "lastAttempt", last_success AS "lastSuccess", last_error AS "lastError" FROM library_spreadsheet_connection WHERE singleton = TRUE');
    const plans = await client.query('SELECT topics, synced_at AS "syncedAt" FROM library_topic_unit_plans WHERE singleton = TRUE');
    if (!plans.rows.length) throw new Error('Topic Unit Plan storage is not initialized.');
    return { revision: state.rows[0].revision, syncedAt: state.rows[0].synced_at, items: records.rows,
      overviews: overviews.rows, details: details.rows, topicUnitPlans: plans.rows[0].topics, automatic: connection.rows[0] || null };
  }
  async function preview(rows, overviews) {
    const incoming = validateRows(rows);
    const incomingOverviews = validateOverviews(overviews, incoming);
    const current = await read();
    const byName = new Map(current.overviews.map(item => [item.name, item]));
    const changedOverviews = incomingOverviews?.filter(item => {
      const old = byName.get(item.name);
      return !old || JSON.stringify([old.headings, old.rows]) !== JSON.stringify([item.headings, item.rows]);
    }).map(item => item.name);
    return { revision: current.revision, ...compare(current.items, incoming), changedOverviews };
  }
  async function apply(rows, revision, actorId, overviews, details, connectionId, topicUnitPlans) {
    const incoming = validateRows(rows);
    const incomingOverviews = validateOverviews(overviews, incoming);
    if (details !== undefined && (!Array.isArray(details) || details.length !== incoming.length ||
        details.some(item => !item || !incoming.some(unit => unit.id === item.id)) ||
        new Set(details.map(item => item.id)).size !== incoming.length)) {
      throw invalid('Topic details do not match the Topic Index. Nothing was changed.');
    }
    if (topicUnitPlans !== undefined && (!Array.isArray(topicUnitPlans) ||
        topicUnitPlans.some(topic => !topic || typeof topic.topic !== 'string' || !Array.isArray(topic.plans)))) {
      throw invalid('Topic Unit Plan snapshots are invalid. Nothing was changed.');
    }
    if (!Number.isInteger(revision) || revision < 0) throw invalid('Preview the sync again before applying it.');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const state = await client.query('SELECT revision FROM library_unit_index_state WHERE singleton = TRUE FOR UPDATE');
      if (state.rows[0].revision !== revision) {
        throw Object.assign(new Error('The library changed since this preview. Preview the sync again.'), { status: 409 });
      }
      if (connectionId) {
        const connection = await client.query('SELECT connection_id FROM library_spreadsheet_connection WHERE singleton = TRUE FOR UPDATE');
        if (connection.rows[0]?.connection_id !== connectionId) {
          throw Object.assign(new Error('The spreadsheet connection changed during sync.'), { status: 409 });
        }
        const current = await read(client);
        const differences = compare(current.items, incoming);
        const sameOverviews = incomingOverviews && incomingOverviews.every(item => {
          const previous = current.overviews.find(entry => entry.name === item.name);
          return previous && isDeepStrictEqual([previous.headings, previous.rows], [item.headings, item.rows]);
        });
        const sameDetails = details && details.every(item => {
          const previous = current.details.find(entry => entry.id === item.id);
          return previous && isDeepStrictEqual(previous.details, item);
        });
        const samePlans = topicUnitPlans === undefined || isDeepStrictEqual(current.topicUnitPlans, topicUnitPlans);
        if (!differences.added.length && !differences.changed.length && !differences.missing.some(item => !item.missing) &&
            sameOverviews && sameDetails && samePlans) {
          await client.query(`UPDATE library_spreadsheet_connection SET last_success = NOW(), last_error = NULL
            WHERE singleton = TRUE AND connection_id = $1`, [connectionId]);
          await client.query('COMMIT');
          return read();
        }
      }
      await client.query('UPDATE library_unit_index SET missing_from_source = TRUE');
      for (const item of incoming) {
        await client.query(`INSERT INTO library_unit_index (source_id, years, unit_name, pathway, subtopic, missing_from_source)
          VALUES ($1, $2, $3, $4, $5, FALSE)
          ON CONFLICT (source_id) DO UPDATE SET years = EXCLUDED.years, unit_name = EXCLUDED.unit_name,
            pathway = EXCLUDED.pathway, subtopic = EXCLUDED.subtopic, missing_from_source = FALSE, removal_confirmed = FALSE`,
        [item.id, item.years, item.unit, item.pathway, item.subtopic]);
      }
      if (incomingOverviews) {
        for (const item of incomingOverviews) {
          await client.query(`INSERT INTO library_pathway_overviews (name, headings, rows, synced_at)
            VALUES ($1, $2::jsonb, $3::jsonb, NOW())
            ON CONFLICT (name) DO UPDATE SET headings = EXCLUDED.headings, rows = EXCLUDED.rows, synced_at = NOW()`,
          [item.name, JSON.stringify(item.headings), JSON.stringify(item.rows)]);
        }
        if (details) {
          for (const item of details) {
            await client.query(`INSERT INTO library_unit_details (source_id, details, synced_at)
              VALUES ($1, $2::jsonb, NOW())
              ON CONFLICT (source_id) DO UPDATE SET details = EXCLUDED.details, synced_at = NOW()`,
            [item.id, JSON.stringify(item)]);
          }
        }
        if (topicUnitPlans !== undefined) {
          const result = await client.query(`UPDATE library_topic_unit_plans SET topics = $1::jsonb, synced_at = NOW()
            WHERE singleton = TRUE`, [JSON.stringify(topicUnitPlans)]);
          if (result.rowCount !== 1) throw new Error('Topic Unit Plan storage is not initialized.');
        }
      }
      await client.query(`UPDATE library_unit_index_state SET revision = revision + 1,
        synced_at = NOW(), synced_by = $1 WHERE singleton = TRUE`, [actorId]);
      if (connectionId) {
        await client.query(`UPDATE library_spreadsheet_connection SET last_success = NOW(), last_error = NULL
          WHERE singleton = TRUE AND connection_id = $1`, [connectionId]);
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
    return read();
  }
  return { read, preview, apply, readThemeGuides, saveThemeGuides, failThemeGuides,
    readLessonActivities, saveLessonActivities, failLessonActivities };
}

module.exports = { createUnitIndexStore, validateRows, compare };
