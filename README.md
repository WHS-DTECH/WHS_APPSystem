# WHS APPSystem

Global administrators can maintain a revision-protected advisory register at
**Administration → Security Vulnerability Notices**. Each notice records
severity, status, remediation and verification evidence; closing a notice
requires evidence. Prior versions are retained. The included Upload2Shell notice
tracks Global Control's Docker service separately from DTECH-HUB.
The Docker build upgrades installed Debian Ghostscript packages and refuses an
unpatched bookworm version or an unverified `gs` executable. Confirm the live
deployment and check any separately bundled copies before closing the notice.

### Dependency security review

The 20 December 2026 production dependency review updated Multer, Nodemailer,
PDF.js and Sharp, and applied compatible fixes for cross-spawn, body-parser
qs and the Google SDKs' transitive uuid dependency. SheetJS is pinned to the
official 0.20.3 tarball because its npm package is no longer maintained; the
lockfile records its integrity. Builds therefore require access to the SheetJS
CDN.

The patched uuid override avoids major Firebase Admin and Google APIs upgrades.
Those SDKs use uuid's v4 API, including multipart uploads and request IDs;
`tests/google-sdk-dependencies.test.js` checks those paths with no Google
network requests. The root, embedded Hub, Teacher Planner and Assessment
Manager lockfiles had no production npm audit findings at the time of review.
The separate operational DTECH-HUB was not audited.

Hosted Python dependencies are resolved at build time without a lockfile; the
paused Guidance app's `cryptography` constraint resolved to an advisories-
affected version during the review. The installed production versions were
not verified. Review those advisories and the resolved environment before
resuming Guidance; do not assume the Node audit covers Python.

Unified Westland High School app shell for one Render Web Service and one Google Login configuration. Core data uses the shared Postgres database; DTECH keeps its existing separate legacy database.

## Automated checks

GitHub Actions runs the Node checks on pushes to `main`, pull requests and
manual dispatch, using the version in `.node-version`. The workflow installs
the Core and embedded module dependencies and runs the Core, Teacher Planner,
Assessment Manager and Relief Library test files. It does not use production
credentials or databases; optional database-backed cases are skipped. A passing
run does not prove that a Render deployment or external integrations are healthy.
Render deploys `main` independently, without waiting for these checks.

The following entire test files are temporarily excluded because they contain
pre-existing failures; other tests in those files are not covered by CI:

