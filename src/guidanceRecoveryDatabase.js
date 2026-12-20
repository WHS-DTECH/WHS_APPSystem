const crypto = require('node:crypto');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { encryptArchive, decryptArchive, MAX_ARCHIVE_BYTES } = require('./guidanceRecoveryArchive');

const DATA_TABLES = ['students', 'custom_options', 'users', 'user_roles',
  'spreadsheet_sync_config', 'spreadsheet_uploads'];
const ALL_TABLES = [...DATA_TABLES, 'guidance_recovery_control'].sort();
const TABLE_LAYOUT_SQL = `SELECT md5(COALESCE(string_agg(item, E'\\n' ORDER BY item), '')) FROM (
  SELECT 'column:' || c.relname || ':' || a.attnum || ':' || a.attname || ':' ||
    pg_catalog.format_type(a.atttypid,a.atttypmod) || ':' || a.attnotnull::text || ':' ||
    COALESCE(pg_catalog.pg_get_expr(d.adbin,d.adrelid), '') AS item
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
  LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum
  WHERE n.nspname='public' AND c.relkind='r'
  UNION ALL
  SELECT 'constraint:' || c.relname || ':' || con.conname || ':' || pg_catalog.pg_get_constraintdef(con.oid)
  FROM pg_constraint con JOIN pg_class c ON c.oid=con.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public'
  UNION ALL
  SELECT 'index:' || tablename || ':' || indexname || ':' || indexdef FROM pg_indexes WHERE schemaname='public'
  UNION ALL
  SELECT 'trigger:' || c.relname || ':' || t.tgname || ':' || t.tgenabled::text || ':' || pg_catalog.pg_get_triggerdef(t.oid)
  FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND NOT t.tgisinternal
) AS layout`;
const fail = (message, status = 409) => Object.assign(new Error(message), { status });
const fingerprint = key => crypto.createHash('sha256').update(key).digest('hex');
const quote = name => `"${name.replaceAll('"', '""')}"`;

async function databaseIdentity(client) {
  const { rows } = await client.query(`SELECT current_database() AS database,
    inet_server_addr()::text AS address, inet_server_port() AS port`);
  if (!rows[0]?.address || !rows[0]?.port) throw fail('Database separation could not be verified.', 503);
  return rows[0];
}

async function requireSeparateProtected(candidate, protectedPools) {
  if (!Array.isArray(protectedPools) || !protectedPools.length) {
    throw fail('Core database separation must be configured before Guidance recovery.', 503);
  }
  const target = await databaseIdentity(candidate);
  for (const protectedPool of protectedPools) {
    const other = await protectedPool.connect();
    try {
      const protectedIdentity = await databaseIdentity(other);
      if (target.database === protectedIdentity.database && target.address === protectedIdentity.address &&
          target.port === protectedIdentity.port) {
        throw fail('Guidance recovery must not use a Core or other protected database.');
      }
    } finally { other.release(); }
  }
}

function postgresEnvironment(connectionString, sslMode) {
  let url;
  try { url = new URL(connectionString); } catch { throw fail('A PostgreSQL database URL is required.', 503); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname ||
      !url.username || url.pathname.length < 2) throw fail('A complete PostgreSQL database URL is required.', 503);
  const allowed = new Set(['sslmode']);
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key)) throw fail(`Unsupported PostgreSQL connection option: ${key}.`, 503);
  }
  const mode = url.searchParams.get('sslmode') || sslMode;
  if (!['disable', 'require', 'verify-ca', 'verify-full'].includes(mode)) {
    throw fail('A supported PostgreSQL TLS mode is required.', 503);
  }
  return {
    PATH: process.env.PATH || '', SystemRoot: process.env.SystemRoot || '',
    TEMP: process.env.TEMP || '', TMP: process.env.TMP || '',
    PGHOST: url.hostname, PGPORT: url.port || '5432',
    PGDATABASE: decodeURIComponent(url.pathname.slice(1)),
    PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password),
    PGSSLMODE: mode, PGCONNECT_TIMEOUT: '10', PGAPPNAME: 'whs-guidance-recovery'
  };
}

