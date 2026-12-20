# International student data cleanup

Global ADMINs can select International App in Core Administration's Student
Data Cleanup. The scope is **all years**: every International student profile
and waiting student, including students who are still attending or have no
dates. The review PDF lists profiles, waiting students, counts and historical
record identifiers. It is not a restorable backup.

Pause International changes before preparing the PDF. The database guard
blocks student, report and parent-link writes, plus other International
actions that write shared audit records, including content and form settings
changes. Audited administrator Parent View and Student View previews are also
unavailable during the pause. Google Forms and external systems are not paused. After reviewing the
PDF, an administrator must confirm the exact deletion wording. Any change to
the reviewed data or pause generation requires a new review. Resume changes
afterward; the pause remains active after deletion until explicitly resumed.

Cleanup removes International profiles, waiting records, reports, draft
versions, parent links, directly linked audit entries and identifiable student
account reviews. It removes captured historical student users, reports,
student-link and parent-link records and student-view audits. Historical
account reviews and their audits are removed only when their student identity
is established by a captured student user or linked legacy ID. Other captured
historical records, account reviews and reporting audits are listed in the PDF
for separate review; they may still contain student information.

The International database is separate from Core and KAMAR. Cleanup does not
change KAMAR, Core accounts, Firebase, Google Forms, response spreadsheets,
calendar events or provider-managed backups. Data can reappear through later
imports or linking. The historical capture metadata remains as a record of the
original capture; after cleanup it must not be interpreted as a complete
restorable copy.

Apply International migration `017_student_cleanup.sql` with
`node src/internationalMigrate.js` before using this feature. It adds the
cleanup lock, database write guards and a counts-only cleanup receipt.