- `tests/global-nav.test.js`: the account role link assertion has an outdated count.
- `tests/module-search-header.test.js`: search and sign-out fixtures fail.
- `tests/student-apps-setup.test.js`: the optional access heading assertion is outdated.
- `src/legacy/teacher-planner/moderation.test.js`: the navigation expectation
  remains unresolved in [issue #1](https://github.com/WHS-DTECH/WHS_APPSystem/issues/1).
- `src/legacy/teacher-planner/termAutosave.test.js`: the Teaching Dashboard
  fixture does not supply the current local date.

Restore each file to the workflow once its failure is resolved. Database tests
require explicit, isolated disposable test databases; never use production.

## Private DTECH typing attendance connection

`POST /integrations/typing-attendance` is a read-only server-to-server endpoint for the DTECH-HUB Typing Kit. Configure a dedicated random `DTECH_TYPING_ATTENDANCE_KEY` (at least 32 characters) and `DTECH_TYPING_ATTENDANCE_OWNER_EMAIL` in Render. The owner must have active Teacher Planner access. The same key belongs only in DTECH-HUB's server-side `TYPING_ATTENDANCE_KEY`; its `TYPING_ATTENDANCE_URL` is `https://whs-appsystem.onrender.com/integrations/typing-attendance`. Do not commit real values or share database credentials.

The request contains only `studentEmail` and the Typing Kit Monday `startDate`; callers cannot choose a different register owner. The connector matches one current KAMAR student ID and the owner's saved automatic DTECH class tabs, then reads scheduled lessons from the private teacher timetable and saved attendance marks. School closures/holidays are excluded. Missing or ambiguous identity, timetable, class mapping or holiday data produces an explicit unavailable response rather than invented absences. Responses contain only that student's dated lesson marks, seven date-keyed weeks and a fetch timestamp, not student names, absence reasons or the private timetable URL. No records are written.

`POST /integrations/typing-attendance/batch` accepts `studentEmails` (up to 20 distinct school emails) and `startDate`, with the same authentication and owner. It shares the class, calendar, timetable and mark reads across the requested students. Identity or class membership failures are reported per student; shared-source failures make the batch unavailable. DTECH-HUB first shows saved typing results and book signatures, then adds attendance when it is ready. Deploy this endpoint before the DTECH-HUB batch client; the client temporarily uses individual reads if the endpoint returns 404.

For unavailable reads, check the `[typing-attendance] Read failed:` or `Batch read failed:` code in the service logs. Codes distinguish owner identity/access, student identity, school calendar, DTECH class mapping and teacher timetable configuration without logging private source URLs or student details.

The shared school calendar validates public holidays against govt.nz, with the official Employment New Zealand published tables as a fallback when the first source is unavailable. Both sources must provide a complete national/Westland date set for the requested year; unconfirmed dates still block attendance exemptions.

DTECH-HUB activates its one-test-per-attended-week requirement only once its server connection is configured, starting at **Typing Kit Week 5**. Fully absent weeks are excused without catch-up. Confirm the connection and student-visible marks before using these exemptions. These are private Teacher Planner records, not the official KAMAR register.

## Core Admin System Manager

**Administration -> System Manager** (`/admin/system-manager`) is restricted to
global ADMIN users. It records a startup snapshot and five-minute diagnostic
samples in Core PostgreSQL, retaining snapshots for seven days. Administrators
can also record an immediate snapshot and maintain a version-protected incident
journal with symptoms, evidence, actions and verified outcomes. Incident history
does not automatically expire; resolving an incident requires an outcome.
Migration `067_system_manager.sql` creates its storage during normal startup.

The dashboard distinguishes whole-container cgroup memory (including charged
cache) from Node RSS/heap and Core's descendant processes, including hosted
Python workers. Process RSS is not additive because pages can be shared; Render
metrics may use a different accounting method. Container usage at 80% or above
shows a headroom warning, not a diagnosis of a leak. Unavailable counters and
recording failures are explicit. Automatic recording skips overlapping work;
sampling gaps and new process instances are not connected on the memory chart.
A sudden memory-limit termination cannot reliably save a final observation.
Use retained snapshots alongside Render logs to establish the restart cause.

Deployment identity, applied Core migrations, module destinations and
configuration-presence checks help locate the relevant service. Only Core's
database connection is tested: configured module databases, OAuth callbacks and
started hosted apps are not proof of live health or successful token renewal.
**The operational DTECH-HUB is external.** Core's legacy `/dtech-hub/` integration
is named **ClassSystem** and available from the Core Administration dashboard. Its
existing address, database, access and catalogue integrations remain unchanged;
it and its catalogue MCP must not be mistaken for the external operational service.

No environment values, credentials, process command lines or student/session
records are captured automatically. Do not paste sensitive data or raw logs into
the journal; basic credential-pattern rejection is not comprehensive redaction.
The dashboard does not restart services, change paid plans or monitor external
systems. Snapshots begin with this deployment; earlier observations cannot be
reconstructed. Run focused checks with
`node --test tests/system-manager.test.js tests/security-notices.test.js`.
The PostgreSQL storage test is enabled only by an explicit
`SYSTEM_MANAGER_TEST_DATABASE_URL` pointing to an isolated test database.

## What is included

- Google OAuth login using shared Render environment variables.
- Postgres-backed users, roles, permissions, modules, and sessions.
- Administrator dashboard.
- User profile page.
- Assign user roles page.
- Role permission management page.
- Module management page for future app areas as they are amalgamated.
- Role-aware dashboards for `Staff`, `Teacher`, `Student`, and `ADMIN` users.
- Direct teacher-to-module assignments managed by administrators.
- Initial Learning Sites integration with public entry point and Google-authenticated Relief Planning and ADMIN routes.
- Technology Hub public homepage with individually assigned Student and Teacher discipline access.
- ClassSystem, the original embedded DTECH-HUB pages at `/dtech-hub/`, using the existing DTECH database and private teaching-file archive.
- Sewing Hub public homepage with assigned Student and Teacher activity access.
- Initial Kamar Uploader module under the ADMIN dashboard, with term-aware PostgreSQL uploads and history.

The **APPs Dashboard** (`/student-apps`) lists permitted projects as responsive
cards, with Grid/List controls and separate **Open app** and **Set up** actions.
Open app uses the existing checked `/student-apps/:slug/open` route and appears
when an active app has sign-in connected and roles mapped. Hosted apps use their
automatic school sign-in even when no external app URL is stored. Setup pages,
project visibility and GitHub import permissions are unchanged.
- Docker and Render Blueprint configuration.

## Shared module-sensitive search

The grant-authenticated `POST /module-auth/staff` bridge supplies Teacher Planner's
Teacher in Charge selector from Kamar Uploader's `staff_upload` table. It returns
by default only the ID, code, first name and surname of current, named staff, sorted by surname
then first name. It uses the existing module grant and current access check; no
Kamar admin login, school email addresses, student data or browser access to tokens
is needed. Staff upload failures return 502 rather than an empty list. Deploy
Global Control as well as Teacher Planner when introducing this integration.
The same current-staff and curated department directory supports Learning Area
Manager's Staff development and PGC page. Its grant-authenticated
`POST /module-auth/learning-area-management-access` endpoint is restricted to
that client and applies the same verified HOL/HOLA and global ADMIN rules as
Assessment Manager's moderation-access bridge. Module Lead Teacher status alone
does not grant the staff development department overview.
Its `POST /module-auth/learning-area-management-team` bridge checks the same
authority for every request and returns only current staff matched to curated
department assignments in the verified leader's scope, or all departments for
global ADMINs. It includes all confirmed department names for each already
authorised staff member without granting access to additional people. A staff
member can see their own uniquely email-and-name-matched
profile. Duplicate, conflicting or unresolved assignments are excluded and flagged; school
emails are used only for matching and are not returned. No PGC records, Trello
data or document contents are supplied.
The registered Learning Area Manager client may also call
`POST /module-auth/learning-area-management-timetable` for a profile ID. It
rechecks that person's current profile scope and unique current KAMAR staff code,
then returns only their current New Zealand school year's staff timetable
periods and upload metadata. Missing or ambiguous records fail explicitly; no
student timetable or PGC information is returned.

Migration `037_kamar_departments.sql` moves the existing `food_room.department`
table, including its rows/IDs and owned sequence, into `public.department` under
Kamar Uploader ownership. A simple updatable `food_room.department` view preserves
Food Room's existing queries without widening its schema search path. Its CSV
assignment updates still work; its bulk-delete action now explicitly rejects
clearing the school-wide directory. The legacy importer targets the moved base
table. Website-only seed rows use negative IDs to avoid collisions with later
imports of original positive IDs.

In the ADMIN-only **Kamar Uploader > Staff Upload** page, the staff table shows
the saved primary department and department list, or flags unmatched and
ambiguous records. **Staff departments** accepts a KAMAR CSV with column
headings for Code, First Name, Last Name and Departments (Comma). It updates
only staff whose code and name uniquely match current KAMAR staff, skips blank
departments and conflicting records, and reports skipped rows. The first listed
department becomes primary. This separate import does not alter staff status,
other staff details, classes or reviewed leadership roles; it does not create a
KAMAR staff-upload history snapshot.

The new `leadership_roles` JSONB array stores each staff member's department,
HOL/HOLA/TIC role, acting/on-leave flags, source URL and review date. Initial roles
were reviewed from the school staff page on 22 October 2026; this is a dated
snapshot, not an automatic appointment synchronisation. Acting leaders take
priority, substantive leaders remain stored, and ambiguous/unavailable leadership
does not produce an automatic default. Names are matched to current Kamar staff
only when unambiguous; otherwise the website name is retained for review.
Kamar's **Departments** page (`/admin/kamar-uploader/departments.html`) displays the
directory via the staff-authenticated `/api/feed/departments` endpoint. The module
staff bridge includes the same department choices/leaders without exposing emails by default.
Teacher Planner duty setup can additionally request `includeEmails: true`.
This requires global ADMIN or the requesting module's Lead Teacher role, and adds
`email_school` from the current Staff Upload to support code/first-name duty
mapping suggestions. Ordinary staff-selector requests and browser token handling
are unchanged. Deploy this bridge update before using the Planner's
**Build map from Staff List** action.

The Teacher Planner also uses grant-authenticated
`POST /module-auth/attendance-classes` with an integer `year` to build its private
attendance class tabs. This bridge is limited to the `teacher-planner` registered
module and current authorised module users. It returns current Student Timetable
upload class labels and student IDs/names for that upload year, plus the signed-in
teacher's matched `staffCode`, without student
emails, contact details or other directory fields. No attendance is written back
to KAMAR. This is a current roster source, not a historical enrolment service.
The verified sign-in email must match exactly one current Staff List code through
case-insensitive, trimmed `email_school`; caller-supplied emails/codes are not
used. Returned classes are filtered by the exact teacher-prefix tokens, including
shared slash-separated codes. Missing/ambiguous staff matches return 409 before
student lists are read; they never fall back to the full school directory.

Teacher Planner's Year overview can read selected-year Ministry term dates and
explicit between-term school holiday ranges through the grant-authenticated
`POST /module-auth/school-calendar` bridge. This uses the same Ministry source
as Global Control's **School Terms & Holidays** page; it does not expose Core
credentials or make requests directly from the module browser to Core.
National term opening/closing windows remain guidance, not confirmed WHS dates.
The same bridge includes national public holidays and Westland's observed
anniversary from govt.nz, retaining both actual and observed dates. Dates are
read from visible table text rather than potentially inconsistent HTML datetime
attributes. Public-holiday fetch failures are explicitly reported separately
so Ministry school breaks can still be displayed.
Attendance remains usable when government holiday dates cannot be loaded,
with a persistent warning to check dates before recording marks. Known public
holidays and school closures are still excluded. If the entire government
calendar is unavailable, Attendance uses published Planner Setup term dates;
term dates must still be configured before a register can be displayed.
Attendance class tabs with automatic timetable matching offer **Import KAMAR
attendance PDF into this class tab**. Upload the landscape **Student Attendance -
Two Week Overview** PDF (maximum 5 MB / 30 pages), review the preview, then confirm
**Fill blank marks**. Each student is matched by a unique full name to a saved
school student ID; their current school class memberships and the timetable for
each PDF week determine which teaching periods are eligible. Manual students,
ambiguous/unmatched names, future dates, known closures/holidays and dates outside
configured terms are skipped. Combined tabs do not import another class's periods
for students who are not members of that class.

The PDF's eight slot positions are preserved, including blank break positions.
Monday/Tuesday/Thursday/Friday use slots 2, 3, 5, 6, 8 for P1-P5; Wednesday uses
1, 2, 5, 6, 8. Whanau/Assembly and breaks are ignored. `*` becomes P, `L` becomes L,
and every other recorded code (including `?`) becomes A; genuine blanks stay
unrecorded. Existing nonblank marks are never overwritten, conflicts are shown,
and identical marks are skipped. Blank-only saves use revision checks and an
atomic database condition, so concurrent edits cannot be overwritten. If saving
stops part-way, completed-batch and any reported partial-batch counts are shown;
preview the PDF again to safely continue. Imports save up to 200 marks per
request instead of sending a separate request for each mark.
**Setup My Planner → Two-Week Attendance** opens an import
dashboard with term and saved-class selectors, one row per term week, and
**Synced** or **Not synced** indicators.
The selectors filter the history display only: uploading here previews and fills
all matching saved automatic class tabs, deduplicating shared student/period
marks. Manual tabs are explicitly skipped. Per-tab importing on **Attendance**
remains available.

History records the latest confirmed PDF coverage for each class/week: all
scheduled marks for matched students must be present to show **Synced**; missing
or future marks and unresolved students show **Not synced**. Conflicts are counted
separately and kept unchanged. These are PDF-coverage indicators, not a guarantee
that every saved mark agrees with KAMAR. Earlier marks do not imply a known PDF
import; re-preview their PDF and use **Record import status** to establish history
without changing marks. History is recorded only after the confirmed fills
finish; any failure stops with an explicit count and can be safely re-previewed.
History lives under `content.imports` in the existing owner/year attendance-groups
record, keyed by class UUID and Monday date. The private, CSRF-protected
`PUT /api/planner/attendance/:year/imports` records bounded coverage summaries and a
server timestamp; `GET` reads those summaries and weeks containing saved marks.
Class setup edits atomically preserve this metadata without altering import
timestamps or using import history as the class-edit revision. No schema migration
or separate database is needed.

Attendance and its Two-Week Attendance setup tab automatically create and refresh
class tabs from the current year's uploaded KAMAR student timetable, restricted
to the signed-in teacher's matched staff code (including shared-teacher classes).
No personal timetable subscription is needed to create tabs; the subscription is
still required for date-specific attendance/import scheduling. Teacher/room labels
are removed from tab names. Senior classes of the same subject sharing an uploaded
day/period slot are combined: `11DTECH` and `12DTECH` become `11/12DTECH`;
other subjects and junior classes stay separate. Split P1 slots remain distinct.
**Refresh timetable class tabs** retries or applies a newer upload without reopening.
Admin Google Drive imports also refresh the selected teacher's class tabs before
processing PDFs.

Existing school-linked tabs are regrouped and renamed automatically, retaining
stable tab IDs for unchanged memberships and all saved marks (which belong to the teacher,
student, date and period, not the tab). Manual-only tabs stay unchanged.
Students or class links no longer in the current upload remain in retained tabs;
manual students are never discarded. Class saves retain import history; admin
Drive settings and checkpoints are stored separately. Changed class/roster memberships get a new tab UUID, so a merged or
expanded class never inherits a smaller class's **Synced** status; re-sync its PDF
to record coverage without overwriting marks. Failed/missing uploads and revision conflicts display an explicit error
and leave saved tabs unchanged. Admin Drive settings and checkpoints use the
Teacher Planner database migration `014_admin_attendance_sync.sql`; attendance
marks remain in the existing owner-scoped Planner tables.

**Administrator Google Drive attendance imports** are managed from the ADMIN-only
**Attendance Admin** page in Kamar Uploader. Select the Planner year and current
teacher, configure the admin account's Drive folder, authorise read-only Drive
access, save/enable the folder and start an import. The connected admin account
must be able to read the selected folder and its staff-code subfolders. The integration
lists PDFs directly in the configured folder and in the selected teacher's one
direct subfolder matching their current KAMAR staff code (case-insensitive). It
does not search other staff folders or deeper subfolders. Duplicate matching
folders stop the import; the results report whether a staff-code folder was found.
It never writes to Drive and never exposes
Google tokens to the browser. The existing Calendar OAuth project and
authorised redirect URI are reused; Google Drive API and the
`https://www.googleapis.com/auth/drive.readonly` scope may require school
administrator approval. Existing Calendar/Docs/Tasks grants are preserved.

The ADMIN-only **School Calendar** page in Kamar Uploader replaces the public
KAMAR School Events calendar formerly shown in My Planner Setup; each teacher's
private KAMAR timetable setup remains in Teacher Planner. The page derives a
reviewable set of dates from the public feed's first student day and four
`School Holidays` blocks. Publishing writes those dates to the existing shared
Planner settings for the year, so they apply to all staff, and preserves other
school settings such as teacher first day and school events. Publishing is
disabled when the public feed does not provide complete, ordered dates.

The server resolves the selected teacher's current KAMAR class timetable and
writes blank marks and import history to that teacher's existing private Planner
records. Existing marks are never overwritten. Folder settings and resumable PDF
checkpoints are scoped to the signed-in ADMIN, Planner year and selected teacher
in the separate Teacher Planner database. The importer accepts up to 1,000 PDFs
per folder listing and enforces the existing 5 MB PDF limit. Kamar Uploader shows
per-file counts, conflicts, match warnings and errors without returning student
names, IDs or attendance marks in import reports. ADMIN users can separately open
**View selected teacher's attendance** to inspect that teacher's saved class tabs,
weekly marks and individual student term attendance. This view is read-only: it
does not refresh class tabs, change marks or sign in as the teacher. Each read
rechecks the administrator and teacher's access and logs the admin ID, teacher ID,
year and view operation without student names or marks. Teachers continue to view their
own records in Teacher Planner; the Teacher Planner pages no longer provide Drive
folder setup or a Drive sync button, while teacher-owned manual PDF preview and
import remain available.

The CSRF-protected ADMIN API lives under
`/teacher-planner/api/planner/google-calendar/attendance-admin`. Its role check
is enforced server-side, independently of the ADMIN-only navigation link. A
completed week in Teacher Planner indicates that an import-history record exists;
it does not prove that every student matched. Review the Kamar Uploader file-level
match warnings when attendance is missing.

Global ADMINs can select **Teacher Planner Attendance** in Core Administration's
Student Data Cleanup. Pause Attendance changes for all users and years, then
download the counts-only review PDF for one year or all years before confirming
cleanup. Marks, saved student lists, import history and Drive checkpoints are
removed for all teachers; class tabs, their configuration and Drive folder
settings remain. Manual students must be added again when needed. The pause also
blocks manual Attendance edits and remains in place until resumed on the cleanup
page. Other Planner modules, KAMAR, source Drive files and provider backups are
not deleted. Reporting and connected systems lose access to removed marks; roster
refreshes, imports and edits may recreate data after resuming. The review PDF is
not a restorable backup.

The signed-in, CSRF-protected preview endpoint
`POST /api/planner/attendance/:year/import-preview` accepts `application/pdf`,
does not save the upload or write marks, and returns private, non-cacheable data.
Uploads are parsed locally on the application server without external services;
neither the source PDF nor its original detailed absence codes are retained.
Source failures return 502 rather than an empty success, and unsupported years
are explicitly marked unavailable. Module deployment is separate from Core.

The shared account header places search at the left, with a blue Sign out pill
immediately before the Google avatar at the right. Sign out uses the existing
school-session logout action and reports failures visibly; it is no longer
duplicated in the Global Control sidebar or avatar dropdown.

Signed-in users can search from the shared Google-avatar navbar. The placeholder
identifies the **current module**; submitting never searches other hubs or
capsules, and there is no all-modules option. Class Training's duplicate local
search form is removed, and its old `/search` route returns to the original home
page instead of running the former unscoped search.

| Current module | Searchable content |
| --- | --- |
| Class Training | Course catalogue titles/descriptions; enrolled students' lessons, sections, assignments and quizzes; teachers' own course content and Course Management |
| DTECH Hub | Original activity metadata, including assessments and projects; lesson/unit-plan metadata for current teachers only |
| Sewing Hub | Activity names, descriptions and categories; never teacher notes |
| Food Room Hub | Recipe names and descriptions |
| Workshop Hub | Stored worksheet and lesson-note titles and strand names, linked to their original files |
| WHS Learning Sites | Public course and assessment titles; Relief Plan/HOD navigation only for the applicable global roles |
| HUB Dashboard | Only the user's assigned learning spaces, or all spaces for global ADMIN |
| Guidance Counsellor App | Student ID/name from the original role-specific dataset: masked live names for ADMIN, dummy data for AppBuilder, live names for Counsellor; no notes or sessions |
| Kamar Uploader | Staff/student names and school email/student IDs, ADMIN only |
| APPs Dashboard | Only registry apps already visible to that user through the original dashboard query |
| Core Administration | Personal navigation; administrator navigation and active account names/emails for ADMIN only |

Results open existing pages/files; no legacy content is copied into a new search
database. Permissions are enforced on the server using current Core/module
authority, and hosted capsule searches run through the normal authenticated
proxy. Results are private/no-store, limited to 50, and require a 2–100 character
query. Provider failures display an error rather than pretending there are no
matches.

Search covers the metadata/content listed above, not file/PDF contents, external
Drive/GitHub/Trello services, or Workshop topics saved only in a browser's local
storage. Unrecognised/new hosted applications do not inherit another module's
search: they need an explicit permission-aware provider before displaying the
shared search bar. No additional environment keys or replacement databases are
required.

## Google-authenticated school Launchpad

Launchpad Management shows locally stored all-time Launchpad visits and an
estimate of unique browsers. It counts only the signed-out welcome page and
the signed-in Launchpad, not module pages; no Google Analytics tag is used.
The browser sends an empty same-origin request and receives a random,
two-year, HTTP-only first-party cookie. The database stores that random
identifier, its visit count and its latest Launchpad opening time, not account
details, page URLs or referrers. A new visit starts after 30 minutes without
opening the Launchpad; refreshes and sign-in within that time are one visit.
Shared devices, cleared or blocked cookies and blocked scripts affect the
counts; browsers are not individual named users. Set
`LAUNCHPAD_METRICS_ENABLED=false` to stop recording; existing totals remain.
These pseudonymous records remain until deleted; deleting rows from
`launchpad_visitors` resets the totals.

The WHS_APPSystem root (`/`) is the Launchpad. `/launchpad` and the former
`/launchpad.html` address use the same authenticated handler. Signed-out visitors
see Google sign-in, not app cards; successful sign-in returns to the Launchpad
unless an app-specific return path was requested. Inactive accounts are denied.
Each new sign-in overwrites the previous return-address cookie; a sign-in without
an app destination returns to Launchpad rather than an abandoned earlier app.
The Launchpad sign-in link explicitly requests that return, and failed sign-in
shows retry guidance instead of silently displaying the same welcome page.
The template is private at [`views/launchpad.html`](views/launchpad.html), not a
public static file. Standalone downloads are retired (HTTP 410).
The Launchpad masthead uses the shared circular school logo, identical to the
original Kamar Uploader asset.
Its prominent **Something not working? Report a fault** button opens `/faults/new`,
replacing the School website link. Signed-out users sign in and return to the form.

The existing `modules` registry owns app destinations and active status.
Non-admin users see only individually assigned active modules: existing
`teacher_module_assignments` or whole-module `user_hub_roles` with `home.view`.
Global Teacher/Staff/Student roles and area-only assignments do not grant
Launchpad access. Active Global ADMINs can open all active modules. The dashboard
and shared module navigation use the same access query. Direct registered local
app paths are gated before module routers; existing app-specific permissions
continue to apply inside each app.
Global ADMIN retains direct Core administration access even if the Core card is
inactive, so administrators can restore registry configuration.

Every assigned app gets a default card except ClassSystem and Module Builder,
which are Core Administration functions rather than Launchpad apps. Their
existing access and navigation are unchanged. **Administrator Dashboard > Launchpad
Management** binds optional custom names, descriptions, icons, visibility and
order to a registered module. One custom card is allowed per module. Hiding a
card is presentation only: remove the assignment or deactivate the module to
revoke access. Custom links that cannot be mapped during migration are preserved
as drafts for administrator review.

Launchpad groups authorised cards using the sidebar's Modules, Projects, In
Development, Hubs and Student Apps categories. Within each
group, Launchpad Management's configured order applies, with names used to break
ties. Category controls show only the selected group; **All apps** restores all
groups. Search filters the displayed names and descriptions within the selected
group in the browser; it does not change access or send the search to a server.
Without JavaScript, all assigned cards remain available and category links jump
to each group.

Cards use stable relative `/launchpad/apps/<module-key>` links. These recheck
current access and resolve the latest destination from App Module Management.
The **Projects** navigation section appears between Modules and In Development.
It shows each signed-in user only their authorised, active projects; moving an
app changes its Launchpad group but not its card, assignments, destination,
database or release stage. Global ADMINs can use **Project Transition** in Core
Administration (`/admin/project-transition`) to move released embedded apps,
reviewed hosted modules or existing teaching modules between Modules and Projects
and back. Core, Hubs, Student Apps and development apps have separate workflows.
International App and Bus Controller App start in Projects.
Use local paths for integrated apps; retain HTTPS destinations for apps awaiting
migration. Migration 038 registers the existing Teacher Planner, International
and Bus Controller destinations from their development records without changing
their services or business databases. No user notifications are sent.

For deployment, apply migrations and check Launchpad cards, module activation and
existing assignments before directing users to the root URL. Set `APP_BASE_URL`
to the current WHS_APPSystem address. When a permanent domain becomes available,
update that value, Google OAuth callbacks, registered module origins and each
external module's `GLOBAL_CONTROL_URL`/callbacks as needed. Keep relative app
paths and assignments unchanged and redirect the old address while available.
Users then need only one Launchpad bookmark change.

This is the access/address foundation, not a migration of the three external
apps. Their old direct HTTPS addresses still have their own sign-in/permissions;
Global Control cannot revoke access enforced by an unchanged external service.
Before moving each app, verify its deployed source, database restore, identity
mapping, files, background jobs and integration behaviour using isolated test
data. Preserve its individual database and plan cutover/rollback before changing
its registry destination. Notify assigned users only after acceptance testing.

### Fault reporting and Helpdesk

Migrations 051-052 create and extend `helpdesk_faults` in Core `DATABASE_URL`.
Active signed-in users can report a fault or request a feature without a module
assignment, including when an app is missing from Launchpad. The form records
the authenticated reporter, report type, summary, module, optional named page
and details. Feature requests are suggestions for Helpdesk review and do not
promise implementation. The module dropdown uses
the signed-in user's active module assignments/permissions; Launchpad / school
account is always available for account or missing-app problems. The Page dropdown
updates for the selected module and lists curated main pages/sections, not private
records or documents. Modules without a maintained page catalogue (including
external apps) offer their registered Module home. Use **Not sure / whole module**
if the exact page is not listed. Module names and page links are validated against
current access on submission, not trusted from the browser. Only curated routing
queries/section fragments may be stored; users do not paste URLs. Do not include student records
or secrets. No screenshots or attachments are collected.

Reports are saved directly to the database, not dependent on email delivery.
After saving, Global Control's shared Gmail service emails the ticket number,
type, verified reporter, summary, module, selected page, details and an ADMIN
Helpdesk link to `tech@westlandhigh.school.nz`, with the reporter as Reply-To.
Delivery is recorded in the existing Email Service log. The submission confirmation
states whether email was sent; if delivery fails or Gmail is unconfigured, the
saved ticket remains available and users are warned not to submit a duplicate.
After submission, users receive a ticket number and can view only their own
reports and Helpdesk replies under `/faults` (**My fault reports**).
Global ADMINs manage all reports at `/admin/helpdesk` (**Administrator Dashboard >
Helpdesk**, also in shared navigation), filter by **Open**, **In progress** or
**Resolved**, and save a reply visible to the reporter. Updates use revision
checks to prevent one administrator overwriting another's changes. Lists are
paginated at 25 tickets. Forms require session CSRF tokens; submissions are
limited to five per IP per 15 minutes. Inactive users cannot report or manage.
The fault router precedes registered app guards so incorrect app assignments
cannot block reporting. Existing Contact Web Master email remains unchanged.
Shared navigation includes **Launchpad** between Dashboard and Profile.
The gold **Report a fault** pill sits in the shared top account bar beside Google
sign-in or sign-out/profile controls, including public pages and account-load
errors. It replaces the Launchpad-only masthead button. On smaller screens the
invitation text is shortened to keep account controls visible.

## Module Builder / Module Wizard

### Building Costs

Global ADMINs can open **Core Administration > Building Costs**
(`/admin/infrastructure-costs`). Use **Refresh provider costs & exchange rate**
to read every service/PostgreSQL database and workspace visible to the Render key,
and accounts, organisations and repositories visible to the GitHub token. The report
is not limited to Module Builder projects. Pagination includes Render previews
and database replicas, with duplicate IDs counted once. Provider access defines
the scope: resources outside the configured credentials' permissions cannot appear.
The dashboard shows Render known monthly estimates and indicative NZD,
unknown Render compute costs (only when present) and manually recorded workspace base rates. GitHub development costs
are not displayed or included in the estimates; GitHub account and repository
inventory remains available. The workspace card links to per-workspace
inventory and compute details, above the Render resources grouped by type with known
compute subtotals and unpriced counts. Administrators
can categorise visible GitHub accounts as student accounts; WHS-DTECH appears separately
as the main GitHub account. The student designation is
stored in the Core report across refreshes and does not establish a free plan or
turn unknown billing into zero. Provider sections show check status and inventories.
The Private Repositories register lists administrator-entered owner/repository
names alongside repositories created privately by Module Builder. Its statuses
compare the register with the latest successful GitHub inventory; "Not visible"
can mean missing permission and does not establish deletion. Administrators can
edit the manual register and enable mismatch emails to their signed-in account.
Checks and email retries run only when the report is refreshed; a changed mismatch
is emailed once, and delivery failures are displayed. Private repositories created
outside Module Builder must be added to the register manually; an inaccessible
repository's changes cannot be independently detected.
Workspace base rates can be entered or cleared per workspace from Render billing;
they are saved across refreshes, dated, and must be checked manually when plans
change. They are separate from the resource compute estimate, not actual invoices.

Optional `INFRA_COST_GITHUB_TOKEN` and `INFRA_COST_RENDER_API_KEY` provide reporting
access; otherwise the existing Module Builder credentials are reused. Prefer
dedicated read-only access where supported. GitHub account plans, organisation
seats and billing usage require appropriate owner/billing access; repository
access alone does not provide it. Missing credentials and permission failures
are shown explicitly, never as zero costs.

The Firebase section lists active Firebase projects visible to a dedicated
reporting identity, their plans inferred from Cloud Billing status (Spark when
billing is disabled, Blaze when enabled), and their current UTC month's exported
Google Cloud usage charges, including exported credits, in each billing currency. These are all
Cloud charges associated with each project, not Firebase-only costs, a forecast,
or an invoice. When exported charges are unavailable, a Spark project displays
NZD 0.00 as its current free plan price, not verified month-to-date charges;
other projects remain Unknown. Available exported charges are always shown
instead. Data may be delayed, incomplete or absent for projects on other billing
accounts; totals are not added to the Render monthly planning estimate.

For automatic reporting, enable the Firebase Management, Cloud Billing and BigQuery APIs and
the [standard Cloud Billing export](https://cloud.google.com/billing/docs/how-to/export-data-bigquery-setup)
for each billing account. Grant a dedicated reporting service account access to
list the intended Firebase projects, `resourcemanager.projects.get` on each
Firebase project to check its billing status, `bigquery.jobs.create` on each export
project, and read access to each export table. Store its service-account JSON in
the secret Render variable `INFRA_COST_GOOGLE_SERVICE_ACCOUNT`; never commit it
or reuse the app's Firebase authentication keys. Set
`INFRA_COST_GOOGLE_BILLING_EXPORTS` to comma-separated
`project.dataset.gcp_billing_export_v1_ACCOUNT@location` entries, one standard
export per billing account. The reporting identity sees only projects and
exports it can access. New exports can be delayed or omit earlier usage.
Refreshing runs BigQuery query jobs, capped at 1 GB processed per export; those
queries can incur Google Cloud charges. Missing configuration, permissions and
query failures are reported without inventing costs or plans. Refresh the report
to obtain plan information for previously saved snapshots. Checking plans does
not change the projects' billing settings.

USD full-month Render compute estimates use a published-price catalogue checked
on 2 November 2026 ([Render](https://render.com/pricing)); prices are not automatically
updated. Refresh may still retrieve GitHub subscription and organisation metered
usage data where permitted, but the dashboard does not display it. Actual invoices
and personal GitHub metered usage are not imported. Render workspace subscriptions, database storage, persistent disks,
Key Value, cron, bandwidth/build usage, tax, proration and discounts are excluded
or marked Unknown. This is a **partial planning subtotal, not the total bill**.
High-availability and unrecognised database plans are not given invented prices.
Suspended resources retain a full-month compute estimate, not an actual charge.

Indicative NZD conversions use ExchangeRate-API's public USD rate with its source
date and attribution. Rates older than seven days or failed refreshes disable
conversion rather than silently using an old rate. No account data or credentials
are sent to the exchange-rate provider. Read-only refreshes persist only allowlisted
inventory/cost metadata in Core's `infrastructure_cost_report`; no environment
values, database connection strings or provider response bodies are stored.
Last-successful data is retained and labelled stale when a provider refresh fails.
Refresh requires Global ADMIN access and a CSRF-protected POST.

### New development resource policy

Newly provisioned apps must be Docker **Web Services** with a connected, separate
PostgreSQL database. Both resources must be in **Oregon**, using the lowest paid
tiers: `0.5c-512mb` Web Service (USD 7/month per instance) and `0.1c-256mb`
database (USD 6/month compute), plus storage and other provider charges.
Legacy names `starter` and `basic_256mb` are accepted for those equivalent tiers.
Provisioning rejects other regions and free/higher plans before creating resources,
and checks the actual database's region/workspace/paid tier before connecting it.
New project environment rows default to this policy. Existing records and live
services/databases are not moved, resized or reconnected; older draft settings
must be saved with the policy values before new resources can be provisioned.
Existing non-policy infrastructure can still be recorded without altering it.
No GitHub subscription upgrade is performed automatically.

### Core Administration Dashboard

The Administrator Dashboard (`/admin`) groups tools by task instead of a single
Management grid. **App lifecycle** has three steps: **Make** offers New
Development App or the combined Student Apps and builder page; **Process** uses
Module Builder to manage development projects; **Release & Transition**
offers the appropriate production review and optional Modules/Projects
organisation. Already-hosted apps can skip Module Builder; released modules
can go directly to Project Transition.
App registry and Launchpad presentation tools are in **System & support**.
**People & access**, **School data & hubs**, and **System & support** hold the
remaining tools, with jump links at the top. The retired Assign Teacher Modules
page redirects to the read-only assignment summary; existing legacy assignments
remain in place and may grant module access. Transitioned hosted Student Apps
such as Guidance are not automatically Module Builder projects; their existing
service uses **Hosted App Review** in step 3 instead of the Module Builder
production cutover.

### Hosted App Review

Global ADMINs can open `/admin/hosted-app-release` for transitioned Student Apps
already hosted in the school service. The tool checks the hosted manifest,
active registration, completed role mapping, existing module destination and
separately configured database settings. It does not prove that the configured
database is separate, or test privacy, workflows, backups or recovery. The
administrator must perform and confirm each of those four reviews and record
short evidence references without confidential information or credentials.
Access and workflow reviews may use role previews, test data or automated tests;
a real user's login is not required. Record the methods and any unverified access
or workflows, since a role preview may not prove a real user's access.
Review the separate database, other data sources, available backups and recovery
options, and record any limitations. Performing or testing a database restore is
not required; note whether recovery steps have been tested. Files such as CSVs or
PDFs may not contain all data held in the database.
Only then can they approve the move to Modules. The review, administrator and
time are recorded. No service is provisioned or suspended and no database,
access assignment, destination or student credit is changed.

Release makes the Modules navigation link visible to already-authorised users;
it does not itself grant or revoke access. A released app can be returned to
In Development from the same page, with the return recorded. This reverses
navigation only; incident response, access restrictions, service recovery and
database restoration remain separate actions. Module Builder projects continue
to use Production Integration Builder.

### Production Integration Builder

Global ADMIN can open **Administrator Dashboard > Production Integration
Builder** (`/module-builder/production`). It handles the final navigation
cutover after an app's web service has already been integrated and deployed in
WHS_APPSystem. App databases always remain separate: this tool never merges,
copies or migrates databases, deploys or merges code, creates provider resources,
or deletes the development service. Each integration requires app-specific code,
configuration, migration, access and acceptance testing; the builder does not
verify that these have happened.

Select a project, review the target path and current active account assignments,
confirm each readiness check, and supply the deployed Core commit and rollback
plan. The project record's intended production mount can be corrected to the
actual deployed single-segment path; saving it does not change navigation. Record
existing Render resource names exactly alongside their IDs; newly created resource
names remain restricted to lowercase letters, digits and hyphens. The review displays the access consequences; explicit consent and the
project key are required for cutover. It atomically registers the embedded
destination or changes an existing module from its recorded development URL,
marks the project released, and automatically suspends the recorded Render
development web service. The service must match its recorded ID, name, URL,
repository, branch and workspace, must not be shared by another project or
module, and must not be WHS_APPSystem itself. Databases remain running and
separate. Suspension requires the configured Render workspace and API key, plus
Render's `RENDER_SERVICE_ID` and the Core `APP_BASE_URL` (or `RENDER_EXTERNAL_URL`)
to identify the current service. Resume the old web service in Render before
using it for rollback.
If suspension fails or its outcome is uncertain, the cutover remains recorded;
inspect Render and the operation history before retrying or reconciling.
The builder records the administrator's attestations in operation history.
After cutover it refreshes the Render inventory in Building Costs;
GitHub and exchange-rate snapshots are unchanged. If the refresh fails, the
cutover is not undone and the administrator is prompted to refresh manually.
The report still shows full-month estimates for suspended resources, not their
actual prorated charges.
Released embedded projects appear under Modules in the shared
navigation. Existing module settings, assignments, development resources
and data are preserved. Existing app-wide assignments may immediately grant
production access; administrators must review both active and inactive accounts.
Creating a module also runs the standard teaching-role setup.
Changes to the project, module or displayed active assignments invalidate the review. An inactive module, a
custom existing destination, an overlapping module path, locked project, or a
student-app handover requires separate manual review. This workflow does not
replace testing the integrated app or its privacy controls, and a recorded
commit is an attestation, not proof of a live deployment.

### Development project registry

Global ADMIN can open **Modules > Module Builder** (`/module-builder`). The
dashboard registers development projects and records separate development,
staging and production infrastructure without executing their code in Core.
**In Development** appears below Modules, before Hubs. Deployed development links
open in a new tab; undeployed entries open their technical record instead.
Teacher Planner is seeded once with its existing GitHub repository and an explicit
warning to check for a surviving database. Its source and data are not changed.
International App and Bus Controller App are also registered with their existing
Render URLs in the development list. These are navigation/registry entries only:
they do not change the apps' source, databases or sign-in configuration.

The first approved framework is Node/Express. Global Control is the sign-in
authority for every new module, including separately hosted development services.
Teaching-module access is global ADMIN or a hub-wide Lead Teacher, Teacher or
Technician assignment for that project, checked server-to-server on every
application request. Core Administration, KAMAR Uploader and Module Builder
remain Global-ADMIN-only.
Its exported router can later accept Global Control's
server-authenticated identity; it does not trust identity headers. It deliberately
blocks application access until Global Control sign-in is configured. A healthy
deployment does not mean a finished or approved application.

Provisioning is optional. Configure these on the Global Control Render service:

| Variable | Purpose |
|---|---|
| `MODULE_BUILDER_GITHUB_OWNER` | Personal account or organisation for new private repositories; defaults to `WHS-DTECH` |
| `MODULE_BUILDER_GITHUB_TOKEN` | Dedicated token authorised for repository creation and Contents/Workflows write; for a personal owner it must belong to that account; never reuse the archive Writer credential |
| `MODULE_BUILDER_RENDER_OWNER_ID` | Workspace in which development resources are created |
| `MODULE_BUILDER_RENDER_API_KEY` | Dedicated Render API credential; treat as sensitive and restrict account/workspace access |
| `MODULE_BUILDER_RENDER_ENV_GROUP_ID` | Optional explicit ID (`evg-...`) of the module-safe shared group. When omitted, discover exactly one `WIZARD-Global-CONTROL` group in the configured workspace. Must contain only `GLOBAL_CONTROL_URL`, with no secret files; groups are never automatically created/modified |

The literal documentation placeholder `evg-...` is logged and treated as unset
for read-only discovery; other malformed explicit IDs fail rather than being ignored.

The wizard checks the GitHub owner type before creating a repository. Personal
accounts use the authenticated user's repository endpoint, after verifying the
token owner matches; organisations use the organisation endpoint.
GitHub organisation policy (where applicable) and Render's GitHub connection must permit access to
new private repositories. The wizard does not create that connection or Google
OAuth clients. Without credentials, records/navigation work but provider actions
show an explicit setup error. Do not paste credentials into project forms.

### New Development App (guided)

Open **Core Administration > New Development App** (`/module-builder/new`).
Enter a name and purpose; optionally select active named testers using separate
Staff and Students checkbox lists with name/email search. Both lists show every
current Kamar Uploader directory row, using Kamar names, school emails and staff
codes/student IDs. Accounts are matched by trimmed, case-insensitive school email.
People without an account, with an inactive account, missing email or ambiguous
account matches remain visible with a reason and a disabled checkbox. They must
complete school sign-in (or have their account corrected/reactivated) before
selection; this picker does not create accounts. Active accounts outside the
current directory remain under Other accounts. People present in both Kamar lists
appear in both; review deduplicates selected account IDs. Filtering does not clear
selections. A directory failure is reported rather than showing partial lists.
Access defaults
to Global ADMIN only. Selected testers receive this app's existing hub-wide
Teacher role, not a global role or access to other apps. No school-wide/public
access or Launchpad integration is automatically enabled.
Selecting a student as a tester still explicitly approves the app's Teacher tester
role; it does not introduce restricted student-facing app permissions.

Review the generated unique key, private repository, shared WHS Node/Express
starter, Oregon plans and minimum USD 13/month compute estimate (storage,
subscriptions, usage and tax additional/unknown). Provider credentials and the
module-safe shared group are checked read-only before approval; this cannot
guarantee repository creation/workflow permission, private-repository access from
Render or billing eligibility. Approve costs/access and type the app key.
Approval is persisted on the project; review forms expire after 30 minutes.

On its progress page, choose **Start / Resume approved setup**. The browser
requests one durable step at a time: repository, starter commit, separate paid
database, wait for availability, connected paid Web Service, wait for deployment,
then verify the shared group link and database health and grant approved testers.
The recorded service origin registers its Global Control identity automatically.
The resource checklist, provider links and recorded operations refresh after each
step/check, including failures. Waiting displays the observed Render deployment
state, check time and next-check interval; a disabled running button prevents
duplicate submits. A deployment failure stops setup and requires inspection of
the existing Render service logs, not registration of a replacement app.
Keep the page open; closing it pauses further steps, not an already-sent provider
operation. The page pauses after 15 minutes; reload/resume slow deployments.
Provider errors stop the workflow. Uncertain outcomes remain locked until inspected
and reconciled through technical details. No resources are deleted or recreated
automatically, and created resources remain billable even if later steps fail.
Changing reviewed settings stops guided provisioning; use the existing technical
workflow to review each subsequent action separately.

The final automatic check verifies the recorded workspace, Oregon paid resources,
starter commit, live deployment, shared group link and unauthenticated `/health`
response (`status: ok`, `database: connected`). Health requests go only to a
provider-returned default HTTPS `*.onrender.com` origin, without credentials or
redirects. Rechecks do not restore subsequently revoked tester grants. This is
**not** an authentication, application, backup, accessibility or full Advisory
acceptance test, nor approval to release or migrate existing data.
Test administrator/tester sign-in, unassigned-user denial, saving/reloading and
the app's other required behaviours before wider access or integration.

### Optional ChatGPT MCP setup

From a project's guided setup or technical details, open **Optional ChatGPT MCP
setup**. An administrator may request a read-only connection,
choose global administrators only or administrators plus assigned module Lead
Teachers, and confirm the security review. Unchecking the option disables it.
This does not provision infrastructure, grant access to existing systems or
modify the module repository. Only Learning Area Manager currently has a
connector; other projects are recorded as **review required**, not activated.
Each requires separately reviewed tools, data ownership and permissions.

The Learning Area Manager connector is disabled until explicitly enabled here.
It currently offers only `get_learning_area_connection_status`, which reports
that task, resource and calendar readers are not connected. It does not expose
Trello, Teacher Planner, other records or writes; an unavailable source is not
proof that no work exists. Current school account and module authority are
rechecked for every request. The reviewed status-only Learning Area Manager
connector remains available after release; other projects remain development-only
until separately reviewed. Saving its MCP setup changes the grant version and
revokes existing codes and grants, including across disable/re-enable.

After enabling, add a custom MCP app in a school-authorised ChatGPT workspace:

- Plugin name: `WHS Learning Area Manager`. The setup page shows the exact MCP
  Server URL to paste into ChatGPT; it is not a webpage to browse.
- MCP URL: `https://whs-appsystem.onrender.com/integrations/learning-area-manager/mcp`
  (use the actual Core `APP_BASE_URL` origin if different).
- OAuth client ID: `learning-area-manager-chatgpt`; scope: `learning-area:read`.
  This is a public client using authorisation code and PKCE S256, no secret or
  refresh token. Grants last eight hours and are revocable.
- Copy the exact redirect URI from this MCP server's ChatGPT management page
  into the callback box in Module Builder and save it. Only supported HTTPS
  ChatGPT callback paths are accepted; never guess or copy another connector's
  callback. The saved value applies immediately and changing it invalidates
  existing LA Manager consent, codes and grants. Clearing it disables linking.
  Existing `LEARNING_AREA_MANAGER_MCP_REDIRECT_URI` settings remain a fallback
  until the callback box is saved; after that the saved value takes precedence.
- Sign in with an authorised school account, explicitly approve the status-only
  consent, refresh the tools and test in ChatGPT. Deployment alone does not
  verify the ChatGPT connection. Core migrations `070_module_builder_mcp.sql`
  and `071_learning_area_mcp_callback.sql` store the setup, callback and isolated
  hashed OAuth codes/grants; they add no LA Manager business data.

LA Manager tasks and resources are not implemented yet. Adding readers later
requires explicit per-record authorisation, output schemas, a reviewed
first-party bridge, school approval for data sent to ChatGPT, updated consent,
and grant-version rotation so the status-only consent is not reused for new data.

### Confirmed development provisioning (technical workflow)

1. Register a project with a unique key and intended embedded/independent hosting.
2. Record an existing repository **or** review/confirm creation of a private one.
3. For an otherwise unmodified wizard-created repository, review/confirm
   installation of the bundled Node framework, Dockerfile, manifest and CI.
   Existing repositories, including Teacher Planner, are never scaffolded over.
4. Inspect surviving Render resources. Record existing IDs or review/confirm
   creation of a separate development PostgreSQL 17 database.
5. Review/confirm web service creation. Automatic database wiring is restricted to
   databases created by this wizard, in the selected workspace/region, never Core.
   Existing databases can be configured manually in Render.
6. The wizard automatically links the configured module-safe Render Environment Group containing the shared, non-secret
   `GLOBAL_CONTROL_URL` (the HTTPS Global Control origin). Set per-site
   `MODULE_CLIENT_ID` to `project-key:development` (new services get this automatically).
   `APP_BASE_URL` defaults to Render's `RENDER_EXTERNAL_URL`. Register the exact
   app URL in the corresponding Module Builder environment.
   Keep each site's `DATABASE_URL` and `SESSION_SECRET` separate. Never link a
   development module to a group containing Core credentials or provisioning tokens.
   The group workspace and contents are checked before any service is created.
   Service IDs are persisted before linking; a failed/unconfirmed link locks the
   operation for inspection/reconciliation instead of creating a duplicate.
   The same validated `GLOBAL_CONTROL_URL` is also supplied at service creation
   so the first deployment does not race the group link. If the Core origin later
   changes, update this service-level value as well as the group. Existing services
   are not retroactively linked or changed.
7. Verify provider records, then test authentication, ownership, saving, migrations,
   backups and any print/export flows before staging/production approval.

External mutations require CSRF-protected approval, typed project-key
confirmation and cost/access acknowledgement: once for the fixed guided plan,
or per action in the technical workflow. Render may start a first deployment
on service creation; new development services auto-deploy each push to their
recorded GitHub branch (`autoDeployTrigger: commit`), without waiting for CI checks.
This default does not modify existing services or configure staging/production.
For an existing service such as Teacher Planner, enable Auto-Deploy in that
service's Render Settings to use the same behaviour. Free plans may be unavailable
or expire. Check Render pricing: the wizard does not promise costs or create paid
resources without the explicit confirmation.

Operation claims are durable and serialize mutations per project. Resource IDs
are recorded before dashboard updates. An ambiguous provider/network outcome
blocks edits and further provisioning. Inspect GitHub/Render, reconcile the
operation (stale running operations require five minutes), then record discovered
IDs before any retry. Resources are never automatically deleted on failure.
Archiving only removes development navigation; changing stage is metadata, not
production deployment/promotion.

The technical dashboard separates recorded configuration from last-checked
provider observations. It shows resource names/IDs, region, plan, branch, latest
deployment/commit, health path and environment-variable **names/purposes only**.
No database URLs, tokens or secret values are persisted/displayed; provider error
bodies are not logged because they can echo secrets. Environment-name presence
is not value validation; environment groups may require checking in Render.
Checks are explicit, never run during sidebar loading. Registered app origins
support HTTPS Render and other-provider/custom domains, without credentials,
non-default ports, paths, queries or fragments. Identity callbacks must match the
exact registered origin; changing it invalidates grants bound to the old address.
Automatic infrastructure provisioning remains Render-specific. Python templates
are not supported by this wizard.

Global Control identity uses state and PKCE, exact registered callbacks, single-use
60-second codes and eight-hour opaque grants, matching the Core and module session
cookie lifetimes. Grant expiry is fixed from sign-in, not a sliding idle timer;
typing alone does not renew it. Only hashes are stored centrally.
No Google client or session secret is copied to modules. Every application request
checks current account status and the global ADMIN or selected module role;
outages fail closed. Core and module
sessions are independent: use the module sign-out to revoke its grant immediately.
Core sign-out alone does not revoke an already issued module grant; renewed
module sign-in requires Core authentication. Role removal and module archiving
take effect on the next request. This is a module identity bridge, not a general OIDC provider.
Migration 028 updates the database default without extending any existing grant
or reviving expired grants. Sign in to the module again after deployment to
receive the eight-hour duration. Paid Render compute prevents free-service idle
sleep, but does not change these application authentication lifetimes. The module
also requires Core to respond to its identity check within 15 seconds.

Existing untouched wizard repositories can use **Update untouched module
framework**. The branch must still point to the recorded framework
commit; otherwise update through a reviewed code change. This does not migrate or
replace module business data. Existing services with Auto-Deploy off require
manual redeployment; newly created services deploy branch pushes automatically.
Separate standalone Google configuration is
no longer part of the generated framework.

New Node frameworks include a branded HTML homepage instead of a JSON response:
the existing shared header/avatar controls, Global Control search, a centred WHS
logo on white, and a centred footer. Shared header JavaScript and CSS are bundled
from Core during framework generation/update, not independently rebuilt.
Standalone search is forwarded server-to-server using the verified module grant;
results and Profile links go to Core. Sign-out revokes the local grant/session and
then signs out of Core. Embedded pages use Core's existing header injection.
Copyright month/year uses Pacific/Auckland; Last Updated is stamped during
framework installation/update. Future application releases should update
`UPDATED_AT` in their generated `shell.js`. Existing untouched frameworks can use
the guarded framework-update action, followed by deployment (manual if Auto-Deploy is off).

Development app links in the shared navigation and Module Builder open in the
current tab (GitHub/Render management links still open separately). The module
footer's **Contact Web Master** link opens Core's `/contact` form in the same tab.
Signed-in, active school users can send to `tech@westlandhigh.school.nz` through
the existing Global Control Gmail service (`src/email.js`), including its Email
Service log. The sender's verified school email becomes Reply-To; recipients
cannot be changed in the form. CSRF checks and a five-attempt/15-minute limit
protect submissions. Disabled/failed Gmail delivery is reported as not sent.
No Gmail credentials or additional email environment variables belong on modules.

The Module Builder detail page lists the latest basic framework services between
the Development and Staging cards: identity/avatar, current-role checks, Core
search, the Gmail-backed Web Master contact form, and shared branding/footer.
This is a framework reference, not a live readiness check for the recorded module;
older frameworks need updating/deploying and functional verification.

## Module-sensitive role views

Role View controls now describe the current module instead of always linking to
the Core dashboard. Core Administration retains its existing ADMIN/Teacher/Student
dashboard views. Other modules do not display those Core toggles.

Class Training is the first capsule with integrated Teacher View / Student View:

- Current DTECH teachers, Lead Teachers and global ADMIN can switch views.
- Teacher View opens the original Teacher Dashboard; Student View opens the
  original student dashboard using the signed-in person's own enrolments.
- The choice persists only for Class Training in that school session, including
  navigation, searches and subsequent requests. It does not change Global Control
  roles, the stored legacy role, or any other module.
- Student View reduces the effective capsule permissions, hiding teacher tools
  and blocking teacher-only actions. Switching back rechecks current authority;
  a revoked teacher cannot recover access with a saved view or a direct URL.
- Administrators use the contextual sidebar controls. Other authorised teachers
  get the same controls beside the avatar in the shared header.
- Course Management remains in avatar Settings, not the capsule's desktop/mobile
  navigation. Opening it from Student View restores Teacher View after checking
  current teacher access.
- Class Training's duplicate username/account dropdown and mobile Profile,
  Settings and Logout links are removed. Profile, Settings and Sign out use the
  shared Google-avatar menu; old capsule `/profile` and `/settings` URLs redirect
  to the shared profile. Original notifications and course navigation remain.

## DTECH Hub: original site, separate database and private files

The read-only ChatGPT teaching-resource catalogue is documented in
[DTECH catalogue MCP](docs/dtech-catalogue-mcp.md). It uses the published Hub
catalogues and a separate school-authorised OAuth grant, and excludes student
records, completion data and write operations.

### Technology HUB evidence for publications

The separate school-consented MCP endpoint is
`https://whs-appsystem.onrender.com/integrations/technology-hubs/mcp`
(`technology-hubs:read`, client `technology-hubs-chatgpt`). Its
`get_technology_hub_evidence` tool accepts `hub` (`DTECH`, `FOOD`, `SEWING`,
`WORKSHOP`), `year`, optional `term`, `discipline`, exact `class`, `view`
(`activities`, `resources`, `reviews`, `tracker`), `offset` and `limit` (1-100).
The existing catalogue connection remains unchanged: catalogue-only consent
explicitly excludes completion data and must not silently authorise evidence.
HUB evidence therefore needs its own approval in a school-authorised ChatGPT
workspace. Current active school identity, module access and staff permissions
are checked on every read; operational DTECH also checks its own source roles.

Current source capabilities are deliberately conservative:

- **DTECH:** the external operational `dtech-hub2` service, never Core's legacy
  copy. Teacher document reviews use current document/policy/reset/submission
  validation and return aggregate confirmed/unconfirmed checks, not grades or
  inferred whole-project completion. Tracker counts use the same extracted
  Task List model as its teacher UI: acknowledgement and submission are
  independent. These are `tracker-summary` records, not assertions that
  everyone submitted. Student identities, raw evidence, private feedback and document
  links stay in the source service.
- **FOOD:** `food_room.bookings` supplies scheduled practicals and planner
  entries; `food_room.recipe_display` supplies recipe resources. The inspected
  live Browse Practicals and schema do not establish an actual-cooked date or
  completed-practical state. Booking dates remain `plannedDate`, including past
  bookings; these must not pass the completed-practical acceptance check.
- **Sewing:** `activities` filtered to `SEWING-HUB` supplies teaching resources.
  **Workshop:** uploaded activities, assessment tasks, worksheets and lesson
  notes supply teaching resources; recorded `subject_stream` is preserved,
  never guessed as WOOD/FURN or DVC. No practical/project completion source
  was found in either app. Workshop activity/assessment uploads currently
  link to the hub for manual lookup; no record-specific staff view exists.

Each response includes explicit availability, capabilities, filter/date-basis
warnings, stable source IDs, deterministic pagination and staff-view links.
Unsupported class/term filters return unavailable, not an empty successful
term. Undated resources are not assigned to a publication year. DTECH year
queries use retained review/submission dates, not activity dates; undated
tracker work remains explicitly year-unverified. Current rosters never
substitute for historical class membership. These sources cannot provide a
complete historical term/class audit without additional recorded evidence.

`activityDate`, `plannedDate`, `submittedAt` and `reviewedAt` remain separate.
Returned `placement` suggests a month only from an actual activity date, a term
only from a recorded activity term, otherwise **Undated**, with details to
check. The HOLA's Tech Event Summary, Top10, Department Highlights, spreadsheet
updates and article selection remain their existing manual/reviewed workflows.

Deployment setup (no database sharing or merging):

1. Apply migration `072_technology_hubs_mcp.sql`. Set
   `TECHNOLOGY_HUBS_MCP_REDIRECT_URI` to the new connector's exact ChatGPT
   callback; this is not the existing catalogue callback.
2. Set `DTECH_EVIDENCE_APP_URL=https://dtech-hub2.onrender.com` in Core.
   Generate one dedicated 32-byte cryptographic secret encoded as base64url
   (43 characters) and set `TECHNOLOGY_EVIDENCE_BRIDGE_KEY` to that same secret
   in Core and operational DTECH Render environments. Never paste the value
   into chat, browser code or Git.
3. Deploy both services. The private DTECH POST reader signs the exact
   requester/query bytes with timestamped SHA-256/HMAC, accepts only the fixed
   path, enforces 8 KB request and rate/concurrency limits, and uses SELECTs
   only. Missing configuration and source failures remain explicit.
4. Approve the new MCP connection, test real known 2026 records and an
   out-of-scope account, traverse multiple pages, and open the returned staff
   links. Synthetic tests do not establish production delivery or source data.

If DTECH reports an unconfigured bridge, check the active Core Render service
for both settings and operational DTECH-HUB2 for the same bridge key, then deploy
both services. For a FOOD source-read error, filter Core runtime logs by
`technology-hub-evidence`. FOOD booking dates are stored as ISO date text, so
year-range queries compare text parameters, not PostgreSQL `DATE` parameters.
Neither the connector nor this repair changes booking records or their status.

The legacy URL adapter prefixes API paths without rewriting template expressions
or encoded query values (including comma-separated Trello connection lookups).
If Trello progress cannot load, the student table retains its Trello link and
shows the returned reason, including a missing student Trello connection.

DTECH Hub's Teacher View / Student View now uses the module-sensitive Global
Control toggle (sidebar for administrators, shared header for other authorised
teachers). Teacher View opens the original Teacher workspace; Student View opens
the original homepage. The session choice drives the original homepage, activity
details, standards and template-library modes, independently of Class Training.
The duplicate DTECH mode switch and initials/role badge are hidden; identity and
account actions remain in the shared Google avatar. Switching rechecks current
DTECH teacher permission and never grants roles or changes legacy data. As in the
original site, this is a content-view choice, not a reduction of server permissions.

The Google avatar's Settings menu includes **Homepage Event Settings** while in
DTECH Hub for current DTECH administrators (including global ADMIN). It opens the
original settings page with its existing 7/14/30-day browser-stored event window;
the original page access restrictions are unchanged. The duplicate Settings link
in the DTECH top bar is hidden; the homepage event-panel shortcut remains.

**Hub Management** in the same avatar Settings menu opens the original DTECH
Admin Menu for current DTECH administrators. The duplicate Admin Menu controls in
the DTECH top bar and local sidebar are hidden; the original management pages,
back links and administrator checks are retained.

Only the **Commenting and Debugging Training** homepage card is presented as a
burgundy **Capsule**, grouped/filterable under Capsules. Other Activity cards
and stored legacy categories are unchanged. Its link resolves the existing
**Programming Documentations** course (also accepting the singular title) and
uses the original course view with normal enrolment checks. Missing/ambiguous
course matches produce an explicit error, never a different course.

Homepage content requests share a single in-flight load, and repeated sign-in
UI updates do not reload the same account's activity, lesson and standard feeds.
The shared school profile is loaded before those requests. Assessment-card
schema preparation runs once per server instance (with retry after failure),
instead of issuing 20 schema queries on every read. Content is still read fresh
on page visits; role checks and the original legacy database remain unchanged.

The deployable copy in `src/legacy/dtech-hub` comes directly from
`LegacySites/TECH-HUB/DTECH-HUB`. Its HTML pages, styles, student activities,
assessment logic, learning pathways and teaching tools are retained, not rebuilt.
The hosting adapter adds `/dtech-hub` to local URLs at delivery time. The smaller
existing Technology Hub is a separate module and is not replaced.

### Render setup

1. On the main WHS APPSystem service, set **`DTECH_DATABASE_URL`** to the
   **Internal Database URL of the existing DTECH database**. Do not change
   `DATABASE_URL`, create a replacement database, or remove the existing service.
   DTECH reads and writes its existing database; it is not imported into Core.
2. Keep the existing private archive configuration connected:
   `GITHUB_ARCHIVE_REPOSITORY=WHS-DTECH/WHS-TECHArchive`,
   `GITHUB_WRITER_APP_ID`, and
   `GITHUB_WRITER_PRIVATE_KEY_FILE=/etc/secrets/github-writer.pem`.
   The Writer App must remain installed only on the private archive.
3. Optionally pin `DTECH_ARCHIVE_COMMIT` to
   `891697093a18cead43ead9bc5539635e56521c75` (the initial verified teaching-file
   archive). Without a pin, initialization restores the default branch at a
   single resolved commit. All 54 original TeacherFiles were archived privately;
   none are committed to this public application repository.
4. Retain any DTECH-specific optional integration settings from its old service:
   `GITHUB_TOKEN` for existing repository analysis, `TRELLO_API_KEY`,
   `EXTERNAL_EXAM_FORM_WEBHOOK_SECRET`,
   `SEARCH_KIT_REPORT_TEMPLATE_ID`, `STAFF_DIRECTORY_API_URL` and
   `STAFF_DIRECTORY_API_KEY`, where used. The archive App does not replace the
   existing student-repository analysis token. Do not copy the old `DATABASE_URL`,
   `PORT`, `AUTH_MODE` or developer-admin bypass settings into the shared service.
   The Relief Plan feed now reads the integrated Learning Sites calendar directly
   through the existing DTECH school-account check. `RELIEF_PLAN_ACCESS_KEY` is no
   longer used by integrated DTECH; no external calendar login/service is required.
5. Add the shared service's origin to the Google OAuth client's **Authorized
   JavaScript origins** for the existing Drive tools. DTECH uses the shared
   `GOOGLE_CLIENT_ID`; Drive permissions still require explicit consent by the
   same school account. Shared sign-in alone does not grant Drive scopes.
6. Deploy, sign in, and open `/dtech-hub/`. Under Core Administration, assign the
   DTECH Lead Teacher, Teacher and Technician roles as appropriate. Global ADMIN
   retains access. Legacy local role assignments are not imported or used as a
   second authority. **Student Admin is treated as ordinary Student and has no
   elevated access.** Original role-editor links now open the shared controls.
   Hub permission grants are editable through the existing Core role-permission page.

Existing documents restore from
`LegacySites/TECH-HUB/DTECH-HUB/TeacherFiles/` in the **private** archive into a
disposable local cache. The private student-folder CSV is not downloadable as a
website asset. New lesson resource/exemplar uploads are persisted as bytes in
`whs_teaching_files` in **DTECH's database before success**, then cached locally.
On redeploy, archived originals restore first and database uploads restore
afterward. DTECH's existing libraries, assessments and other uploads continue to
use their original database persistence. No persistent Render disk is required.
Restore limits are 200 archived files, 10 MiB each, 120 MiB total; new teaching
uploads retain the legacy limit of 25 MiB each.

The archive is a backup of the original documents, **not a backup of live DTECH
data or subsequent uploads**. Keep database backups/PITR enabled on the existing
Render database. Ordinary GitHub student-project imports still exclude private
data and remain separate. A missing database/archive connection gives an explicit
setup error; DTECH never falls back to a production in-memory database.
The original legacy schema initialization and existing seed/backfill operations
still run against DTECH-DB only on first use after each deployment. Take a Render
database backup before first activation. The rest of WHS APPSystem remains
available if DTECH initialization fails.
Some existing DTECH databases use course-based `lessons` (`course_id`, `title`)
and linked `sections`, rather than the supplied site's lesson-plan structure.
These tables are now read-only to the integrated Hub: no further ID conversions
or changes to their required fields/foreign keys are performed. This also supports
databases whose IDs were converted to text by the earlier compatibility update.
New-style lesson plans, uploads and unit-plan lesson cards use `whs_dtech_lessons`
in the same DTECH database when that older structure is detected. Databases already
using the supplied site's structure continue to use their original `lessons` table.

In **Browse > Relief Lessons Library**, **Existing Course Lessons** lists the original
lessons by course ID, with their content and ordered sections. This is a read-only
compatibility addition to the supplied page, not a replacement site. Stored HTML is
displayed as safe readable text; template paths and video references are retained.
Absolute HTTP/HTTPS references can be opened, but old relative template paths are
shown without inventing a new hosting location. Restoring those files may require
the original storage/location separately. Existing records are not copied to Core.

### Class Training: original DTECH activity

**Commenting and Debugging Training** opens at `/dtech-hub/class-training/`.
The shared sidebar lists **Capsule DASHBOARD** under **CAPSULES**, between HUBS
and STUDENT APPS. **HUB Dashboard** is the sidebar label for `/technology-hub/`;
**APPs Dashboard** opens `/student-apps`. These labels do not change routes or roles.
The HUB Dashboard's **Digital Technologies** card opens the original DTECH Hub
directly at `/dtech-hub/`. The old Technology Hub digital discipline URL redirects
there after its existing access check, rather than showing the placeholder page.
Original DTECH activity detail pages recognise the shared school session, so
Assessment Tasks and Projects open without a separate legacy Google token.
This is a DTECH submodule, **not a Student App**. Its deployable source is copied
from `LegacySites/ClassTraining/ClassTrainingSys` into
`hosted-apps/dtech-class-training`, retaining the original templates, assets,
checkers, courses and database models. Hosting changes replace local Google/password
sign-in and role editing with Core controls; they do not recreate the site.
The supplied section-based progress model is used by the course completion action.
Original course ownership still applies to teacher editing.
The capsule header and home hero use **DTECH Course Capsules**. Desktop and
mobile navigation label the original course catalogue **My Capsules**; dashboard
access remains available through the shared Teacher View / Student View controls
and the original routes, rather than a duplicate navbar Dashboard link.
**My Capsules** is a burgundy pill with white text beside the notification bell,
including on mobile.

Before activation:

1. Back up **DTECH-CLASSWORK-DB2** and keep
   `https://classtrainingsys.onrender.com` running during verification.
2. Set **`CLASS_TRAINING_DATABASE_URL`** on the main WHS APPSystem Render service
   to that existing database's **Internal Database URL**. Leave Core
   `DATABASE_URL` and `DTECH_DATABASE_URL` unchanged. This database is used for
   both existing and new training data; no records are copied into Core.
3. Redeploy the Docker service. No additional public service, Google OAuth
   credentials, training passwords or Student Apps registration are required.
   No training schema creation, seed, import or migration runs on startup.
   Missing configuration leaves this activity unavailable without disabling DTECH.
4. Verify with existing teacher and student school accounts. Matching is
   case-insensitive by email and retains the existing user ID and progress.
   Unmatched school accounts get a new student record. Duplicate email matches
   require administrator review rather than merging records.
5. Manage access in **DTECH Hub > Assign User Roles**. Global ADMIN and DTECH
   Lead Teacher/Teacher/Technician receive teacher tools; other active school users receive
   student access. The current Core role is checked on every request, including
   for old training accounts previously stored as teachers. Local role editors
   redirect to Core and cannot change that authority.
   Local User Roles and Permissions links are removed from desktop/mobile menus
   and the training Admin page; use the shared account controls instead.
   The original Admin Dashboard is labelled **Course Management**. While inside
   Class Training, its teacher tools also appear under the shared Google avatar's
   **Settings > Course Management**, using the same current DTECH teacher access.
6. Optionally set **`CLASS_TRAINING_CONTACT_EMAIL`** to the email of an existing
   training teacher for the original Contact Teacher button. The message uses
   the shared school Gmail configuration and email log, not standalone Gmail OAuth.
   Without a contact address, the original button reports that configuration is needed.

The existing DTECH activity URL is translated when served, not rewritten in the
database. The standalone site and database remain available; do not retire the
standalone service until live content, progress and teacher tools have been checked.
The exact live source revision has not been established: `ClassTrainingSys` was
selected from the supplied copies using the service name and matching homepage.
This integration is not a full repair/audit of unrelated legacy features.
For example, the supplied Share Your Feedback route references a removed
`LessonFeedback` model. It has not been reimplemented or given a new database
table; confirm that feature against the live standalone version before retiring it.

## Local setup

1. Copy `.env.example` to `.env`.
2. Fill in `DATABASE_URL`, `SESSION_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_REDIRECT_URI`.
3. Install dependencies:

```bash
npm install
```

For DTECH, also install its isolated original runtime dependencies (the Docker build does this automatically):

```bash
npm ci --omit=dev --prefix src/legacy/dtech-hub
```

4. Run database migrations:

```bash
npm run db:migrate
```

5. Start the app:

```bash
npm run dev
```

## Render setup

Use the existing Render Web Service with Docker.

The Docker image pins Node **22.23.4**, including the October 2026 Node security
and bundled certificate fixes. Builds also refresh the operating-system
certificate store. Local/native Node uses the matching `.node-version`; the
supported package range is `>=22.23.4 <23`.
After runtime security changes, use **Clear build cache & deploy** for every
Global Control Render service. Confirm the printed Node version in build logs
and run `node --version` in the deployed service shell before treating the
update as complete. Native Node services must not retain an older `NODE_VERSION`
override, which takes precedence over `.node-version`. Keep these pins current
with later Node security releases; a repository update alone does not patch
already-running containers.

New Node modules generated from `module-templates/node/` inherit the same
minimum patched Node version, a matching Docker/CI pin, and a refreshed
operating-system certificate store. Keep the template's engine, Docker, and CI
versions aligned when adopting later security releases, and redeploy each
affected service after updating it.

### Hosted Student Apps

All full HTML pages, including legacy and hosted pages, use the shared
`public/images/favicon.ico`. The `/favicon.ico` fallback serves that same file.
The shared top-right account header also appears on public pages, Hubs and hosted
Student Apps. Signed-out visitors see a blue Google sign-in button that returns
them to the page they started from. Signed-in users see only
their Google avatar (or initial), without an apps grid;
the account menu contains their name, email, Profile and Sign out. These controls
use the existing school OAuth session, not a second Google login. Route permissions
still apply to all app links. Only administrators receive the existing left sidebar.

Flask apps in `hosted-apps/<slug>/` with an `app.json` manifest run inside the
school Docker service through Gunicorn. Register the project with the matching
slug (for Guidance, use the name **Guidance Counsellor App**, producing
`guidance-counsellor-app`). Set `GUIDANCE_COUNSELLOR_APP_DATABASE_URL` on the main
service to retain its legacy database.

Hosted apps use the school sign-in wrapper automatically: students do not paste
the external sign-in route or load an app secret. After administrator registration,
check app access in step 3 and open the app. Guidance automatically connects the
platform Administrator to `ADMIN`, the registering Builder to `AppBuilder`, and
the selected client / Lead Teacher to `ADMIN` (full app settings access).
Migration 022 fills these mappings for existing Guidance registrations too.
Teacher and Technician map to Guidance's Counsellor role. Technician always uses
Teacher's mapping; it cannot be configured independently. Student remains optional
and disabled until an administrator or Lead Teacher enables it. Builders can
view the assigned accounts and mappings but cannot change access or grant
themselves app administration. Clients and assigned Lead Teachers can find the
project on the Student Apps dashboard and manage access.
Guidance uses the validated per-request role from Global Control, without reading
or writing its legacy role table. Its old User Roles and restore-admin endpoints
redirect to the global app-role assignment page; the User Roles navbar link is
removed and Open Admin Items opens that global page. Legacy local registration
and Google login endpoints are disabled when hosted.

Privacy remains separate from settings management: `AppBuilder` sees dummy data,
`ADMIN` (including the client / Lead Teacher) sees masked data, and only
`Counsellor` sees plaintext profiles and session details. Builders cannot write
student records or access spreadsheet upload/sync, and masked administrators
cannot delete students. To grant confidential-data access, an administrator or
Lead Teacher must explicitly map an optional school role to `Counsellor` and assign
that role through Global Control. A school administrator or client also holding
that optional role still gets the higher-priority masked `ADMIN` mapping.
The legacy encryption key is unchanged; secure key management is still required
before using real counselling notes.

Global ADMINs can select Guidance's Counsellor Test View from the sidebar while
remaining signed in as ADMIN. It uses a separate, temporary per-session dataset;
enter dummy data only, because it may disappear on redeployment. Spreadsheet
uploads and sync are disabled in this view. Switching back restores the normal
masked ADMIN view, and stale forms cannot save across the view change. This
preview does not change role assignments or replace testing actual permissions.
On a student's session page, a Counsellor can enter and save the session type,
classification and referral type for each uniquely timed session. Session details
stay with their session times through profile edits and spreadsheet sync; if a
time changes, set its details again. Existing student-level defaults are labelled.
New Session directs Counsellors to select a student and use Add Session on the
student's profile.

Guidance's hosted layout sizes its navigation and app shell to the available
space between the school header and footer. Sidebar actions remain visible;
on narrow screens they move into a compact navigation row. Long student lists
and forms scroll within the main content area rather than moving the sidebar
buttons off screen. The dashboard cards adapt to the available space.
The hosted dashboard omits the legacy welcome, role summary and Logout link;
account details and sign-out are provided by the shared Google avatar menu.
On hosted Student App and setup pages, the avatar menu groups app controls under
Settings. Assign User Roles is available with the app's global `admin.manage`
permission. Guidance's Dataset Manager (formerly Infrastructure) is available
with a supported mapped app role, preserving dummy/masked/confidential views.
The existing `/infrastructure` URL remains valid. Neither control is duplicated
in the Guidance toolbar.
Sync Spreadsheets is on the Dataset Manager page, reached through avatar Settings,
rather than the toolbar. It remains ADMIN-only and returns its result to Students.
The hosted Guidance app omits the legacy top toolbar entirely, retaining its
sidebar navigation and the shared Google avatar menu.
The shared SEND-C app sidebar is also loaded on Dataset Manager, app setup and
the Guidance Assign User Roles page. It preserves existing contextual actions
(such as Add Student), supplies New Session on other pages, and uses a compact
navigation row on mobile. Settings links retain the current app context on the
role-assignment page. Authorization remains enforced by the existing routes.

### Private GitHub source archive

Administrators can open **Student Apps > GitHub Import / Archive**
(`/student-apps/github-import`). Students and Lead Teachers cannot import.
Register each project in Student Apps first. Enter its source repository and,
optionally, a branch/tag/commit. A preview resolves that reference to an immutable
commit, lists eligible and excluded files, and expires after one hour. The same
administrator must review the pinned source, acknowledge the exclusions and
separate data handover, and explicitly confirm before any source is written.

The importer uses two GitHub Apps, not a personal access token or school Google
credentials:

* **Reader:** repository Contents **read-only**, Metadata read-only, installable
  on any account. Each student/repository owner must install it on only their
  selected project repositories. Being a collaborator alone does not install it.
* **Writer:** Contents **read and write**, Metadata read-only, installable only
  on the school account and installed on **WHS-TECHArchive only**.
* Leave other optional permissions unset. No OAuth user authorization, client
  secrets, callbacks, device flow or webhooks are required for these manual
  imports. App JWTs generate short-lived installation tokens narrowed to the
  specific repository and Contents permission for each operation.

On the **main WHS APPSystem Render service** (not the legacy app services):

1. Under **Environment > Secret Files**, create `github-reader.pem` containing
   the complete downloaded Reader PEM, including its BEGIN/END lines. Create
   `github-writer.pem` using the separate Writer PEM. Never commit these files,
   paste them into chat, or put them into a student project's folder.
2. Add `GITHUB_READER_APP_ID` and `GITHUB_WRITER_APP_ID` using the **App ID**
   on each GitHub App's settings page (not Client ID or installation ID).
3. Add `GITHUB_READER_PRIVATE_KEY_FILE=/etc/secrets/github-reader.pem` and
   `GITHUB_WRITER_PRIVATE_KEY_FILE=/etc/secrets/github-writer.pem`.
4. Add `GITHUB_ARCHIVE_REPOSITORY=WHS-DTECH/WHS-TECHArchive`.
5. Save and redeploy. The existing migration runner applies
   `024_student_app_imports.sql`. The import page reports missing settings;
   configuration presence alone does not mean GitHub access has been verified.
6. Share the Reader App's public installation page with each student (GitHub App
   settings > Public page > Install). They select their project repository.
   Test one reviewed preview/import before handing over all eight projects.

No private source is stored in this public application repository or served
from its public/static folders. Source bytes are held in memory during an
operation. The database keeps preview metadata, the originating administrator,
source commit, exclusion reasons, status and the resulting private archive URL.
GitHub's API is the fixed network destination; repository input cannot select
arbitrary hosts. The destination is checked for private visibility before use.
Administrator confirmation uses a session CSRF token and an atomic one-time
preview claim. The Writer never writes to student repositories.

Snapshots are stored in the private archive as:

```
LegacySites/StudentApps/<registered-project-slug>/snapshots/<source-commit>-<review-digest>/
```

Each snapshot contains eligible files and `_whs-import.json` recording provenance,
date and omissions. Executable source modes are retained. Existing archive
content is preserved, duplicate snapshots are rejected, and branch updates
never force-push. A concurrent GitHub update requires a fresh preview.
The importer stops on incomplete listings or more than **300 repository files**,
**1 MiB per eligible file**, or **15 MiB total eligible source scanned**; larger
projects require a separate handover rather than a partial success.

Common credentials, private keys, database files/dumps, spreadsheets, runtime
uploads/backups, dependency/build folders, symlinks, submodules and LFS pointers
are excluded and listed. Embedded-token/credential checks are precautionary,
**not a guarantee**: an administrator must inspect the linked pinned source
before confirming. Binary assets can contain personal information too.
Keep author attribution/licence files and obtain permission for archival.

This is a **reviewed source snapshot**, not a full Git mirror or deployment.
Databases, externally stored uploads, Git LFS contents, submodules and deployment
secrets need their own secure backups. It neither changes live app addresses nor
runs imported code. To keep a local copy, open the private archive in GitHub and
use **Code > Download ZIP**, then copy the desired project snapshot to that
computer's `LegacySites\StudentApps` folder. Do not commit private student source
to WHS_APPSystem: its existing `LegacySites/` exclusion remains in place.

Recent history shows success, failure, previews and in-progress operations.
If Render restarts mid-import or a response/database write fails after the
GitHub commit, check the archive's Git history for the displayed import UUID
before retrying; the commit may already exist. Stale in-progress rows are not
reported as successful. No live repository import is performed by automated
tests; use the first real project as a supervised connectivity/handover test.

### Handover student project

Administrators can open **Student Apps > Handover student project**
(`/student-apps/handovers`) to keep a student's GitHub repository unchanged as
**Student Work** until the new school year while the school maintains its own copy.
The repository must already be owned by `MODULE_BUILDER_GITHUB_OWNER` (default
`WHS-DTECH`); ask the student to transfer it first if it is on their own account.
The student must first be recorded under **Administration > Student Builders**
(`/admin/student-builders`, administrators only): full name, **school email**
(kept on this page only; it links the student to their DTECH Hub record), status,
projects, permission and notes. No student ID or personal email is stored. The
**credit name** is made from the school username without the underscore
(`j_pinkerneil@…` becomes `JPinkerneil`). **Shared GitHub links** pair a project
name with its repository, one per line as `Project name | https://github.com/owner/repository`.
Links are also looked up (read-only) from the student's
SeniorDTECH/MiddleDTECH task lists in the DTECH Hub database (`DTECH_DATABASE_URL`,
`GITHUB_REPO_URL|` evidence in `project_interests`); a single link is filled in
automatically, and selecting Hub apps adds their project/link pair without
duplicates. Paired project names are included in the builder's project list and
shown inline with their links. Existing unpaired links remain supported.
**Other projects** are chosen by
ticking apps in a table of every shared GitHub link in the DTECH Hub task lists
(student, app name, link, year level); student names come from the KAMAR student
list (`INTEGRATION_KAMAR_DATABASE_URL`, matched on school email). Ticking an app
fills in an empty name, school email and GitHub link. Additional projects or
sites not in the DTECH Hub can be entered one per line, allowing one builder
record to credit multiple apps. On the add form, the **Student Builder** selector
loads an existing record for editing, so another project or site can be added
without creating a duplicate. If the DTECH Hub cannot be read, the page shows
the reason.
The handover form picks the student from that list; only the credit name and
the GitHub owner are written to GitHub (Student Work label and `HANDOVER.md`),
never the school email. The owner is inferred only when all recorded links
belong to the same account. A builder's details cannot be removed
while one of their handovers is in progress (migrations `044_student_builders.sql`,
`045_student_builder_credit.sql`, `046_student_builder_school_identity.sql`).
Starting a handover pins the current default-branch commit and sets the review
date to 1 February of the following year. Each step is recorded in the handover
history:

1. **Label**: sets the GitHub description to `Student Work: name, year` and can
   make the repository private. Render deploys continue to work.
2. **School copy**: either creates a new private repository containing the pinned
   files (no Git history) and a `HANDOVER.md` crediting the student, or records an
   existing school location such as a folder in WHS_APPSystem. Likely secrets and
   generated folders use the same exclusions and limits as the archive importer.
   Existing repositories are never overwritten.
3. **Backup**: saves a reviewed snapshot of the pinned commit through the private
   archive above (the Reader App must be installed on the repository), or records
   why it is skipped.
4. **Freeze**: archives the Student Work read-only. It is refused while an
   unsuspended Render service deploys from the repository; without a Render API
   key the administrator must confirm this manually.
5. **New school year**: transfer the repository to the student's GitHub account
   (they must accept GitHub's email within one day), confirm it was deleted in
   GitHub, or keep it frozen. Deletion is never performed by the app.

### Student App Transition

The repeatable process is **Student Apps > identify and credit the builder >
Student App Transition > In Development > production review > Modules**.
The Student Apps administration page (`/admin/student-builders`) combines
builder records and the transition checklist, while existing direct links
continue to work. Use Hosted App Review for an already-hosted app, or
Production Integration Builder for an eligible Module Builder project.
The **APPs Dashboard** includes a **Student Builders** button for global
administrators, linking directly to `/admin/student-builders`.
Global administrators can also open the transition checklist directly at
`/student-apps/transitions` or within the Student Apps handover page.
The existing **Student Apps > Handover student project** button opens a combined
page with the full identification checklist, transition history and repository
handover steps. Checklist submissions return to that page. The handover repository
dropdown loads all visible repositories from the configured school GitHub account
(WHS-DTECH by default), including private repositories. Archived repositories are
disabled. Listing errors are shown explicitly and do not block the separate
identification checklist. Repository inspection and school ownership checks still
run on submission.
It lists registered Student Apps and Module Builder projects marked as student
apps, whether or not they have a separate repository.

Identification must match exactly one Student Builder by app name, app key,
explicit project/link label or the project's recorded GitHub repository.
The builder needs a name, school email, credit name and recorded permission;
ambiguous or incomplete records are disabled with an explanation. Released,
archived or operation-locked projects cannot transition.
Tick one or several eligible apps and confirm. The server rechecks identification
and current state, then moves the entire selected batch atomically, recording
app names, builder credits, administrator and time in `student_app_transitions`.
Stale or ineligible selections move nothing.

This sets `student_apps.moved_to_development_at` and/or clears
`module_builder_projects.listed_as_student_app`. Both registrations are updated
when they share an app key. Transitioned apps disappear from the Student Apps
dashboard and appear in the ADMIN **In Development** menu without requiring a
new Module Builder project; registered app launch routes and access-backed
registrations remain intact, including International's integrated `/international/`
route. The Student Builder credit remains in transition history.
No app code, sign-in, roles, service, destination or separate database is changed.
The old handover move and repo-less legacy forms lead to this checklist instead.
Existing handover records retain their historical **Put back in Student Apps**
control.

Transition is not repository handover, integration readiness, production approval
or permission to suspend an original service. Repository ownership and archiving
remain separate handover work. Use Production Integration Builder only after the
app's development and web-service integration checks are complete.

Set `STUDENT_HANDOVER_GITHUB_TOKEN` to a GitHub token for the owner with
**Administration** and **Contents: Read and write**; if it is not set the
`MODULE_BUILDER_GITHUB_TOKEN` is used. `MODULE_BUILDER_RENDER_API_KEY` enables the
automatic live-deploy check. Tests use mocked providers only.

Run the isolated Python regressions with
`python tests\guidance_global_roles_test.py -v` (Flask and the app requirements
must be installed). They use a temporary dummy database, never the live database.
Existing active hosted registrations can use automatic sign-in without repeating
the external sign-in verification. Other hosted apps can declare known core
mappings using `defaultRoleMap` and supported internal roles using `roles` in
their manifest; unknown external app role names still need a Lead Teacher or
administrator to configure them.

Every hosted student app receives a fixed, centred 1 cm school attribution footer.
The app scrolls in its own reserved area above the footer; fixed app controls stay
inside that area, while the school navigation toggle sits in the footer strip.
The copyright year is the project's first registration year. `Last Updated`
shows the month and year (New Zealand time) when changed app files are first
served. A persisted content hash means refreshes, restarts and unrelated system
deployments do not advance the date. The first hosted visit after migration 023
establishes the content baseline and initial update date. Runtime databases, logs,
Python caches and virtual environments are excluded from the hash.
Apps on external web services cannot receive this host-injected footer.
Separately hosted Flask apps still show the sign-in code and placement instructions.

Docker Desktop on Windows supplies the Linux environment needed by Gunicorn.
Build locally with `docker build -t whs-appsystem:local .`. Local environment
files, legacy folders and database files are excluded from the image.

Recommended environment values:

- `APP_BASE_URL`: the public Render service URL, for example `https://whs-appsystem.onrender.com`
- `GOOGLE_REDIRECT_URI`: `${APP_BASE_URL}/auth/google/callback`
- `DATABASE_URL`: Render Postgres internal connection string
- `INTEGRATION_SEWING_HUB_DATABASE_URL`, `INTEGRATION_WORKSHOP_DATABASE_URL`, `INTEGRATION_FOOD_ROOM_DATABASE_URL`, and `INTEGRATION_LEARNING_SITES_DATABASE_URL`: read-only legacy source connections held in the `LegacyDatabases` environment group.
- `SESSION_SECRET`: long random value. The app also accepts `SECRET_KEY` if that is already set in the Render Environment Group.
- `ADMIN_EMAILS`: `vanessapringle@westlandhigh.school.nz,tech@westlandhigh.school.nz`
- `GOOGLE_HOSTED_DOMAIN`: Google Workspace domain for Core sign-in; defaults to `westlandhigh.school.nz` and is enforced server-side.

In Google Cloud Console, add the same callback URL as an authorised redirect URI.

## Admin model

The configured `vanessapringle@westlandhigh.school.nz` and `tech@westlandhigh.school.nz` accounts are automatically granted `ADMIN`, `Teacher`, and `Student` roles on login, allowing either administrator to toggle between those views. Other users are assigned roles through the admin pages. The public homepage is available without login.

Future systems should be added as modules first, then migrated into routes/controllers under this single application over time. Legacy database URLs are used for controlled imports; the primary `DATABASE_URL` remains the application source of truth.

## Learning Sites module

The public entry point is `/learning-sites` (the original legacy homepage and course pages). The original legacy HOD Update Dashboard is served unchanged at `/ADMIN/` and the Relief Plan at `/ReleverPlan/`, with the legacy `/api/admin/*`, `/api/course-content/*` and `/api/relief-plan/*` routes ported to Express (`src/legacy/learning-sites/`). The legacy admin key and cookies are replaced by the Google session: `/ADMIN/` and `/api/admin/*` require `ADMIN`; the Relief Plan requires `Teacher` or `ADMIN`.

Data lives in the unified `DATABASE_URL` database. If `INTEGRATION_LEARNING_SITES_DATABASE_URL` is set, the legacy HOD data (course status, course content, statement PDFs, activity) is copied once into the unified database on first use; from then on all new data is written to the unified database, so the legacy database can be retired.

## Technology Hub module

The Technology Hub homepage is public at `/technology-hub`. Its four discipline pages require a Google-authenticated `Student` or `Teacher` user with an ADMIN-assigned area grant. ADMIN users can manage grants at `/admin/technology-hub`.

## Sewing Hub module

The Sewing Hub is the legacy Sewing Room site (`public/sewing-hub`, legacy API in `src/legacy/sewing-hub`) under `/sewing-hub`, using the Google login. Browsing is open as in the legacy site; ADMINs (and Teachers granted "teacher" access at `/sewing-hub/admin`) can upload, edit and delete activities, URL ideas and images. Existing activities and suggestions are copied once from `INTEGRATION_SEWING_HUB_DATABASE_URL` (guarded by `sewing_legacy_import`); all new data is stored in `DATABASE_URL`. Image uploads use the legacy `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`, `CLOUDINARY_UPLOAD_FOLDER` or `OBJECT_STORAGE_ENDPOINT`, `OBJECT_STORAGE_BUCKET`, `OBJECT_STORAGE_ACCESS_KEY_ID`, `OBJECT_STORAGE_SECRET_ACCESS_KEY`, `OBJECT_STORAGE_PUBLIC_BASE_URL` variables, which must be set on this web service.

## Global Control user-role assignment

**Administration > Assign User Roles** (`/admin/users`) uses the DTECH-HUB-style
section links, searchable Staff and Student lists, Add Role form, additional-role
table and How It Works guidance. A module selector switches both the available
roles and assigned-user list. Global Control remains a separate system-wide
option. Sewing Hub, Technology Hub, Workshop, Food Room Hub and DTECH Hub use
their existing `hub_roles` and `user_hub_roles` records and permissions.
The selector includes all module registry entries, registered student apps,
Module Builder projects and existing role-enabled hubs, including inactive or
archived entries with explicit labels. Registry modules matching a project slug
are listed once. Lead Teacher is the administrator role within a hub.
Hub and registered-app choices with independent roles reuse their existing records.
Choices without independent roles show links to the existing teacher module
assignment/role-permission pages or project environment settings instead of
non-functional role forms. Teacher module allocations control dashboard
visibility, not route authorization. The module identity bridge accepts explicit
teaching-project roles as described below; system administration modules are excluded.

Directory searches require at least two characters and match current KAMAR names,
school emails, staff codes or student IDs. Results are limited to 20; refine the
search when more matches exist. Selecting a result fills the user type and email.
Adding a role requires a matching current directory entry with a school email.
It can prepare an account before its first Google sign-in; the existing Google
login attaches to that email and refreshes KAMAR-derived primary access.

Each addition preserves all other assignments. Remove buttons delete only the
selected role in the selected scope; global KAMAR Staff/Student and system-managed
roles are protected and labelled separately. Hub changes affect only hub-wide
assignments, preserving area-specific grants, other hubs and global roles.
Existing hub-role pages see the same assignments. Global ADMIN continues to
override hub permissions: assigning a lower hub role does not restrict it.
Global Lead Teacher has the same effective access as Teacher (including the
Teacher dashboard and existing per-user teacher module assignments), not ADMIN.
The Google session derives Teacher access from a current Lead Teacher assignment
on each request without creating a separate stored Teacher role assignment.
Removing Lead Teacher therefore removes that inherited access unless Teacher
is independently assigned. Hub Lead Teacher roles remain separate.
Migration `031_standard_teaching_module_roles.sql` adds Lead Teacher, Teacher and
Technician to all teaching modules/apps/projects, and seeds these roles for future
registrations. Existing extra roles and user assignments are retained. Lead Teacher
administers only its module, never Core or other modules, and does not override
owner-private records. Technician's permissions mirror Teacher's automatically,
including later edits; edit Teacher under Role Permissions to change both.
Core Administration, KAMAR Uploader and Module Builder are excluded and remain
Global-ADMIN-only. Technology area grants remain independently managed in their
existing pages. The main Assign User Roles page and directory API are
global-ADMIN-only, and role mutations require the session's form token. Existing
user-role records are not migrated or replaced.

### Module welcome emails

On Assign User Roles, choose a teaching module and click **Send Module Invite**
beside an assigned user for one module, or **Send Combined Module Invite** to
choose several of their module-wide assignments for one email. Unavailable
modules are shown with the reason they cannot be included; area-specific roles
and dashboard links are not module-wide assignments. Role assignment itself never sends email. The preview
includes the module name in the subject, a module description, current roles,
a link to the WHS Launchpad, school Google sign-in instructions and feedback to
tech@westlandhigh.school.nz. Teacher Planner uses the approved planner wording.
The recipient signs in and selects their assigned module on the Launchpad. If
the module is not shown, the invitation directs them to Technology Support;
invitations do not themselves grant access. The underlying module destination
is still checked for changes before sending. Registered projects use their
active Launchpad destination; they do not need a separate production app URL
when the app is integrated into Global Control.
Both test and confirmed invitations include the school logo and a branded header.
The logo is embedded inline in the email, without requiring a website login or
an external image download; plain-text wording is unchanged. The preview shows
the same branding. Drafts prepared before a wording or branding change must be
prepared and tested again before sending.

1. **Send Test Email to Tech** sends only to tech@westlandhigh.school.nz; the
   intended user and CC address are shown in that test but do not receive it.
2. After Gmail reports a successful test, review it in the Tech mailbox, tick the
   confirmation and choose **Confirm and Send Module Invite**. This sends the
   invitation to that user and CCs the administrator's signed-in Google address.
   No form-supplied recipient/CC is trusted.

Only Global ADMIN can use this workflow. Each preview belongs to the preparing
administrator and expires after 24 hours. Current roles, active account/module,
recipients and content are rechecked before either send. Changed details require
a new preview and test. Each selected module in a combined invite is rechecked
independently, and the selection is fixed in the tested preview. Migration `032_module_invitations.sql` records durable
delivery states; atomic one-use claims prevent double-click/replayed sends.
Failures or interrupted/uncertain deliveries do not retry automatically: check
the existing Email Service log before preparing another invitation.
All delivery uses the existing Gmail API and email log. Other system emails
are unchanged. External apps must have active registration and a mapped role;
independent projects must have a valid deployed environment URL.

The read-only **All Additional Roles Summary** on the same page is independent
of the module selector. It groups each user's explicitly stored global additional
roles, hub/module roles (including registered student apps and area-specific
grants), and teacher module allocations in separate columns. The allocations are
labelled **Teacher dashboard links**: they control dashboard links, not access.
Global primary
Staff/Student roles are excluded; inherited Teacher access and ADMIN's hub
override are not presented as explicit assignments. System-managed roles and
inactive accounts are labelled. Change roles through the existing scoped forms;
the summary does not modify permissions or assignments.

For **Teacher Planner**, select the module and assign **Lead Teacher**, **Teacher**
or **Technician** using the normal
directory form. This hub-wide assignment enables its registered environments'
sign-in independently of the global Teacher role or teacher dashboard allocations.
Global ADMIN retains access; module assignments receive a Teacher identity with
separate verified `module_roles`, never a fabricated global ADMIN role.
Authorization is checked at handoff, code exchange and every identity request,
so removing the assignment revokes existing access. Private planner entries remain
owner-only. Planner Lead Teachers and global administrators can edit shared school
settings; Teacher and Technician cannot. Deploy both Core and Teacher Planner.
New generated modules accept these verified identities; existing independent
services must deploy the updated identity adapter before accepting non-ADMIN users.

Global ADMINs can prepare app-user emails at **Administration > Maintenance
Notifications**. The stacked **Maintenance Req** and **Maintenance Completed** tabs
have independent app selectors, recipient previews and email logs. All active
users assigned a role in a selected app, plus active Global ADMINs, are included
once each using private BCC. The app role assignment is authoritative; a current
KAMAR staff record is not required for an assigned user to receive the notice.

Every notification email is gated on a successful test email to the administrator who
prepared it. A maintenance request must be tested before it can be scheduled, and
the scheduler only sends warnings linked to a successful test. A completion
notification has its own test-and-send workflow; it names the selected app(s) in
the subject and body, then uses generic wording that directs recipients to access
them from the WHS Launchpad.
Completion links use `/launchpad` and explain school Google sign-in and the
**Report a fault** option if an app is missing or will not open. Updated completion
wording requires a fresh successful test email before staff delivery.
Core uses `APP_BASE_URL`, falling back to Render's `RENDER_EXTERNAL_URL`, for
the public website address. On the current deployment this is
`https://whs-appsystem.onrender.com`; completion links open
`https://whs-appsystem.onrender.com/launchpad`. Completion email generation rejects
localhost/loopback and non-HTTPS destinations rather than sending unusable links.
Changing the public destination requires a fresh successful completion test email.
Previously delivered emails cannot be changed; send a corrected notice to replace
any localhost link.
Both tabs show their test and staff-delivery history, including failures, from Email Service.
Warnings are sent 14 days before the scheduled start (or at the next scheduler run
when scheduled less than 14 days ahead).

## Kamar Uploader module

Sign-in, profile and sign-out use Global Control's shared Google avatar/header
and `/profile` page. The uploader has no local sign-in card or navbar
sign-out controls. A read-only **Signed-in User** summary sits beside the
dashboard heading. **User Role Management** is in the shared avatar's
**Settings** menu for ADMIN users visiting Kamar, not in a local Admin dropdown.
Its navigation reads the current school session on every
page, including direct upload-page visits, rather than trusting a cached local
account. Upload pages, ADMIN access and legacy data APIs are unchanged.

The original Kamar Uploader pages (Home, Staff Upload, Student Upload, Student Timetable, Staff Timetable) are served at `/admin/kamar-uploader/` to ADMIN users, with the legacy API (`/api/staff_upload`, `/api/student_details_upload`, `/api/student_upload`, `/api/upload_timetable`, `/api/timetable/all`, `/api/feed/*`, `/api/projects/links`) ported from the legacy server. Roles come from the app's Google login; the legacy cookie login, permission tables and role pages are replaced by `/admin/users`. Feed APIs need a Teacher, Staff or ADMIN user.

Kamar uses its existing legacy PostgreSQL database exclusively. Set
`INTEGRATION_KAMAR_DATABASE_URL` on WHS_APPSystem to the same database used by the
working legacy service. It must differ from Core `DATABASE_URL`; no fallback to
Core or Learning Sites is used. TLS is enabled by default; `KAMAR_DATABASE_SSL=false`
is for local PostgreSQL only. No Kamar tables or records are created, imported,
deleted or reset by initialization; the existing schema is checked read-only.
The previous imported Core tables remain untouched but are no longer the source
for Kamar uploads or shared directories.

All four term upload options and original staff/student/timetable upload pages
are retained. Complete uploads save their ordered CSV headers/rows as an
immutable year/term dataset in the same transaction as the current-data update.
A Staff Timetable upload containing one unique teacher is a partial update: it
updates only that teacher, leaves other staff statuses unchanged, and does not
replace the complete term snapshot. Upload the full staff CSV to replace the
current staff list and save its snapshot. Repeated timetable headers are kept
as distinct columns (for example, `Mon P1` and `Mon P1_2`).
The existing legacy tables (`staff_upload`,
`student_details_upload`, `student_upload`, `timetable_upload`, `app_project_links`)
remain compatibility views for live modules, using the original transactions,
identifiers and Current/Not Current behaviour. For the four staff/student/
timetable tables, database triggers preserve every row before and after updates
and preserve deleted rows, including their recorded status. They also capture
manual timetable edits and email synchronisation. Historical snapshots and row
versions reject UPDATE, DELETE and TRUNCATE; current staff/student/timetable
tables cannot be truncated. Historical imports never update these live tables
or change staff/student status, accounts, roles, attendance marks or reports.
Role sync, Global Control user/role directories, Student Apps client selection,
maintenance recipient eligibility and the Teacher Planner staff/class-list
bridges read that same live Kamar database. Global accounts, assignments,
notification logs and the separately curated shared department directory stay
in Core. Staff and Student roles are derived from live current Kamar emails;
directory failure prevents role synchronization rather than removing roles.

Before deployment, verify the Kamar connection is configured on WHS_APPSystem
and back up the legacy database. Do not upload production CSVs as a test: uploads
intentionally update records and mark absent people/teachers Not Current.
First sign in as ADMIN, check `/api/feed/health`, the current-count summary and
existing Term 4 rows against the working legacy service. Then verify directory
search, Google sign-in and Teacher Planner staff/class lists. Use an isolated
database copy for destructive upload testing. The original service can remain
available for rollback; avoid simultaneous uploads from both services.
The history migration below must run before further uploads or manual timetable
edits; until then writes fail explicitly while existing read-only feeds remain
available. No user notification is sent.
Private CSVs, `.env`, `node_modules` and the original project's `.git` are not
copied into WHS_APPSystem.

### Preserving and rebuilding dataset history

Back up the **separate Kamar database**, configure
`INTEGRATION_KAMAR_DATABASE_URL`, then run `npm run db:migrate:kamar`.
Do not run Core migrations against this database. This explicit, repeatable
migration baselines every existing staff/student/timetable row and installs
preservation triggers atomically. It briefly locks these four tables; schedule
it outside uploads. It does not infer a historical term roster from today's rows.
Normal requests never create or migrate database tables. Do not continue using
an older uploader that bypasses snapshots after switching to this version.

Dry-run the private source archives (no database connection required):

```powershell
node src\legacy\kamar-uploader\history-command.js import --root 'LegacySites\KamarUploader\csv\KamarData\2026' --year 2026
node src\legacy\kamar-uploader\history-command.js import --root 'BuilderFiles (Dont push to GIT)\Term 4 Kamar' --year 2026 --term 4
```

Review the file inventory, warnings and exclusions, then repeat each command with
`--apply` to save those snapshots to the configured Kamar database. Alternatively,
`npm run kamar:archive -- --root <folder> --year 2026` runs the same importer
where the shell forwards npm arguments unchanged. The importer validates the
entire selected root before opening its transaction. A failure rolls back that
root's complete import; rerunning is safe and skips already stored snapshots.
It preserves raw CSV text, duplicate period headers, row order, source filename,
export date/time and mid-term exports separately. Files under `Term 1` through
`Term 4` inherit their folder's term; `--term` supplies the term for a root without
those folders. Known five-column headerless staff exports are flagged and keep
their first record. Exports without school email remain separate, not merged.
Specialised class-list CSVs and PDFs are listed as exclusions, not silently parsed
as a different dataset; attendance PDFs still use the separate attendance process.
Neither private source folder should ever be staged or committed.

ADMIN users can open **Kamar Uploader > Dataset History** at
`/admin/kamar-uploader/history.html`, filter year/term and download each saved
dataset as JSON (including original CSV text for archive imports). The
`/api/kamar-datasets` and `/api/kamar-datasets/:id` endpoints are ADMIN-only,
uncached and read-only. There is deliberately no restore-over-current button.
No archive import occurs automatically on deployment. Reporting uses the latest
preserved student timetable for its selected term. Attendance still uses its
current class reader; term-specific Attendance rosters are a separate follow-up.

History tests: `node --test tests\kamar-history.test.js tests\kamar-live-database.test.js tests\kamar-uploader-legacy.test.js`.
Set `KAMAR_HISTORY_TEST_DATABASE_URL` only to an isolated local test database to
also run the PostgreSQL baseline/immutability/rollback checks. They create and
remove a uniquely named test schema, never use a live Kamar connection.

### Assessment reconciliation: reviewed screenshots

Global administrators can open **KAMAR Uploader → Assessment Reconciliation**
to record what was visible in a KAMAR assessment screenshot. Run
`npm run db:migrate:kamar` against the existing KAMAR database before using it;
the migration adds an append-only assessment snapshot table and does not change
current Student List, timetable or KAMAR records.

Student names can be saved unmatched without a screenshot, year, date, class or
standard; these details and confirmed Student List matches can be added later
by opening the latest version. The year and observation date default to the
current New Zealand year and date; either can be changed or cleared. Saved
records retain their original date, and records without a year appear when
loading any year's history.
If available, select one PNG, JPEG or WebP screenshot at a time (maximum 8 MB).
Optional name recognition runs in the browser using locally served OCR files;
it may miss or misread names, especially in small screenshots. Grades,
tickboxes and other fields must be entered or checked manually. A person must
confirm every row and each chosen student ID; names are not automatically
linked. Check each row's confirmation and the final confirmation before saving;
the result or any error appears next to the save button. Duplicate or uncertain
names can be left unmatched. The overall result selector offers N, A, M and E
and retains other previously recorded results. Blank or unreadable
flags are **unknown**, not No; derived grades are recorded separately from
official results. Individual unit-standard elements are not collected.

Only the reviewed fields, image hash, filename, observation date and author
are saved in the separate KAMAR database; the screenshot stays in the browser.
Previous versions remain available when completing or correcting a snapshot.
These are reviewed records, not a live KAMAR connection, and never update KAMAR. Screenshots
shared in a chat are not automatically uploaded: reselect them in the app.
Comparison with Assessment Manager marking decisions and teacher-scoped access
are not yet implemented.

Tests: `node --test tests\kamar-assessment.test.js tests\kamar-history.test.js tests\kamar-uploader-legacy.test.js`.

## Relief Library integration

The embedded Relief Library is available at `/relief-plan/`. It imports the
standalone release `fbc170d`, including its read-only 2027 calendar snapshot
and 2026 recurring events, calendar controls and six Relief Lessons links.
The signed-in Core user must have the current `whs-relief-library` module assignment
or an authorised module role; global ADMIN access is also supported. Access
is rechecked on every request.

The standalone Relief database stores isolated sign-in sessions, not calendar
events or lesson records. The embedded module uses Core's existing sign-in and
session store instead; it does not connect to, migrate, copy or delete the
standalone database. Existing standalone sessions remain in that database and
are not transferred. The calendar remains the same versioned snapshot, not a
live database or editable calendar.

Core migration 065 registers the verified development project or changes its
known standalone destination to `/relief-plan/`, without changing existing
role grants, assignments, active state or customised destinations. If there is
no matching development project, an administrator must register the module.
Keep the standalone web service and database for rollback; the module
destination can be changed back to
`https://whs-relief-library-development.onrender.com/` in App Module
Management. The old Learning Sites Relief Plan is independent and is not
removed by this integration.

Tests: `node --test tests\relief-library-integration.test.js src\legacy\relief-library\app.test.js`.

## Assessment Manager integration

The embedded Assessment Manager is at `/whs-assessment-manager/`. It uses the
existing Assessment Manager PostgreSQL database for reads and writes; no records
are copied into Core. Set `ASSESSMENT_MANAGER_DATABASE_URL` to that database and,
for local PostgreSQL only, optionally set `ASSESSMENT_MANAGER_DATABASE_SSL=false`.
The original Core owner UUIDs and assessment revisions remain unchanged. The
database must be separate from Core, KAMAR and Teacher Planner. Missing settings,
incomplete migrations or a database outage make only this module unavailable;
there is no fallback. Schema changes are not run on application startup. The
embedded application includes the standalone release at `37bcdd1` and requires
Assessment Manager migrations 001 through 016.

Before cutover, back up the existing database and verify the configured target.
If migrations are needed, run `npm run db:migrate:assessment` against that
database using the same migration history as the standalone service. Copy the
existing `GOOGLE_DRIVE_CLIENT_ID`, `GOOGLE_DRIVE_API_KEY` and
`GOOGLE_DRIVE_APP_ID` to the Core service as
`ASSESSMENT_MANAGER_GOOGLE_DRIVE_CLIENT_ID`,
`ASSESSMENT_MANAGER_GOOGLE_DRIVE_API_KEY` and
`ASSESSMENT_MANAGER_GOOGLE_DRIVE_APP_ID` respectively, and authorise
the Core HTTPS origin for the OAuth client and any API-key restrictions.
Keep the old origin and standalone service available for rollback.

Verify sign-in, the existing owner records, document generation, Drive Picker
and save/revision conflicts at the embedded address before changing navigation.
Core migration 062 changes the known standalone destination to
`/whs-assessment-manager/` without changing the module's other settings or
assignments; a customised destination is left unchanged. To roll back, change
the module destination in App Module Management to
`https://whs-assessment-manager-development.onrender.com/`. Do not shut down
the standalone service until the cutover is verified.
Both versions use the same live database, so changes in either are shared.
KAMAR staff, teaching subjects, class sizes, Senior Audit and Students Audit
use the existing authorised Core/KAMAR services; audit access is checked
against current authority on each request.

The separate read-only ChatGPT connector and its callback configuration are
described in [Assessment Manager MCP](docs/assessment-manager-mcp.md).

Assessment Manager is listed under **Modules**, not **In Development**. Core
migration 056 registers its existing development destination if necessary,
without changing an existing module destination, active state or assignments.
If there is no registered module or saved development URL, an administrator
must register a destination in App Module Management. Follow the verification
steps above before updating any customised destination.

Embedded checks: `node --test tests\assessment-manager-integration.test.js`.
The imported app suite is `npm test --prefix src\legacy\assessment-manager`;
its optional PostgreSQL checks require isolated disposable test databases.

## Learning Area Manager integration

The embedded app is at `/whs-learning-area-manager/`. It uses Global Control
authentication and checks current module access on each request. Staff and
timetables come from the existing scoped Core/KAMAR providers; verified
department leadership is still required for team access. The embedded source
is from standalone commit `c054a18`. PGC check-ins, observations, feedback,
and task records are still placeholders and are not connected. The profile's
PGC form and Lesson observation tabs can import existing Google Docs or DOCX
files into a read-only text-and-table form and export the imported Word copy.
Images, comments and some formatting are not displayed in the form; Google
Docs conversion can also omit comments, revision history or formatting from
the Word copy, so review the original. App editing is not connected yet. Re-importing
the same file explicitly refreshes that saved copy; other historical documents
remain separate. Original Drive files and their sharing settings are never
changed. Each viewer must connect the same school Google account and retain
current download access to the source file; profile access alone is insufficient.
After connecting Google Drive, the profile's At a glance section shows whether
each type has uploaded documents accessible to that viewer. This does not mark
check-ins, observations or feedback as complete; inaccessible documents are
not counted. The single connection is shared when switching between document
tabs on that profile; a page reload or expired Google access requires reconnecting.
The linked `Google_Drive` environment group supplies Google sign-in and Picker
settings. If the Picker API key is invalid, paste a Google Docs or Drive file
link instead; Google still checks the signed-in viewer's access.
The app creates `la_pgc_documents` in the existing separate LA Manager database
when the document feature is first used; no other database is modified.
The home and staff-development banners link to Disciplines & Strands, Budget & Resources, Tech Publications, Health & Safety and four department
task areas; the My Dept Work examples are not assigned tasks. The home page defaults
to Department Overview, with Learning Area Team and Disciplines/Strands columns. Disciplines & Strands
offers a subject selector and lists Learning Site, Practical HUB, Workbook,
Textbook, Newsletter, School magazine, Budgets and Health & Safety, but its
resources are not connected or filtered yet. Global Control's
navigation search uses the same Core Administration scope as Assessment
Manager, not staff-development or PGC document content.
Health & Safety opens `/health-safety` with the shared department menu. GoNoGo
remains the school-wide incident and hazard register; the page links to its
incident form and admin login and does not copy reports. The strand guidance and
unconnected school resource areas appear as WOOD/DVC, FOOD, TEXT and DTECH/COMP
tabs beside team tracking on wide screens and stack above it on smaller screens.
Each tab has the same unconnected resource categories; they are starting points,
not approved procedures.
The department tracking section stores procedure reviews, equipment checks and
staff training actions in `la_health_safety_actions` in the separate LA Manager
database. Verified Technology staff, Technology department leaders and global
admins can view and update these actions. Open, due-today and overdue totals use
the New Zealand date; completed actions remain visible. Editing uses version
checks; there are no email reminders. Do not enter incident or student details.
Tech Publications opens `/technology-publications`, titled Technology
Publications, with the shared department menu banner above separate Newsletters
and School Magazine preparation sections and a return link to Learning Area
Manager. The banner includes Department Overview and all department shortcuts.
Newsletters retains its source-link placeholder. School Magazine provides
Publication Audit and Source Links tabs plus a separate
`/publication-submissions?year=2027` staff portal. School sign-in and existing
module teacher/admin access apply. Audit management additionally requires
current verified Technology HOLA leadership (administrator status alone is not
sufficient). Staff see only contributions assigned to their uniquely verified
current staff identity, and may save an additional story for later.

Discipline contributions (DTECH/COMP, TEXT, FOOD/HOSP and Hard Materials) use
the selected year's **KAMAR Teacher Timetable** evidence to suggest contributors.
The existing timetable parser and subject-family mapping include verified
teaching from any term, including cover and mixed senior subject lines.
Preserved datasets, dated timetable versions and year-matched uploaded rows
are read from KAMAR; one year's current timetable is never substituted for
another year. Names and stable staff IDs use the same directory records as
Staff Profiles, including former staff. Ambiguous identities are not guessed.

One shared article remains on each existing year/discipline audit row.
Contributors can edit the same draft and add photos; the HOLA nominates one
lead to coordinate and submit it for review. Subject-article leads are never
chosen automatically, even when there is only one eligible teacher. The lead
picker uses only verified current Learning Area Team members ticked and saved
in that publication year's Overall Article Builder, intersected with the
discipline's verified KAMAR teaching assignments or separately recorded,
year-specific **HOLA-confirmed subject teaching**. In a subject's assignment
panel the HOLA can confirm an additional teacher from saved Current Staff,
save that confirmation, then nominate the lead. Confirmations also add that
subject to the Current Staff teaching label and retain the teacher as a
consulting contributor; they never change KAMAR or saved article wording.
Editable public roles and ordinary contributor overrides are not teaching proof.
The server rechecks current selections and teaching evidence when nominating a new lead. Saved HOLA
nominations are retained with a confirmation warning if no longer eligible.
The audit shows the nominated lead with a bold **DTECH-LEAD**, **FOOD-LEAD**,
**WOOD-LEAD**, **HOLA LEAD** or **TEXT-LEAD** label, and other contributors in
normal text for consultation. Names and assignments are saved data, never
hard-coded display labels.
Existing 2026 articles stay read-only in the portal, and assigning contributors
does not change their article IDs, review, photos or **Sent to editor** status.

Opening/reloading either audit or portal refreshes timetable suggestions
without requiring a Google Drive connection. The HOLA can choose **Preserve
HOLA contributor override**, select contributors and nominate their lead.
Later uploads refresh suggestions without replacing that override or a saved
lead choice. Missing full-year coverage, unreadable evidence or unavailable
history shows **Needs HOLA confirmation** and retains saved assignments while
adding newly verified suggestions in automatic mode. A year without evidence
does not borrow the previous year's contributors. Assignment updates use
version checks and respect existing contribution leases; they never rewrite
article prose or Drive files. Publication assignments remain in LA Manager;
KAMAR is read-only for this feature.

The **Overall Technology** article is always assigned to the currently verified
Technology HOLA for both publication years, independently of timetable coverage
or who opens the audit. It follows the reviewed department leadership register
and uniquely matched current Staff Profile, including a verified acting HOLA.
Its lead cannot be changed manually. If leadership cannot be verified, the
saved assignment is retained with **Needs HOLA confirmation**, never guessed
from the signed-in user. Leadership changes do not replace the article, its
prose, review, photos or **Sent to editor** status; Overall article access remains
HOLA-only.

**My DEPT Work** is a HOLA-only tab in Tech Publications. Its first feature,
the **Overall Technology Article Builder**, keeps one editable draft per year
on the existing Overall Technology audit contribution. Select publication
details for the department highlight, ordered team list (directory selections
or manual entries), term-grouped arrivals, departures/leave, and optional
confirmed next-year plans. Publication-specific wording can be added to each
staffing selection without changing its profile history. Build article produces a preview; applying that
preview is explicit, and Save draft persists the edited prose and selections.
Each Overall builder save creates a new Word file named
`[Article title] - Draft [saved record version].docx` from the visible prose.
Earlier files, including files edited directly in Drive, are never overwritten.
The same annual audit record and builder reopen the latest saved file and
selections. **Sent to editor** tracks the year's article in Pounamu, not
whether the latest working draft has been filed. Saving a newer draft preserves
the recorded annual handoff and its image checks. Other staff-portal
contributions still update their existing file with Drive conflict protection.
The builder has no separate HOLA-review submission button. A successful Save
draft shows the saved record version and publication year beneath the save
actions. Saving and failure messages appear there too; edits or year changes
clear the previous confirmation. Saving does not mark an editor handoff.
The builder displays the saved school Publication Google connection after reload
or OAuth return; reconnecting is not needed for each visit. Its Working folder
link opens **Tech Administration > School Magazine Articles > [Year]**, and new
Overall drafts are saved directly in that year folder. The first 2026 builder
save discards the inherited editor-folder shortcut as a write destination while
retaining the historical article reference. Earlier builder files retain their
IDs and locations; Pounamu remains read-only and requires a separate handoff.
The read-only preview expands to show the full article without an internal scrollbar.
**Department Highlight** also offers **Top 10 Events - choose up to 2** above
the manual highlight. **Source Links** configures a Tech Event Summary spreadsheet
ID separately for each publication year. The 2026 default is
[`Tech Event Summary 2026`, `Top10`](https://docs.google.com/spreadsheets/d/1UBkFj1plGpyo6pzVdWzOoEf027rQ0CJunbK0gAo8Cig/edit#gid=397967496);
2027 has no default and reports **No Tech Event Summary configured for 2027**
until configured. Missing or unreadable sources leave manual entry available.
The existing school Publication Google connection exports the workbook read-only
through Drive and reads only `Top10`; no new OAuth scope or Sheets API setup is
needed, and the workbook is never updated. Exports are limited to 8 MB and
`Top10` to 1,000 rows. Rows need unique stable `ID` / `Event ID` and
`Candidate highlight` / `Event title` / `Title` columns. The verified 2026
tab has a preamble and IDs `H01` to `H10`. `What happened` prefills supporting
details; `Department response`, activity/event date and term columns are used
only when supplied, with unknown values left blank.

New drafts select no events. Each selected event has independent editable
headline, details and response fields and its own **Include for publication**
checkbox, initially unticked. The count and server validation enforce at most
two selections. Save draft stores selections and wording on the existing annual
Overall contribution, keyed by spreadsheet ID plus stable event ID, never row
number. Reordering or refreshing source rows preserves edits and article prose.
Previously saved selections remain editable if their source disappears or is
reconfigured, with an explicit warning. Build article includes only ticked
highlights and uses edited wording; replacing prose still requires applying the
preview and saving. Source configuration is HOLA-only, version checked and
independent of HOLA email settings.
Refreshing profile suggestions never replaces saved prose. Rebuilds use the
latest confirmed profile facts and refuse retracted selections. Profile
private context is never supplied to the prose builder.

The same Publication Audit / Source Links / My DEPT Work tabs sit below the
builder banner and retain the selected publication year. Within the Overall
Technology builder, stacked **Department Highlight**, **Technology Team** and
**Looking Ahead** tabs switch sections without discarding edits. The team tab
includes arrivals, leave/departures and Reduced Time Allocation; the article prose and Save/Build controls
remain shared below the tabs. Arrow keys, Home and End navigate the tabs, and
validation opens the section containing an invalid field. Team dropdown labels
show confirmed Technology arrivals, cover, leave and departure terms for that year. Unconfirmed later
first timetable appearances are labelled **Needs HOLA confirmation**, never
treated as confirmed new-staff publication entries.

**Current Staff**, directly below the Technology team heading, lists verified
current Technology Learning Area Team members with their selected-year teaching
subjects. It is separate from the staffing-status picker: historical timetable
contributors are available for staffing review but do not become current members
solely because they taught that year. Unknown subjects and unverified directory
memberships are labelled explicitly. Tick a person to include their team article
entry; unticking and reselecting retain edited names, subjects and order without
creating a duplicate. Save draft persists these choices in the existing annual
team metadata. Refreshing the directory does not erase saved team entries or prose.

Selecting a current team member suggests their teaching areas from the selected
year's verified KAMAR subject families (including separate DVC versus
Wood/Furniture evidence). The fields stay editable, and **Use timetable teaching
area** explicitly reapplies the latest suggestion without overwriting other
edits. Blank/unavailable year evidence is not filled from another year.
In the separate **Staffing changes** box, choose a Staff Profile and **Open staffing
change**, then use **Save staffing change**. The HOLA explicitly chooses
New to Technology, Temporary cover, Temporary leave, Left Technology, Left WHS or Reduced Time Allocation,
and confirms the effective term and teaching area.
Arrival/cover, temporary leave, Technology departure and WHS departure records remain separate, so recording
leave or a departure never replaces an arrival from the same year. The action
preserves private context and public wording and immediately lists arrivals/cover
under New staff, and leave/departures under Leaving staff and staff going on leave.
Leave is described as leave; leaving Technology does not record leaving WHS.
Changing the status clears the term unless a single matching history record exists.
Repeated identical saves do not create duplicates. Multiple records of the same
kind must be edited in Staff Profiles, not guessed. Confirmed leave/departures
resolve applicable saved-timetable gap flags, not school employment review flags.
Reduced Time Allocation additionally requires the confirmed acting role:
Principal, Deputy Principal, Assistant Principal or APL. Teaching area remains
separate. These entries are grouped by term below leave/departures, and only
ticked entries appear in their own article section before Looking Ahead.
The generated sentence includes the acting role once. Publication wording that
only repeats that acting-role label is not appended; fuller acknowledgements
are retained. This does not change stored profile wording or saved article prose.
Staff Profiles can record an optional end year/term and correct the role or period.
Reduced allocation never records leave/departure, changes school access roles,
or automatically resolves missing-class review flags. It is not inferred from
timetable hours. Profile context remains private, and existing history and
edited article prose are preserved.
This action does not rewrite or save article prose;
tick the resulting suggestion for publication and use Save draft for the team
list and article. Profile version checks reject stale concurrent confirmations.

Staff Profiles link to `/staff-development/staffing-history`. Staff may read
their own history; the currently verified Technology HOLA may correct current
Technology profiles and previously evidenced Technology members. This history
separates joining/leaving WHS from joining/leaving Technology, and records
temporary leave, cover periods, acting-role reductions, public wording and confirmed continuation or
return plans. The plan's year is its future effective year. Historical access
here does not extend access to former staff members' PGC documents.

Staffing history lives beside its directory identities in the **KAMAR
database**, in `kamar_staff_profiles` and `kamar_staff_history_state`, created
on first use. Publication selections, article text and Drive IDs remain in
the **separate LA Manager database**; Core curated departments are unchanged.
No databases are merged or used as fallbacks. Upload reconciliation runs in
the existing KAMAR staff/timetable transaction and advisory lock, using the
persisted staff ID produced by the importer's existing email/code matching,
and the upload's effective year/term, not today's date. A reconciliation
failure rolls back the directory upload too.

The initial staff/timetable observations establish unknown-start baselines.
Later genuinely new staff identities get their first observed school term;
positive, uniquely matched Technology timetable evidence records the first
Technology term for new staff or an evidenced change from a non-Technology
assignment. Staff and timetable uploads may arrive in either order. Repeats
do not duplicate or advance starts, and HOLA corrections survive later uploads.
Missing staff or lost Technology classes create review flags only: they never
create departure/leave facts. Unreadable/ambiguous timetables are flagged,
not treated as proof of a departure. Profile saves use version checks and
the same upload lock; the HOLA can acknowledge a flag without recording a
departure.

In Staff Profiles, the HOLA can **Compare saved Teacher Timetables** for 2026
or 2027. This reuses the publication contributor reader's preserved datasets,
retained timetable versions, subject mapping and unique staff identities.
It saves year-specific observed teaching terms and review flags in the KAMAR
profiles without replaying old uploads or changing latest-upload presence.
Term 1 staff remain an unknown-start baseline. Later first appearances require
confirmation of a Technology start, temporary cover or earlier history; they
cannot establish a WHS joining date. Missing teaching terms are review flags,
not departures, and incomplete coverage is reported explicitly. Confirm or
correct dates in the existing profile history form, then refresh builder
suggestions. Repeating an unchanged comparison leaves versions and acknowledged
flags alone; confirmed dates, publication selections and prose are preserved.

The audit seeds five expected contributions in both 2026 and 2027, including
unstarted rows. The initial 2026 inventory records all five articles already
present in Pounamu, with review still Pending, DTECH photos outstanding and six
Hard Materials JPGs visible but initially unverified. Refresh rechecks actual
folder membership rather than treating those initial observations as permanent.
The 2026 school deadline is Thursday 3 December, 4 pm New Zealand time,
independent of each contribution's internal due date. The 2027 deadline starts
Not set and is configurable by the HOLA.

Staff drafts and submitted articles are saved **only** below Technology's
School Magazine Articles working archive
`1fqQj8I4KK97eVbby6TgEHag6rMu43frl`. The original 2026 working year is
`1p3r34FyglWqbfAXMZlY27Emoe7kBzmVH`. The 2027 year is reused or created as
needed. New Overall drafts use the year folder directly; other disciplines'
contribution subfolders are reused or created as needed. Folder shortcuts cannot
be upload destinations or escape the working archive; original sharing is never
changed. Existing 2026 originals are read-only in the portal.
The 2026 Overall builder instead creates a **new** working article, preserving
the historical original link and the year's Pounamu handoff identity.
The annual article can remain **Sent to editor** while newer working drafts
are still being prepared.

Staff save title/text as a Word draft, then add separate JPG/PNG/TIF photos,
captions, names where needed and publication-clearance status to that same
record/folder. Text may be saved before photos; captions and clearance can be
updated later. Submit for review runs the working-folder image check and puts
the record in **Awaiting HOLA review**, not in Pounamu. Changes requested keeps
the same record available for revisions. Approved articles are read-only until
the HOLA requests changes. For staff-portal contributions, if an article has
changed directly in Drive since
the last portal save, the portal refuses to overwrite that version; review the
original and submit it without saving over it.

The HOLA reviews article, photos, captions and clearance, then manually files
the approved article and separate images in the school's Pounamu submission
folder. Pounamu is a **read-only audit source, never a staff storage or upload
destination**. Its 2026 Technology folder is
`1sROVM6A9B62wor8xv6amEPYV-mJcD6bh`; configure the 2027 folder when available.
Refresh detects exact article IDs or shortcuts to them in that folder or its
discipline subfolders, including earlier saved builder files, recorded annual
editor files and historical 2026 originals retained by the builder.
Previously confirmed annual editor IDs
remain tracked across newer draft saves, but a refresh marks No if none of those
article files are still present. Similar names alone never establish a handoff.
**Sent to editor** is independent of the latest working draft, **Ready for editor**
and photo completeness. A confirmed **Yes** links to the actual annual file
found in Pounamu. The Publication Audit omits the HOLA review column;
staff-portal review status and the detail-panel review/assignment controls remain.

Each user explicitly connects their own school Google account. Publication
consent requests `openid email https://www.googleapis.com/auth/drive`, needed
to write into the existing shared working archive without altering permissions.
All server-side uploads still enforce working-root ancestry. Publication
credentials, CSRF and OAuth state are isolated from MONTY; encrypted credentials
use a separate owner-bound context and `la_publication_google_connections`.
The existing registered `/api/budget/monty/callback` callback is reused with
publication-prefixed state routing; budget consent remains read-only. Reuse
`GOOGLE_DRIVE_CLIENT_ID`, `GOOGLE_DRIVE_CLIENT_SECRET` and
`GOOGLE_DRIVE_TOKEN_KEY`; no Calendar credentials are changed. Current Google
Drive permissions must allow each staff member to add/edit their contribution.

**Check documents / refresh audit** directly lists configured folder IDs with pagination, resolves
article shortcuts and scans Google Docs exports or Word files for embedded
images. The audit shows embedded-image counts and separate-file counts for each
current working draft and annual Pounamu copy. Images may remain in the article,
but must also be supplied as matching separate image files. Article cells
are highlighted red only when checked embedded images have missing corresponding
files, not simply because the article contains images; other cells remain unchanged. It does not
remove images, extract files or change original documents. Separate JPG, PNG
and single-page TIFF (`.tif`/`.tiff`) files are checked beside the article/shortcut,
independently in the working and Pounamu folders. Exact bytes or identical normalized pixels
can match automatically. Similar images require HOLA confirmation; matching
counts alone never pass. An absent or unconfirmed corresponding image remains
an unresolved finding until actually matched, confirmed or exempted as
decorative. Confirmations are tied to current image fingerprints, so replacing
files invalidates old decisions. Unsupported/unreadable content remains
**Unable to check**, never a success. Limits are 8 MB per uploaded/exported file,
40 megapixels per decoded image, and 100 separate images per check.

HOLA email settings offer preview and test delivery. Hourly document checks and
consolidated change-only emails start **disabled**; save the
verified HOLA address and a test recipient, successfully send a test, then
explicitly enable alerts. Changes to recipients, deadline or submission folder
require another successful test. A failed/skipped delivery never counts as a
test or marks findings notified. The running embedded web service revalidates
current school/module/HOLA access for scheduled work and uses the HOLA's own
saved Google connection. Unchanged issues are suppressed using stored
fingerprints. Emails report only documents containing embedded images whose
verified folder has **zero separate JPG/PNG/TIF files**, including current
working drafts before submission and annual Pounamu copies. An initial finding
is emailed once; subsequent checks send only new or changed findings, not
hourly reminder emails. If separate files appear and later disappear, the
returning absence is a new finding. Existing-but-unconfirmed image matches
and unreadable files remain visible in the audit rather than generating
empty-folder emails. Email bodies are
redacted from the shared framework email log.

Contribution text, Drive IDs, captions, review decisions, year settings and
notification fingerprints live only in LA Manager's existing separate
database (`la_publication_contributions`, `la_publication_years` and the
publication credential table). Version checks and database leases prevent
overlapping record writes, duplicate working-folder creation and concurrent
notification deliveries. No application databases are merged.
Budget & Resources opens `/budget-resources` within the module, with a return
link to the homepage. Stacked page tabs open DTECH, TEXT, FOOD and WOOD
workspaces, with DTECH selected by default. A fifth Source Files tab retains the
budget table and MONTY reports together. Tabs use `?tab=dtech|text|food|wood|sources`
links, so selections survive refresh and can be bookmarked without JavaScript.
With JavaScript, all five tabs switch within the same page, including Source
Files, so one Google Drive connection is shared across the full tab set.
The source table lists TEXT, WOOD/DVC, DTECH and FOOD in separate rows
with Budgets 2026 and Budgets 2027 columns. The eight cells index 13 original
Google Sheets files, with the finance-issued budget first and supporting
plans/forms below it. Links open the original files directly; no files are
copied, imported or re-shared, and Google enforces their existing permissions.
Below the table, MONTY Finance Reports indexes the six explicitly MONTY-named
PDFs found in the parent budget folder's year folders, grouped by containing
year (currently 2026) and newest received date first. The index keeps one link
per received date, choosing the most recently modified Drive file when names
are duplicated. Older reports without MONTY in their names are excluded.
This is a curated link index, not an automatic Drive sync; new reports require
an index update. The original PDFs and their sharing permissions are unchanged.
The discipline pages separately read live MONTY summaries using the existing
school Google Drive connection (`GOOGLE_DRIVE_CLIENT_ID`, read-only scope).
Connect the same school account used for LA Manager. On connection, discipline
switch and Refresh, the server discovers the fixed parent folder's year folders
and selects the newest MONTY received date in the newest year containing reports,
using modification time to break duplicate-date ties. Only PDFs named
`MONTY Budget Holder Report - received YYYY-MM-DD.pdf` are accepted.
Verified MONTY headings map DTECH to `310 Digital Technology`, FOOD to `330 Food`,
WOOD (including DVC) to `335 Graphics`, and TEXT to `400 Textiles`.
Each tab shows only account summary rows, reported totals, the PDF period label,
received date and original source link; transactions are never returned.
After a successful read, all four discipline tab labels show their reported
Totals `% Ann Bgt` from that same latest PDF (for example, `DTECH 90%`), without
recalculating or combining account-row percentages. Connection, discipline switch
and Refresh update all labels together. Blank/missing percentages are omitted,
and labels are cleared while reloading or on failure.
Column positions and monetary totals are verified against the original PDF.
Unsupported layouts, missing summaries or removed access show an error rather
than substituting older figures. All MONTY endpoints require the existing module
teacher/admin access, and each read verifies the Google identity and current
file access/version. No finance records or PDFs are saved. Once persistent
Google access is configured, offline OAuth credentials are encrypted with
AES-256-GCM, bound to the Core owner UUID and stored only in
`la_monty_google_connections` in the existing separate LA Manager database.
The table is created on first use; no other module database is changed.
The browser receives connection status and a CSRF token, never Google access
or refresh tokens. Page reloads and later school sessions restore the saved
connection, and expiring access tokens renew server-side. OAuth uses session-bound
state, PKCE, a ten-minute single-use callback and verified matching school email.
Changing the school account or revoking Google permission requires reconnecting;
connection changes during a read reject that result. The connected button offers
an optional Reconnect Google Account action.
Google account controls, Refresh and connection status sit above the tab set,
right-aligned on desktop and left-aligned on mobile. They remain visible on
Source Files, where Refresh reads the last selected discipline (DTECH initially)
and updates all four tab percentages without leaving the source index.
Department Overview also shows TEXT, FOOD, DTECH and WOOD rows under
Disciplines/Strands for the same verified Technology HoLAs authorised for
Staff Overview. Selecting a row opens an app-only Strand Overview beside the
rows on widescreens, or below the overview on smaller screens. Its Tasks section
contains a read-only `Budget - x%` link to that discipline's budget tab, using
the same latest MONTY Totals percentage, followed by a compact **School Magazine**
card. It names the saved subject lead, separates the annual Pounamu handoff from
article image content, shows embedded-image and separate-file counts for the
working and Pounamu copies, and gives the next action and an **Open Publication
Audit** link. Embedded images are informational, not a requirement to remove them.
Red rows flag missing delivery; amber rows flag unverified checks or image correspondence
needing confirmation; green rows show verified checks or delivery, not review
approval. Unknown counts stay **Not verified**, never zero. Only DTECH also shows
the Overall HOLA article submission status. The summary automatically uses the
current New Zealand calendar year as the contribution year, independently of
Budget; it has no separate year selector. Its link opens that year's Audit.
Article and HOLA **Submitted** mean the respective annual article is recorded
in Pounamu, not that its newest working draft or review is complete. Images use
the Pounamu check: zero verified files means **Not Submitted**; present files
with unresolved matching show **Submitted (needs confirmation)**. Unchecked or
unavailable evidence stays **Not verified**; an explicit no-photo requirement
shows **Not required**. Pictures embedded inside an article do not count as
separately submitted image files. The HOLA-only `/api/strand-overview/publications`
reads saved audit metadata without refreshing assignments, accessing Drive,
sending email or changing records. Open Publication Audit to refresh file checks.
Budget is financial information, not a
completion checkbox; no checklist records or Trello content are created or
changed. Staff and strand pop-outs are mutually exclusive.
The department-scoped `/api/strand-overview/budgets` rechecks access before
reading finance and returns only the percentages, report period and source,
not account rows. Verified percentages, report identity and period are stored per
school user in `la_monty_budget_totals` in the separate Learning Area Manager
database, never Core. No PDFs, transactions, account amounts or Google tokens
are stored in that table. It is created automatically on first use.
Opening a strand checks the latest accessible report using its saved server-side
Google connection. While visible, it checks silently every five minutes and
when returning to the page. These are lightweight identity/folder/file metadata
checks: the PDF is downloaded and totals are saved only if the selected report
ID, version or relevant metadata changes, or no verified totals have been saved
yet. Unchanged totals survive app restarts without another PDF download or
database update. Overlapping totals checks for the same Google account share
one sync, and concurrent syncs cannot overwrite a newer saved source.
Background checks leave the displayed percentage in place; only a changed
percentage changes its label. Current Google identity and file access are still
verified before saved totals are returned. Failures never substitute an older
report. The full Budget & Resources summary remains an explicit verified PDF
read and also seeds these stored percentages when a new source is opened.
Hidden/closed panels do not poll. Google connection buttons, success messages,
report dates and source-PDF links are never shown in the strand checklist.
The existing Budget & Resources page retains Google connection controls and
report details; authorise Google there once after persistent setup. If access
is missing or a read fails, a concise error directs the user to that budget link
instead of displaying a stale percentage or silently pretending to be connected.
Unavailable/blank values never become zero or cached older percentages.
Persistent MONTY Google setup on the Core Render service:

1. Keep the existing `GOOGLE_DRIVE_CLIENT_ID`. Set `GOOGLE_DRIVE_CLIENT_SECRET`
   to the secret for that exact Web application client, not the Core login or
   Calendar client. Keep these values server-side.
2. Set `GOOGLE_DRIVE_TOKEN_KEY` to a new base64-encoded random 32-byte key
   (generate privately with `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`).
   Preserve this key across redeployments; changing it makes saved connections
   unreadable. Do not change `GOOGLE_CALENDAR_TOKEN_KEY`.
3. In Google Cloud's authorised redirect URIs for that Drive client, add
   `https://whs-appsystem.onrender.com/whs-learning-area-manager/api/budget/monty/callback`
   (use the actual HTTPS `APP_BASE_URL` origin if different). Keep existing
   origins and callbacks. An authorised JavaScript origin alone is insufficient.
4. Connect Google Drive once more from Budget & Resources and allow read-only
   Drive and offline access. Google Workspace policies must allow these scopes.
   Google can still revoke grants; external OAuth apps in Testing may have
   time-limited refresh tokens.

Until both new secret variables are present, the existing temporary browser
connection stays available with an explicit setup notice; it still needs
reconnecting after reload or expiry. Partial/invalid persistent configuration
fails explicitly instead of downgrading. This setup affects MONTY only; PGC
document connections retain their existing behaviour.
This live summary reader does not automatically
change the curated Source Files link index.
The Department Overview's Staff Overview panel is available only to users with
verified Technology HoLA access, including administrators whose leadership is
independently verified; administrator access alone is insufficient. It reads active cards in Trello order from
list `6b1140cbf127a27aa438d58e` on the private School Email ToDo board
(`6b020b3780a1adbed48fd7a8`, short link `QsFC8J3m`). The server verifies the
board, read-only grant, and exact list identity on each request. Board identity
uses its fixed ID and short link, not its editable display name. Trello
credentials remain server-side. Clicking a staff code opens its live checklist
in the middle panel between Learning Area Team and Disciplines/Strands on
widescreens, like Strand Overview, or stacked below on smaller screens.
Verified Technology HoLAs can tick and untick existing items directly in Trello,
using the existing `TEACHER_PLANNER_TRELLO_WRITE_TOKEN` (the read-only token is
unchanged). Each change checks the current department authority, session CSRF
token, card/list membership, checklist membership, writer grant and prior item
state, then rereads Trello to confirm the saved state. No cards are moved and no
Planner or PGC completion records are updated. The panel retains an original
Trello link and a refresh control; failed or conflicting saves require a
refresh before editing again. Other
departments cannot retrieve the list. An empty list and an unavailable Trello
read are shown as distinct states, with retry for failures.

Set `LEARNING_AREA_MANAGER_DATABASE_URL` on WHS_APPSystem to the existing
separate LA Manager database, not Core, KAMAR, Planner or another app's database.
For local PostgreSQL only, optionally set `LEARNING_AREA_MANAGER_DATABASE_SSL=false`.
The app checks that `001_initial.sql` is recorded in its existing
`module_migrations` history; it does not run migrations or copy data on startup.
The current standalone application uses the same database for its session
and migration history; the embedded app does not create LA Manager records.
If the database or baseline is unavailable, the embedded app fails closed.
Back up the existing database and verify restoration, the configured target,
access, profiles, timetables and rollback before using the Production Integration
Builder to switch navigation. Keep the standalone service available for rollback.
No database is merged, and no new service or database is created.

The existing status-only ChatGPT connector retains its existing access policy
after release. It still exposes no task, resource, calendar or PGC content and
never gains write access through this integration.

## Teacher Planner integration

### Reporting

In **JuniorDTECH → End of Year**, the **Homeroom audit** tabs show every
Year 7–8 student in the selected term's preserved timetable, including 7S and
8S when present. Other homerooms use **Timetable Class** from the preserved
KAMAR Student List for that term (e.g. JPI appears as PI), not Whānau. Students
without a verified homeroom appear under **Unassigned**.
The green homeroom tabs are read-only and show saved drafts and completion
counts; the blue teaching tabs remain editable. Opening a homeroom does not
create draft grades for students outside your teaching classes.

In **MiddleDTECH → End of Year**, **S1 MPROG** provides the same read-only
grade audit, using the latest preserved Semester 1 roster (Term 2, or Term 1
if no MPROG class is present in Term 2). It remains available alongside the
selected term's teaching classes. Its School Values are Whānaungatanga and
Manaakitanga, even when Term 3 or 4 is selected. Awards are editable in the S1
audit and its students are included in award PDF matching and grade checks.
The progress box reports timetable-loading failures; retry before syncing awards.

**Google Drive sync — KAMAR reports** reads PDFs from a linked Reports folder
and its `SLOs` and `Values` subfolders using the staff member's existing read-only
Drive connection. SLO matching supports JuniorDTECH and MiddleDTECH Markbook
Summary exports, including those headed with a specific year level instead of
the school division. School Values matching supports both programmes and their
year-level headings. Junior uses JDTECH02 for Coding and JDTECH01 for Design;
Middle uses MDTECH01/MPROG01 for Coding and MDTECH02/MPROG02 for Design.
MPROG exports can contain below-target 3P, 3A and 4B grades: these are retained
exactly, not raised to a target grade. Mohio minimums are unchanged. Choose the
programme, report cycle and source teaching term, then list and preview a PDF
before applying it. A shared folder can contain both programmes; the batch
skips reports from the other programme. The preview shows exact,
unique teaching-class matches and leaves unmatched names unchanged. A named
School Value goes to that field even when its printed term differs from the
teaching term. Blank PDF cells only clear grades when explicitly selected.
The SLO and School Values pages remember their Drive folders separately in the
current browser for your account, using the same saved share links for Junior
and Middle reports.
The verified Middle `2026 Lb` / `26LB` multi-column Values layout is also
supported: its named columns map Developing, Demonstrating and Exemplifying
to Dev, Dem and Exe. Wholly empty columns are omitted, so a Kaitiakitanga-only
grid cannot clear the other Values or their confirmations.
**Preview all PDFs** checks the selected
report cycle against all four teaching rosters. **Apply batch to Planner**
replaces differing nonblank grades, highlighting them in amber with the former
grade in the tooltip. Batch sync preserves Planner grades when PDFs are blank
or disagree, and removes earlier confirmation for those cells.
Review skipped files and unmatched rows before applying.
**Confirm matching grades only** compares the PDF to existing drafts without
replacing any grades. Matching nonblank grades turn green, as do grades applied
from the PDF. Confirmation is saved per grade cell and clears when the grade is
changed manually or a reviewed PDF no longer matches. Previously imported
grades without saved confirmation can be rechecked against the original PDF.
After confirmation, Reporting opens the matching teaching tab and grade view
when available, and reports whether the Planner save succeeded. A School Value
printed for a different term is visible under that term. Sync never writes to
KAMAR or Drive.

The **Reporting** section provides JuniorDTECH and MiddleDTECH programme tabs,
then class tabs and report-part pages. A permanent
[DTECH Assessment Criteria Google Doc](https://docs.google.com/document/d/1oA7xHQapbqE3myKKFL6T7oUMGxPbrm2BCE1rJQ51-gw/edit?usp=sharing)
shortcut opens in a new tab. **4. Awards** links to the 2025 Junior/Middle and
2026 Senior criteria PDFs and the
[additional award criteria Google Doc](https://docs.google.com/document/d/1dJpELNWdXscLwGdWbiCYtVHjqTdY18qXDqJCjUew-Q0/edit?usp=drive_link)
using their existing Drive permissions. It shows the
reporting roster with Attendance%, Mohio and Akoranga. Award ticks default to
off and are saved per student and school year in the teacher's private draft.
They can be edited in both teaching and homeroom views. Use the award filter
to show either award or all rows. The default is **Award recipients only**,
which also keeps red corrections visible. Nothing is awarded automatically.
The award controls show **overall programme coverage** for Mohio (20%) and
Akoranga (25%), and the criteria area shows both tallies by Year 7–10.
Counts use every currently ticked award (manual or PDF-confirmed) and deduplicate
Student IDs across all four preserved terms, excluding 7S/8S. Junior denominators
use the full eligible Year 7 and Year 8 homeroom cohorts, not just the teacher's
DTECH classes; their Mohio 20% references remain separate by year. Junior overall
Mohio coverage is descriptive, not a combined limit. As confirmed by the HoLA,
Middle uses all unique DTECH/MPROG students taught across Years 9–10 for one
combined Mohio 20% reference. Its year rows are descriptive breakdowns, with a
separate **Middle total (20%)** row showing the combined reference.
Counts do not change with the visible class or recipient filter.
Over-reference percentages are labelled and highlighted for manual review;
these tallies do not enforce caps or prove achievement ranking, consistent
above-level work, or eligibility. Akoranga's 25% criterion
remains per class, not per programme/year. Missing term rosters show an explicit
unavailable message instead of a partial percentage. Missing full homeroom
rosters make Junior coverage explicitly unavailable, never a teaching-only fallback.
The shared Awards Drive folder accepts up to 30 KAMAR recipient PDFs, including
Junior and Middle exports and earlier corrected lists; criteria PDFs do not
count towards this limit. Review the automatically selected latest export
batch before applying.
In **Google Drive sync — Attendance%**, list CSVs, preview the KAMAR half-day
attendance export for the selected school year, then apply. Only exact Student
ID matches in the reporting rosters are used. Blank percentages leave saved
attendance unchanged; missing attendance displays a dash, not 0%. The sync
remembers its folder in the current browser and does not change award ticks
or write to KAMAR or Drive.
The 7S and 8S homeroom tabs and their award checkboxes are disabled on this
page. **Google Drive sync — Award recipients** previews the KAMAR recipient PDFs
for Digital Technologies; criteria PDFs are ignored. It deduplicates verified
Student ID and year-level matches and skips 7S/8S. Apply to add only the
verified award ticks. Green marks PDF-confirmed ticks; manual and unticked
cells stay white. Manual edits clear the edited cell's confirmation only.
Awards preview preselects the newest batch for the selected programme and
reporting year using KAMAR filename timestamps. Starting at the newest file,
it includes earlier exports until the gap exceeds 10 minutes. The selection
can be changed and nothing is applied automatically.
When correcting a prior export, select only the complete new PDFs for both
awards and use **Replace with selected PDFs**. Review the addition, removal
and red-flag counts before confirming. Replacement makes awards on the current
programme roster match the selected PDFs and clears resolved red flags;
it leaves attendance, the other programme and ineligible students unchanged.

Junior homeroom progress ticks are read-only and use saved PDF confirmations.
VE appears directly below SR in these boxes. Unassigned has no progress
checkbox; TR gets one starting with the 2027 reporting year.
SLOs tick when more than half the room has at least one confirmed SLO; School
Values tick when more than half has the value for its verified DTECH term
confirmed. Awards show confirmed recipient counts and tick with at least one
PDF-confirmed Mohio or Akoranga recipient. An unticked room may have been
synced without any confirmed recipients; 7S and 8S are not eligible for awards.
The MiddleDTECH SLO box uses the selected term's teaching classes. A class
ticks when more than half of its students have both SLOs confirmed by a PDF.

**Calculate Attendance Criteria** checks existing Akoranga ticks across the
selected JuniorDTECH homeroom roster, regardless of the visible class or filter.
After confirmation, it unticks nominees below 90% or with missing attendance,
then keeps the highest attendance within each room's 25% cap (rounded down).
Cutoff ties stay ticked for manual review; Unassigned has no cap. Red unchecked
cells show the reason and remain visible in the recipient view. A KAMAR PDF
add-only sync does not restore red corrections; manually re-ticking clears the flag.
The check does not assess effort or perseverance, change Mohio, or write to KAMAR.

In **MiddleDTECH**, the same **Calculate Attendance Criteria** button checks
existing Akoranga nominees across the selected term's teaching classes and
the S1 MPROG audit, regardless of class or filter. It removes only nominees
below 90% or missing attendance; the **25% class cap is manual review only**.
Shared students have one saved award tick. Junior homeroom cap handling is unchanged.

**Check Grade criteria** checks existing Mohio nominees in both programmes in
the selected term's class list and the loaded S1 MPROG audit using their End
of Year SLOs. Both grades must
meet the minimum: Year 7 **4B**, Year 8 **4P**, Year 9 **5B**, Year 10 **5A**.
Blank or UAG grades do not qualify. After confirmation, failing Mohio ticks
are removed and marked red, including in recipient filters. An add-only PDF sync
preserves these corrections; manually re-ticking clears the flag. Akoranga,
attendance and SLO grades are unchanged, and nothing is written to KAMAR.

Both programmes assess **Computational Thinking - Coding** and **Design & Develop
a Digital Outcome**. Junior choices are UAG, 3B, 3P, 3A, 4B, 4P, 4A; Middle choices
are UAG, 4P, 4A, 5B, 5P, 5A, 6B. The criteria guide displays Achieved (50%),
Merit (70%) and Excellence (90%) bands without automatically calculating a grade.
School values use Dev / Dem / Exe. The **School Values** page shows a term
allocation beside the reporting controls. JuniorDTECH teaching tabs use the
selected term, while homeroom audit tabs show the value for the room's verified
DTECH teaching term: Term 1 Whānaungatanga, Term 2 Manaakitanga, Term 3
Rangatiratanga and Term 4 Kaitiakitanga. Rooms without a single verified term
show no audit value. MiddleDTECH shows Whānaungatanga and Manaakitanga in
Semester 1, and Rangatiratanga and Kaitiakitanga in Semester 2, using the
selected class list term. This display does not move or replace saved grades.
Drive sync shows whether each folder link is saved in this browser.
Not entered is separate from UAG and remains incomplete. Completion requires at
least one SLO and the selected term's value for JuniorDTECH, or both SLOs and
both values for MiddleDTECH. The earlier-year cycle additionally requires a report comment.
Comments are limited to 2,000 characters. These are private drafts, not KAMAR
publication or automatic grade decisions.

Entries autosave through the existing owner/year-scoped Planner revision checks.
EOY and earlier-year records remain separate, keyed by stable school student ID
and programme, so switching class tabs does not duplicate or discard judgements.
Class completion counts and an incomplete-only filter help find unfinished reports.
Choose a term to load its latest preserved KAMAR student timetable; classes are
filtered to the signed-in teacher, DTECH and programme year levels (7-8 or 9-10).
A teacher's `VP-PIDTECH-05` and `VP-PIDTECH-CW` entries are shown as one
`VP-PIDTECH` class when both are present; their students are combined once by
school ID. Other classes and the underlying KAMAR snapshots are unchanged.
A missing term snapshot is reported explicitly, never replaced with the current
roster. A later upload for the selected term can change visible students but does
not delete report entries. SLOs and comments remain shared across terms within
each report cycle; JuniorDTECH has a separate judgement for each term's value.
Reporting does not wait for attendance marks, PDF imports, or private timetable
downloads.

The former SLO-based **Awards** guide is no longer a Reporting tab. Achievement
SLOs, report cycles, school values and comments remain editable in Reporting and
are not inputs to the Student Tracker Award Calculator. Awards nominations are
entered in KAMAR and imported from its CSV export into Student Tracker.

The **Default school values to Dem** action is a one-time opt-in for the
signed-in teacher and selected planner year, shown on the School Values tab.
After confirmation it loads all
four term snapshots, fills blank school values in existing drafts, and sets Dem
for newly found JuniorDTECH/MiddleDTECH students in both cycles, including
hidden class tabs. Existing Dev, Dem and Exe choices are kept. Once enabled,
students subsequently encountered in a new class get Dem when their roster is
loaded; later manual choices, including blanks, are never overwritten.
The action preserves SLOs and comments. If any term roster fails to load,
nothing is changed; import missing snapshots first.
The change is a normal private Planner edit: wait for the Planner autosave
confirmation before leaving. This action does not publish to KAMAR or change
another teacher's reports. Earlier saved drafts remain compatible; teachers who
enabled the previous two-value default can use the new action to fill the
additional JuniorDTECH values and enable the expanded default.

The **Set JuniorDTECH SLOs to 3P** action is also opt-in for the signed-in
teacher and selected planner year, shown on the Student Learning Objectives tab.
After confirmation it loads all four term
rosters and overwrites both Coding and Design SLOs in both report cycles for
all JuniorDTECH drafts, including former students, as well as new students in
those rosters. School values, comments and MiddleDTECH reports are unchanged.
Future newly encountered JuniorDTECH students get 3P in both SLOs; subsequent
manual changes, including blanks, are preserved. The school-values default is
independent. If any roster fails or validation fails, nothing is changed; wait
for the Planner autosave confirmation after a successful update.

**Deployment:** before using Attendance Admin, run `npm run db:migrate:planner`
in the service environment with the existing `TEACHER_PLANNER_DATABASE_URL` and
its SSL setting. This explicitly runs the standalone Planner migration ledger,
including `014_admin_attendance_sync.sql`, on the separate Planner database; it
refuses the Core/Kamar connection. Embedded requests check the required schema
but do not run migrations. Do not point Core's `db:migrate` command at the
Planner database.

### Term Notes | Trello overview

The Term Planner keeps its original notes, date fields, headings and cover.
The compact horizontal **Notes | Trello** toggle keeps **Notes** as the default.
Its buttons keep the same compact height in either view, without stretching with
the notes panel.
The toggle hides/shows the same notes
inputs without replacing, disabling or saving them; normal note autosave continues.
**Trello** reads only the selected year/term's active overview list from the fixed
[School Email TODO board](https://trello.com/b/QsFC8J3m/school-email-todo).
For example, Term 4 in 2027 selects `TERM 4 — 2027`, never the 2026 list.
Hyphen/en-dash/em-dash separators are accepted; multiple matching active lists are
reported as ambiguous rather than guessed. Missing/empty lists are explicit and
never created. Operational TO DO/URGENT/WAITING/DONE cards are not fetched.

The compact overview contains plain-text titles, descriptions capped at 400
characters, recorded start/due dates in NZ time, and original Trello links.
Refresh or switch back to Trello to reread current cards. There is no Planner
copy, card generation, Trello write route or automatic year/date carry-forward.
Historical dates must be reviewed. This feature does not change the separate MCP
OAuth connection or its tools.

Cards read their label names and colour tokens directly from Trello on each
refresh. A clearly visible 6px left border uses the first coloured label; every label is also
shown by name with its own accent, including cards with multiple labels. Unlabelled
cards and uncoloured labels use a neutral border. Standard Trello colour tokens
(including light/dark variants) map to their palette, never to card titles.
Accents are decorative; label text stays dark on white so meaning does not depend
on colour and pale labels do not reduce text contrast. Titles, summaries and links
are unchanged.

**Teaching Dashboard** replaces Teacher Timetable in the main Planner navigation.
The former `#section=timetable` link opens the dashboard's existing scheduled-session
Notes workspace, alongside read-only Current Teaching Day Trello preparation.
The duplicate Google Calendar grid is no longer mounted here. Existing Google
authentication, calendar-choice records and KAMAR subscriptions are not edited or
reset; Google continues to control subscription refresh timing. Private KAMAR
subscription settings remain in Setup.
Whanau, P1-P5 and manual-session identifiers, saved plans and confirmed progress
retain their existing storage. Dashboard edits save to the selected session, not
to a new dashboard record or Trello. Year, Term and Weekly Planner layouts and the
separate MCP connection are unchanged.

### JPI Period Planner pilot

The added Period Planner is a separate session workspace; the original Year,
Term and Weekly Planner designs are unchanged. The initial pilot opens JPI
JuniorDTECH Period 2 from **23 November 2026** through the end of 2026. Other
classes and periods have Notes-only session plans without inferred class progress. Open a JPI event's
**Open JPI session plan** action in Teacher Timetable, or use
`#section=period&year=2026&week=2026-11-23&term=4&day=0&date=2026-11-23&slot=p2`.
The server requires the signed-in owner's existing CW Routine and exactly one
JPI occurrence at 10:00-11:00 in their personal KAMAR feed. Ambiguous or unavailable
feeds do not generate a guessed class. Teaching, Whanau, observation, meeting and
duty plans share the same session workspace, Notes/Trello toggle, private storage,
autosave and optimistic conflict handling. Only verified JPI Period 2 has the
complete linked-lesson and confirmed class-progress workflow.

Whanau uses the separate identifier `whanau`, never `p1`; existing `p1`-`p5`
identifiers and saved records are unchanged. Manual commitments use stable
`manual-<UUID>` identifiers, so multiple commitments can have independent plans
on one date without editing KAMAR or Google Calendar. The Teacher Timetable
daily launcher lists saved manual commitments and supports weekday session
dates from 2000 to 2100. Session types provide appropriate Notes prompts and
optional planned start/end times; no actual activity duration is inferred.
For the first Whanau test, use
`#section=period&year=2026&date=2026-11-23&slot=whanau`.

Run `npm run db:migrate:planner` against the **separate Teacher Planner database**
before enabling the pilot; migration `015_teaching_sessions.sql` adds
`planner_class_contexts` and `planner_sessions`. No existing record is converted
or deleted. Original Period notes remain accessible and editable separately.
An occurrence cannot create duplicate records for the same owner/date/group/slot.
The embedded host checks its existing schema but does not run this migration.

The pilot reuses the owner's saved CW Routine and the checked-in DTECH-HUB Binary
Piano catalogue/lesson/resource links; it does not copy lesson instructions into
each period or create another content library. Its initial decoding sequence is
an editable draft, not evidence of completed learning. The teacher-reported
starting checkpoint must be corrected/confirmed explicitly and is not assigned
an invented historical teaching date.

On the Teaching Dashboard, Teaching Day stays alongside the selected session.
**Notes** shows Period Planner with previous progress for JPI only, planned
activity titles in numbered rows, and one Session notes box. Each row has an
optional autosaved Taught, Partially taught or Not taught status for this
class, date, period and activity. These observations do not advance or confirm
unit or kit progress; carrying an activity forward is separate. Statuses follow
the activity title (and occurrence when titles repeat), not its displayed
position. Renamed titles require a new selection; saved earlier statuses remain
in the session record.
Trello Planner and Notes use the same dated card matched by class, date and
period. Refresh rereads its teaching slots, including their order and numbers,
without replacing Session notes or saved outcomes, even when a slot is removed.

The session toolbar keeps **Notes**, **Trello Planner**, **Show/Hide Trello**
and **Class Roll** together. The Trello control toggles the existing ToDo
sidebar without changing the selected session or view; controls wrap on narrow
screens and the sidebar stays in the page layout rather than covering lessons.

Verified JuniorDTECH timetable classes also show a read-only teaching-order
panel beside the session. It keeps the shared Trello order unchanged while
showing class-specific dated planning and saved Notes outcomes separately.
Only uniquely linked lessons, source links or exact routines establish
**Planned this period**; draft proposals and ambiguous links do not.
**Completed**, **Partially taught** and **Not taught** come from saved outcomes,
never from the dated plan alone or current shared progress. A reminder uses the
latest earlier saved session for that class in the same year. Notes and Trello
Planner share this panel; it displays the full order without an internal
scrollbar, stacks at narrow widths
and has its own Show/Hide JuniorDTECH order control. Other programmes do not
show it. Lesson selection remains with ChatGPT.

**Unit plans & lessons for this period** groups the active catalogue resources
explicitly linked by the selected session's dated teaching slots, shared draft,
or saved activity IDs. It does not infer lessons from activity titles or use
current progress to reconstruct past plans. Catalogue and source failures are
shown rather than guessed. Existing actual
progress and reminders are combined verbatim, separated by a blank line when
both exist. JPI's previous session is the latest earlier saved JPI session
in the same year, including an earlier period on the same day. Its recorded
text and explicitly confirmed activity outcomes are labelled separately; an
empty outcome is not inferred from a plan. Linked lesson and confirmation
controls remain available under expandable details. Existing session notes,
evaluation and original Period Planner records are retained.

Session notes autosave with the selected date, period and
verified timetable class. Older date-and-period notes are retained: a matching
original timetable title can be adopted by that class; otherwise the notes are
shown separately without assigning them to a class. A changed or ambiguous
timetable cannot save a class-specific draft under another class. Other class
notes for the same date and period are available separately.

**Class Roll** reads the signed-in teacher's KAMAR class list for the matching
subject, weekday and period. It requires an unambiguous class and term. The
term snapshot is the latest available upload and may not reflect membership on a
past teaching date; no attendance is changed.

Planned titles may be read-only dated Trello slots, a labelled current/future
shared-sequence draft, or saved session activities. Current progress is never
used to reconstruct a past plan. The **Trello Planner** tab remains read-only;
switching tabs preserves the same draft controls and normal Planner autosaving.

Planner Notes, lesson records and confirmed classroom progress remain
authoritative. Trello data must not populate, overwrite or confirm them, and
Trello task completion is not evidence of classroom completion. ChatGPT and all
Trello updates remain outside the Planner. No AI processing, Planner-to-Trello
writes, new MCP tools or additional MCP permissions are part of this integration.

Each activity stores its stable ID, lesson reference, planned minutes, optional
actual minutes, progress status and optional teaching note. Durations accept
0-1440 minutes; blank is stored as `null`, including actual time. Actual duration
is never inferred from a period, a routine or an estimated duration.

Draft status edits autosave but only **Confirm session progress** updates the
confirmed snapshot. Future sessions cannot be confirmed. Unconfirmed sessions
stay visible; continuation uses confirmed outcomes only, retains activity IDs,
excludes completed activities and clears actual timing for the next session.
Edited future plans are never silently regenerated when an older session is
confirmed. Later evaluation is optional and does not itself confirm progress.
Year/group/owner scope keeps JPI separate from JSR and future cohorts.

`/api/planner/sessions/:date/:slot`, the private manual-session list at
`/api/planner/sessions/:date`, and `/api/planner/sessions/context/2026` use the
existing school authentication, CSRF and optimistic revisions. Conflicting saves
return 409 and retain the browser draft. These endpoints are not MCP tools;
MCP OAuth, its read-only tools and permissions remain unchanged.

### Shared Planner Trello ToDo sidebar

The existing single-owner connection is copied into an encrypted, Core
owner-UUID-bound `trello_user_connections` record at startup. The configured
legacy environment variables remain the source of truth during this transition
and are retained for rollback and token renewal; the application verifies the
saved record before supplying its values to the embedded Planner and Assessment
Manager. This does not yet enable other users' Trello accounts. It uses a
domain-separated key derived from the existing `GOOGLE_CALENDAR_TOKEN_KEY`;
preserve that key and the legacy Trello variables. If transfer fails, the
original configuration remains active and a server error is logged. The
owner-only `/teacher-planner/api/legacy-trello-transfer-status` endpoint reports
the current process status without returning credentials.

The owner-only `GET /teacher-planner/api/planner/todo-trello` uses the existing
`TEACHER_PLANNER_TRELLO_OWNER_ID`, `TEACHER_PLANNER_TRELLO_API_KEY` and
`TEACHER_PLANNER_TRELLO_TOKEN` on Core. It checks the fixed School Email ToDo
board and read-only token on every request. It reads only recognised task,
MINED reference and filed-DONE lists, excludes the connection-test card and the
two designated Phase 4 completion test cards by their stable IDs, and reports
errors rather than returning an empty task list. The excluded cards remain in
Trello but are absent from Planner views and counts. Only the configured school
account can read the result, including when another account has administrator
privileges.

Planner cover, Year overview, Term plan, Weekly planner and Teaching Dashboard
share one persistent ToDo sidebar outside the autosaving Planner form. The
ToDo Dashboard uses the same shared state but suppresses the sidebar to avoid
duplicating its content. Navigating between views reuses the loaded Trello data;
manual refresh, successful completion and returning to a visible browser tab
still refresh the live board. No records or credentials are stored in browser
preferences.

The sidebar shows the current live board, not a historical snapshot.
Show Trello / Hide Trello retains its visibility preference across navigation
and page reloads, together with the existing adjustable width on wide screens.
Hiding it releases the main content's sidebar space; Show Trello remains
accessible. Sticky positioning and independent scrolling are retained, and the
sidebar is omitted from printing. The class-specific Trello Planner remains
independent of this toggle. Due dates always use today's Pacific/Auckland date,
not the selected teaching date or Planner week. A task in URGENT
that is due today is referenced in DUE TODAY without creating another task.
Meetings are listed separately and not counted as outstanding tasks.
Cards marked complete in active lists are also kept separate from outstanding
counts. The DONE TODAY section requires a same-day Trello action confirming
that a card's due-completion flag was set; other cards in DONE are shown
separately, including when activity cannot be retrieved. Cards completed only by
moving them to DONE cannot be assigned a verified completion time by this rule.
With separately configured write access, completion controls update the same
Trello card and move it to general DONE, except individual PGC cards which stay
in their staff list. They do not change Planner notes.
Cards identifying WHS Assessment Manager as their source may only be completed
here when their completion mode is explicitly Manual. Other Assessment Manager
cards are protected from Planner completion. A Trello completion tick does not
establish that moderation occurred; check the moderation record in Assessment
Manager.
Term and Current Teaching Day integrations remain separately read-only.

Assessment Manager's My task list reads its identified cards directly from the
same board, including completed and filed cards, with Trello deadlines and the
shared tickable checklist. Manual tasks update the existing card; reopening a
filed task restores its last verified active list or falls back to TO DO.
Moderation cards require a unique owner-owned assessment in the same year with
matching standard number and title. Only the recorded moderation completion
updates Trello and moves the card to DONE for the existing filing process; a conflicting direct Trello tick is flagged rather than
reversed. Refresh, a successful moderation save and a 15-minute server
reconciliation retry eligible updates. If either source is unavailable the
viewer reports the failure and retains its last loaded state. Legacy calendar
task links and saved task records remain independent and are not migrated or
deleted; calendar dates are not automatically made into Trello cards.

Completion uses the optional server-side `TEACHER_PLANNER_TRELLO_WRITE_TOKEN`
with the existing API key and owner ID. Keep the existing read-only token
separate; never put the write token in browser code or logs. Configure the
write token securely in Render with read and write access to the fixed School
Email ToDo board. Trello token grants can be broader than a single board; use
the least-privileged Trello account available. The application restricts its
completion endpoint to this board and authorised owner, checks the write grant
and original list, and uses Planner CSRF protection. If write credentials or
permission are unavailable, reading continues and completion is disabled.

Trello supports 30-day and non-expiring tokens. A non-expiring write token
reduces renewal work but retains account-wide privileges until revoked; choose
the least privilege and lifetime appropriate for the account. The current
30-day token must be renewed before it expires. When Trello supplies an expiry,
both ToDo views warn within seven days; expired or revoked write access is
reported separately and the read-only board remains available. If expiry cannot
be verified, the views say so rather than assuming it is non-expiring.

To renew, sign in to Trello as the authorised board account and obtain the
existing API key from its Trello Apps Admin **Trello Auth** page. In a private
browser, replace `YOUR_API_KEY` locally in
`https://trello.com/1/authorize?expiration=30days&scope=read,write&response_type=token&name=WHS%20Teacher%20Planner%20Completion&key=YOUR_API_KEY`
and approve the request. Copy the new token directly into the main Render
service's `TEACHER_PLANNER_TRELLO_WRITE_TOKEN` environment variable and deploy.
Do not paste tokens into chat, screenshots, logs or source files. Verify the
ToDo connection after deployment, then revoke the old token in Trello account
settings. For a deliberately non-expiring token, use `expiration=never` only
after considering the increased risk; revocation still disables write access.

`POST /teacher-planner/api/planner/todo-trello/cards/:id/complete` accepts
only the card's original `listId`. It checks the current card and board, sets
the completion flag on that card, verifies it, moves ordinary tasks to general
DONE and reads it back to verify both fields. Individual PGC cards remain in
their original staff list, and their completion and location are verified there.
It does not create cards or modify descriptions, labels,
dates, attachments, comments or checklists. On an uncertain result it reads
the actual card state, reports the failure and refreshes the shared views.
A card marked complete but still in an active list can be retried from
**MARKED COMPLETE IN ACTIVE LISTS**; an incomplete card in DONE can be
retried from **CURRENTLY IN DONE — OTHER / UNVERIFIED**. A verified completion
still appears in DONE TODAY only when Trello's activity provides a verified
same-day completion timestamp; if that evidence is unavailable, the interface
reports the limitation instead of inventing a date.

### Trello ToDo Dashboard

The Planner navigation also offers a ToDo Dashboard using the same owner-only
endpoint and in-memory refresh state as the shared Planner sidebar. Four
clickable summaries filter unique urgent or overdue tasks, today's tasks and
meetings, remaining commitments through Sunday, and all outstanding tasks.
Dates use Pacific/Auckland. Needs attention and Today are expanded initially;
the other sections and completed-work history start collapsed. Meetings are not
counted as outstanding tasks. Cards in DONE without a completion flag remain
actionable and are included in outstanding counts. Missing operational lists or the meeting list
are reported as incomplete counts; a failed refresh reports unavailable data.

Responsibilities include a collapsible HOLA folder, its department tasks, seven
individual PGC staff folders, and a collapsed MINED reference folder. PGC
checklists are available to the authorised owner; labels and attachments remain
hidden. Completed PGC cards stay in their own list and
appear in completed history. APP BUILD and DONE – APP BUILD are mapped by list
membership even without a label; explicit APP BUILD labels or responsibility
metadata also identify application work. MINED references can be browsed without
entering task counts or deadline alerts in the dashboard. The sidebar retains
its independent presentation.

The dashboard discovers operational lists by name rather than fixed list IDs.
All actionable cards in CURRICULUM DEVELOPMENT are classified as curriculum;
cards without an identifiable project appear under Other curriculum tasks.
PLANNING REFERENCE is not retrieved and contributes to no task or completion
counts. The dashboard separates ordinary outstanding tasks from Curriculum Development
and App Building. Recognised Trello source-list metadata, project labels and
specific existing Board Game and Licence Kit task formats determine project
groups; ambiguous cards are not guessed. Each non-empty project group starts
collapsed. Urgent and current-week tasks appear in their priority section instead
of being repeated in the project group, and counts reflect the live Trello data.
This changes the display only; no Trello lists or cards are reorganised.

Cards with native Trello checklists open them automatically when their section
is visible. Select a task card, its title or **Hide checklist** to collapse it;
cards without checklists remain collapsed. Ticking an item updates the existing card and verifies
the result; task descriptions and editing fields are not shown in this view.
Completing a parent task requires confirmation if any checklist items remain
incomplete; completing checklist items alone does not complete the task. Undo
clears completion and uses verified Trello move history to restore the previous
active list, or TO DO if the history cannot establish one. PGC tasks remain in
their own list. Assessment-controlled moderation completion and undo are blocked.

Responsibility filters also apply to completed work. The optional completed-date
range includes only cards with verified completion timestamps. The feed verifies
same-day completions in general DONE and PGC lists; older or filed cards without
a verified timestamp are omitted when filtering, not assigned modification dates.

Both views use only the Trello `MEETINGS / APPOINTMENTS` list for meetings.
In the sidebar, URGENT and DUE TODAY open by default; all other sections start
collapsed. Sidebar DUE TODAY combines task deadlines, MINED deadline alerts and
meetings starting today in Pacific/Auckland. Sidebar MEETINGS displays all active meeting-list cards, including
past and unscheduled cards; the separate upcoming count includes scheduled
cards starting today or later. An elapsed meeting is not assumed attended.
The Planner does not classify, aggregate or copy calendar events for ToDo.
ChatGPT maintains the meeting cards and prevents duplicates outside Planner.

Meeting card descriptions use these separate, case-insensitive fields:

```text
Start: 2026-11-26T15:00:00+13:00
End: 2026-11-26T16:00:00+13:00
Location: Room 1
Responsibility: HOLA
Source: https://calendar.google.com/calendar/event?eid=example
```

`Start` is needed for a scheduled date and must be an ISO 8601 timestamp
with `Z` or an explicit numeric offset; `End` is optional and follows the
same format. `Location` and `Responsibility` are optional; the latter names
the primary professional responsibility and participates in dashboard filters
alongside actual Trello labels. `Source` is optional and must be an HTTPS
URL without embedded credentials. Use one field per line, at most once.
Blank or `unspecified` End/Source values and `unconfirmed` End values are
treated as absent. `End: Unconfirmed`, or a `Status` or `Time Status` value
of `Unconfirmed`, `Provisional` or `Tentative`, displays a provisional-time
indicator. Trello's due date is not displayed or interpreted as a meeting
start or end. Invalid or duplicate
fields are flagged on the card; without a valid Start the card stays visible
as unscheduled and is not included in scheduled counts. Original Trello
labels and links remain unchanged. The Trello meeting list being absent or
the Trello connection failing is shown as unavailable, not zero meetings.

The `MINED – CURRICULUM UPDATES` list remains a reference register, not a task
list. In the sidebar, dated cards appear under **MINED — DEADLINE ALERTS** in UPCOMING
DEADLINES before their due date, and DUE TODAY on that Auckland calendar date.
After that date they disappear from alerts, but remain in Trello. Undated
cards are not deadline alerts. These cards never increase task or meeting counts
and their Trello completion flag does not move them into completed work.
The optional card-description line `Status: Mandatory` or `Status: Optional`
is displayed verbatim as the classification; absent status is not guessed and
conflicting or unrecognised values are flagged for checking in Trello. Dates
are displayed without a time, so a date-only deadline is not presented as a
confirmed closing time. ChatGPT maintains the reference cards and any separate
operational tasks; Planner does not interpret emails or change the cards. An
unavailable MINED list is reported rather than treated as having no alerts.

Completion timestamps are only shown when verified by the existing same-day
activity check; older or unverifiable cards in DONE remain separate. MINED
reference cards cannot be completed through the endpoint. No additional task
database or filing automation is introduced.

The Weekly Planner's separate Google Tasks panel has a show/hide control. Its
browser-local preference is independent of the Trello sidebar and releases
timetable width on wider screens. Hiding the panel does not change or delete
Google Tasks; existing notices and Planner notes remain available.

### Current Teaching Day - informational Trello feed

Set these **non-secret source IDs** on the main Core Render service:

```dotenv
TEACHER_PLANNER_TEACHING_TRELLO_BOARD_ID=6b0286099da18b3599a6940e
TEACHER_PLANNER_TEACHING_TRELLO_LIST_ID=6b02860d27edaa3359a950a5
```

The feed reuses `TEACHER_PLANNER_TRELLO_OWNER_ID` and the server-side read-only
Trello API key/token configured below. That token must authorise the new teaching
board; a token limited to the Term board will not suffice. No credentials enter
browser code. The owner-only `GET /api/planner/teaching-day-trello/:date` verifies
board access, a read-only token, and the configured active list's board membership
and name `CURRENT TEACHING DAY`. Dashboard requests also provide class references
from the selected, owner-authenticated KAMAR timetable. The feed reads only open
lists on that board whose exact names match those timetable class keys or their
verified class-title prefixes, then filters cards to the selected date and exact
class/session metadata. It does not search arbitrary board lists or write Trello
or Planner records.

Opening Notes makes no feed request. Opening Trello loads a compact list of
student-facing teaching/Whanau cards for the selected session date, in timetable
slot order. Refresh reads Trello again. Preparation status, lesson intentions,
readable description, named HTTPS resource links and last update are informational.
Missing configuration, empty lists, upstream failures and metadata problems are
reported inside Trello and cannot block Notes/autosaving. Invalid or duplicate
references are not guessed. Observations, meetings and duties are excluded.

Cards may persist and be maintained externally; the Planner does not require or
create a card per period. The feed accepts either the fenced `whs-teaching-session-v1`
source-reference block or the existing `[TEACHING_DASHBOARD_V1]` metadata block.
The date-only `teaching_date` is interpreted as the NZ teaching date. Keep other
preparation, activities,
resources, task-status reports and AI-generated notes outside the block.
Named resources use `[Resource name](https://...)` Markdown links.

### Monday Teaching Dashboard pilot

The former Teacher Timetable navigation opens **Teaching Dashboard**, without its
duplicate weekly calendar. Rachel's Year, Term and Weekly pages are unchanged.
The left column is **Teaching Day** and includes a date picker, previous/next-day
arrows, and Today/Tomorrow shortcuts. It defaults to today's date in
Pacific/Auckland and displays the selected date in NZ format. Selecting a
timetable session opens its saved default view on the right. Unselected sessions
remain in timetable order as compact rows; only the selected date, period and
class expands to show preparation and one-off Notes / Trello buttons. The
Teaching Day list expands to show all sessions without an internal scrollbar.
**Notes / Trello
Planner** switches between editable private Session Plans and the selected card's
read-only original title, description and named resource links. The selected
session, card and information view survive page refresh in the URL.

Monday 23 November 2026 supports the existing cards without a metadata migration:
`6b02861f8bb8cb32f08f0cc4` is 9WHAU at 08:45 (`whanau`), and
`6b02862264674aeee7f041cb` is JPI at 10:00 (`p2`). These explicit references apply
only to the configured pilot board/list and date; titles are never parsed to
choose a class. Other cards continue to use the versioned metadata below.
Both pilot sessions display Room CW. JPI's verified Session Plan context also
uses CW rather than the outdated KAMAR room, without editing the source timetable.

Switching dates or sessions waits for the current Notes draft to save; failed
saves or conflicts prevent switching. Date changes load the selected date's
private KAMAR timetable entries, corresponding Period Planner records and session
Notes. Scheduled classes without a matching Trello card still offer editable
Notes. Weekends, holidays and dates without verified timetable sessions show an
empty-day message rather than inventing a class. Refresh Trello information
reloads the currently selected date. Same-day session switches retain the
dashboard and its Trello cards, replacing only the session workspace. Current and
legacy Planner records
are read concurrently and never cached. The server reuses successful timetable
reads for at most 30 seconds, scoped to owner, current private subscription and
month, with at most eight entries. Account permissions and subscription settings
are still checked; JPI saves and confirmations bypass this read cache. Use
Refresh Trello information to reread cards independently of session selection.
The existing Planner term circle sits beside the Dashboard heading and reflects
the selected term, or the school-calendar term for the displayed day when none
was selected. Dashboard dates use readable NZ dates in Pacific/Auckland; ISO
dates remain unchanged in record addresses and Trello matching.
The selected planning date is separate from the current NZ date used by scheduled
automations. Changing it does not advance automation dates or move future Trello
cards. The dashboard does not automatically roll over at midnight; the Today
shortcut selects the current Pacific/Auckland date. Reloading a dated link retains
that date. The Monday-specific card mappings do not set the dashboard date.
Each timetable session can open its editable Notes or matching Trello preparation.
Trello errors cannot block Notes; a verified timetable session remains available
for planning even when no preparation card exists. No session or class is invented
when the timetable has no matching entry. Confirmed progress, routines, Unit
Library links and legacy records use their existing storage and permissions.
If several timetable events share a generic session's time, the date-and-slot
notes remain available with an ambiguity warning and no class assignment. Cards
without valid source-reference metadata are shown separately, read-only, without
claiming they belong to the displayed date or class. Add the documented metadata
to place them in the scheduled session list.
No Trello writes, AI processing, calendar reconciliation or inferred outcomes are
introduced. Maintain cards independently in Trello/ChatGPT.

#### Colour-coded Teaching Slots V1

In **Setup → Setup Dashboard**, **When I click a class box, open** selects
Trello Planner (the default for an unsaved choice) or Notes. The choice is saved
privately per teacher across years in the existing personal preferences record,
with the existing CSRF and revision checks. Clicking a Teaching Dashboard class
box selects/highlights that class and opens its saved default in the right pane.
Open Notes, Open Trello preparation and the pane toggle are one-off choices:
they never change the saved default. Classes without matching Trello preparation
remain selectable and their Notes remain available.
Before saving personal preferences, apply Planner migration
`016_personal_preferences.sql` using `npm run db:migrate:planner` in the Render
service shell. It adds `preferences` to the existing section constraint without
changing any saved records. The command uses `TEACHER_PLANNER_DATABASE_URL`;
do not run Core or KAMAR migrations for this setting.

#### JuniorDTECH shared teaching order

Open **Teaching Dashboard → JuniorDTECH** directly into the shared sequence.
The main **Teaching order** panel reads the existing Trello list
`6b08c7950c803f3d6de1804f`. Drag its handles or use **Move up / Move down**.
The right-hand **Unit Plans / Licence Kits** tabs group library activities under
their parent plans; open a tile and **Add** an individual lesson or activity.
Select a stacked teaching card to open its resources beside the sequence.
DTECH-HUB teaching plans and linked activities come first; older lesson, unit
and worksheet documents sit under **Reference documents**. Routines have a
separate blue style. **Items to check** contains validation issues.
Top-level `Type: Unit Plan` and `Type: Licence Kit Plan` cards use their
`Unit` or `Plan` heading (or their card name) and do not require `Lesson` or
`Activity`. They are library parents, not teaching-order activities.

**Save order** appears for draft changes. Owner-only, CSRF-protected
`PUT /junior-teaching/order` checks the current order version and the optional
server-side `TEACHER_PLANNER_TRELLO_WRITE_TOKEN` grant on the teaching board.
Keep the separate read-only token unchanged. Writes can only create cards in
the fixed JuniorDTECH list or change positions of cards verified in that list;
existing cards cannot be removed, renamed or moved to another list. Success
requires rereading and verifying the complete Trello order. Failed saves retain
the draft; verified partial saves can be retried without duplicating additions.
If the order changes elsewhere, refresh and review the retained draft first.
Navigation/reloading warns about unsaved changes. Dated PI/SR cards, their
outcomes and all class progress are untouched. ChatGPT continues to manage dated
plans independently.

Each order card must link to its original
library card using `Library card: https://trello.com/c/...` (or `Source:` when
that is the Trello library card). Matching `Type`, `Unit`/`Plan` and
`Lesson`/`Activity` fields identify the source. Supported types are `Routine`,
`Unit lesson` and `Licence Kit activity`. Missing, mismatched and duplicate
references are reported instead of guessed; instructions and links come from
the current library card.

Lesson readiness is read from the **source Unit Plans library card**, not a
dated card or the order card. Record `Teaching readiness: Needs development`,
`Teaching readiness: Ready to teach` or `Teaching readiness: Readiness unconfirmed`.
The Teaching Order cards and their details display **Ready to use** for the ready
status; the stored Trello value remains `Ready to teach` for compatibility.
An optional `Development gap:` supplies the specific unfinished work.
The explicit Trello value is authoritative, including **Readiness unconfirmed**.
Record **Ready to teach** only after checking the teaching plan and required
activities. Supplementary resource gaps do not override that recorded value.
Without an explicit value, only an unfinished activity marked `required: true`
in the DTECH-HUB catalogue triggers **Needs development**; otherwise the lesson
is **Readiness unconfirmed**. The catalogue preserves this optional boolean
without treating unmarked or optional activities as required. A Pathway Lesson
card, Active badge or older Google document alone does not establish readiness.
Development lessons appear in pale red with a red edge.
The editor checks linked DTECH-HUB pages with same-origin HEAD requests.
Missing and unfinished activities remain visible in Details as unfinished,
without broken links. Resource-read failures are reported explicitly in Details
but do not change an explicit Trello readiness value. An HTTP-successful page
alone does not establish readiness.
**Refresh from Trello** rereads readiness and the current DTECH-HUB catalogue
without changing the order, selected source identity, dated plans or progress.

Licence Kit activities show **Ready to use** when their kit title and activity
title uniquely match active entries in the live DTECH-HUB Practical Skills
catalogue, with the activity linked to that same kit ID. A kit match alone or an
activity with the same title in another kit does not qualify. Missing, inactive
or ambiguous matches remain **Readiness unconfirmed**. **Refresh from Trello**
also reloads this catalogue; read failures are shown in the activity's Details.
This rule does not change Unit lesson readiness.

Expand the separate **Class progress** control and use **Set current** to
confirm or correct a homeroom's current activity, and
**Ready to move on** to explicitly advance to the next item in that sequence.
JPI and JSR, unit lessons and each licence kit have separate progress. Progress
uses the stable order-card ID, not its position; a removed or invalid current
card requires review. Opening or previewing a class, changing date, editing
Trello, or refreshing never advances progress. These decisions do not alter
existing session Notes or the earlier JPI confirmed-session records.

For verified `PIDTECH (JPI)` and `SRDTECH (JSR)` timetable sessions, an existing
dated preparation card takes precedence. Otherwise the Trello Planner shows
the shared routines and each class's confirmed unit activity. Select **Include
this kit in this session** to show a kit's confirmed activity for that date,
period and class. Notes remain independent and usable if Trello is unavailable.
Ambiguous dated-card data is not replaced with guessed shared preparation.

Before using this pilot, apply `017_junior_teaching.sql` with
`npm run db:migrate:planner` in the Render service shell. This uses the separate
`TEACHER_PLANNER_DATABASE_URL`. Only the configured teaching-board owner can
read the board or change this progress; the integration requires the existing
read-only Trello token, and Planner writes use CSRF and revision checks.

#### MiddleDTECH shared teaching order

Open **Teaching Dashboard → MiddleDTECH** for the selected Planner year and
semester. The left **Teaching order** lists individual lessons with JuniorDTECH's
drag, Move up, Move down and Remove controls; selecting a lesson shows its plan
and linked activities. The middle **Selected Units** lists each selected unit's
lessons in published sequence, with individual Add buttons. **Added** marks
queued lessons and **Planned** marks lessons without an available teaching page.
The searchable right-hand **WHS Unit Library** uses the published DTECH-HUB
catalogue; **Select unit** adds a unit to the middle panel, not its lessons to
the queue. Missing resources remain visible without inventing links.

For selected units, MiddleDTECH lesson cards in the shared list are matched by
`Unit ID`, `Year` and `Semester`, then sorted by `Lesson sequence`. Their `Lesson`
field is the displayed title; the Trello card remains unchanged and is linked in
the detail pane. A lesson is enriched with Hub teaching and activity links only
when its unit ID and title identify one catalogue lesson. Duplicate sequence
numbers require review. Units with no scoped Trello lesson cards retain their
existing catalogue lesson list, and previously saved catalogue lesson IDs remain
usable. Discovering a Trello card does not automatically add it to the saved order.

Select units and add, remove or move lessons in a draft, then click **Save order**. Only a confirmed
Trello save changes the approved order. Failures keep the draft and supply a
verified retry version where possible. Unsaved semester drafts remain available
when switching semesters. The selected semester is retained in the Planner URL
on reload; changing the Planner year uses the existing
save-before-navigation/discard guard.

The existing `MiddleDTECH` list (`6b09e4b9be7e645cfc6b9650`) stores one
approved lesson-order manifest per year and semester, for example:

```text
Planner order: MiddleDTECH lessons v2
Year: 2026
Semester: 2
Approval: Approved
Selection: {"units":["binary-and-data"],"lessons":[{"unitId":"binary-and-data","lessonId":"piano"}]}
```

Existing approved v1 unit selections remain selected, and their published
lessons retain their previously implicit planning order until an explicit v2
order is saved. Selecting a new unit does not implicitly queue lessons. Other
scopes and the original v1 cards are not modified. The four existing Mixed Media cards
are unapproved drafts, shown under **Items to check**, never inferred as an
approved unit selection. The `MDTECH` list remains the source for dated cards.

Choose a semester to see the `MDTECH (class)` classes in that semester's
personal KAMAR timetable. Published school term dates determine semesters:
terms 1–2 and 3–4. Progress is stored separately by Planner year, semester,
class and unit or kit sequence. Approved unit lesson positions use stable
IDs derived from the DTECH-HUB unit and lesson IDs, independent of card order.
Existing progress is retained; unavailable old positions require review rather
than being silently reassigned. Reordering lessons does not change any class's
current activity; Set current and Ready
to move on require explicit confirmation. Timetable or term-date errors are
shown rather than guessing classes or semesters.

For a verified MiddleDTECH timetable session, a matching dated `MDTECH` card
takes precedence. Cards using `class_key: MDTECH` identify the timetable class
with a title such as `11:20 — MDTECH | 81D — Trello`; the title time must agree
with the metadata and period, and the class must match the unambiguous timetable.
Duplicate or unclear references are reported rather than guessed. The collapsible
MiddleDTECH sidebar reads the order for the session's year and semester; its
planned and completed labels reflect dated slots and saved Notes, not the current
shared position. Otherwise the session uses the shared order and that class's
saved progress, with kits included only when selected for the session. With no
saved unit position, the first queued lesson supplies an initial draft reference;
it does not confirm teaching or replace a saved position needing review. An empty
order shows “No MiddleDTECH teaching order has been set”; Notes remain separate
and available. The integrated Planner applies its versioned schema migrations
once during initialization on the guarded `TEACHER_PLANNER_DATABASE_URL`,
including `018_middle_teaching.sql`. Migration transactions retain the advisory
lock, with bounded connection/statement waits and explicit setup failures.
`npm run db:migrate:planner` remains available for manual deployment checks.
Schema migration never imports data or uses the Core or Kamar database.

For today and future JuniorDTECH and MiddleDTECH sessions without a dated
card, verified shared routines and confirmed current activities appear as a
**Draft proposal** in the same selectable-slot layout as dated plans. The
library descriptions and their supplied links remain read-only; inclusion of
a kit is a separate per-session choice. Showing a draft does not save a dated
plan or confirm teaching outcomes.

Past sessions never use today's class progress to reconstruct a plan. A
matching dated card is shown first; otherwise the pane displays the saved
session activities and notes or original period plan, when present. If there
is no saved plan it says **No saved plan for this session**; Notes remain
available. A current MiddleDTECH order, including an empty one, is identified
only as current and does not establish a past plan.

The [canonical teaching preparation card contract](docs/teaching-preparation-card-format.md)
provides a copyable master template, complete metadata/heading/resource rules,
and Whanau, JuniorDTECH and MiddleDTECH examples for ChatGPT automation.
`Preparation` is not a valid slot type; use the documented activity types and
put session-wide preparation under `## Preparation & reminders`.

The Trello view recognises one balanced
`[TEACHING_DASHBOARD_V1]` / `[/TEACHING_DASHBOARD_V1]` block, followed by the exact
`## Teaching slots` heading and repeated `### SLOT n | Type | Title` headings.
Required matching metadata is `teaching_date`, `session_slot`, `class_key`,
`session_type`, `start_time` and `display_title`, using `key: value` lines.
`room` is optional. The date, slot and class key must match the selected timetable
session. The optional `home_list`, `course` and `unit` fields are informational;
for a class home-list lookup, the server verifies the list belongs to the
configured board and the card's class key matches the selected timetable class.
`home_list: JPI` is not treated as a Trello list ID. The end time comes from the
established session slot definition.

Slots retain their document order, even when their numbers are not consecutive.
Routine is green, Kit teal, Activity purple, Unit Library orange and Whanau blue.
The widescreen workspace has equal-width columns beneath the full-width navy
header. Compact selectable cards on the left keep a bold 20px activity title
first and small muted slot/category labels at the far right. The first slot is
selected by default; selecting another highlights it without expanding the cards.
The right-hand panel displays an activity icon, prominent title, type and optional
`Reminder:` badge above its `Details:`. Details may continue across lines without
truncation. Resource links appear as prominent tiles under coloured, icon-labelled
Web Links, Print Resources, Lesson Plan and Unit Plan sections. Empty sections
are hidden; resource categories form a two-column grid on widescreen displays.
For multiple named links in one slot, use a `Resources:` block:

```text
### SLOT 2 | Routine | Minecraft
Details: Students access the appropriate Minecraft Kit for their current stage.
Resources:
- Minecraft Player Kit | https://dtech-hub2.onrender.com/practical-skills/kit-worksheet.html?kit=kit-minecraft
- Minecraft Builder Kit | https://dtech-hub2.onrender.com/practical-skills/kit-worksheet.html?kit=kit-minecraft-builder-kit
```

Categorised entries use `- Category | Display title | URL`, with the exact
category names above. For example:

```text
Reminder: Week 7
Unit: Binary & Data
Lesson: Encoding Binary
Resources:
- Web Links | Minecraft Player Kit | https://dtech-hub2.onrender.com/practical-skills/kit-worksheet.html?kit=kit-minecraft
- Print Resources | Classroom worksheet | https://drive.google.com/file/d/SUPPLIED_DOCUMENT_ID/view?usp=drive_link
- Lesson Plan | Teacher lesson plan | https://docs.google.com/document/d/SUPPLIED_DOCUMENT_ID/edit?usp=sharing
```

The document IDs above are syntax placeholders, not linked resources. Print,
Lesson Plan and Unit Plan URLs must be supplied; the renderer does not search for
similarly named files. Older single-resource fields and two-part resource lists
remain Web Links and retain their existing explicitly connected, unique-reference
resolution.

Resources appear as individually labelled new-tab links in the selected slot's
details, without displaying raw URLs or creating extra teaching slots. List order
and supplied query parameters are preserved. Missing or invalid URLs show
**Link unavailable** independently; other valid resources remain usable.
The existing `Resource:` / `Resource URL:` pair remains supported and, if combined
with a list, appears first. A named list entry without a URL can use the same
verified-link resolution as the single-resource format.
Optional exact `## Preparation & reminders` and `## Continuation` appear side by
side directly below the navy session header, preparation left and continuation
right, above the slot workspace. They remain session-level information and their
DOM/content is unchanged by slot selection. Panels grow naturally,
without internal scrollbars or fixed-height content areas; narrow screens stack
the columns. Selection is read-only and does not submit or modify Notes.
No duration, completion or confirmed progress is inferred.

The header displays the class/title, room, NZ date and supplied NZ start time.
Open Trello links to the original card; its actual update timestamp is displayed
in `Pacific/Auckland`. Valid HTTP(S) resource URLs open the original resource.
An absent or `unresolved` URL can resolve uniquely against JPI's already-loaded
CW Routine Markdown links or verified Unit Library lesson/resource links.
The Minecraft Player Kit and Binary Piano lesson are available through those
sources. Optional per-slot `Unit:` and `Lesson:` fields display the Trello-supplied
hierarchy above the description; they do not select or change the Planner's
programme or confirmed progress. Titles, descriptions and resources remain
Trello-driven, including Typing Kit: the renderer no longer injects a fixed
description or destinations. Put the desired copy and links into the card.
The display-only prefix `Existing CW Routine ->` (or its arrow equivalent) is
removed from resource labels without changing their lookup references or URLs.
An explicit `Reminder:` is displayed, or the card's explicitly named
`Week n reminder: Typing Kit.` is shown as a Week badge without calculating a week
from dates.
Credentials and ambiguous/invalid links are rejected,
not guessed. Malformed or older cards retain a readable original-card fallback.
The dashboard fills its available width, with stacked columns on smaller screens.
Notes, progress, autosaving, rapid session switching and their storage are unchanged.

For the JPI Monday 23 November 2026 card, the required content corrections belong
in Trello, not in the page code: one Minecraft slot with explicit Player and
Builder links; Binary Piano review with construction-complete wording and
`Binary Piano.pdf`; and a fourth slot named Encoding Binary with its own
Lesson 2 link and `BinaryMsg.pdf`. The existing Learning Pathways library supplies
the canonical lesson destinations:
`https://dtech-hub2.onrender.com/learning-pathways/lesson-binary-piano.html`
and
`https://dtech-hub2.onrender.com/learning-pathways/lesson-encoding-binary.html`.
Lesson 2 converts decimal numbers to binary using the Binary Piano and applies
the A=1 to Z=26 classroom letter code, not ASCII. Use explicit URLs copied from
that library in the card; no lesson filenames or links are generated from titles.
Updating the card's description/header title leaves its stable Trello ID intact.
The sidebar uses a valid, session-matched V1 `display_title`, not the old pilot
lesson label; malformed or mismatched titles log a warning and retain that label.
Refreshing Trello then displays the changes without editing Notes.

**Exact JPI example (optional for the Monday pilot):**

```whs-teaching-session-v1
{
  "schema_version": 1,
  "teaching_date": "2026-11-23",
  "session_slot": "p2",
  "class_key": "JPI",
  "session_type": "teaching",
  "display_name": "JPI - JuniorDTECH",
  "start_time": "10:00",
  "end_time": "11:00",
  "lesson_title": "Binary Piano",
  "preparation_status": "Not recorded",
  "home_list": "6b02860d27edaa3359a950a5"
}
```

**Exact Whanau example:**

```whs-teaching-session-v1
{
  "schema_version": 1,
  "teaching_date": "2026-11-23",
  "session_slot": "whanau",
  "class_key": "9WHAU",
  "session_type": "whanau",
  "display_name": "Whanau - 9WHAU",
  "start_time": "08:45",
  "end_time": "09:00",
  "lesson_title": "Whanau routine and notices",
  "preparation_status": "Not recorded",
  "home_list": "6b02860d27edaa3359a950a5"
}
```

All eleven fields are required; do not add keys or duplicate the metadata block.
Use schema version 1, valid ISO dates, `whanau` or `p1`-`p5` slots, exact uppercase
timetable homeroom/class keys, and 24-character lowercase Trello list IDs.
`session_type` must be `whanau` for the Whanau slot and `teaching` otherwise.
Times are NZ local `HH:mm` values, not UTC timestamps or inferred actual durations.
Preparation status is descriptive text maintained in Trello, not Planner progress.
`home_list` records where the card normally belongs; substitute its actual home
list ID if different from these examples. The Planner never uses it to move cards.
Card matching uses teaching date, slot, class key and type from metadata against
the verified Planner session, not card titles or labels. JPI and 9WHAU are separate.

Configure only on the main Core Render service:

1. Sign in to Trello as the board member who should supply this private overview.
   In [Trello Apps Admin](https://trello.com/apps/admin), create/select a separate
   API application, open **Trello Auth**, and generate its API key.
2. Obtain a separate token using this URL, replacing `YOUR_API_KEY` locally:
   `https://trello.com/1/authorize?expiration=30days&scope=read&response_type=token&name=WHS%20Teacher%20Planner%20Term%20Overview&key=YOUR_API_KEY`
   Approve **read only**, not `write` or `account`. No callback/allowed-origin
   change is needed for this manual token-display flow. Do not paste the token
   into chat, source files or screenshots; it can read that Trello account's
   boards, so keep it protected.
3. In Render **Environment**, set `TEACHER_PLANNER_TRELLO_API_KEY`,
   `TEACHER_PLANNER_TRELLO_TOKEN`, and `TEACHER_PLANNER_TRELLO_OWNER_ID`.
   The owner is the authorised Core school account UUID (`userId` in that
   account's authenticated `/teacher-planner/api/planner/session` response),
   not a Trello member ID or email. Assign Teacher Planner to that active school
   account in Global Control. No other teacher or administrator is implicitly
   granted board access.
4. Save and deploy. The owner can open Term > Trello and Refresh to verify
   credentials, token read permissions, fixed-board membership and the matching
   active list. Until configured, the panel reports unavailability without
   changing Notes. Create/maintain umbrella lists/cards separately in Trello or
   through the existing ChatGPT–Trello connection.
5. Renew the token in Render before its 30-day expiry. Expired/revoked credentials,
   rate limits and outages produce visible errors and Retry via Refresh; they
   never imply an empty list. The integration checks the token is read-only on
   each read and keeps credentials server-side. Trello permission model names
   (`Board`/`board`) are matched case-insensitively; any write grant is rejected.

The owner-restricted endpoint is
`GET /teacher-planner/api/planner/trello/:year/:term`; its responses use
`Cache-Control: no-store`. Trello credentials and raw API response bodies are not
logged or returned to the browser.

### Student Tracker read-only ChatGPT / MCP connection

The separate Student Tracker MCP endpoint is
`https://whs-appsystem.onrender.com/integrations/student-tracker/mcp`.
It reuses the Planner OAuth provider with isolated `tracker:read` grants and
exposes only authorised Department Awards Audit teacher/class aggregates.
Student Tracker calculates results from its existing shared PDF evidence and
audit model through a signed internal reader; no student details, syncs,
mutations, UI changes or Trello operations are exposed. Deployment configuration,
page/source inspection, tool schemas and ChatGPT testing instructions are in
[the Student Tracker MCP handover](docs/student-tracker-mcp.md).

### Read-only ChatGPT / MCP connection

The isolated MCP endpoint is
`https://whs-appsystem.onrender.com/integrations/teacher-planner/mcp`
(use the `APP_BASE_URL` origin if the hosting address changes). It uses the
official MCP SDK's stateless Streamable HTTP transport, not the browser APIs.
Rachel's Planner screens, browser sign-in, CSRF checks and autosave are unchanged.
No Trello integration, Planner mutations or student-record tools are enabled.

Data access and token issuance are **disabled until configured**; public OAuth
discovery is available with a valid HTTPS origin so ChatGPT can prepare the
connection before its callback is known. On the main Core Render service:

1. Deploy the code. Core's existing migration runner applies
   `057_teacher_planner_mcp.sql` to Core, creating dedicated hashed OAuth codes
   and grants. No Planner schema/data migration is performed.
2. In an approved ChatGPT workspace, add a custom MCP server using the endpoint
   above. Choose **OAuth**, client ID `teacher-planner-chatgpt`, no client secret,
   and PKCE. This is a predefined public OAuth client; dynamic registration is
   not offered. Interface labels and access depend on the ChatGPT plan and
   workspace policy.
3. Copy the **exact OAuth redirect URI shown for that connection**. In Render,
   set `TEACHER_PLANNER_MCP_REDIRECT_URI` to it and redeploy. Only HTTPS
   `chatgpt.com/connector/oauth/<callback-id>` or
   `chatgpt.com/connector_platform_oauth_redirect` callbacks are accepted.
   Do not use the Google sign-in/Calendar callback, a placeholder, or a guessed
   callback. `APP_BASE_URL` must be the site's HTTPS origin.
4. Keep the existing `TEACHER_PLANNER_DATABASE_URL`, Google credentials and
   `GOOGLE_CALENDAR_TOKEN_KEY` unchanged. The MCP grant contains no provider
   credentials and cannot be used for the browser Planner APIs.
5. Refresh/scan the tools in ChatGPT, sign in with the assigned school account,
   and explicitly approve the separate read-only consent page. Confirm the
   connection in a real ChatGPT conversation; passing local tests or pushing
   Git does not prove live OAuth or Render deployment has succeeded.

Public discovery is at
`/.well-known/oauth-protected-resource/integrations/teacher-planner/mcp` and
`/.well-known/oauth-authorization-server`. The OAuth resource identifier is the
full HTTPS MCP endpoint and must be sent in both authorisation and token
requests. New tokens are eight-hour (28,800 seconds), audience-bound `planner:read` grants stored
hashed in Core. PKCE, one-use five-minute codes, exact callback validation,
session-bound CSRF-protected consent and active school/module authorisation
are enforced. Browser cookies alone do not authorise MCP requests. No refresh
tokens are issued in this pilot: reconnect after expiry. Token revocation is
available at `POST /integrations/teacher-planner/oauth/revoke`.

Core migration `058_teacher_planner_mcp_token_lifetime.sql` updates the default
for future grants; token issuance explicitly uses the same lifetime as
`expires_in`. Existing one-hour grants are not extended: reconnect once after
deployment to receive an eight-hour grant. Expiry is absolute, not renewed by
activity, and an expired token is rejected with HTTP 401, including at the expiry
instant. ChatGPT can use a new grant for eight hours without a scheduled school
sign-in, provided access is not revoked, the school/module account remains active,
and ChatGPT retains the connection. This does not guarantee third-party session
behaviour or uptime. Existing Google token renewal is unchanged.

The consent page's form policy permits only this site and the configured ChatGPT
callback, including the redirect after approval. Its `same-origin` referrer policy
preserves the browser's POST Origin header for validation without sharing referrer
information with ChatGPT; other integration routes use `no-referrer`. Render logs
consent POST response status, whether it redirects to that callback and whether an
authorization code was issued, never codes, state, tokens or form contents. After
a deployment or an expired consent request, restart linking from ChatGPT rather
than reusing an old consent page.

Available tools:

| Tool | Inputs | Read-only result |
| --- | --- | --- |
| `list_planning_records` | Optional `year` | Without a year, available saved years; with a year, the owner's saved Year/Term/Week identifiers, revisions, timestamps, applicable dates and Planner links. |
| `get_planning_record` | `year`, `section` (`year`, `term`, `week`), `key` | One owner's record metadata and link, or an explicit not-found result. Keys are `main`, term `1`-`4`, or a Monday `YYYY-MM-DD`. |
| `get_calendar_dates` | `year`, `month` | Month-overlapping dates, source availability and Planner links from saved school setup, Ministry guidance, GOVT holidays, public KAMAR school events, the owner's private KAMAR timetable, selected Google calendars, the existing configured school Google Doc, NZQA key dates/exam/portfolio readers and existing school assessment-date summaries. |

Calendar readers reuse existing fixed sources and owner-bound Google access;
they do not accept arbitrary URLs, calendar IDs or document IDs. Google token
renewal can update the existing encrypted connection, but no planning records,
calendar events, Tasks, Drive documents or assessment caches are written.
Existing Google Calendar selection and Docs consent govern what can be read;
MCP cannot grant additional Google permissions or connect someone else's account.
This endpoint does not read Assessment Manager student records, overrides or
tasks; its NZQA parsers and fixed school summaries are reused without database
access to that application.

Private calendar, timetable and school-document titles are replaced with generic
labels; event IDs are hashed. Planner free-text fields (including personal
important-date notes), student names/IDs/emails, attendance, reporting,
moderation, contacts, documents, subscription URLs, account emails and tokens
are excluded from tool results and error logs. Public NZQA/GOVT event labels
are retained. Full records open in the existing authenticated Planner. Calendar
results are processed by OpenAI under the selected workspace's policies:
use only a school-approved workspace.

Every calendar source reports `ok`, `partial` or `unavailable`; `complete` is
false if any source is incomplete. Failure never means there are no events.
Dates use `Pacific/Auckland`; all-day exclusive ends are explicit, and undated
document week references or approximate school deadlines require confirmation.
No speculative or automatically shifted NZQA dates are provided.

Test in ChatGPT with:

- "List my available Teacher Planner years, then my 2026 planning records."
- "Open the metadata and link for my Term 4, 2026 planning record."
- "Show my consolidated calendar dates for November 2026 and identify any
  unavailable sources."
- "Show a student's attendance" and "Update my week plan" must have no available
  tools. Verify that record links require school sign-in and that no free-text
  notes, student information or credentials appear in results.

Focused local validation:
`node --test tests/teacher-planner-mcp.test.js tests/teacher-planner-integration.test.js src/legacy/teacher-planner/googleCalendar.test.js src/legacy/teacher-planner/googleDocEvents.test.js src/legacy/assessment-manager/assessment-home.test.js`.
Existing database-dependent regression cases require a disposable test database;
never point those tests at production.

Teacher Planner is embedded at `/teacher-planner/`, using the original module
router and screens from `src/legacy/teacher-planner`. Shared Google sign-in,
navigation, Search, sign-out and role assignment come from Global Control.
The **Student Tracker** link under **Section Modules** opens the registered
Tracker app in a new tab through Global Control's access-checked Launchpad route,
leaving the current Planner page open.
Before Tracker is registered as a Core module, this route resolves its deployed
Module Builder development address for active ADMIN accounts only, matching the
In Development sidebar. An inactive registered module still blocks launch.
The integrated Teacher Planner appears under **Modules** in shared navigation,
not In Development or Student Apps. Development registry/service details are
retained for rollback; locally integrated projects are excluded from the
In Development sidebar.
Migration 039 changes the Launchpad/module destination only; the standalone
development service and its registered handoff callback remain available for
rollback. No user notification is sent.

Set `TEACHER_PLANNER_DATABASE_URL` to the **existing Planner database**, not Core
`DATABASE_URL` or the Kamar connection. Initialization checks its existing tables
read-only and performs no schema/data migration, import, deletion or fallback.
Private records retain the same Core user UUIDs used by standalone Global Control
sign-in. Planner CSRF, revision-conflict checks and per-owner filtering remain
unchanged. `TEACHER_PLANNER_DATABASE_SSL=false` is for local PostgreSQL only.
Missing database/schema or invalid Google integration configuration returns an
explicit unavailable response without affecting Core or the original service.
Signed-in Global ADMIN users also see a safe `diagnostic` identifying the failed
configuration or table check. Render logs contain the same diagnostic, never
connection strings, passwords, token keys or raw database error messages.

Keep the original `GOOGLE_CALENDAR_TOKEN_KEY` and Calendar/Drive credentials:
changing that key would make stored Google connections unreadable. The linked
Google environment groups are reused; `GLOBAL_CONTROL_URL` and `MODULE_CLIENT_ID`
remain useful to the standalone service but embedded sign-in uses the Core
session directly. Kamar staff/class readers and curated Core departments are
shared with the existing standalone bridge.

In Google Cloud, add this authorised redirect URI to the Calendar OAuth client:
`https://whs-appsystem.onrender.com/teacher-planner/api/planner/google-calendar/callback`.
Keep the original development callback authorised. Add
`https://whs-appsystem.onrender.com` to the relevant Google browser clients'
authorised JavaScript origins and the Drive browser key's allowed referrers.
Use the future `APP_BASE_URL` origin instead when hosting/domain changes.

If **Kamar Uploader → Attendance Admin → Authorise read-only Google Drive** shows
`Error 400: redirect_uri_mismatch`, open **Google Auth Platform → Clients** in
Google Cloud Console. Select the **Web application** client whose ID matches
`GOOGLE_CALENDAR_CLIENT_ID` in the service's linked environment group, not the
Drive Picker client (`GOOGLE_DRIVE_CLIENT_ID`) or a different Core login client.
Add the callback above under **Authorised redirect URIs**, save, then retry
authorisation. Adding a JavaScript origin alone does not authorise a callback.
These administrator setup instructions are kept here, not in the attendance
page. Keep existing callbacks and credentials; do not rotate
`GOOGLE_CALENDAR_TOKEN_KEY`. A Git push or Render redeploy cannot change
Google's registered redirect URIs.

Attendance PDF validation failures are shown beside the manual preview controls.
The Kamar Uploader admin report identifies recognised layout failures or a safe
decode-error message and does not mark a rejected file as processed. Export
the original **Student Attendance - Two Week Overview** PDF from KAMAR; do not
print, scan or convert it. A rejected file saves no marks from that PDF.
Half Days attendance statistics PDFs contain summary rates rather than daily
period marks and cannot be imported as Two-Week Attendance; the admin report
identifies this for that file and continues with the remaining documents.
The standard KAMAR `Students: N` page total beneath the final student row is
recognised as a footer, not attendance. Attendance column/slot validation remains
strict; footer recognition requires the expected position and a student count at
least as large as the page's row count (continued classes show a whole-class total).

The Kamar Uploader **Attendance Admin** page displays job progress and the
latest selected-teacher import totals: PDFs processed, blank marks filled,
conflicts kept, match warnings, unchanged PDFs and document errors. Its table
lists each filename, the attendance date range read from the PDF, and an explicit
success, unchanged, failed or blocked outcome. Date ranges are retained in the
processed-file checkpoints for unchanged PDFs; older checkpoints without dates
are labelled accordingly. If published school term dates are missing, the listed
files are reported as blocked, with dates not read and no marks imported. Publish
the dates in KAMAR School Calendar and retry. An empty folder is reported explicitly.
The import report contains file-level outcomes only; student names, IDs and attendance marks are
not returned in that report. A separate ADMIN-only read-only attendance view can
display the selected teacher's saved marks. A public-holiday-data warning
is shown when the school calendar cannot be loaded. The admin settings and
per-teacher/year processed-file checkpoints live in
`planner_attendance_admin_sync` in the existing Teacher Planner database;
attendance marks and import history remain scoped to the selected teacher's
existing Planner records. A failed PDF remains retryable, and saved marks are
never overwritten by a later import.

The Teacher Planner **Two-Week Attendance** page retains the term/week
import-history view, but no longer offers all-class PDF upload, Drive folder
settings, Google authorisation or a Drive sync button. The ADMIN-only Kamar
Uploader **Attendance Admin** page supports both Drive sync and a reviewed
single-PDF upload for a selected teacher. Its preview shows totals only; applying
the preview fills blank marks and records import history without exposing
individual marks in the import report. The status table displays **Synced** when an automatic class
tab has an import-history record for that week; it is not proof that every
student matched. Administrators should review Kamar Uploader's file-level match
warnings when marks are missing. Teachers can still preview a personal PDF
import into one class tab from daily Attendance, which continues to show and edit
the signed-in teacher's own saved records.

Opening daily **Attendance** automatically creates or refreshes the signed-in
teacher's class tabs and rosters from Kamar Uploader and loads their saved marks
for the selected week. Its lesson periods use the same uploaded timetable as the
admin importer; teachers do not need to configure a personal KAMAR calendar
subscription, connect Google Drive, or run an import. Administrators must first
import the attendance for that teacher and publish the school term dates.
Unrecorded marks remain blank, and opening Attendance never overwrites marks.

### WHS Unit Library profiles

The original Unit Library web service (source `50c196779e69214a3e8bc6db34a11c0c72a25269`)
is embedded at `/whs-unit-library/`.
It requires `UNIT_LIBRARY_DATABASE_URL` pointing to its existing separate
database, never Core or KAMAR. Existing migrations must already be applied;
the embedded service checks them and does not migrate or copy data. Core user
IDs, assigned access and the existing spreadsheet snapshot remain unchanged.

Automatic spreadsheet sync requires the original Unit Library Google OAuth
client in the existing `GOOGLE_DRIVE_CLIENT_ID` and
`GOOGLE_DRIVE_CLIENT_SECRET` settings, and its original standalone
`SESSION_SECRET` in `UNIT_LIBRARY_SPREADSHEET_TOKEN_KEY`. This preserves the
existing encrypted connection; do not substitute the Core session secret.
Authorise the Core origin and
`/whs-unit-library/api/unit-index/automatic/callback` in that Google client.
Both services use the database's existing advisory sync lock while the
development service remains available. The Production Integration Builder
performs navigation cutover only after deployment and acceptance checks.

The Unit Library homepage provides a staff-only Learning Area
Profile through `POST /module-auth/learning-area-profiles`. The bridge requires
a live grant for the registered Library client, rechecks Core module access,
and verifies a unique current non-student KAMAR staff identity for non-ADMIN
callers. It accepts a school year, not arbitrary Tracker actions.

Profiles reuse the reviewed Kamar Uploader department/acting-leadership directory
and that year's explicitly approved Student Tracker teacher/class links. They
project only department, confirmed leader, teacher name/code, discipline,
subject, course, raw class code, Learning Site mappings, and current/preserved
term provenance with the approved class's teaching day, period and room evidence. No student
records, email addresses, private Planner records or database credentials are
returned. Unconfigured departments and unconfirmed class links produce visible
warnings, while upstream failures fail explicitly.

For the Library's Year Group filter, the same bridge accepts
`includeYearGroups: true` and returns only year levels matched to approved
teacher/class links, plus whether the evidence is from the current KAMAR student
timetable and which preserved terms are available. All available terms for the
selected school year contribute evidence, matched only against teacher sources
from the same term. Year levels are also grouped by source term so the Library
can distinguish a class taught in different parts of the year. Matching reuses Tracker's teacher,
period and class checks; ambiguous links and conflicting student year levels
are excluded. No student names, IDs, counts or other student records are
returned. Timetable evidence is not proof of enrolment, and missing evidence is
not proof that no students belong to a class. A missing timetable returns an
explicit error without preventing the ordinary profile from loading.

`POST /module-auth/unit-library-course-evidence` is restricted to a current
Library grant and verifies the selected department, course, class, period and
year band against the approved profile. Senior standards come from the separate
Assessment Manager database's saved Enrolment Summary for the exact course;
current Assessment Manager and department access are rechecked before and
after the read. The query projects standard type, number, version and
external marker only, including external standards. At the owner's request, the
Library groups standards without an external marker under Internals; this is
an assumption, not verified internal classification. The query does not read
private assessments or return student counts. Titles and credits are
not supplied by this summary.

Junior/Middle SLO headings come from Student Tracker's saved reporting audit,
not Planner drafts. The user must have current Tracker access and verified
department Awards Audit management. Core rechecks access and class links before
and after an authenticated server-to-server read. The separate SLO projection
uses the existing `STUDENT_TRACKER_MCP_APP_URL` and
`STUDENT_TRACKER_MCP_BRIDGE_KEY`; the public MCP remains aggregate-only.
Snapshots can be stale or incomplete; SLO source warnings remain available for
review in the Library. No student details, grades, counts or review notes reach the Library,
and no source records or databases are merged or changed.

The registered `whs-assessment-manager` client can call
`POST /module-auth/teaching-subjects` with a school year. It returns only the
signed-in teacher's own subject/course pairs (for example `DTECH` / `13DTECH`)
from approved Student Tracker class links confirmed by that year's KAMAR staff
timetables, to suggest Subject and Course Code. It also returns each configured
department's member names (verified leaders plus authorised Tracker teachers,
as in the Learning Area Profile) to suggest the Assessor. Staff not uniquely
matched to a current KAMAR record receive empty lists; no class codes, students
or emails are returned. The response also identifies the signed-in person's
verified departments and their confirmed linked course subject names (or codes
when names are unavailable), so Assessment Manager can filter NZQA exam and
portfolio dates. Reviewed available leaders remain associated with their
department even when Tracker class links have not yet been configured.

`POST /module-auth/moderation-access` is restricted to that registered client and
its current module grant. It returns ADMIN all-record scope or the signed-in
staff member's currently reviewed, available HOL/HOLA departments. Non-admin
access requires a unique active Core account and current KAMAR staff match by
school email, name and staff code. Unique acting leadership takes precedence;
on-leave, ambiguous and TIC-only leadership do not grant full-record access.
Generic module Lead Teacher assignments are not HoLA authority. Directory failures
return an explicit error rather than cached or caller-supplied permissions.

It can also call `POST /module-auth/class-size` with a school year and course code
(for example `13DTECH`). Student Tracker counts distinct students in the current
timetable (or the latest preserved term) whose course lessons match the linked
classes of departments the user can see. Only the count, timetable term and
linked/ambiguous flags are returned; no student names, IDs or emails.

The Library filters Department → Discipline → Subject and expands a collapsed
Discipline → Subject → Course → listed units tree, without teaching-group
branches. `learningSiteUnits` reads the real static course-page assessment/unit
listings with an HTML parser. Pages configured to use the Learning Sites
uploader read only their saved `admin_course_content` assessments/links; the
default-generating content helper is deliberately not used. Template assessment
placeholders and generic resource buttons are excluded. Named units with `#`
URLs are retained without invented links; missing pages, unmapped courses and
empty listings are distinguished. Shared units are returned once in the
`learningSites` collection and referenced through each class's
`learningSiteCodes`, reusing Tracker's course/semester/junior matching.
Content is current, not a historical unit snapshot for the selected timetable year.
The **Learning Sites Sync** panel is available to Learning Sites administrators.
Junior unit names are authored as Library source data; Senior standards are
selected from the signed-in teacher's own Teacher Planner **My Standards** list.
The Library stores these course-level sources in its separate database and logs
who saved them. Every target must be mapped in the current Learning Area Profile.
Staff preview the proposed merge and explicitly confirm it. Core rechecks the
Library grant, Learning Sites administrator permission and (for standards) the
caller's Teacher Planner access. Sync adds only missing entries to the existing
Learning Sites assessment list; it preserves manual entries and never removes
content. The normal HOD Update Dashboard status is recalculated from the saved
content, and the Learning Sites activity log records additions. No student data
is involved. Its small Relief Plan button still opens Core's existing
`/ReleverPlan/`; permissions, data and ADMIN tools have not moved.

### Student Tracker

The independent `whs-techstudent-tracker` app uses the authenticated
`POST /module-auth/student-tracker` bridge. Its opaque grant is checked against
the registered Tracker client and the caller's current Global Control access on
every request. No KAMAR or Planner database credentials are sent to the app.

The **Award Calculator** is a department-level module at the independent
Tracker's `/awards` page. Core's `awards-roster` action reuses the same department,
class, subject, discipline, year-level, term, Whanau and homeroom filters as
student search, but can return the complete authorised roster without a name
filter or 50-name limit. Existing student search behaviour is unchanged.
The calculator imports KAMAR award nominations and YTD half-day attendance
percentages, joins only by student ID, and counts Akoranga and Mohio separately
once per subject. Attendance is reference-only; there are no automatic thresholds,
weightings, quotas or award decisions. SLOs and Planner attendance marks are not
used. Historical award years list students from the original source, including
archive students and unresolved identities, rather than filtering them through
today's classes. Core's read-only `award-identities` action checks the existing
department access and matches requested school IDs against the current school
list/timetable, including students outside today's department classes. It makes
no changes to KAMAR records. Source-only identities are never matched by name.
Imported data and revision history live in the Tracker app's own database
(migration `002_award_imports.sql`), not Core or Planner. Deploy the Core action
before the Tracker release. See the Tracker repository README for imports and
Drive file sharing requirements.

**Department Awards Audit** is a separate read-only page in the independent
Tracker app, linked directly beneath **Setup Student Tracker**. Core's
`department-audit-roster`, `department-audit-files` and `department-audit-file`
actions recheck verified HoLA/ADMIN authority on every request. They expose
preserved Years 7-10 teaching rosters and bounded KAMAR PDF text evidence through
the requester's existing encrypted Teacher Planner Google connection; credentials
never leave Core. No private reporting drafts or attendance marks are read.
Setup and PDF file authorisation do not reload student timetables; current staff,
leadership and available teacher/class links are still verified on each request.
The roster action alone loads student timetable evidence and parses each
student's lessons once per preserved term, reusing them across linked classes.
This avoids repeated roster work during concurrent PDF downloads. Unexpected
bridge failures log the action and safe error name/code without private query
data; unsuccessful checks still return an explicit error.
The root and direct `TEXT`, `WOOD & DVC`, `FOOD`, `DTECH` folders may contain mixed
PDF types. The Wood & DVC folder may also be named `WOOD`; both listing and PDF
reads accept that name. If both names exist, the audit reports an ambiguous folder
rather than selecting one silently. Attendance staff-folder matching is unchanged.
Connection IDs, folder membership and file versions are checked;
limits are 1,000 files, 5 MB per PDF and 20 pages. Conflicting roster years are
flagged rather than silently assigned. The Tracker UI validates actual PDF
headings, columns, rows and totals, retains unmatched evidence, and separates
blank entries from missing evidence. It never writes to KAMAR, Drive or Planner.
See the independent Tracker README for audit status and exact award-tick rules.

**Senior Audit Tracker** is in the standalone Assessment Manager's **Audit
Standards** page, not in Student Tracker. The Assessment Manager-only
`/module-auth/senior-audit` bridge rechecks current, uniquely identified
Technology staff and year-specific class links for roster and bounded PDF
requests. It reads only the configured senior audit folder and fixed no-results
workbook using the requester's existing read-only Google connection. Batch
requests are limited to five PDFs; folder membership, connection identity and
versions remain checked. Assessment Manager stores reversible not-enrolled
decisions for authorised Technology staff; no audit data is written to KAMAR,
Google Drive or Planner.

Assessment Manager's **Students Audit** uses the same restricted bridge with
`students-audit-roster` and `students-audit-enrolments`. Verified staff can read
current school-wide Year 11–13 names and years; course memberships and enrolment
counts remain limited to their authorised Tracker departments. Counts come from
the newest timestamped `TopicsSubjectEntries_*.pdf` in the SeniorAudit Drive
root's direct `EnrolledList` folder, filtered to verified linked courses inside
Core before leaving the bridge. Only this summary permits up to 60 pages;
the 5 MB bound, read-only Google connection, folder membership and version
checks remain. Each parsed row preserves its PDF External marker so the
Enrolment Summary can exclude externals from its table, spreadsheet comparison
and subject totals without removing source data or changing Students Audit.
Existing saved summaries need a new sync to capture that marker.
Equal Enrolled/Published values, including two blank cells on one listed PDF
standard, reconcile; a single blank or missing standard stays unchecked.
No named individual enrolment is inferred.

The roster also supplies `identityMemberships` for each verified department
course: distinct current KAMAR student IDs and the actual timetable class codes
(for example `3-11DTECH` and `6-11DTECH`). This read-only identity lookup includes
all current timetable occurrences of that exact authorised course, independently
of teacher/period-line matching. Other course codes and historical snapshots are
not substituted. Existing teaching-line memberships, Senior Audit authorisation,
grade checks and enrolment decisions retain their stricter matching rules.

For Standard Marking Records, the Assessment Manager bridge's
`marking-identities` action rechecks Technology staff and linked courses, then
returns current timetable class codes and uniquely available current school
emails only for requested students in authorised senior courses. Missing or
duplicate emails are withheld. The Manager matches PDF names to course
memberships first; the bridge does not change enrolments or send email.

**Setup Student Tracker** opens a separate setup page for the selected school
year; the Student Tracker heading returns to student search. Global ADMIN can
open **+ Add Department** to create a department without displaying a blank
editor by default. HoLA
management is automatic only when a unique current KAMAR staff school email maps
to one active, non-student Core account, its signed-in display name matches the
staff/website name, and it holds the **Student Tracker Lead Teacher** role.
The department dropdown and adjacent website leadership panel use the shared
Kamar Uploader directory, exactly as Moderation does. A single available,
reviewed website HOL/HOLA must match that staff code. Acting leaders take priority;
leaders on leave, ambiguous identities and TIC-only appointments grant no HoLA
authority. The **Authorise Teachers** list contains uniquely identified current
KAMAR staff, never student accounts; staff need not have signed into Core yet.
These checks run on every request; removing the role or changing the website
appointment withdraws management immediately. Website leadership alone is
insufficient, and old/manual `manager_ids` never bypass these checks.
Existing department names removed from the directory remain labelled saved
values; new names must come from the directory. Verified HoLAs may change their
own department's teacher approvals, but cannot grant management rights.
Approved staff gain Tracker sign-in and department access without a separate
Global Control Teacher assignment; no other app or management roles are granted.
Current verified HoLAs are automatic teacher sources, not permanent approvals.
Settings live in Core's `student_tracker_departments` table (migrations 053–055).
Teacher approval grants access, not automatic subject enrolment. After saving
teachers, use **Link Subject Classes** to persist explicit teacher/class pairs for
the selected department and school year. The picker groups subject families and
shows each authorised teacher in a column, retaining class identifiers such as
`3-13HOSP` and `81A-MFOOD`. Learning Site matches suggest course families but do
not select classes or authorise other-department classes automatically. HoLAs
confirm which actual uploaded classes belong to their department.
KAMAR day-number and weekday headers, duplicate periods, and semicolon-separated
lessons are supported. Rooms are removed; Whanau, Hapu and study entries remain
separate from selectable classes. Junior DTECH/FOOD/WOOD cohort aliases match
their Junior Learning Sites. DT Online and HOSPCOOK are selectable, with HOSPCOOK in
Food / Hospitality. Individual HOSPCOOK entries are consolidated without showing
student IDs and match only their listed students and timetable periods.
Missing sources and unavailable saved links are shown explicitly.
Class links are validated server-side against current approved staff and uploaded
timetables. Student/profile/attendance/report scope checks the teacher, subject and
scheduled class periods, not a subject-code union. Teacher revocation removes its
stored links across years. Migration 055 deliberately does not convert the old
automatic subject cache into approvals: existing departments must select classes.
If co-timetabled groups share a teacher/subject and the student export omits their
group IDs, ambiguous records are excluded unless all relevant groups are linked.
Technology's senior numbered DTECH/COMP teaching lines are mixed Year 11–13
classes: a linked line includes its students across those years and subjects,
even when the staff timetable lists only some of them. Matching still requires
the same teacher, period and timetable source. If multiple senior lines share a
period and the student timetable does not identify the line, a class-specific
browse excludes the student; department-wide browsing includes them only when
all possible senior lines are linked and available for that source.
Explicitly approved current department staff,
verified HoLAs and Global ADMIN may read the department's student profiles.
The Tracker class selector browses linked class codes across the department's
authorised teachers. A separate Year level selector browses students in Years 7
to 13, plus Junior School (Years 7 and 8) and Middle School (Years 9 and 10).
Whanau and homeroom filters combine with the other selections, and results can
sort naturally by either class then student name (unrecorded classes sort last).
Whanau uses the matching school-year Current student details Tutor field, falling
back to the timetable Form Class; homeroom uses Timetable Class. The directory
join is by student ID and school year, never name. Preserved term enrolments
are unchanged; their grouping labels use the matching latest school-year directory
record where available, not an invented term-dated homeroom. Missing values are
shown as not recorded. Subject, discipline, class, year level and student-name
filters can be combined.
The independently hosted Tracker can hide selected subject columns in its table,
CSV and PDF, retaining Student, Year level, Whanau, Homeroom and the total across
all linked subjects. Applied grouping filters, sort and restricted column selections
are included in PDF headings and both export filenames.
Discipline groups are Digital Technologies (DTECH, COMP, DTONLINE, MPROG, TECH),
Textiles (TEXT), Food & Hospitality (FOOD, HOSP), Wood & Furniture (WOOD, FURN)
and Design Visual Communication (DVC). Subject and discipline filters each match
confirmed linked subjects across the selected sources, and warn when possible
matches cannot be confirmed. Results include
current and preserved timetables for the selected year, not just the current
roll. **All terms** is the default; selecting a specific term uses that term's
preserved student and relevant teacher timetables only. Missing snapshots or
unavailable relevant class links are reported rather than substituting current
data. A missing teacher snapshot blocks the search only when a matching student
timetable lesson may belong to that teacher's linked class; teachers who were
not teaching those lessons in that term do not block it. The term filters the
search list, not the student's profile or attendance.
Student timetable entries that cannot distinguish a selected class group
are excluded from that class list and reported. Name-only searches retain their
50-result limit. Results show each student's linked subjects by discipline across
the selected timetable sources, even when a class filter is active. The total is
the number of distinct ticked subject columns, including hidden columns, not the
number of underlying subject codes. Recorded lessons affected by missing teacher
sources or ambiguous links are marked as uncertain rather than absence.
This explicitly shares approved/automatic departmental teachers' relevant Planner draft reports and teaching-log
attendance with those authorised department staff; it does not publish or change
the original records. Unrelated students, subjects and marks are excluded.

Student search, profiles and timetables read only Kamar Uploader's current and
preserved term timetables. The profile lists confirmed department subject classes,
teachers and their recorded sources separately from the weekly timetable, with
warnings when subject or class matches cannot be confirmed. Attendance opens on
a separate page and reads the existing Planner teaching-log marks for each term,
grouped by the published school weeks. A missing mark is not recorded, not
present or absent. A period mark that coincides with multiple linked subjects is
shown once with those subjects and a warning; it is not assigned to one subject.
When shared school term dates are not published, the Tracker uses and labels
dates derived from the KAMAR school calendar; conflicting partial settings
are reported instead of guessing. It does not publish or change Planner dates.
Historical attendance requires that term's preserved student
and teacher timetables; only the current term may use the current upload if a
student snapshot is absent. Incomplete teacher or class data is reported.
The existing report-draft API remains available, but the profile's Reporting,
Behaviour and Assessment buttons are disabled while those pages are being defined.
Use the year selector to explore another year's imported records. Missing
uploads, unpublished dates and source outages are displayed explicitly.

The shared **Duty Roster** setup has moved from Setup My Planner to the
ADMIN-only Kamar Uploader **Duty Roster** page. Administrators configure the
shared source document, term settings and staff-code mappings there; weekly duty
assignments continue to display in each teacher's Planner.

Teacher Planner navigation is grouped into **Planning** (cover and year/term/week
plans), **Setup** (Setup My Planner first, followed by Assessment setup), and
**Section Modules** (daily Attendance, Teaching Standards,
Professional learning and upcoming modules). Groups use labelled, colour-accented panels and wrapping
pill buttons; existing section routes and disabled upcoming modules are unchanged.
The old Moderation button is removed; use **Assessment** to open WHS Assessment Manager.
Existing Planner moderation records and direct links remain available.
Two-Week Attendance import history and term/week status live in their own
stacked **Two-Week Attendance** tab inside Setup My Planner. The all-class PDF
upload is in Kamar Uploader **Attendance Admin**; personal one-class PDF imports
remain in daily Attendance. All personal attendance controls remain available
to teachers who cannot edit shared school dates. Switching setup tabs preserves
mounted attendance state and is blocked during attendance loading or unsaved
attendance edits. Old `#section=attendanceImport` links still open the setup
tab; its canonical link is `#section=setup&setupTab=5`. Daily Attendance remains
a separate Section Module. Drive imports run from Kamar Uploader and do not
block Teacher Planner navigation.
Loading/saving or unsaved integration changes still prevent unsafe navigation,
with explicit feedback.
The cover name pill is centred; Setup My Planner is no longer duplicated on the cover.
Year and print controls sit on the right of the Teacher Planner heading. The
circular year badge opens the year selected in the adjacent Planner year field;
its number and accessible label follow that field and restored planner links.
Print current view retains its existing behaviour.
The Term page uses the full available screen width: a smaller cover sits beside
a highlighted **Start of term** panel, with **Goals and reflection** above its
heading and term dates. Goals retain their existing private yearly record and
navigation/unsaved-edit checks. The Google Calendar sits below both panels at
full width, with an event-detail panel and a minimum readable week-grid width
(horizontal scrolling on smaller screens). The existing term selector stays
above the page, styled as a circular badge with a prominent 42px number and a
small **Term** label above the horizontally centred number inside the circle; a
separate decorative arrow does not offset the number. It still opens the native 1-4
dropdown. Print actions are unchanged; a printing redesign remains deferred.
Term covers show the selected **Term 1–4** in the white pill instead of the teacher
name, with the selected planner year large and centred beneath the planner title.
The main planner cover still displays the teacher name.
Without an explicit term in a planner link or a manual selection, Term Plan uses
the current term from WHS school dates (Ministry dates fill unpublished ranges);
holidays use the most recently started term. Explicit selections and saved private
notes remain intact. The notes panel stretches to match the cover on widescreens,
adding writable rows; longer notes still expand rather than being clipped.
Weekly Planner has the same term circle in the left selector position, before
the week date/navigation. Its displayed term follows that week's actual dates,
independently of the editable saved weekly term field. Selecting a term opens
that Term Plan after the existing unsaved-change guard. Holiday weeks show the
neutral **-** choice rather than assigning an incorrect term.
Weekly timetable notes use 16px text on desktop and mobile; autosizing, autosave
and the existing compact print text remain unchanged.
Daily Attendance places the editable class register on the left and a read-only
individual student term view on the right (stacked on smaller screens). Search
the selected saved class tab by name, student year level and whānau/form class,
then select a student and term. Year and whānau come from the teacher's current
KAMAR class lists; manual students remain searchable by name. Each term week is
a row with weekday period marks, using only that student's matching classes and
timetable (or the tab's manual periods). Blank marks show **Not recorded**,
never an assumed absence; closures and unscheduled days are labelled separately.
Marks remain private to the signed-in Planner owner. Daily edits update the
student view immediately; **Refresh student attendance** reloads saved term data.

The Moderation **Marking Confirmation & Feedback** and **WHS Coversheet** contents
tabs label and open each record's respective form, independently of its marking
schedule. Existing record titles and linked Drive documents are not renamed by
these listings.
Confirmation & Feedback provides one downloadable blank template for all standards,
with separate student/standard forms listed below it. Create those forms from each
Internal Moderation student entry, then import a completed document or create one
in Drive. Assessment-level feedback remains accessible through Records; the shared
template does not merge, overwrite or delete existing records.
Marking Schedule uses the same workflow: one blank template for all standards,
followed by separate student schedules. Fill in each standard's own criteria;
existing standard-specific schedule instructions and criteria remain accessible
through Records → Marking Schedules and are still used when preparing student
schedules. No existing marking or linked documents are changed by the template.
In Marking Records, a green row labelled Complete means every assessment for
that standard has recorded moderation verification (the same rule as the
moderation task) and has results marked as loaded. Individual KAMAR checkboxes
are not used for this indicator. Missing or unreadable records are not marked
complete.
Marking Schedule requirements contain only the requirement text, evidence and
judgement; there are no per-requirement level dropdowns or grade ticks in the
form or newly generated documents. Set the overall grade manually under
**Marking decision**, including for Unit Standards. Historical requirement grades
remain in saved records, and older graded documents can still be imported.
**Email verifier** on Moderation's **Verifiers** tab asks
which assessment records to include, then prepares an editable Gmail draft with
existing Internal Moderation Drive links grouped by level. Student counts start
from distinct sample names per level and are editable; student names are not
included in the message. Review the recipient, subject, greeting, request and
signature before opening Gmail to send it yourself. Gmail uses plain-text headings
and links; rich formatting can be added there. Each selected record requires a
level and linked Drive sheet. Update those sheets first if their saved forms have
changed and ensure the verifier has Drive access. The app does not send emails,
change sharing or mark moderation complete. The temporary message editor is not
saved when cancelled or left.
The same tab stores a staff-shared verifier directory (name, school, position,
email, notes/reference and staff-recorded **NZQA Expert Moderator** designation).
**Email this verifier** prefills the recipient and greeting. **Moderation history**
shows explicitly linked Assessment Manager records across years and manual
older/external entries with year, department, standard/title, optional date and
notes. Linking one of your existing records saves the stable verifier ID and
contact fields after confirmation, preserving other content and moderation dates;
historical names are never matched automatically. On the Internal Moderation
Sheet, the verifier dropdown links the selected directory contact and fills
empty school and position fields; existing values are retained and flagged for
review if different. Previously saved names stay visible until a contact is
explicitly selected. The verification evidence location is filled from the
retention location and follows changes to it until the evidence field is edited;
existing manually entered evidence is preserved. Confirm the verification
evidence is actually stored there. A location alone does not confirm moderation.
Once the verifier name and date are recorded, Date sighted follows the earliest
KAMAR reporting date among named students, replacing any existing sighted date.
Confirm this is the actual date sighted. When no student reporting date is
available, the saved sighted date remains editable and is not cleared.
Undated linked records
remain awaiting moderation; preparing email never creates completion history.
Teachers see their own history/full forms; currently verified HoLAs can also read
full parent and student forms for their department, and ADMIN can read all.
Other owners' forms remain read-only; manual history is editable only by its
creator. Contacts and manual entries are revision-checked. Authority is fetched
from current Core/KAMAR leadership on each history/full-record request and fails
explicitly when unavailable. Migration `009_verifiers.sql` creates the contact and
manual-history tables in the existing Assessment Manager database.
When the Internal Moderation Sheet opens, each linked student's saved overall
grade and marker comments fill an empty marker grade and discussion field.
Existing entries are preserved; clear a field and reopen the sheet to refill it.
WHS Coversheet also provides one reusable blank template with separate student
sheets below it. Open a student's coversheet from that list; create their student
record through Internal Moderation first if needed. Existing assessment-level coversheets remain
available through Records; no declarations, results or Drive files are overwritten.

Before acceptance, back up the original Planner database, then check the new
page and `/teacher-planner/health` while signed in. Compare existing private
planner entries, attendance and duties against the original service. Verify
autosave, reload, staff/class lists, Google Calendar/Docs/Tasks and Drive Picker.
Do not edit the same planner in both services simultaneously; revision checks
still protect against stale saves. The original Planner regression suite runs
with `npm test --prefix src/legacy/teacher-planner`; PostgreSQL tests require an
isolated `PLANNER_TEST_DATABASE_URL`, never a production connection.

### Teacher Planner database regression gaps

The Phase 5 run on Node 22.23.4 skipped the following tests because their
disposable PostgreSQL connection variables were not set. These are unverified
database-backed paths, not evidence that the features fail:

| Test | Coverage not exercised | Risk while skipped |
| --- | --- | --- |
| `attendance.test.js`: PostgreSQL attendance | Private attendance persistence, revision conflicts, imports and Drive checkpoints. | Database-specific errors could affect saved marks or conflict handling. |
| `googleCalendar.test.js`: private Google API | Database-backed connection, owner isolation, token refresh, calendar selection, pagination and disconnect with a mocked Google provider. | Connection persistence or account isolation problems may go undetected; this is not a live Google test. |
| `planner.test.js`: standalone sign-in | Standalone Global Control return destination, session renewal and protected endpoints using a mocked identity provider. | Redirect or session regressions in the standalone deployment may go undetected. The embedded live sign-out/sign-in was tested separately. |
| `planner.test.js`: real database planner sections | Migrations, private section persistence, owner/admin isolation and revision conflicts. | Database-specific save, migration, privacy or concurrency failures may go undetected. |
| `teachingSessions.test.js`: PostgreSQL sessions | Teaching date and timing persistence, continuation, revision conflicts and separation of non-teaching sessions. | Reopened plans or suggested continuation may be incorrect, or session data may be mixed. |

The first four tests require `PLANNER_TEST_DATABASE_URL`; the fifth requires
`TEACHING_SESSION_TEST_DATABASE_URL`. Use only an isolated, disposable local
PostgreSQL database with permission to create and drop test schemas: these
tests run migrations and delete their test schemas. Never use production.
The separate pre-existing Moderation navigation test mismatch is tracked in
[issue #1](https://github.com/WHS-DTECH/WHS_APPSystem/issues/1); do not change
the navigation until its intended behaviour is clarified.

Phase 5 Trello integration is conditionally accepted pending ChatGPT's separate
verification of nightly DONE filing and the following morning's board state.

## Bus Controller

The handed-over student Bus Controller is served unchanged at `/bus-controller/`
(`src/legacy/bus-controller/public`, router `src/busController.js`). It still
uses its own Firebase project (`whsbuscontroller`) for routes, hazards and its
user records; nothing is copied into Core.

Migration 074 promotes the already embedded app from In Development to Modules
at `/bus-controller/`, preserving its assignments and separate Firebase data.
The public map, Westroad sign-in and their shared assets remain public; staff
pages and Firebase tokens retain their role checks. Deactivating the module
blocks staff access without taking the public map or Westroad sign-in offline.
The migration does not suspend any service or attest to production testing;
review the original service separately before changing it. For rollback, restore
the previous registry destination and project stage, and resume the original
service if needed. No Firebase data is moved.

| Who | How they get in | Page |
|---|---|---|
| Parents / public | No sign-in | `parent.html` view-only map |
| Westroad | Firebase email and password on `/bus-controller/` | `westroad.html` hazards |
| Bus Controller Lead Teacher (incl. principal@) | **Sign in with school Google** → `/bus-controller/staff` | `principal.html`, Westland High routes only |
| Bus Controller Tester (e.g. J_leaf) | School Google, own account | **View only** on every staff page: routes, Westroad hazards and users. Every save is blocked; a "View only" bar links the three pages |
| ADMIN | School Google | `admin.html` to manage Westroad accounts |

Assign the Lead Teacher and Tester roles for `bus-controller-app` at
`/admin/users`. There is no separate principal role. For staff,
`/bus-controller/api/firebase-token` checks the Global Control role on every
page load, writes `users/core-<Core user id>` in Firebase with that role and
`schoolId` `westland high school`, and returns a one-hour Firebase custom token.
Removing the role in Global Control sets the Firebase role to `none` at the
next attempt. Old Google/test sign-ins and the shared parent test login were
removed from the sign-in page.

Set `BUS_CONTROLLER_FIREBASE_SERVICE_ACCOUNT` to the service-account JSON key
(Firebase console → Project settings → Service accounts → Generate new private
key). Without it, staff sign-in shows "not set up yet"; public and Westroad
pages still work. Testers' saves are blocked in the page. To block them in
Firebase too, add `auth.token.busControllerRole !== 'tester'` to the `schools`,
`hazards` and `users` write rules in the Firebase console; staff tokens carry
that claim. For the tester to see the user list, the `users` read rule must
also allow `auth.token.busControllerRole === 'tester'`. On `westroad.html`, a
Westroad email/password login is left alone when Global Control has no Tester
role for the visitor.

Westroad (and any other off-site Firebase) accounts are added and removed by an
ADMIN following **Administration → Running Firebase – Off-site Users**
(`/admin/firebase-users`), which links straight to the Firebase console.
The same ADMIN-only page links to the International Firebase Authentication and
Firestore consoles. International remains a separate service until its
integration and identity mapping are complete; the links do not change accounts
or data. Access to the International project requires Firebase permissions.

The experimental `/international-parent/reports` endpoint is disabled by
default and supports only the isolated `whs-international-test` project. It is
not the International integration and must not be used to restore live access.
When enabled for synthetic testing, it checks a verified, non-school Firebase
account and an active `international_parent_links/<Firebase UID>` document.
Only submitted reports for its explicitly listed `studentIds` are returned;
the link and reports are read in the same Firestore transaction.
Links must be managed by trusted administrators, never by Firebase clients.
Firestore client rules must remain deny-all; the server's Firebase service
account bypasses those rules and must have only the permissions it needs.
The test-project endpoint has been exercised with synthetic verified, unlinked,
revoked and disabled Firebase accounts. A separate synthetic test used real
Firestore records to check two-child isolation, reviewed link approval and
revocation, and corresponding audit entries. That test simulated the school
session and parent token verification. This does not establish production
readiness: the complete integration still needs end-to-end testing.
The separately disabled test parent page at `/international-parent/signin`
requires `INTERNATIONAL_PARENT_API_ENABLED=true`,
`INTERNATIONAL_PARENT_WEB_ENABLED=true`,
`INTERNATIONAL_FIREBASE_PROJECT_ID=whs-international-test`, and the test web
API key in `INTERNATIONAL_FIREBASE_TEST_WEB_API_KEY`. The key must match the
verified test-key fingerprint in the server; a rotated key requires review
and a fingerprint update. Firebase web API keys are client-visible, not
service-account credentials. Do not configure the live project's key.
The browser sends the password directly to Firebase, keeps sign-in in memory,
offers password reset, verification email and refresh, and requests reports
only after email verification. This page is for test accounts only; it has not been
approved for production. A temporary test-project account received and completed
a real verification email; the page refreshed its verified state, and an
unlinked account was denied reports. This local test verified the Firebase
token signature but simulated the unlinked report lookup and did not check
revocation. The temporary account was deleted afterwards.

A separate isolated Render staging test used a real Firebase sign-in and
verification email. An unlinked parent was denied; after a temporary link was
created directly in test Firestore, the parent saw the linked child's submitted
synthetic report, but not that child's draft or another child's submitted
report. This did not test the staff link-review interface or a reviewed
real-world relationship. The temporary link, two additional report documents,
Firebase account and reader key were removed. The parent staging settings were
removed and the web-config endpoint returned 503; the user confirmed deleting
the downloaded key and known copies. The original synthetic report and parent
link were retained. This limited isolation check does not establish production
readiness.

Credential remediation, reviewed identity links, staff access, and a complete
International integration remain required before any cutover.

### International PostgreSQL staging

The International database is separate from Core and KAMAR. Configure
`INTERNATIONAL_DATABASE_URL` on the web service; do not point it at either
existing database. Firebase Authentication remains the sign-in provider for
external parents. The PostgreSQL migration does not delete Firebase records.

The new overview is disabled by default. From the deployed service shell, run
`node src/internationalMigrate.js`, then
`node src/internationalLegacyCapture.js capture` and
`node src/internationalLegacyImport.js`. Capture requires the existing,
dedicated live International Firebase reader and copies only selected fields
into the separate International database. It does not copy passwords.
Enable `INTERNATIONAL_POSTGRES_PROFILES_ENABLED=true` to review the staged
overview at `/international-school/postgres-students-view`. When the live
staff overview is enabled, it shows KAMAR profiles instead of the old list.
This only hides the list; it does not delete historical records or switch
student or parent access. Global ADMINs,
International Lead Teachers and International Teachers can select students
from KAMAR and review profiles. Staff may add a first and last name to the
separate International waiting list for students not yet in KAMAR; this does
not create a school account or grant access. Each time the overview opens, it
checks current KAMAR records and moves a waiting student to the KAMAR list only
when the normalized first and last names are unique in both lists. Ambiguous
matches stay on the waiting list for staff review. Removing a waiting entry
keeps an audit trail. Active Global ADMINs are emailed the names of waiting
students in a batch after one hour without a new addition (the scheduler checks
every five minutes). Entries already matched or removed are excluded. Failed
deliveries are retried; names are excluded from the central email log.
On opening a profile, the app automatically
links its school account only when the unchanged KAMAR school email uniquely
matches that current KAMAR student and one active Core account. If necessary,
it creates a Core account record for that email; Google school sign-in is still
required, and the Student role is synced from KAMAR at sign-in. Inactive,
ambiguous or differently formatted Core accounts remain unlinked for review.
Links are audited.
Profiles suggest historical records using names or recorded email even before a
school account is linked. Partial name matches are possible, so staff must
independently verify and tick each identity before linking it; manual search
remains available. Linking a historical identity copies its reports and active
parent links into staging; ambiguous identities must not be guessed.
The account-review queue excludes explicitly linked, unambiguous current KAMAR
students. It does not change Firebase review decisions or enable student sign-in.
Separate drafts for the same student and period remain separate records.
PostgreSQL report submission adds a submitted record without overwriting those
drafts; multiple submitted records for a period are flagged for staff review.
After report cutover and migration `012_draft_versions.sql`, students can save
incomplete answers as a draft for the open period. Each save retains a version;
the student and International staff can view its history. Historical drafts
remain separate and read-only, and parents can see submitted reports only.
Saving a draft does not submit it. Stale edits are rejected rather than
overwriting another version.

When staged profiles are enabled, the ADMIN-only Parent View student selector
uses the International KAMAR profiles. Before cutover, parent choices and
reports are resolved only through explicitly linked historical student IDs and
the live Firebase parent permissions; unlinked profiles have no parent options.
The marked test student uses its separately authorised Render parent link.
After cutover, Parent View uses the reviewed Render parent links and reports.

Do not enable `INTERNATIONAL_POSTGRES_REPORTS_ENABLED` or
`INTERNATIONAL_POSTGRES_CONTENT_ENABLED` during review. Before cutover, stop
all Firebase source writes, including the external International app and
audited staff/parent activity. Run
`node src/internationalLegacyCapture.js verify`, then
`node src/internationalCutover.js`. The latter checks the capture, imported
content, historical records, school accounts and parent links before marking
the database ready. If the source changed after capture or review remains
incomplete, do not switch access: reconciliation is not automated and must
be resolved without overwriting reviewed mappings. Once all checks pass and
the freeze remains in place, enable both report and content flags together
with the profiles flag and verify the deployed school and parent flows.
Changing back to Firebase after PostgreSQL writes have occurred requires
reconciliation; simply disabling the flags would omit those new writes.

With all source writes frozen, run
`node src/internationalLegacyReconcile.js <admin-core-id>` to reconcile newly
appended audit records, unchanged captured reporting settings with a new source version, and
changed account-review decisions if the staged decisions are untouched. It refuses
changed reports, content, parent links, deleted records or conflicting staged
reviews. Verify the source again and resolve any refusal before cutover.

An explicitly provisioned International test student uses migration
`011_test_students.sql`, a marked International-only profile and the normal
International report and parent-link tables. It does not create a KAMAR entry
or a Core Student role. Leave `INTERNATIONAL_TEST_STUDENT_ENABLED` unset unless
the test is needed; when enabled, `INTERNATIONAL_TEST_STUDENT_CORE_ID` and
`INTERNATIONAL_TEST_PARENT_UID` restrict it to the reviewed active Global ADMIN
and verified external parent. Removing the test flag disables their test access.
The test uses the real reporting window. Before cutover, that window is checked
in Firebase immediately before the Render write; the two databases cannot
commit atomically, so a concurrent window change can race that test write.
Test reports remain in Render and must be retained during cutover reconciliation.
Parent profiles remain behind the normal cutover flags.

Parent invitations and parent student profiles are separately staged behind
`INTERNATIONAL_PARENT_PROFILE_ENABLED=true`; leave it unset until the report
and content cutover above has completed. Apply all International migrations,
including `009_parent_authorised_email.sql`, before enabling PostgreSQL access.
After cutover, International Teachers, Lead Teachers and Global ADMINs can
verify a parent relationship, invite an external email and remove its access
from the student's profile. Firebase Authentication remains the external
parent identity provider. The authorised email must be verified and must
match the link before the parent can view linked students, their timetables
and submitted reports; changing the email requires a new reviewed invitation.
Existing imported links without a recorded authorised email retain their
previous access rules. Invitations use Firebase account creation and password
reset links plus the configured Gmail sender. Verify the dedicated Firebase
service account has the necessary Auth permissions and test invitation delivery
with an approved test account before enabling the feature. If delivery fails
after a link is saved, staff can retry the invitation.

`INTERNATIONAL_PARENT_GOOGLE_ENABLED=true` adds Google sign-in for external
parents alongside email/password. Enable the Google provider and authorize the
app's domain in the International Firebase project first. Google sign-in does
not itself authorize student data: Firebase identity, verified email and the
existing parent link are still checked. School-domain users continue to use
school sign-in. Existing accounts must use their original sign-in method if
Firebase reports a provider conflict.

`INTERNATIONAL_WAITING_PARENT_INVITES_ENABLED=true` enables parent registration
on the profile of a waiting student, independently of report cutover. Apply
International migrations first and verify Firebase Auth user lookup, creation
and password-reset-link permissions and Gmail delivery. A waiting registration
records the independently verified relationship in the International database
but does not grant student-data access. If KAMAR later matches the student,
staff can open the retained waiting record from the KAMAR profile. After the
report/content cutover, staff must independently confirm the match before
linking each registered parent to the KAMAR student. The waiting student
cannot sign in without a school account.

The previously identified unassigned historical draft must remain unassigned
and inaccessible to parents during reconciliation; do not guess its owner.
The staging helper accepts only an unsubmitted draft whose historical owner
does not exist in the capture; it preserves the source and records the actor.
Before cutover, a Global ADMIN can stage a reviewed draft with
`node src/internationalUnassignedDraft.js <historical-report-id> <admin-core-id>`.

On 12 December 2026, the live project's active Firestore ruleset was inspected
in Google Cloud and denies all client reads and writes. This does not restrict
privileged server or administrator access and is not an end-to-end access test.

On 12 December 2026, the live International Firestore database was configured
for daily backups with 30-day retention. A refresh at approximately 4:30 PM
NZDT that day still listed no completed snapshot; a further refresh around
5:03 PM also showed none. Verify a successful backup
and its snapshot and expiration times before relying on it for recovery.
Backups remain in the database's US location, may contain historically stored
passwords, and incur storage and restore charges.
They do not include Firebase Authentication or Firestore Security Rules, which
require separate recovery arrangements. Do not copy production data into the
test project.

On the same day, an approved one-off export of all collections completed at
5:04 PM NZDT in the private recovery bucket, reporting 56 documents. Public
access is prevented, but project owners, editors and viewers can access bucket
objects. The export may contain historically stored passwords, may not be a
consistent snapshot if writes occurred, and excludes Firebase Authentication,
Security Rules and index definitions. At 5:26 PM NZDT, an import into the
separate `international-recovery-check-20261212` database succeeded and
reported 56 documents, matching the export operation's count. This is an
import check, not a document-by-document comparison or a verified scheduled
snapshot. The recovery database's client rules deny reads and writes, but
privileged project and server access still applies.

A read-only aggregate query of the live `users` collection at approximately
5:15 PM NZDT reported 13 records, including 12 with a non-null `password`
field. It did not inspect the values, count null fields, or check other
collections. At approximately 5:33 PM NZDT, the user ran the approved
remediation: an atomic commit removed `password` fields from 12 live `users`
documents, and a subsequent scan found no such fields in the 13 documents.
The commit used update-time preconditions and did not change Firebase
Authentication. This does not establish whether passwords exist elsewhere,
reset potentially exposed credentials, or remove passwords from the earlier
export or recovery database.

A read-only comparison on 12 December 2026 matched all 12 recovery `users`
records with non-null password fields to Firebase Authentication accounts;
all 12 accounts were enabled. The comparison did not examine password values
or establish whether the credentials were changed after the export. No
Authentication accounts were modified, so credential remediation remains
necessary.

The separately disabled `INTERNATIONAL_ACCOUNT_REVIEW_ENABLED` test feature
adds `/international-school/account-reviews` for Global ADMIN and authorised
International Lead Teachers and Teachers. It reads explicitly queued Firebase
UIDs from `international_account_reviews`, displays the Firebase account and
selected historical identity fields, and saves the teacher's current student,
former student, parent or caregiver, other, or needs-further-review decision.
The review queue loads when the page opens and can be reloaded if needed.
Each confirmed decision checks the loaded document version and atomically
records an audit entry in `international_account_review_audit`. Decisions do
not modify accounts, passwords, links, or reports and do not resolve credential
remediation. On 12 December 2026 the user approved and ran an atomic setup in
the live International database: seven pending queue entries were created
and verified, using only the selected account IDs and a pending decision. No
existing accounts or records were changed. Do not copy production identities
into the test project. The wider International integration remains restricted
to the test project.

A separate, disabled-by-default live account-review route can be enabled with
`INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED=true` and Render's GCP workload
identity federation. Set `GCP_WORKLOAD_IDENTITY_PROVIDER` to the approved
provider resource name and `GCP_SERVICE_ACCOUNT_EMAIL` to
`international-account-review@whsinternational.iam.gserviceaccount.com`.
Set `GOOGLE_CLOUD_PROJECT=whsinternational` so Google authentication does not
need additional project-lookup permissions. This is a process-wide setting;
check other integrations before changing it.
Render generates the credential configuration and
`GOOGLE_APPLICATION_CREDENTIALS`; do not set that variable manually. The app
uses Application Default Credentials and pins Firebase to `whsinternational`.
The Google workload identity provider and service-account impersonation must
be restricted to the production WHS_APPSystem service. It exposes only the
account-review page and its queue and decision endpoints, rechecking Global
ADMIN or International Lead Teacher or Teacher access on every request. It
does not enable the other International routes. The approved custom role
grants the dedicated service account Firebase Authentication user-read and
Firestore read, create and update permissions across the project; these
permissions are broader than the application's review operations. Review and
explicitly approve federation, its access grants, Render configuration and
deployment before enabling the route. On 12 December 2026 the live route was
enabled after approval. A Global Administrator loaded all seven queued
accounts, and a signed-out request to the queue was denied. Access with a
signed-in unauthorised school account and live decision saving have not been
verified.

The `INTERNATIONAL_STUDENT_IDENTITY_REVIEW_LIVE_ENABLED`
flag enables student identity review for the same authorised
staff and keyless account. It also requires
`INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED=true`. It compares an exact school
email and International Firebase UID with the Core account, current KAMAR
student details, historical International record and existing identity links.
Missing or ambiguous matches require review; the page never creates or
changes links while the separate live change flags below are disabled. On
12 December 2026 this feature was enabled after approval.
An administrator opened the live page and checked a nonexistent school email
and UID; Core, KAMAR and International each returned no matching record.
Signed-out lookup was denied. A matching student comparison and a signed-in
unauthorised school-account check remain unverified. It does not enable
student reports or external parent access.

The `INTERNATIONAL_STUDENT_IDENTITY_LINK_WRITE_LIVE_ENABLED`
flag enables live student link approvals. It requires both live review flags
above, the separately disabled revocation flag below and the same authorised
staff. Approval requires a fresh, session-bound
review, an active Core Student account, a unique complete current KAMAR match,
an active historical International student, no conflicting links and an
explicit independent identity-verification attestation. KAMAR status does not
prove that the International record belongs to the student. Core and KAMAR
are rechecked before the Firestore transaction; cross-database checks are not
atomic. Firestore rechecks the historical record and both link indexes and
atomically creates or updates both indexes and creates an audit entry. The existing Firebase UID
and reports are unchanged. The audit is not tamper-proof against privileged
Firebase administrators.

The `INTERNATIONAL_STUDENT_IDENTITY_LINK_REVOKE_LIVE_ENABLED`
flag enables correction of an existing link after an authorised staff member
reviews the exact pair and explicitly confirms revocation. Both reciprocal
indexes must agree; Firestore checks the reviewed state and atomically marks
both indexes inactive and creates an audit entry. The Firebase account, historical
record and reports are not deleted. A missing school account or International
record does not prevent review of a matching link. Conflicting or incomplete
indexes require separate investigation; they are not automatically repaired.
Each change updates the link revision, so an earlier review cannot be reused
after an approval and revocation. A later independently reviewed approval may
reuse inactive index records; the audit retains the earlier decision.
Revocation can remain available while approvals are disabled. Revoking a link
also stops access dependent on that link if student access is later enabled.

The live change flags were enabled on 12 December 2026 with approval; no
student link is created merely by enabling them. On that date a direct project role
lookup showed the dedicated service account has the `internationalAccountReview`
custom role, whose listed permissions include Firestore read, create and update
but not delete. Correction no longer requires delete. This role listing does not
verify effective permissions or conditional/inherited grants. Test complete
authorised and unauthorised flows, including correction, in isolation and
obtain separate approval for live IAM changes. This
feature does not itself enable student or parent access.

The `INTERNATIONAL_STAFF_READ_LIVE_ENABLED` flag enables a read-only reports
and student overview for Global ADMIN and authorised
International Lead Teachers and Teachers. It also requires
`INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED=true` and reuses the dedicated
keyless identity. It exposes students, a reporting tracker, and reports
including drafts; that flag alone does not enable reporting-period changes,
student submissions or parent access. Report queries select only report fields rather
than unrelated document fields. On 12 December 2026 the flag was enabled in
production with approval. The environment-updated deployment went live,
`/healthz` returned 200, and signed-out requests to the staff APIs and scripts
returned 401; the two staff pages redirected to school sign-in. An authorised
school user confirmed that both views loaded. Signed-in unauthorised
school-account access still needs live verification; test-project results and
signed-out checks do not prove that flow.

The separate `INTERNATIONAL_REPORTING_PERIOD_MANAGEMENT_LIVE_ENABLED`
flag enables staff-controlled opening and closing of live reporting periods.
It requires the live staff-read and account-review flags, rechecks staff roles,
and uses the existing version-checked transaction and audit. It was enabled
with approval on 12 December 2026. Live write permissions and end-to-end staff
access have not yet been verified. An authorised staff session loaded the
reporting-period controls without changing the period.

On 12 December 2026 a uniquely named fictional student was used to test the
shared link transaction against the separate test project's real Firestore.
Approval, inactive correction, denial by the student report reader,
reapproval and stale-review rejection passed. The test's own student, index
and audit records were removed and their absence verified. This directly
tested transaction and reader functions, not a deployed browser session,
live permissions or the seven teacher review decisions.

For the remaining Information, Activities and Calendar integration, the
intended translation workflow is local automatic translation with staff review
before publication. This workflow is not implemented or validated; do not send
page content to the original external translation service.

On 12 December 2026, a local Windows benchmark used Transformers.js 4.3.2 and
the q8 ONNX conversion `Xenova/m2m100_418M` to translate one fictional sentence
into French, Japanese and Arabic. Node 22.14.0 used one ONNX thread: model
loading, including downloading, took 222 seconds; the three translations took
1.5-1.8 seconds each. Process RSS was 1,086 MiB after loading and peaked at
1,614 MiB during the translations. The encoder and merged decoder files totalled
632 MB. The upstream [M2M100 model card](https://huggingface.co/facebook/m2m100_418M)
lists an MIT licence and covers the configured languages; the
[conversion card](https://huggingface.co/Xenova/m2m100_418M) identifies its base
model but does not state a licence. Confirm conversion provenance and licensing
before deployment. The small synthetic sample does not establish translation
quality or cover all languages.

This Windows result is not a Render benchmark. It substantially exceeds the
staging free instance's 512 MB memory limit and leaves uncertain headroom on
the production 2 GB service shared with the rest of the app. Do not deploy this
model into either service without representative platform-specific resource
tests and a safe resource plan. A smaller model or separately sized private
worker may be needed; staff review must precede publication.

A second local Windows test used the smaller q8
[`Xenova/opus-mt-en-ROMANCE`](https://huggingface.co/Xenova/opus-mt-en-ROMANCE)
conversion, whose [upstream model card](https://huggingface.co/Helsinki-NLP/opus-mt-en-ROMANCE)
lists Apache 2.0 and requires target-language prefixes. With Transformers.js
3.8.1 and one ONNX thread, a warm-cache load took 1.0 seconds; a single
fictional sentence took 0.3-0.4 seconds each in French, Spanish, Italian and
Portuguese. Process RSS rose from 387 MiB after loading to a 571 MiB peak.
Those are isolated Windows measurements, not Render capacity or quality
validation. The model covers only four configured languages, and its
conversion's licensing still requires verification.

The test emitted a Marian tokenizer support warning. With Transformers.js
4.3.2, the same language prefixes were echoed in the output and all four
results appeared Portuguese instead of their requested languages; 3.8.1
produced the requested languages for this one sentence. Do not treat either
version as validated for production: language targeting, tokenizer behaviour,
coverage, model quality and service-wide resource limits need further testing.

For isolated test-project use, `INTERNATIONAL_CONTENT_REVIEW_ENABLED=true`
and `INTERNATIONAL_SCHOOL_API_ENABLED=true` enable the staff page
`/international-school/content-view`. Authorised International staff can
inspect test Information, Activities and Calendar content and stored
translations. Missing translations fall back to English; historical translations
are not necessarily reviewed. With `INTERNATIONAL_CONTENT_WRITE_ENABLED=true`,
Global ADMIN, International Lead Teachers and International Teachers can
confirm test content additions, edits, deletions and (except calendar) ordering
changes. Each change rejects an outdated document version and records an audit
entry in the same Firestore transaction. The audit is not tamper-proof against
privileged Firebase administrators. Changing English text preserves existing
translations but marks them stale; staff must not treat them as reviewed.
With the additional `INTERNATIONAL_CONTENT_TRANSLATION_REVIEW_ENABLED=true`
flag, authorised staff can manually save a translation draft and separately
confirm approval of the saved draft. Drafts do not change saved translations;
approval copies the draft into the test translation and atomically audits the
action. Review is tied to both the source and translated text. Source edits,
including calendar date changes, invalidate approvals and mark drafts stale;
historical translations are not automatically approved. Staff must reload
after a conflicting document change. Test writes require appropriate
test-project Firestore permissions. On staging, an ADMIN session saved a
fictional French draft for one Information item; the page displayed the draft
and continued to show the existing translation as unreviewed. The test
Firestore audit listing showed a confirmed French `translation-draft` entry,
followed by a confirmed `translation-approve` entry for the same item. After
approval, the page displayed the new French translation as reviewed. This
checks one fictional Information item and does not establish production
readiness. Automatic translation is not implemented.

The separate, default-off `INTERNATIONAL_CONTENT_REVIEW_LIVE_ENABLED` prepares
a read-only staff preview of live Information, Activities and Calendar. It also
requires `INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED` and the dedicated live
identity. It does not enable content edits, translation approval or student
and parent content access. With explicit approval, this preview was enabled on
12 December 2026. The deploy went live, health returned 200, signed-out
requests were denied, and an authorised staff session loaded all three content
types. No content was changed. This does not verify signed-in unauthorised
access or resolve the incomplete organisation policy check described below.

Separate default-off `INTERNATIONAL_CONTENT_WRITE_LIVE_ENABLED` and
`INTERNATIONAL_CONTENT_TRANSLATION_REVIEW_LIVE_ENABLED` flags prepare staff
editing and translation review for live content. Both require the live preview;
translation review also requires live content writing. They reuse the
version-checked, confirmed and audited transaction described above. These
flags do not enable audience access. With explicit approval, both flags were
enabled on 12 December 2026 despite incomplete effective-permissions
information. Render reported the deployment live; an authorised staff
session loaded live Information and displayed the editing and translation
review controls. No content was changed, so live writes and effective
Firestore write permissions remain unverified. Signed-in unauthorised access
also remains unverified.

The separately disabled `INTERNATIONAL_AUDIENCE_CONTENT_ENABLED=true` flag
adds read-only Information, Activities, Calendar and the original school map to
the existing parent and student pages. The user confirmed the original map is
current on 12 December 2026. The app serves the map through authenticated
routes, not its public static directory, and it can be opened for zooming.
The map asset is also in this public Git repository, as it was in the original
International repository, so the file itself is not confidential.

On 12 December 2026 the user confirmed that International staff had reviewed
the live English content and approved sharing Information, Events and
Activities with all International audiences. These shared, read-only pages
and the map are available to active school users assigned the app and verified
parent accounts; administrators can open them in Student or Parent View
without selecting a student or parent. They do not expose personal reports,
translation drafts or review metadata. Only translations reviewed against the
current English source are shown; other languages fall back to English.
`INTERNATIONAL_SHARED_CONTENT_DISABLED=true` disables the shared content
pages and API without affecting the map or reports. The separate legacy
`INTERNATIONAL_STUDENT_CONTENT_LIVE_ENABLED` and
`INTERNATIONAL_PARENT_CONTENT_LIVE_ENABLED` flags continue to gate their
identity-linked audience APIs. Real parent and student end-to-end access has
not yet been verified.

On 12 December 2026, an isolated staging ADMIN session tested synthetic
Information, Activities and Calendar entries against test Firestore. Content
creation, editing, Information ordering and deletion were checked, including
the corresponding audit records. A fictional French translation was seeded
directly in test Firestore; after a simulated fresh baseline, an English edit
preserved it and marked it stale. An edit using the previous document version
was rejected. This did not test automatic translation or all staff roles.
On 21 December 2026, with explicit approval, the test project's
`international-parent-reader` principal's Cloud Datastore User role was
removed; its Cloud Datastore Viewer and Firebase Authentication Viewer roles
remain. Test writes using that identity require separately approved access.
The temporary test credential, staging settings and synthetic content remain
pending separately approved cleanup.

The experimental `/international-school/reports` endpoint is also disabled by
default and restricted to the test project. With `INTERNATIONAL_SCHOOL_API_ENABLED`
set to `true`, it rechecks the signed-in school account and permits only Global
ADMIN, International Lead Teachers and International Teachers to read test
reports, including drafts. This staff endpoint does not provide report editing.
The `/international-school/reports-view` page uses the same test-project and
staff-role checks and loads reports only when requested.
Its read-only current-period tracker lists active historical students as
submitted, not submitted, or needing review when report records conflict or
have an invalid submission status. It does not create placeholder reports or
verify that historical students have an active Global Control identity.
An isolated staging test with a real school sign-in and staging ADMIN role
loaded one existing synthetic report. The temporary staff settings and reader
key were removed and the staff endpoint was verified disabled. Staging uses
separate Core and KAMAR fixture databases, so this does not verify production
roles or access to production data.

The separately disabled `INTERNATIONAL_REPORTING_PERIOD_MANAGEMENT_ENABLED`
flag adds test reporting-period controls to that page. Global ADMIN,
International Lead Teachers and International Teachers can explicitly confirm
opening or closing a period. A change rechecks the reviewed Firestore document
version and atomically records an audit entry; an already-open period must be
closed before another is opened. Opening does not create empty reports or
notify students. The audit is not tamper-proof against privileged Firebase
administrators. Test changes require Firestore write permissions for the test
service account; do not grant them to the live project for this test feature.
Transaction mocks, a synthetic browser session and a direct synthetic test
against the test project's real Firestore exercised these controls. The real
Firestore test used a separate configuration document and checked opening,
closing, audit timestamps, stale and invalid state, competing changes, audit
creation failure atomicity and preservation of unrelated configuration fields.
It did not access the reports collection or change the shared reporting
configuration. Synthetic documents and temporary test credentials and write
permission were removed afterwards. It did not test a real school session or
the deployed interface.

For the same authorised staff, `INTERNATIONAL_STUDENT_DIRECTORY_ENABLED=true`
adds a searchable, read-only student overview at
`/international-school/students-view`. It reads only student names, email
addresses, active status and original Firebase IDs; it does not fetch or
display stored passwords. School sign-ins remain managed by Global Control.
The overview is disabled by default and restricted to the test project; it
does not create, disable or change student accounts.

For the same authorised staff, the independently disabled
`INTERNATIONAL_STUDENT_IDENTITY_REVIEW_ENABLED` flag enables the
`/international-school/student-identity` test page and
`POST /international-school/student-identity-review`. They compare an exact
school email with an exact historical Firebase student UID and show existing
test link state. They also look up that email in the current KAMAR student
details, showing the student ID and name for a unique complete record or
flagging missing, incomplete or ambiguous results. KAMAR is read-only and
remains in its separate database; an unavailable directory makes the review
unavailable. The KAMAR record confirms current student status, not that the
selected International record belongs to that student. Ambiguous school
accounts are rejected; neither names nor emails create links automatically.
Historical records and recorded roles are not proof of identity.

The separately disabled `INTERNATIONAL_STUDENT_IDENTITY_LINK_WRITE_ENABLED` flag
permits Global ADMIN, International Lead Teachers and International Teachers to
approve or revoke a link after a fresh session-bound review and confirmation.
Approval additionally requires an explicit independent-identity-verification
attestation, an active Core account with a recorded Student role, and an active
historical student record. Two Firestore link indexes enforce one-to-one
matching; both indexes and the audit entry are changed in one transaction.
Revocation can still be reviewed if the original account or record is missing.
The Core account is rechecked immediately before the Firestore transaction, but
the two databases cannot be checked atomically. Future student access must
recheck current Core eligibility and both link indexes on every request.
The audit is not tamper-proof against privileged Firebase administrators.
Test writes require appropriate test-project Firestore permissions for the
service account; do not grant them to the live project for this test feature.
Synthetic tests against the isolated project's real Firestore exercised
approval, both indexes and audit entries, stale and conflicting reviews,
revocation, inactive students and concurrent competing approvals. The
synthetic records were removed afterwards. These tests called the transaction
functions directly; they did not test a real school session or the deployed
interface.
The separately disabled `/international-student/` test page lets an active
Global Control student with an approved test identity link view their own
submitted history. It requires `INTERNATIONAL_SCHOOL_API_ENABLED=true` and
`INTERNATIONAL_STUDENT_REPORTS_ENABLED=true`, as well as the test project.
Every request rechecks the Core Student role and active account; report reads
and writes also check both Firestore link indexes and the active historical
student record. Core and Firestore checks cannot be atomic.

`INTERNATIONAL_STUDENT_REPORT_WRITE_ENABLED=true` separately enables test
submissions. The server checks the existing staff-controlled reporting window,
preserves the original Firebase student ID, and atomically rejects closed or
changed periods, conflicting records and duplicate submissions, including a
matching historical report stored under another document ID. Submitted
reports remain visible to explicitly linked parents through the parent test
endpoint. A synthetic test against real Firestore checked submission and
history, student and parent report isolation, duplicate and concurrent
submissions, changed or closed periods, revoked links and inactive students.
The test used a separate synthetic reporting configuration and simulated the
Core account and school session; it did not test a real Global Control student
session, parent authentication or the deployed service. Its synthetic records
were removed. Both student flags default off; do not enable live access before
the outstanding privacy remediation and end-to-end review.

The `INTERNATIONAL_STUDENT_REPORTS_LIVE_ENABLED` flag enables the same student
report reader for the live International database
using the dedicated keyless identity and also requires
`INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED=true`. The separate
`INTERNATIONAL_STUDENT_REPORT_WRITE_LIVE_ENABLED` flag enables submissions.
Test flags cannot enable live content or submissions. Both live student flags
were enabled with approval on 12 December 2026. The environment-updated deploy
went live; health returned 200, signed-out student pages redirected to sign-in,
and signed-out student APIs and reporting-period access returned 401.
Real student and teacher write flows, signed-in unauthorised access and
credential remediation remain unverified.

For synthetic test-project review only, the independently disabled
`INTERNATIONAL_LINK_REVIEW_ENABLED` flag also enables the admin-only read-only
`POST /international-school/parent-link-review`. It requires the school API
flag and exact parent and student Firebase IDs in JSON. It returns the parent
Firebase account status, historical parent role, selected student identity fields and current link,
without returning passwords or changing any records. Existing student fields
are unverified historical data, not proof of a relationship. Staff must verify
the relationship independently; this endpoint does not suggest matches or change
links. A deleted parent account is shown as null so existing links can still be
reviewed for revocation.

The separately disabled `INTERNATIONAL_LINK_WRITE_ENABLED` flag adds a
10-minute, session-bound `reviewToken` to the review response. A school
Global ADMIN or International Lead Teacher may then
send JSON to `POST /international-school/parent-link-change` with that token,
`action` of `approve` or `revoke`, and `confirmed: true`. Approval additionally
requires `relationshipVerified: true`: this is the staff member's explicit
attestation of independent verification, not an automatic identity match.
Approval requires a verified, enabled non-school parent account and an active
student record. An existing parent user document must have role `parent`.
Revocation works even if the parent account was deleted. A link that no longer
matches the review, an expired token or a changed staff role prevents a change.
Approval also rechecks the parent and student details; approving an inactive
link cannot reactivate other children.

The equivalent live review is available from International Settings to Global
ADMINs and International Lead Teachers only. All parent-link review and change
routes enforce those roles on every request. It is separately gated by
`INTERNATIONAL_PARENT_LINK_REVIEW_LIVE_ENABLED` and
`INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED`. Live changes additionally require
`INTERNATIONAL_PARENT_LINK_WRITE_LIVE_ENABLED`. Both live parent-link flags
default off. The read-only review was enabled with explicit approval on
12 December 2026 after prior successful live Auth and Firestore reads. Google's
Policy Troubleshooter found an allow policy for `firebaseauth.users.get`, but
its overall result was Unknown because organisation Principal Access Boundary
policies were not visible; effective permissions were not fully verified.
After deployment, health returned 200, signed-out review requests were denied,
and an authorised staff review of nonexistent IDs returned no accounts or link
and confirmed changes were disabled. With separate approval, link writes were
enabled on 12 December 2026 despite incomplete effective-permissions
information. After deployment, an authorised staff review of nonexistent IDs
returned no accounts or link and did not offer approval. No real link write or
signed-in unauthorised access was tested; effective write permissions remain
unverified. Live and test reviews use separate session tokens and the same reviewed transaction;
the teacher must independently verify each relationship. These flags do not
enable parent sign-in or parent report access. No live parent links have been
created or changed as part of this preparation.

Live parent sign-in and submitted-report access are enabled by approved
production configuration.

On International pages, Global ADMINs can use the site's role-view menu to
open the International ADMIN, Teacher, Student and Parent dashboards.
Teacher and Student views change the dashboard presentation, not the
administrator's permissions. Global ADMINs can select an International student
in Student View to see their available profile and submitted and draft reports
read-only; passwords and other unprojected database fields are not returned.
Parent View shows the dashboard immediately and lets an administrator select a
student, then a verified parent with an active link. If several parents qualify,
the administrator must choose one. The resulting read-only view shows the
selected parent's submitted reports and does not sign in as that parent.
Student selections and list access are recorded in International Firestore's
`international_student_view_audit` collection; parent selections and
parent-specific data reads use `international_parent_view_audit`. If auditing
fails, access fails closed. Parent verification and the selected student's
active link are rechecked, including inside the report read. Both views expire
after 15 minutes and are tied to the administrator's school session. Live
audit-write permissions and real student/parent previews require verification.
`INTERNATIONAL_PARENT_API_LIVE_ENABLED` independently gates the live bearer
API and requires `INTERNATIONAL_ACCOUNT_REVIEW_LIVE_ENABLED`. The sign-in page
also requires `INTERNATIONAL_PARENT_WEB_LIVE_ENABLED` and
`INTERNATIONAL_FIREBASE_LIVE_WEB_API_KEY`. Its key fingerprint is pinned to
the configuration found in the original International web service, which was
confirmed against the live Firebase web app before activation. Test flags and keys
cannot activate the live API. Tokens are verified with revocation checks;
only verified external accounts with a staff-approved active link can read
submitted reports. Parent sign-in includes a user-initiated password reset
option, but no password was reset in preparing it. The live parent API and web
flags required explicit approval before enabling. After deployment, the parent
sign-in page initialized, its web configuration returned HTTP 200, unsigned
report requests returned HTTP 401, and the health check returned HTTP 200.
No actual parent sign-in or report access was tested. Credential remediation,
effective permissions, family-link review and real end-to-end testing remain
outstanding.

The International App menu and Launchpad card use the existing module access
check before opening the public `/international/` sign-in homepage. Parents
sign in there using Firebase; students and staff choose the school account
option, which uses Global Control and checks module access before opening
the International dashboard. The dashboard links to the available existing
reporting and review pages; those pages independently enforce their own
authorisation and feature flags. School reports and the student overview
load when opened, and Information, Activities, Events and the school map have
their own dashboard views. Parents use the same dashboard within their
in-memory Firebase session; signing out clears its report and content views.
Parent sign-in can be unavailable without blocking the school account option.
The layouts are adapted from the original site, but the original workflows
are not yet fully restored. The language setting is stored in this browser and
selects available reviewed content translations; it does not yet translate
the whole interface. Shared audience content is read-only; reports retain
their separate identity, link and live feature checks.

Each successful change and its audit entry in `international_parent_link_audit`
are committed together in one Firestore transaction. Audit entries contain the
staff user ID, parent and student IDs, action, previous and new link state,
confirmation and server timestamp. The service account can modify Firestore,
so this is not a tamper-proof audit log. A test-only interface is available at
`/international-school/parent-links` when the school and review flags are
enabled; writing additionally requires the write flag. Sign in with an
authorised school account first. The API link workflow has been tested with
synthetic accounts and real Firebase Auth lookups and Firestore transactions;
the school session and parent token verification were simulated, and no
verification email was sent. The interface was separately tested in a browser
with synthetic data. A later isolated Render staging test used a real school
sign-in and an email-verified test parent account to review, approve and revoke
a link to one synthetic student. The relationship attestation was simulated,
not evidence of a real family relationship. Both audit entries were inspected;
the revoked link was inactive with no student IDs. This test did not verify
report access after revocation or production roles.

The temporary student, parent link, audit entries, Firebase account and
service-account key were removed, and the reader's temporary write role was
removed while its original viewer roles were retained. The user confirmed
deleting the downloaded key and copies and removing staging settings. After
deployment, the staff link page, parent sign-in, web configuration and parent
reports endpoints returned their expected disabled responses. The original
synthetic parent link and report were preserved. Full end-to-end testing and
production privacy and security remediation remain outstanding. The APIs
require appropriately scoped Firebase Authentication user-read and Firestore
permissions. Keep the test flags off outside isolated synthetic testing. Do not
enable live parent flags without explicit approval or relax the live deny-all
rules.

## Workshop module

The Workshop is the legacy Workshop site (public/workshop, legacy API in src/legacy/workshop) under /workshop, using the Google login. Admins and users given the Workshop Lead Teacher hub role (assign at /admin/users) can upload worksheets, lesson notes and planners; signed-in users can upload activities. Existing data is copied once from INTEGRATION_WORKSHOP_DATABASE_URL (guarded by workshop_legacy_import); new data goes to DATABASE_URL. Suggestion notification emails are sent through the framework's Google Gmail API (GOOGLE_GMAIL_* variables) to Admins and Workshop Lead Teachers; SITE_URL is used in the email links.

## Food Room module

Food Room Lead Teacher additionally receives the module-local legacy `admin` role,
and Technician also receives the legacy `teacher` role so its controls match
Teacher. Neither mapping grants any global or other-module role. Current module
roles are checked before using the short legacy-role synchronization cache.

The homepage recipe gallery reports failed requests with a Retry button instead
of remaining on "Loading recipes". Weekly booking errors are shown separately
and do not hide successfully loaded recipes. An HTTP 502 HTML response from
Render is a service/gateway failure, not proof of a disconnected legacy database;
check the main service's Render deployment/runtime logs before changing DB URLs.
The recipe `display-table?fields=summary` query selects only gallery metadata.
Stored base64 images are served individually by
`/food-room/api/recipes/display-table/:id/image.jpg`, preserving the selected
primary image and original image data without embedding every image in one
large JSON response. Full recipe/detail responses are unchanged.

The Food Room is the legacy recipeCalculator site (public/food-room, legacy API in src/legacy/food-room) under /food-room, using the Google login. The legacy tables live in the ood_room schema (migration 014) and existing data is copied once from INTEGRATION_FOOD_ROOM_DATABASE_URL (guarded by food_room_legacy_import); new data goes to DATABASE_URL. The app's roles are mirrored into the legacy role tables on each request: ADMIN -> admin, Food Room Lead Teacher hub role -> lead_teacher, Food Room Technician hub role -> technician, Teacher/Staff -> teacher, Student -> student (assign hub roles at /admin/users). Emails (suggestions, weekly digest, place order, shopping reviews) are sent through the Google Gmail API (GOOGLE_GMAIL_* variables) with a [Food Room Hub] subject prefix. Food Room specific variables: PLACE_ORDER_* (pilot recipient, admin copy, Tuesday cron, Google form/sheet URLs), GOOGLE_CREDENTIALS, GOOGLE_TOKEN_JSON, GOOGLE_OAUTH_REDIRECT_URI and GOOGLE_PLANNER_* (planner sync), WEEKLY_DIGEST_CRON, SUGGESTION_NOTIFY_TO and SITE_URL. The Puppeteer recipe extractor pages need the optional puppeteer package.

Food Room recipe submissions and adjustments require sign-in. Booking and inventory
changes require a staff role and the corresponding Food Room permission; other
recipe and upload changes require the add-recipes permission. Raw recipe file
identifiers must be positive numeric IDs. Students can change photos on their own
pending Food Truck recipes; staff recipe editors can manage other recipe photos.
Aisle, brand and department
administration requires an administrator or Food Room lead teacher.

### Food Room Google permissions review

**Pending an isolated Google test user.** Do not use either operational school
account for OAuth testing or change or revoke its existing Google grants,
credentials or connections. Do not create another permanent Google project.
The current planner connection requests full `drive` and `documents` scopes.
Google documents `drive.readonly` as sufficient for both the Docs
[`documents.get`](https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/get)
and Drive [`files.export`](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/export)
operations used by planner sync. This scope permits reading all files accessible
to the consenting user, not just the planner, and is a restricted scope; it is
a candidate, not an approved or tested production replacement.
`drive.file` limits access to files explicitly opened or shared with the app,
but also permits modifications to those files and may require a file-selection
workflow; it has not been tested for this integration.

An earlier synthetic service-account test using both `drive.readonly` and
`documents.readonly` read and exported a test document and was denied a Docs
write. It did **not** test a user OAuth flow, the single-scope candidate,
refresh-token handling, or complete Food Room sync. The temporary test account
sharing was removed. The test did not change production Food Room tokens.

Before any production change:

1. Use an isolated Google user without an existing WHSAPPSystem authorization,
   with access only to synthetic documents and no Cloud IAM role. Obtain any
   required Workspace consent approval. If needed, use a temporary OAuth
   client in the existing WHSAPPSystem project and isolated token storage; do
   not use live Food Room tokens, data, or the International test project.
2. Verify consent and the actual granted scopes, document read, DOCX export,
   complete planner parsing/sync against synthetic data, denied write access,
   and access-token refresh using the new refresh token. Verify behavior after
   restart and test failures and recovery. Remove the temporary client's
   credentials and the test user's grants and tokens after testing; verify
   cleanup. Never revoke an operational user's grants as test cleanup.
3. Inventory the production account's other authorizations and dependencies,
   and agree a maintenance window, rollback and explicit approval. Google
   warns that [token revocation](https://developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke)
   can invalidate that user's grants and tokens for all clients in a project.
   Do not assume a separate client isolates a shared user's existing grants.
4. First fix and test the connection transition: `GOOGLE_TOKEN_JSON` takes
   precedence over the local token file and database, and the callback merges
   newly returned tokens with existing ones. A missing new refresh token can
   therefore retain the old broad token. Fail closed unless a new refresh token
   and its effective scopes are verified; never silently reuse the broad token.
   Protect any rollback credentials and do not assume revoked tokens can be
   restored. Deploy and reconnect only after separate production approval,
   verify sync and refresh, and remove old access only under the approved,
   dependency-aware plan. Until then the existing connection remains unchanged.

### Security & Disaster Recovery

Global ADMINs can open **Security & Disaster Recovery** from the Administrator
Dashboard. It uses the existing Core ADMIN session and does not add an
independent DTECH-HUB connection. Google-account 2FA enforcement for every
Global ADMIN has not been independently established by this module.

The checklist adapts the 83 supplied controls to WHS_APPSystem. Initial
assessment context is separate from recorded reviews: it may be reported,
historical or incomplete and must not be mistaken for current verification.
Reviews capture status, evidence level, dates, findings, remediation, testing,
deployment progress and justification; successive versions are retained.
Recurring monthly, termly and annual controls require a next review date.
The recovery register identifies potential unique records and supports additional
items. Classify them only after checking their actual source and recovery options.
The existing Security Vulnerability Notices remain the vulnerability register.
Historical findings are imported with their prior test/deployment evidence;
Google permission items remain in progress. Existing notices with the same
reference are preserved. The import date is shown as the received date for
historical entries, not the original discovery date.

The overview counts a control as verified only when it is marked satisfied and
independently verified. Controls not yet reviewed have no saved record or are
marked not-reviewed. Saved records may be incomplete, reported or in progress;
these audit progress counts are not counts of security problems. Notices needing
attention include in-progress, verification-required and any unrecognised
statuses; they are not all confirmed vulnerabilities. The overview also shows
total, resolved and not-affected notice counts. The register shows notices
needing attention first; resolved and not-affected notices are collapsed but
remain editable.
Recent activity shows control and recovery reviews.
**Run Audit** copies a read-only audit request for an administrator to paste
into Copilot. It does not send the request or start an audit; the request can
also be selected and copied manually if clipboard access is unavailable.

Never enter credentials, keys, recovery codes, tokens or student details.
The form requires confirmation and rejects some recognizable secret patterns,
but cannot detect every secret; administrators must check their entries.
These records do not themselves perform backups or verify a deployment, 2FA,
effective Google permissions or a restoration. Record evidence without secrets
and recheck overdue or unverified controls.