function runProcess(command, args, { env, input, maxBytes = MAX_ARCHIVE_BYTES, timeout = 120000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const output = [];
    let size = 0, exceeded = false, timedOut = false, spawnError = null;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeout);
    child.stdout.on('data', chunk => {
      size += chunk.length;
      if (size > maxBytes) { exceeded = true; child.kill(); }
      else output.push(chunk);
    });
    child.stderr.resume();
    child.stdin.on('error', error => { if (error.code !== 'EPIPE') spawnError = error; });
    child.on('error', error => { spawnError = error; });
    child.on('close', code => {
      clearTimeout(timer);
      if (spawnError) return reject(fail(`Could not run ${path.basename(command)} (${spawnError.code || 'process error'}).`, 503));
      if (timedOut) return reject(fail(`${path.basename(command)} timed out.`, 503));
      if (exceeded) return reject(fail(`${path.basename(command)} exceeded the recovery size limit.`, 413));
      if (code !== 0) return reject(fail(`${path.basename(command)} failed (exit ${code}). No successful recovery was confirmed.`, 503));
      resolve(Buffer.concat(output));
    });
    child.stdin.end(input);
  });
}

function createGuidanceRecoveryDatabase({ pool, connectionString, stagingPool, stagingConnectionString,
  encryptionKey, protectedPools, pgBinDir = '', sslMode = 'require', pythonBin, verifyScript,
  run = runProcess } = {}) {
  const executable = name => pgBinDir ? path.join(pgBinDir, process.platform === 'win32' ? `${name}.exe` : name) : name;
  const pg = (name, args, url, input, limit) => run(executable(name), args, {
    env: postgresEnvironment(url, sslMode), input, maxBytes: limit
  });
  const schemaDump = async url => {
    const bytes = await pg('pg_dump', ['--schema-only', '--no-owner', '--no-acl', '--no-comments'], url, undefined, 8 * 1024 * 1024);
    const stable = bytes.toString('utf8').replace(/^\\(?:un)?restrict [^\r\n]*\r?\n/gm, '')
      .replace(/^-- Dumped (?:from|by) [^\r\n]*\r?\n/gm, '')
      .replace(/^--\r?\n-- Name: public; Type: SCHEMA; Schema: -; Owner: -\r?\n--\r?\n\r?\n-- \*not\* creating schema, since initdb creates it\r?\n(?:\r?\n)*/gm, '');
    return crypto.createHash('sha256').update(stable).digest('hex');
  };
  const state = async (client, { requirePaused = true } = {}) => {
    const result = await client.query(`SELECT paused,generation::text,encryption_key_fingerprint
      FROM guidance_recovery_control WHERE singleton FOR SHARE`);
    if (result.rows.length !== 1) throw fail('Guidance recovery control is unavailable.', 503);
    if (requirePaused && !result.rows[0].paused) throw fail('Pause Guidance changes before backup or recovery.');
    if (!encryptionKey || result.rows[0].encryption_key_fingerprint !== fingerprint(encryptionKey)) {
      throw fail('Guidance key rotation must be completed and verified before backup or recovery.');
    }
    return result.rows[0];
  };
  const checkTables = async client => {
    const schemas = await client.query(`SELECT nspname FROM pg_namespace
      WHERE nspname <> 'public' AND nspname <> 'information_schema' AND nspname NOT LIKE 'pg\\_%' ESCAPE '\\'`);
    if (schemas.rows.length) throw fail('The Guidance database has additional schemas that need review.');
    const objects = await client.query(`SELECT c.relname,c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S','f') ORDER BY c.relname`);
    const names = objects.rows.map(row => row.relname);
    if (objects.rows.some(row => row.relkind !== 'r') || JSON.stringify(names) !== JSON.stringify(ALL_TABLES)) {
      throw fail('The Guidance database contains unsupported tables or database objects; recovery needs review.');
    }
    const guards = await client.query(`SELECT c.relname,t.tgenabled,t.tgtype::integer AS trigger_type,
      t.tgfoid=to_regprocedure('public.guidance_recovery_require_active()') AS correct_function
      FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND NOT t.tgisinternal AND t.tgname=c.relname || '_recovery_guard'
      ORDER BY c.relname`);
    if (guards.rows.length !== DATA_TABLES.length ||
        guards.rows.some((row, i) => row.relname !== [...DATA_TABLES].sort()[i] || row.tgenabled !== 'O' ||
          row.trigger_type !== 62 || !row.correct_function)) {
      throw fail('The Guidance write safeguards are not installed or enabled.', 503);
    }
  };
  const beginSource = async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await requireSeparateProtected(client, protectedPools);
      client.guidanceRecoveryState = await state(client);
      await checkTables(client);
      return client;
    } catch (error) {
      await client.query('ROLLBACK');
      client.release();
      throw error;
    }
  };
  const endSource = async (client, commit) => {
    try { await client.query(commit ? 'COMMIT' : 'ROLLBACK'); }
    finally { client.release(); }
  };
  const requireSeparateStaging = async (source, stage) => {
    const [a, b] = await Promise.all([databaseIdentity(source), databaseIdentity(stage)]);
    if (a.database === b.database && a.address === b.address && a.port === b.port) {
      throw fail('The recovery test database must be separate from the live Guidance database.');
    }
    await requireSeparateProtected(stage, protectedPools);
  };
  const requireEmptyStaging = async client => {
    const { rows } = await client.query(`SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S','f')
      UNION ALL SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public'
      UNION ALL SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
      WHERE n.nspname='public' AND t.typtype IN ('c','d','e','r','m')
      UNION ALL SELECT 1 FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace WHERE n.nspname='public'
      LIMIT 1`);
    if (rows.length) throw fail('The dedicated recovery test database must be empty.');
    const schemas = await client.query(`SELECT nspname FROM pg_namespace
      WHERE nspname <> 'public' AND nspname <> 'information_schema' AND nspname NOT LIKE 'pg\\_%' ESCAPE '\\'`);
    if (schemas.rows.length) throw fail('The recovery test database has additional schemas.');
  };

  async function getStatus() {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await requireSeparateProtected(client, protectedPools);
      const current = await state(client, { requirePaused: false });
      await checkTables(client);
      await client.query('ROLLBACK');
      return { paused: current.paused, generation: current.generation };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  async function setPaused(paused) {
    if (typeof paused !== 'boolean') throw fail('A valid Guidance pause action is required.', 400);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await requireSeparateProtected(client, protectedPools);
      await checkTables(client);
      const current = await client.query(`SELECT paused,encryption_key_fingerprint
        FROM guidance_recovery_control WHERE singleton FOR UPDATE`);
      if (current.rows.length !== 1) throw fail('Guidance recovery control is unavailable.', 503);
      if (!paused && (!encryptionKey || current.rows[0].encryption_key_fingerprint !== fingerprint(encryptionKey))) {
        throw fail('Guidance key rotation must be completed and verified before resuming.');
      }
      if (current.rows[0].paused !== paused) {
        await client.query('UPDATE guidance_recovery_control SET paused=$1,generation=generation+1 WHERE singleton', [paused]);
      }
      await client.query('COMMIT');
      return { paused };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  async function createBackup(recoveryKey) {
    const client = await beginSource();
    let committed = false;
    try {
      await client.query(`LOCK TABLE ${DATA_TABLES.map(table => `public.${quote(table)}`).join(', ')} IN SHARE MODE`);
      const before = await schemaDump(connectionString);
      const dump = await pg('pg_dump', ['--format=custom', '--no-owner', '--no-acl', '--no-comments'], connectionString);
      const after = await schemaDump(connectionString);
      if (before !== after || dump.subarray(0, 5).toString('ascii') !== 'PGDMP') {
        throw fail('The Guidance schema changed during backup; retry after reviewing it.');
      }
      const archive = encryptArchive({ dump, schemaHash: before, recoveryKey, encryptionKey });
      committed = true;
      return archive;
    } finally { await endSource(client, committed); }
  }

  async function reviewStudentCleanup(expectedGeneration, expectedCount) {
    const client = await beginSource();
    try {
      if (client.guidanceRecoveryState.generation !== expectedGeneration ||
          !Number.isSafeInteger(expectedCount) || expectedCount < 0) {
        throw fail('Download and test a new Guidance backup before cleanup.');
      }
      const { rows } = await client.query('SELECT count(*)::text AS count FROM public.students');
      const count = Number(rows[0].count);
      if (!Number.isSafeInteger(count) || count !== expectedCount) {
        throw fail('Guidance students differ from the tested backup. Download and test a new backup.');
      }
      return { count };
    } finally { await endSource(client, false); }
  }

  async function deleteStudents(expectedGeneration, expectedCount) {
    const client = await beginSource();
    let committed = false, commitAttempted = false, discard = false;
    try {
      const changed = await client.query(`UPDATE guidance_recovery_control SET generation=generation+1
        WHERE singleton AND paused AND generation::text=$1 RETURNING generation`, [expectedGeneration]);
      if (changed.rowCount !== 1 || !Number.isSafeInteger(expectedCount) || expectedCount < 0) {
        throw fail('Guidance changed after the backup test. Download and test a new backup.');
      }
      await client.query('LOCK TABLE public.students IN ACCESS EXCLUSIVE MODE');
      const { rows } = await client.query('SELECT count(*)::text AS count FROM public.students');
      if (Number(rows[0].count) !== expectedCount) {
        throw fail('Guidance students differ from the tested backup. Download and test a new backup.');
      }
      await client.query("SELECT set_config('whs.guidance_recovery','enabled',true)");
      const deleted = await client.query('DELETE FROM public.students');
      if (deleted.rowCount !== expectedCount) throw fail('Guidance cleanup counts did not match.');
      commitAttempted = true;
      await client.query('COMMIT');
      committed = true;
      return { count: deleted.rowCount };
    } catch (error) {
      if (commitAttempted) {
        throw fail('Cleanup completion could not be confirmed. Keep Guidance paused and check before retrying.', 503);
      }
      throw error;
    } finally {
      if (!committed) {
        try { await client.query('ROLLBACK'); }
        catch (error) { discard = true; console.error('Guidance cleanup rollback failed:', error.code || error.name); }
      }
      client.release(discard);
    }
  }

  async function testBackup(archive, recoveryKey) {
    if (!stagingPool || !stagingConnectionString || !pythonBin || !verifyScript) {
      throw fail('Configure a separate Guidance recovery test database and verification tool.', 503);
    }
    const decoded = decryptArchive({ archive, recoveryKey, encryptionKey });
    const source = await beginSource();
    let stage;
    let restored = false, stageLocked = false;
    try {
      stage = await stagingPool.connect();
      await requireSeparateStaging(source, stage);
      const lock = await stage.query("SELECT pg_try_advisory_lock(hashtextextended('whs-guidance-recovery-staging',0)) AS acquired");
      if (!lock.rows[0].acquired) throw fail('Another Guidance recovery test is already using the test database.');
      stageLocked = true;
      await requireEmptyStaging(stage);
      await pg('pg_restore', ['--dbname=', '--single-transaction', '--exit-on-error', '--no-owner', '--no-acl'],
        stagingConnectionString, decoded.dump, 1024 * 1024);
      restored = true;
      if (await schemaDump(stagingConnectionString) !== decoded.schemaHash) {
        throw fail('The isolated restore schema does not match the backup.');
      }
      const env = {
        PATH: process.env.PATH || '', SystemRoot: process.env.SystemRoot || '',
        PGSSLMODE: sslMode, PGCONNECT_TIMEOUT: '10',
        GUIDANCE_RECOVERY_VERIFY_DATABASE_URL: stagingConnectionString,
        GUIDANCE_COUNSELLOR_ENCRYPTION_KEY: encryptionKey
      };
      const output = await run(pythonBin, [verifyScript], { env, maxBytes: 4096 });
      let counts;
      try { counts = JSON.parse(output.toString('utf8')); }
      catch { throw fail('The restored Guidance data could not be verified.', 503); }
      if (!Number.isSafeInteger(counts.students) || !Number.isSafeInteger(counts.custom_options) ||
          counts.students < 0 || counts.custom_options < 0) {
        throw fail('The restored Guidance verification returned invalid counts.', 503);
      }
      const countQuery = DATA_TABLES.map(table => `(SELECT count(*)::text FROM public.${quote(table)}) AS ${quote(table)}`).join(',');
      const result = await stage.query(`SELECT ${countQuery}`);
      const tableCounts = Object.fromEntries(DATA_TABLES.map(table => [table, Number(result.rows[0][table])]));
      if (Object.values(tableCounts).some(value => !Number.isSafeInteger(value) || value < 0) ||
          tableCounts.students !== counts.students || tableCounts.custom_options !== counts.custom_options) {
        throw fail('The restored Guidance record counts could not be verified.', 503);
      }
      return { counts: tableCounts, generation: source.guidanceRecoveryState.generation };
    } finally {
      try {
        if (restored) {
          await stage.query('BEGIN');
          try {
            await stage.query('DROP SCHEMA public CASCADE');
            await stage.query('CREATE SCHEMA public');
            await stage.query('COMMIT');
          } catch (error) {
            await stage.query('ROLLBACK');
            throw error;
          }
        }
      } finally {
        try {
          if (stage) {
            try {
              if (stageLocked) await stage.query("SELECT pg_advisory_unlock(hashtextextended('whs-guidance-recovery-staging',0))");
            } finally { stage.release(); }
          }
        } finally { await endSource(source, false); }
      }
    }
  }

  async function restoreBackup(archive, recoveryKey, expectedGeneration, expectedCounts) {
    if (typeof expectedGeneration !== 'string' || !/^\d+$/.test(expectedGeneration)) {
      throw fail('Test this backup in the isolated database before restoring it.');
    }
    if (!expectedCounts || DATA_TABLES.some(table =>
      !Number.isSafeInteger(expectedCounts[table]) || expectedCounts[table] < 0)) {
      throw fail('The isolated recovery test counts are unavailable.');
    }
    const decoded = decryptArchive({ archive, recoveryKey, encryptionKey });
    const client = await beginSource();
    let released = false;
    try {
      if (client.guidanceRecoveryState.generation !== expectedGeneration) {
        throw fail('Guidance changed after the isolated test. Test the backup again.');
      }
      if (await schemaDump(connectionString) !== decoded.schemaHash) {
        throw fail('The current Guidance schema differs from the backup. A manual recovery review is required.');
      }
      const layout = (await client.query(TABLE_LAYOUT_SQL)).rows[0].md5;
      if (typeof layout !== 'string' || !/^[a-f0-9]{32}$/.test(layout)) {
        throw fail('The current Guidance table layout could not be verified.', 503);
      }
      const args = ['--data-only', '--file=-', '--no-owner', '--no-acl', '--schema=public',
        ...DATA_TABLES.map(table => `--table=${table}`)];
      const sql = await pg('pg_restore', args, connectionString, decoded.dump, 200 * 1024 * 1024);
      const expectedKey = fingerprint(encryptionKey);
      const prefix = Buffer.from(`DO $$ BEGIN UPDATE guidance_recovery_control SET generation=generation+1 ` +
        `WHERE singleton AND paused AND generation=${expectedGeneration} AND encryption_key_fingerprint='${expectedKey}'; ` +
        `IF NOT FOUND THEN RAISE EXCEPTION 'Guidance changed after the recovery test'; END IF; END $$;\n` +
        `SELECT set_config('whs.guidance_recovery','enabled',true);\n` +
        `LOCK TABLE ${DATA_TABLES.map(table => `public.${quote(table)}`).join(', ')} IN ACCESS EXCLUSIVE MODE;\n` +
        `DO $$ BEGIN IF (${TABLE_LAYOUT_SQL}) <> '${layout}' THEN ` +
        `RAISE EXCEPTION 'Guidance schema changed during recovery'; END IF; END $$;\n` +
        `TRUNCATE ${DATA_TABLES.map(table => `public.${quote(table)}`).join(', ')};\n`);
      const checks = DATA_TABLES.map(table =>
        `IF (SELECT count(*) FROM public.${quote(table)}) <> ${expectedCounts[table]} THEN ` +
        `RAISE EXCEPTION 'Guidance restored record counts differ from the isolated test'; END IF;`).join('\n');
      const suffix = Buffer.from(`\nDO $$ BEGIN ${checks} END $$;\n`);
      await endSource(client, false);
      released = true;
      try {
        await pg('psql', ['--dbname=', '--single-transaction', '--set=ON_ERROR_STOP=1', '--no-psqlrc', '--quiet'],
          connectionString, Buffer.concat([prefix, sql, suffix]), 1024 * 1024);
      } catch (error) {
        console.error('Guidance restore did not confirm completion:', error.message);
        throw fail('Restore completion could not be confirmed. Keep Guidance paused and check before retrying.', 503);
      }
    } finally { if (!released) await endSource(client, false); }
  }

  return { getStatus, setPaused, createBackup, testBackup, restoreBackup, reviewStudentCleanup, deleteStudents };
}

module.exports = { createGuidanceRecoveryDatabase, postgresEnvironment, runProcess, DATA_TABLES, requireSeparateProtected };
