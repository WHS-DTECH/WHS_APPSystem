# International shared calendar

The International Event Calendar combines the public KAMAR school feed with
explicitly selected Google calendars. Existing International events remain in
their original store and remain editable. All three sources appear in one
app calendar and chronological event list. Google events marked private are
excluded. Authorised parents do not need Google Calendar access.

On the staff Event Calendar, the Overview calendar selector switches between
all sources, KAMAR only, and the International calendar only. The latter
includes the designated writable Google calendar and existing International
events; other selected shared Google calendars appear under all calendars.
This only changes the viewer and does not change calendar settings or events.

The KAMAR feed is read-only and loaded independently. Do not select its Google
subscription as an additional Google source, or it may appear twice. Google
does not share the system account's subscription with other viewers. The app
reads the KAMAR feed directly instead of embedding that subscription.

## Setup

1. Link the existing Google Calendar environment group to WHS_APPSystem.
   Preserve `GOOGLE_CALENDAR_TOKEN_KEY`; changing it makes saved Calendar
   connections unreadable. The International connection is stored separately
   in the International database and never uses Planner's personal selections.
2. Register `<APP_BASE_URL>/international-school/calendar/callback` as an
   authorised redirect URI on the existing Calendar OAuth client, without
   removing existing callbacks. Google Calendar API and the requested Calendar
   scopes must be approved by the school.
3. Run `node src/internationalMigrate.js` in the configured production service
   environment. This uses `INTERNATIONAL_DATABASE_URL`, not the Core database.
   Enable `INTERNATIONAL_GOOGLE_CALENDAR_ENABLED=true` only after migration.
4. An International Lead Teacher or global administrator opens Event Calendar,
   expands **Shared calendar settings and new event**, and connects the WHS
   Technology Google account. Google authorises event access to that account;
   the app reads and writes only the explicitly selected calendars.
5. Select only shared calendars whose events are suitable for students and
   linked parents, choose the International calendar for new events, and
   confirm. Reconnecting the same verified account preserves its existing
   selections; a different account clears them. The school calendar is included
   automatically and must not be selected twice.

International teachers may add events to the designated writable calendar.
The app does not import, copy or alter KAMAR events. If an event submission
fails, check Google Calendar before retrying because Google may have accepted
the request before a connection failed. Removing a selection or revoking
Google access stops subsequent reads. Existing Google sharing permissions remain
in force and must be reviewed independently.

## Programme review feed

The optional staff-only programme feed reads a private WHS Technology-owned
spreadsheet. Its first sheet must contain an `IMPORTRANGE` of columns A:C of
the source year's programme, starting at A1. Keep the spreadsheet private:
activity text can itself contain private information. The original workbook
is not edited. Importing values does not preserve strikethrough formatting, so
staff must check the original before approving an entry. Google controls
`IMPORTRANGE` refresh timing, so the review spreadsheet may lag the source;
the refresh button does not force Google to update the import.

Enable the Google Sheets API for the Calendar OAuth project and approve the
`spreadsheets.readonly` scope by reconnecting the verified WHS Technology
account. The scope permits reading spreadsheets accessible to that account;
the application reads only the configured review spreadsheet.
Apply International migration `016_programme_calendar.sql`, then set
`INTERNATIONAL_PROGRAMME_STAGING_SHEET_ID` to the private review spreadsheet
ID, `INTERNATIONAL_PROGRAMME_YEAR` to its source tab's year, and
`INTERNATIONAL_PROGRAMME_CALENDAR_ENABLED=true`. Reconfigure the import and
year deliberately when moving to a new programme.

Only International teachers, lead teachers and global administrators can
read the feed. The source activity is prefilled as an editable public title.
Staff must review it and remove private notes, check the inclusive dates and
explicitly approve each all-day event. Titles over 200 characters must be
shortened before approval. Student absence and office columns are not sent to
Google Calendar. AM/PM and other session text is for review only; the app does
not infer a time.

Changes or missing entries are flagged for staff review. The previous calendar
event remains until staff confirm its removal; approve the new entry separately
if appropriate. Identical source entries cannot be distinguished reliably and
must be handled manually in Google Calendar. The spreadsheet has no stable
row identifiers, so no event is automatically deleted when a row moves or
disappears. If an approval fails, retry with the same title and dates; a
preassigned Google event ID prevents duplicate events on retry. If the source
changes during an uncertain approval, check Google Calendar before proceeding.
