const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { encryptArchive, decryptArchive } = require('../src/guidanceRecoveryArchive');

test('Guidance backups require both the recovery key and the protected app key', () => {
  const recoveryKey = crypto.randomBytes(32).toString('base64url');
  const encryptionKey = crypto.randomBytes(32).toString('base64url') + '=';
  const dump = Buffer.from('PGDMP dummy private student notes');
  const schemaHash = crypto.randomBytes(32).toString('hex');
  const archive = encryptArchive({ dump, schemaHash, recoveryKey, encryptionKey });
  assert.equal(archive.includes(Buffer.from('private student notes')), false);
  const result = decryptArchive({ archive, recoveryKey, encryptionKey });
  assert.deepEqual(result.dump, dump);
  assert.equal(result.schemaHash, schemaHash);
  assert.throws(() => decryptArchive({ archive, recoveryKey: crypto.randomBytes(32).toString('base64url'), encryptionKey }),
    /incorrect or the backup has been damaged/);
  assert.throws(() => decryptArchive({ archive, recoveryKey, encryptionKey: crypto.randomBytes(32).toString('base64url') + '=' }),
    /does not match/);
  const altered = Buffer.from(archive);
  altered[altered.length - 1] ^= 1;
  assert.throws(() => decryptArchive({ archive: altered, recoveryKey, encryptionKey }), /damaged/);
  assert.throws(() => decryptArchive({ archive, recoveryKey: 'invalid', encryptionKey }), /valid 32-byte/);
  assert.throws(() => decryptArchive({ archive: Buffer.from('not a backup'), recoveryKey, encryptionKey }),
    /not a valid Guidance backup/);
});
