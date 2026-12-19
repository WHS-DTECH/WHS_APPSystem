const crypto = require('crypto');
const { withTransaction, assertLegacyReportsWritable } = require('./internationalDatabase');
const { periodState } = require('./internationalReporting');
const { validReportingPeriod } = require('./internationalParent');

const choices = {
  hostFamily: ['Excellent', 'Good', 'Okay', 'Bad', 'Really bad'],
  hostSiblings: ['Excellent', 'Good', 'Okay', 'Bad', 'Really bad', "Don't have host siblings"],
  happiness: ['Really happy', 'Happy', 'Mostly happy', 'Okay', 'Really bad']
};
const textFields = ['school', 'activities', 'friends', 'concerns'];

function draftFields(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const fields = {};
  for (const [key, values] of Object.entries(choices)) {
    if (typeof input[key] !== 'string' || (input[key] && !values.includes(input[key]))) return null;
    fields[key] = input[key];
  }
  for (const key of textFields) {
    if (typeof input[key] !== 'string' || input[key].length > 4000) return null;
    fields[key] = input[key].trim();
  }
  return fields;
}

function renderDraft(fields) {
  return [
    ['Relationship to host family', fields.hostFamily],
    ['Relationship to host siblings', fields.hostSiblings],
    ['Overall happiness status', fields.happiness],
    ['School work', fields.school],
    ['After school activities', fields.activities],
    ['Friends', fields.friends],
    ['Concerns', fields.concerns]
  ].map(([label, answer]) => `**${label}:**\n${answer}`).join('\n\n');
}

function conflict() {
  return Object.assign(new Error('International draft changed.'), { code: 'link-review-conflict' });
}

function createInternationalDraftsService(pool, { blockGoogleForms = false } = {}) {
  async function student(client, coreUserId, isTest, lock = false) {
    const result = await client.query(`SELECT s.id,s.first_name,s.last_name FROM international_students s
      WHERE s.core_user_id=$1 AND (
        ($2::boolean=false AND s.kamar_status='Current') OR
        ($2::boolean=true AND s.kamar_status='Test' AND EXISTS
          (SELECT 1 FROM international_test_students t WHERE t.student_id=s.id AND t.enabled=true))
      ) ${lock ? 'FOR UPDATE OF s' : 'FOR SHARE OF s'}`, [coreUserId, isTest]);
    if (result.rows.length !== 1) return null;
    if (isTest) {
      const enabled = await client.query(`SELECT 1 FROM international_test_students
        WHERE student_id=$1 AND enabled=true FOR SHARE`, [result.rows[0].id]);
      if (enabled.rows.length !== 1) return null;
    }
    return result.rows[0];
  }

  async function studentDrafts(coreUserId, isTest = false) {
    return withTransaction(pool, async client => {
      const owner = await student(client, coreUserId, isTest);
      if (!owner) return null;
      const result = await client.query(`SELECT r.id,r.month,r.year,r.report,h.revision,v.fields,
          COALESCE((SELECT jsonb_agg(jsonb_build_object('revision',dv.revision,'report',dv.report,
            'savedAt',dv.saved_at) ORDER BY dv.revision DESC)
            FROM international_draft_versions dv WHERE dv.report_id=r.id), '[]'::jsonb) AS versions
        FROM international_reports r
        LEFT JOIN international_draft_heads h ON h.report_id=r.id
        LEFT JOIN international_draft_versions v ON v.report_id=h.report_id AND v.revision=h.revision
        WHERE r.student_id=$1 AND r.submitted=false
        ORDER BY r.reported_at DESC NULLS LAST,r.id`, [owner.id]);
      return result.rows.map(row => ({
        id: row.id, month: row.month, year: row.year, report: row.report,
        revision: row.revision, fields: row.fields, versions: row.versions
      }));
    });
  }

  async function saveDraft(coreUserId, period, input, revision, isTest = false) {
    const fields = draftFields(input);
    if (!validReportingPeriod(period) || !fields || !Number.isSafeInteger(revision) || revision < 0) {
      throw new Error('Invalid International draft.');
    }
    return withTransaction(pool, async client => {
      if (blockGoogleForms) await assertLegacyReportsWritable(client);
      const owner = await student(client, coreUserId, isTest, true);
      if (!owner) return null;
      const current = periodState((await client.query(
        'SELECT month,year,revision FROM international_reporting_period WHERE singleton=true FOR SHARE')).rows[0]);
      if (!current.period || current.period.month !== period.month || current.period.year !== period.year) throw conflict();
      const submitted = await client.query(`SELECT 1 FROM international_reports
        WHERE student_id=$1 AND month=$2 AND year=$3 AND submitted=true LIMIT 1`,
      [owner.id, period.month, period.year]);
      if (submitted.rows.length) throw conflict();
      const existing = await client.query(`SELECT report_id,revision FROM international_draft_heads
        WHERE student_id=$1 AND month=$2 AND year=$3 FOR UPDATE`, [owner.id, period.month, period.year]);
      if ((existing.rows[0]?.revision || 0) !== revision) throw conflict();
      const id = existing.rows[0]?.report_id || crypto.randomUUID();
      const next = revision + 1;
      const report = renderDraft(fields);
      if (!existing.rows.length) {
        await client.query(`INSERT INTO international_reports
          (id,student_id,student_name,month,year,report,submitted,reported_at)
          VALUES ($1,$2,$3,$4,$5,$6,false,$7)`,
        [id, owner.id, [owner.first_name, owner.last_name].filter(Boolean).join(' '),
          period.month, period.year, report, Date.now()]);
        await client.query(`INSERT INTO international_draft_heads(report_id,student_id,month,year,revision)
          VALUES ($1,$2,$3,$4,$5)`, [id, owner.id, period.month, period.year, next]);
      } else {
        await client.query('UPDATE international_reports SET report=$2,reported_at=$3 WHERE id=$1',
          [id, report, Date.now()]);
        await client.query('UPDATE international_draft_heads SET revision=$2 WHERE report_id=$1', [id, next]);
      }
      await client.query(`INSERT INTO international_draft_versions(report_id,revision,fields,report)
        VALUES ($1,$2,$3,$4)`, [id, next, JSON.stringify(fields), report]);
      await client.query(`INSERT INTO international_reporting_audit(actor_id,action,student_id,details)
        VALUES ($1,'save-draft',$2,$3)`, [coreUserId, owner.id, JSON.stringify({ ...period, revision: next })]);
      return { saved: true, revision: next };
    });
  }

  return { studentDrafts, saveDraft };
}

module.exports = { createInternationalDraftsService, draftFields, renderDraft };
