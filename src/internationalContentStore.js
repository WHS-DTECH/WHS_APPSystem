const { withTransaction } = require('./internationalDatabase');
const {
  internationalContentState, projectAudienceContent, applyInternationalContentChange,
  validContentChange, validAudienceContentRequest
} = require('./internationalParent');

const fields = { information: 'paragraphs', activities: 'paragraphs', calendar: 'events' };

function snapshot(row) {
  const revision = Number(row?.revision);
  if (!row || !Number.isSafeInteger(revision) || revision < 0 || !row.payload) {
    throw new Error('International content storage is invalid.');
  }
  return {
    exists: true,
    data: () => row.payload,
    updateTime: { seconds: revision, nanoseconds: 0 }
  };
}

function createInternationalContentStore(pool) {
  async function read(query, kind, lock = false) {
    if (!Object.hasOwn(fields, kind)) throw new Error('Invalid International content type.');
    const result = await query(`SELECT payload,revision FROM international_content WHERE kind=$1${lock ? ' FOR UPDATE' : ''}`, [kind]);
    return internationalContentState(snapshot(result.rows[0]), kind);
  }

  async function content(kind) {
    return read(pool.query.bind(pool), kind);
  }

  async function sharedContent(kind, language) {
    if (!validAudienceContentRequest(kind, language)) throw new Error('Invalid International content request.');
    return projectAudienceContent(await content(kind), kind, language);
  }

  async function changeContent(kind, change, actorId) {
    if (!validContentChange(kind, change)) throw new Error('Invalid International content change.');
    await withTransaction(pool, async client => {
      const current = await client.query('SELECT payload,revision FROM international_content WHERE kind=$1 FOR UPDATE', [kind]);
      const state = internationalContentState(snapshot(current.rows[0]), kind);
      if (state.revision !== change.revision) {
        throw Object.assign(new Error('International content changed.'), { code: 'link-review-conflict' });
      }
      const { entries, id } = applyInternationalContentChange(kind, change, current.rows[0].payload[fields[kind]]);
      const payload = { ...current.rows[0].payload, [fields[kind]]: entries };
      await client.query('UPDATE international_content SET payload=$2,revision=revision+1 WHERE kind=$1',
        [kind, JSON.stringify(payload)]);
      await client.query(`INSERT INTO international_reporting_audit(actor_id,action,details)
        VALUES ($1,'content-change',$2)`, [actorId, JSON.stringify({
        kind, action: change.action, entryId: id, language: change.language || null
      })]);
    });
  }

  async function checkAccess(query, audience, uid, email) {
    if (audience === 'parent') {
      const result = await query(`SELECT 1 FROM international_parent_students
        WHERE parent_uid=$1 AND active=true AND (authorised_email IS NULL OR authorised_email=lower(trim($2))) LIMIT 1 FOR SHARE`,
      [uid, email || null]);
      return result.rows.length > 0;
    }
    if (audience === 'student') {
      const result = await query(`SELECT 1 FROM international_students
        WHERE core_user_id=$1 AND kamar_status='Current' FOR SHARE`, [uid]);
      return result.rows.length === 1;
    }
    throw new Error('Invalid International audience.');
  }

  async function audienceAccess(audience, uid, email) {
    return withTransaction(pool, client => checkAccess(client.query.bind(client), audience, uid, email));
  }

  async function audienceContent(audience, uid, kind, language, email) {
    if (!validAudienceContentRequest(kind, language)) throw new Error('Invalid International content request.');
    return withTransaction(pool, async client => {
      const query = client.query.bind(client);
      if (!await checkAccess(query, audience, uid, email)) return null;
      return projectAudienceContent(await read(query, kind), kind, language);
    });
  }

  return { content, sharedContent, changeContent, audienceAccess, audienceContent };
}

module.exports = { createInternationalContentStore };
