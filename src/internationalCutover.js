require('dotenv').config();
const { createInternationalPool, withTransaction } = require('./internationalDatabase');
const { captureSource, captureDigest, firebaseDatabase } = require('./internationalLegacyCapture');

async function prepareCutover(db, pool) {
  const digest = captureDigest(await captureSource(db));
  return withTransaction(pool, async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('international-cutover'))");
    const capture = await client.query('SELECT source_digest FROM international_legacy_capture WHERE singleton=true');
    const imported = await client.query('SELECT 1 FROM international_legacy_import WHERE singleton=true');
    if (capture.rows.length !== 1 || capture.rows[0].source_digest !== digest || imported.rows.length !== 1) {
      throw new Error('The historical capture is missing, changed, or not imported. Do not switch access.');
    }
    const unresolved = await client.query(`SELECT
      (SELECT count(*) FROM international_legacy_documents d
        WHERE d.collection='users' AND d.payload->>'role'='student'
          AND NOT EXISTS (SELECT 1 FROM international_student_legacy_ids l WHERE l.legacy_uid=d.document_id)) AS students,
      (SELECT count(*) FROM international_legacy_documents d
        WHERE d.collection='reports'
          AND NOT EXISTS (
            SELECT 1 FROM international_reports r
            LEFT JOIN international_student_legacy_ids l ON l.legacy_uid=d.payload->>'studentId'
            WHERE r.legacy_report_id=d.document_id AND r.legacy_student_uid=d.payload->>'studentId'
              AND r.legacy_payload=d.payload
              AND (r.student_id=l.student_id OR (
                r.student_id IS NULL AND l.legacy_uid IS NULL AND r.submitted=false
                AND d.payload->'abgegeben'='false'::jsonb
                AND NOT EXISTS (SELECT 1 FROM international_legacy_documents u
                  WHERE u.collection='users' AND u.document_id=d.payload->>'studentId')
              ))
              AND r.student_name IS NOT DISTINCT FROM CASE WHEN jsonb_typeof(d.payload->'schuelerName')='string'
                THEN d.payload->>'schuelerName' END
              AND r.month IS NOT DISTINCT FROM CASE WHEN jsonb_typeof(d.payload->'monat') IN ('string','number')
                THEN d.payload->>'monat' END
              AND r.year IS NOT DISTINCT FROM CASE WHEN jsonb_typeof(d.payload->'jahr') IN ('string','number')
                THEN d.payload->>'jahr' END
              AND r.report IS NOT DISTINCT FROM CASE WHEN jsonb_typeof(d.payload->'report')='string'
                THEN d.payload->>'report' END
              AND r.submitted=COALESCE(d.payload->'abgegeben'='true'::jsonb,false)
              AND r.reported_at IS NOT DISTINCT FROM CASE
                WHEN jsonb_typeof(d.payload->'timestamp')='number'
                  AND (d.payload->>'timestamp')::numeric BETWEEN -9007199254740991 AND 9007199254740991
                  AND trunc((d.payload->>'timestamp')::numeric)=(d.payload->>'timestamp')::numeric
                THEN (d.payload->>'timestamp')::numeric::bigint END
          )) AS reports,
      (SELECT count(*) FROM international_students s
        WHERE s.kamar_status='Current' AND s.core_user_id IS NULL) AS school_accounts,
      (SELECT count(*) FROM international_legacy_documents d
        WHERE d.collection='international_parent_links' AND (
          jsonb_typeof(d.payload->'active') IS DISTINCT FROM 'boolean'
          OR (d.payload->'active'='true'::jsonb AND (
            jsonb_typeof(d.payload->'studentIds') IS DISTINCT FROM 'array'
            OR CASE WHEN jsonb_typeof(d.payload->'studentIds')='array'
              THEN jsonb_array_length(d.payload->'studentIds')=0 ELSE false END
            OR EXISTS (
              SELECT 1 FROM jsonb_array_elements_text(
                CASE WHEN jsonb_typeof(d.payload->'studentIds')='array'
                  THEN d.payload->'studentIds' ELSE '[]'::jsonb END
              ) child(uid)
              LEFT JOIN international_student_legacy_ids l ON l.legacy_uid=child.uid
              LEFT JOIN international_parent_students p
                ON p.parent_uid=d.document_id AND p.student_id=l.student_id AND p.active=true
              WHERE l.student_id IS NULL OR p.student_id IS NULL
            )
          ))
        )) + (SELECT count(*) FROM international_parent_students p
          JOIN international_students s ON s.id=p.student_id
          WHERE p.active=true AND p.authorised_email IS NULL AND s.kamar_status IS DISTINCT FROM 'Test'
            AND NOT EXISTS (
              SELECT 1 FROM international_student_legacy_ids l
              JOIN international_legacy_documents d ON d.collection='international_parent_links'
                AND d.document_id=p.parent_uid AND d.payload->'active'='true'::jsonb
                AND d.payload->'studentIds' @> to_jsonb(ARRAY[l.legacy_uid])
              WHERE l.student_id=p.student_id
            )) AS parent_links,
      (SELECT count(*) FROM international_legacy_documents d
        LEFT JOIN international_account_reviews r ON r.uid=d.document_id
        WHERE d.collection='international_account_reviews'
          AND r.decision IS DISTINCT FROM d.payload->>'decision')
      + (SELECT count(*) FROM international_account_reviews r
        WHERE NOT EXISTS (SELECT 1 FROM international_legacy_documents d
          WHERE d.collection='international_account_reviews' AND d.document_id=r.uid)) AS account_reviews`);
    const counts = Object.fromEntries(Object.entries(unresolved.rows[0]).map(([key, value]) => [key, Number(value)]));
    if (Object.keys(counts).length !== 5 || Object.values(counts).some(count => !Number.isSafeInteger(count) || count < 0)) {
      throw new Error('Migration review counts are invalid. Do not switch access.');
    }
    if (Object.values(counts).some(count => count > 0)) {
      throw new Error(`Migration review is incomplete: ${JSON.stringify(counts)}.`);
    }
    await client.query(`INSERT INTO international_cutover_ready(singleton,source_digest)
      VALUES (true,$1) ON CONFLICT (singleton) DO UPDATE SET source_digest=EXCLUDED.source_digest,verified_at=now()`, [digest]);
    return { ready: true };
  });
}

if (require.main === module) {
  const pool = createInternationalPool();
  prepareCutover(firebaseDatabase(process.env), pool)
    .then(() => console.log('International migration is ready for cutover.'))
    .catch(error => {
      console.error('[international] Cutover verification failed:', error.code || error.message);
      process.exitCode = 1;
    }).finally(() => pool.end());
}

module.exports = { prepareCutover };
