const crypto = require('crypto');
const { withTransaction } = require('./internationalDatabase');
const { parentFields } = require('./internationalParentLinks');

const decisions = new Set(['current-student', 'former-student', 'parent-caregiver', 'other', 'needs-review']);
function revision(row) {
  return crypto.createHash('sha256')
    .update(JSON.stringify({ uid: row.uid, decision: row.decision, revision: String(row.revision) })).digest('hex');
}

function createInternationalAccountReviewStore(pool, auth) {
  async function accountReviewQueue() {
    const result = await pool.query(`SELECT r.uid,r.decision,r.revision,d.payload AS historical
      FROM international_account_reviews r LEFT JOIN international_legacy_documents d
        ON d.collection='users' AND d.document_id=r.uid ORDER BY r.uid`);
    const entries = [];
    for (const row of result.rows) {
      const source = row.historical;
      const historical = source ? {
        uid: row.uid, name: typeof source.name === 'string' ? source.name : null,
        email: typeof source.email === 'string' ? source.email : null,
        role: typeof source.role === 'string' ? source.role : null,
        isActive: typeof source.isActive === 'boolean' ? source.isActive : null
      } : null;
      const externalReview = historical?.role === 'parent' || row.decision === 'parent-caregiver';
      let account = null;
      if (externalReview) {
        const found = await parentFields(auth, row.uid);
        const email = found?.email?.trim().toLowerCase();
        if (email && !email.endsWith('@westlandhigh.school.nz')) account = found;
      }
      entries.push({
        uid: row.uid, decision: row.decision, revision: revision(row), account, historical,
        accountLookupSkipped: !externalReview
      });
    }
    return entries;
  }
  async function changeAccountReview(uid, decision, suppliedRevision, actorId) {
    if (!decisions.has(decision) || !/^[0-9a-f]{64}$/.test(suppliedRevision)) {
      throw new Error('Invalid International account review.');
    }
    await withTransaction(pool, async client => {
      const result = await client.query('SELECT uid,decision,revision FROM international_account_reviews WHERE uid=$1 FOR UPDATE', [uid]);
      const current = result.rows[0];
      if (!current || revision(current) !== suppliedRevision) {
        throw Object.assign(new Error('International account review changed.'), { code: 'link-review-conflict' });
      }
      await client.query(`UPDATE international_account_reviews SET decision=$2,revision=revision+1,
        updated_by=$3,updated_at=now() WHERE uid=$1`, [uid, decision, actorId]);
      await client.query(`INSERT INTO international_reporting_audit(actor_id,action,details)
        VALUES ($1,'account-review',$2)`, [actorId, JSON.stringify({
        uid, previousDecision: current.decision, decision
      })]);
    });
  }
  return { accountReviewQueue, changeAccountReview };
}

module.exports = { createInternationalAccountReviewStore };
