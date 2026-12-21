INSERT INTO security_vulnerability_notices (details, created_by, updated_by)
SELECT jsonb_build_object(
  'title', findings.title,
  'reference', findings.reference,
  'receivedOn', '2026-12-21',
  'severity', findings.severity,
  'status', findings.status,
  'notice', findings.notice,
  'remediation', findings.remediation,
  'verification', findings.verification,
  'sourceUrl', findings.source_url
), 'security-assessment-import', 'security-assessment-import'
FROM (VALUES
  ('Historical audit: Food Room timetable access', 'WHS-AUDIT-FOOD-TIMETABLE', 'high', 'resolved',
   'Unauthenticated timetable reads and imports exposed protected school information.',
   'Added server-side authentication and role and ownership checks to timetable routes.',
   'Prior targeted Food Room access regressions passed and the fix was verified deployed. This is historical evidence, not a new complete assessment.',
   'https://github.com/WHS-DTECH/WHS_APPSystem/blob/main/tests/food-room-student-timetable-access.test.js'),
  ('Historical audit: Guidance embedded key fallback', 'WHS-AUDIT-GUIDANCE-FALLBACK', 'high', 'resolved',
   'An embedded historical encryption key was available as an application fallback.',
   'Removed the fallback, rotated the active application key and retained controlled recovery procedures.',
   'Prior Guidance key and recovery tests passed and the fix was verified deployed. Old clones, reflogs or cached references may still contain the historical key.',
   'https://github.com/WHS-DTECH/WHS_APPSystem/blob/main/docs/guidance-recovery.md'),
  ('Historical audit: Food Room raw-upload paths', 'WHS-AUDIT-FOOD-PATHS', 'medium', 'resolved',
   'Raw-upload identifiers needed validation before constructing file paths.',
   'Added server-side positive-integer identifier validation.',
   'The prior group of Food Room and Google-domain fixes passed 102 targeted tests and was verified deployed.',
   'https://github.com/WHS-DTECH/WHS_APPSystem/blob/main/src/legacy/food-room/paths.js'),
  ('Historical audit: Food Room recipe writes', 'WHS-AUDIT-FOOD-WRITES', 'medium', 'resolved',
   'Recipe mutation endpoints needed server-side authorisation.',
   'Added server-side permissions, including limited student access to their own pending Food Truck recipe photos.',
   'The prior group of Food Room and Google-domain fixes passed 102 targeted tests and was verified deployed.',
   'https://github.com/WHS-DTECH/WHS_APPSystem/blob/main/src/legacy/food-room/middleware/writeAccess.js'),
  ('Historical audit: Google hosted-domain checking', 'WHS-AUDIT-GOOGLE-DOMAIN', 'medium', 'resolved',
   'Google school-domain restrictions needed to fail closed on the server.',
   'Enforced the configured hosted-domain claim in the Google login callback.',
   'The prior group of Food Room and Google-domain fixes passed 102 targeted tests and was verified deployed.',
   'https://github.com/WHS-DTECH/WHS_APPSystem/blob/main/src/auth.js'),
  ('International production Google permissions review', 'WHS-GOOGLE-INTERNATIONAL-IAM', 'high', 'in-progress',
   'The shared production identity has broad Firebase Authentication and Firestore permissions. A compromised service could potentially use those permissions; effective resource access and legacy dependencies need further review.',
   'Synthetic reader and inviter identities were tested and removed. Any production permission change requires further regression testing and separate approval.',
   'Synthetic account lookup and creation tests passed and denied Firestore reads, but full test-project workflow regression and production least-privilege changes remain unverified.',
   'https://github.com/WHS-DTECH/WHS_APPSystem/blob/main/src/internationalAccountReview.js'),
  ('Food Room Google permissions: isolated OAuth testing pending', 'Google API permissions remediation', 'high', 'in-progress',
   'Food Room requests full Drive and Docs access. A narrower read-only OAuth scope is a candidate but has not been tested end-to-end.',
   'Remediation is pending an isolated test Google user. Do not disturb operational accounts or existing grants.',
   'A synthetic service-account test read and exported a test document and was denied a Docs write. It did not test user OAuth, a fresh refresh token or full Food Room sync.',
   'https://developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke')
) AS findings(title, reference, severity, status, notice, remediation, verification, source_url)
WHERE NOT EXISTS (
  SELECT 1 FROM security_vulnerability_notices existing
  WHERE existing.details->>'reference' = findings.reference
);
