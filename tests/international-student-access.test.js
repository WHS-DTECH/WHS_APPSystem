const test = require('node:test');
const assert = require('node:assert/strict');
const { createInternationalStudentEligibility } = require('../src/internationalStudentAccess');
const { registeredModules } = require('../src/moduleAccess');

test('International student access requires a unique active Core and current KAMAR match', async () => {
  const core = 'student-core';
  const profile = { kamar_id: 'K1', school_email: 'student@westlandhigh.school.nz', kamar_status: 'Current' };
  const account = { id: core, is_active: true, has_student_role: true };
  const kamar = { id_number: 'K1', email_school: profile.school_email, status: 'Current' };
  let profiles = [profile], accounts = [account], identities = [kamar], emails = [kamar];
  const eligible = createInternationalStudentEligibility({
    pool: { query: async () => ({ rows: profiles }) },
    dbQuery: async () => ({ rows: accounts }),
    directoryQuery: async sql => ({ rows: sql.includes("status IN") ? identities : emails })
  });
  assert.equal(await eligible(core), true);
  accounts = [account, account];
  assert.equal(await eligible(core), false);
  accounts = [{ ...account, has_student_role: false }];
  assert.equal(await eligible(core), false);
  accounts = [account];
  emails = [kamar, kamar];
  assert.equal(await eligible(core), false);
  emails = [kamar];
  identities = [{ ...kamar, status: 'Not Current' }];
  assert.equal(await eligible(core), false);
  identities = [{ ...kamar, email_school: 'changed@westlandhigh.school.nz' }];
  assert.equal(await eligible(core), false);
  identities = [kamar];
  profiles = [{ ...profile, kamar_status: 'Not Current' }];
  assert.equal(await eligible(core), false);
  profiles = [profile];
  await assert.rejects(() => createInternationalStudentEligibility({
    pool: { query: async () => ({ rows: profiles }) },
    dbQuery: async () => ({ rows: accounts }),
    directoryQuery: async () => { throw new Error('Directory unavailable'); }
  })(core), /Directory unavailable/);
});

test('International launchpad access is granted only after cutover and verified eligibility', async () => {
  const user = { id: 'student-core', is_active: true, roles: ['Student'] };
  const query = async () => ({ rows: [{ module_key: 'international-app', is_active: true, has_access: false }] });
  const env = { INTERNATIONAL_POSTGRES_REPORTS_ENABLED: 'true', INTERNATIONAL_POSTGRES_CONTENT_ENABLED: 'true' };
  assert.equal((await registeredModules(user, query, { env, studentEligibility: async () => true }))[0].has_access, true);
  assert.equal((await registeredModules(user, query, { env, studentEligibility: async () => false }))[0].has_access, false);
  env.INTERNATIONAL_POSTGRES_CONTENT_ENABLED = 'false';
  assert.equal((await registeredModules(user, query, { env, studentEligibility: async () => true }))[0].has_access, false);
});
