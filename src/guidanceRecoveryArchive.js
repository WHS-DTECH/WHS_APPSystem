const crypto = require('node:crypto');

const MAGIC = Buffer.from('WHSGBA01');
const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;
const fail = message => Object.assign(new Error(message), { status: 400 });

function decodeKey(value, label) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value)) {
    throw fail(`${label} must be a valid 32-byte recovery key.`);
  }
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.length !== 32 || bytes.toString('base64url') !== value) {
    throw fail(`${label} must be a valid 32-byte recovery key.`);
  }
  return bytes;
}

function appKey(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}=$/.test(value)) {
    throw fail('A protected Guidance encryption key must be configured.');
  }
  return decodeKey(value.slice(0, -1), 'Guidance encryption key');
}

function signature(body, key) {
  const signingKey = crypto.hkdfSync('sha256', appKey(key), Buffer.alloc(0),
    Buffer.from('WHS Guidance backup authentication v1'), 32);
  return crypto.createHmac('sha256', signingKey).update(JSON.stringify(body)).digest('base64url');
}

function encryptArchive({ dump, schemaHash, recoveryKey, encryptionKey, createdAt = new Date().toISOString() }) {
  if (!Buffer.isBuffer(dump) || dump.length === 0 || dump.length > MAX_ARCHIVE_BYTES ||
      typeof schemaHash !== 'string' || !/^[a-f0-9]{64}$/.test(schemaHash)) {
    throw fail('The Guidance database backup is invalid or too large.');
  }
  const body = { version: 1, createdAt, schemaHash, dump: dump.toString('base64') };
  const plaintext = Buffer.from(JSON.stringify({ body, signature: signature(body, encryptionKey) }));
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', decodeKey(recoveryKey, 'Recovery key'), iv);
  cipher.setAAD(MAGIC);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), encrypted]);
}

function decryptArchive({ archive, recoveryKey, encryptionKey }) {
  if (!Buffer.isBuffer(archive) || archive.length <= MAGIC.length + 28 ||
      archive.length > Math.ceil(MAX_ARCHIVE_BYTES * 1.4) + 4096 ||
      !archive.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw fail('The selected file is not a valid Guidance backup.');
  }
  const key = decodeKey(recoveryKey, 'Recovery key');
  const iv = archive.subarray(MAGIC.length, MAGIC.length + 12);
  const tag = archive.subarray(MAGIC.length + 12, MAGIC.length + 28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(MAGIC);
  decipher.setAuthTag(tag);
  let plaintext;
  try {
    plaintext = Buffer.concat([decipher.update(archive.subarray(MAGIC.length + 28)), decipher.final()]);
  } catch {
    throw fail('The recovery key is incorrect or the backup has been damaged.');
  }
  let parsed;
  try { parsed = JSON.parse(plaintext.toString('utf8')); }
  catch { throw fail('The decrypted Guidance backup is invalid.'); }
  const body = parsed?.body;
  if (!body || body.version !== 1 || typeof body.createdAt !== 'string' ||
      typeof body.schemaHash !== 'string' || !/^[a-f0-9]{64}$/.test(body.schemaHash) ||
      typeof body.dump !== 'string' || typeof parsed.signature !== 'string') {
    throw fail('The decrypted Guidance backup is invalid.');
  }
  const expected = Buffer.from(signature(body, encryptionKey), 'base64url');
  const supplied = Buffer.from(parsed.signature, 'base64url');
  if (expected.length !== supplied.length || !crypto.timingSafeEqual(expected, supplied)) {
    throw fail('The backup does not match the protected Guidance encryption key.');
  }
  const dump = Buffer.from(body.dump, 'base64');
  if (!dump.length || dump.length > MAX_ARCHIVE_BYTES || dump.toString('base64') !== body.dump ||
      dump.subarray(0, 5).toString('ascii') !== 'PGDMP') {
    throw fail('The Guidance database archive is invalid or too large.');
  }
  return { dump, schemaHash: body.schemaHash, createdAt: body.createdAt };
}

module.exports = { encryptArchive, decryptArchive, MAX_ARCHIVE_BYTES };
