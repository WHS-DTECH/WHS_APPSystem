const crypto = require('node:crypto');
const { encryptTokens, decryptTokens } = require('./legacy/teacher-planner/googleCalendar');
const { LEGACY_TODO_BOARD } = require('./legacy/teacher-planner/trelloRead');

const fields = [
  'TEACHER_PLANNER_TRELLO_OWNER_ID',
  'TEACHER_PLANNER_TRELLO_API_KEY',
  'TEACHER_PLANNER_TRELLO_TOKEN',
  'TEACHER_PLANNER_TRELLO_WRITE_TOKEN',
  'TEACHER_PLANNER_TEACHING_TRELLO_BOARD_ID',
  'TEACHER_PLANNER_TEACHING_TRELLO_LIST_ID'
];
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const ID = /^[0-9a-f]{24}$/i;

function configuration(env) {
  const configuredOwner = env.TEACHER_PLANNER_TRELLO_OWNER_ID;
  if (!configuredOwner) return null;
  const owner = configuredOwner.toLowerCase();
  if (!UUID.test(owner) || !/^[0-9a-f]{32}$/i.test(env.TEACHER_PLANNER_TRELLO_API_KEY || '') ||
      !/^[A-Za-z0-9_-]{32,512}$/.test(env.TEACHER_PLANNER_TRELLO_TOKEN || '')) {
    throw new Error('Legacy Trello owner or read credentials are invalid.');
  }
  if (env.TEACHER_PLANNER_TRELLO_WRITE_TOKEN &&
      !/^[A-Za-z0-9_-]{32,512}$/.test(env.TEACHER_PLANNER_TRELLO_WRITE_TOKEN)) {
    throw new Error('Legacy Trello write credentials are invalid.');
  }
  if ((env.TEACHER_PLANNER_TEACHING_TRELLO_BOARD_ID || env.TEACHER_PLANNER_TEACHING_TRELLO_LIST_ID) &&
      (!ID.test(env.TEACHER_PLANNER_TEACHING_TRELLO_BOARD_ID || '') ||
       !ID.test(env.TEACHER_PLANNER_TEACHING_TRELLO_LIST_ID || ''))) {
    throw new Error('Legacy Teaching Trello board or list is invalid.');
  }
  const encoded = env.GOOGLE_CALENDAR_TOKEN_KEY || '';
  const root = Buffer.from(encoded, 'base64');
  if (root.length !== 32 || root.toString('base64') !== encoded) {
    throw new Error('The existing Google Calendar encryption key is unavailable or invalid.');
  }
  const key = Buffer.from(crypto.hkdfSync('sha256', root, Buffer.alloc(0),
    Buffer.from('WHS APPSystem legacy Trello connections v1'), 32));
  const values = Object.fromEntries(fields.filter(field => env[field] !== undefined).map(field => [field, env[field]]));
  return { owner, key, values };
}

async function transferLegacyConnection({ query, env }) {
  const config = configuration(env);
  if (!config) return { status: 'not-configured' };
  const account = await query('SELECT id FROM users WHERE id=$1 AND is_active=true', [config.owner]);
  if (account.rows.length !== 1) throw new Error('The configured Trello owner is not a unique active school account.');
  const snapshot = { values: config.values, todoBoard: LEGACY_TODO_BOARD };
  const encrypted = encryptTokens(snapshot, config.key, 'legacy-trello:' + config.owner);
  const saved = await query(`INSERT INTO trello_user_connections(owner_id,source,encrypted_configuration)
    VALUES ($1,'legacy_environment',$2)
    ON CONFLICT (owner_id) DO UPDATE SET encrypted_configuration=EXCLUDED.encrypted_configuration, updated_at=NOW()
    WHERE trello_user_connections.source='legacy_environment'
    RETURNING owner_id`, [config.owner, encrypted]);
  if (saved.rows.length !== 1 || saved.rows[0].owner_id !== config.owner) {
    throw new Error('The existing Trello connection belongs to another configuration.');
  }
  const reread = await query('SELECT encrypted_configuration FROM trello_user_connections WHERE owner_id=$1 AND source=$2',
    [config.owner, 'legacy_environment']);
  if (reread.rows.length !== 1) throw new Error('The saved Trello connection is unavailable.');
  const restored = decryptTokens(reread.rows[0].encrypted_configuration, config.key, 'legacy-trello:' + config.owner);
  if (JSON.stringify(restored) !== JSON.stringify(snapshot)) {
    throw new Error('The saved Trello connection could not be verified.');
  }
  return { status: 'transferred', owner: config.owner, values: restored.values };
}

module.exports = { transferLegacyConnection };
