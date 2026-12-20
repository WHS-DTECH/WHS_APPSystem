# International student reports with Google Forms

This optional integration is for International student reports. Students
answer the Google Form directly. The app reads responses from the Google Forms
API, not from editable spreadsheet cells. International staff can review the
responses in the app or use the form's analysis and linked spreadsheet.
Changes made directly in the spreadsheet do not change the app's responses.
Google Form reports are not included in parent views. Host-family forms are
not part of this integration.

## Setup and rollout

The feature is off by default. It requires the existing, verified International
PostgreSQL cutover, including `INTERNATIONAL_POSTGRES_PROFILES_ENABLED`,
`INTERNATIONAL_POSTGRES_REPORTS_ENABLED` and
`INTERNATIONAL_POSTGRES_CONTENT_ENABLED`. It uses the separate International
database, never Core or KAMAR for its form configuration. Apply migrations with
`node src/internationalMigrate.js` in the configured service environment,
including `013_google_forms.sql` and `014_student_attendance_dates.sql`, before enabling
`INTERNATIONAL_GOOGLE_FORMS_ENABLED=true`.

The existing International workload identity and Google application default
credentials must be configured as described in the International account
review setup. Enable the Google Forms API in the `whsinternational` project.
The app requests only the `forms.body.readonly` and `forms.responses.readonly`
OAuth scopes. A form must be shared with
`international-account-review@whsinternational.iam.gserviceaccount.com` by
default, or the approved separate Forms account if that option is enabled.
Google's form editor permission can also change the form and delete responses,
even though the app requests read-only scopes. Share the linked spreadsheet
separately with staff who need it.

An optional separate Forms identity is prepared but disabled by default.
Before enabling it, separately approve the account, its workload identity
grant, sharing every current and archived form with it, and the Render
configuration. Set `INTERNATIONAL_GOOGLE_FORMS_SEPARATE_IDENTITY_ENABLED=true`
and `INTERNATIONAL_GOOGLE_FORMS_SERVICE_ACCOUNT_EMAIL` to the approved service
account in `whsinternational`. The app derives a separate credential in memory
from Render's existing file-based workload identity configuration; it does not
change the process-wide account-review credential. Invalid configuration fails
closed instead of falling back to the account-review identity. Roll back by
disabling the separate identity flag, while retaining the existing account's
form access.

On 20 December 2026 a dedicated test service account successfully read a
synthetic form and response using only the two Forms read-only token scopes.
The existing account was denied access to that test form. The test form is
closed to responses and is not connected to the app. Google gave the test
account Editor access to that form, which also permits changes and deletion
when using broader tokens. Project-level permissions are inherited by the
test account, and the same Render service can use both identities: this is
token separation, not isolation from a fully compromised service.

Test with an unpublished, empty test form and synthetic information before
connecting any real student form. Do not register the test form in the live
app: connecting the first form replaces new legacy submissions. The existing
submitted report and draft archives remain available. Once connected, legacy
report submissions and draft saves are blocked, even if no form is currently
offered. Disabling the feature flag is an administrative rollback; do not
re-enable old submissions without considering existing Google responses.

## Staff workflow

Global ADMINs and International Lead Teachers and Teachers can use **Google
Forms** on the International reports page:

1. Use **Create new form** to open Google Forms, set email collection to **Verified**, link its response
   spreadsheet and share the form with the service account. Keep it
   unpublished and without responses while connecting it.
2. Select **Connect a new form** and paste its edit link or ID. Choose either the submission month in New
   Zealand time for a reusable form, or one fixed month and year for a form
   for that period. Connecting a form makes it the current form.
3. Publish and control acceptance in Google Forms. Students open the actual
   Google Form from their reports page, signed in with their school account.
   The app does not open or close Google Forms when its legacy reporting period
   changes. For a reusable form, students must submit a new response each
   month rather than edit an earlier response; the first submission date
   determines its reporting month.
   The student page shows the current reporting month and months with submitted
   reports. For reusable forms, the month shown can change at the New Zealand
   month boundary before the student submits.
4. To change questions, create and connect a **new form**. Keep previously
   connected forms and their response data available for the archive. Forms
   can be made current again or stopped in the app. Stop accepting responses
   in Google as well: someone with an existing form link could otherwise still
   submit it.

When a Google form is connected, the submission tracker shows the current New
Zealand month for current KAMAR students and any enabled test student. It
includes submitted Google and previous-system reports, but not drafts.
International staff can enter arrival and leaving dates on a student profile.
When both dates are present, the tracker includes the arrival and leaving
months and excludes months outside that range. When either date is missing,
the tracker continues its existing current-student behaviour. The dates do not
change form access or remove historical reports. If a
Google response cannot be matched, students without a known submission are
marked for review rather than assumed not to have submitted. If Google
responses cannot be read, the tracker reports an error instead of showing
incomplete statuses. Use Google Forms analysis or the linked spreadsheet for
more detailed response tracking. The app displays file-upload answers as an
upload indicator rather than providing the file itself.

In the staff archive, a Google response is grouped with a student when its
verified school email uniquely matches the school email on an International
student profile. Unmatched or ambiguous addresses remain listed by email.
The archive's month and year filters narrow the student groups without changing
or deleting reports. The year defaults to the current New Zealand year; clear
the filters to see all periods, including undated records.
Select one month and year to print or save a confidential PDF containing an
entry overview and report answers, including clearly marked drafts and unmatched
responses. The suggested PDF filename includes the selected month and year.
Pages are numbered at the bottom right in browsers that support
printed page margin boxes. It is not a complete historical roll; students
without entries are not listed, and earlier saved draft versions are not printed.
Printing is disabled when Google Form reports cannot be loaded.

The configured administrator test-student account may view Google responses
submitted with its own matching school email. Earlier test reports and drafts
remain labelled as test data and do not count as submitted Google months.
The form link suggests the signed-in school account to Google; Google may
still require sign-in or account confirmation.

## Identity and historical questions

Uniquely eligible current International students whose Core account,
school email and current KAMAR record match may see their own Google
responses. The configured, marked administrator test-student account may
also see responses matching its own verified school account, without access to
other students' responses. The app checks that each connected form currently collects verified
Google emails, retains the linked spreadsheet, and has unchanged questions.
It refuses to display responses if those checks fail or responses predate
registration. Each form must be empty and unpublished when connected.

Google does not provide per-response proof that verified email collection was
enabled at submission, nor a reliable historical copy of changed question
wording. Checks made when the app reads a form cannot detect a setting or
question changed and restored between reads. Therefore trusted form editors
must **never turn off verified email collection** on a connected form and
must create a new form for question changes. Review or remove access when a
form or its editors are no longer trusted. These operational controls are
required; the app's checks do not replace them.
